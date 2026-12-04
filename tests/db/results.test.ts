import { afterAll, describe, expect, it } from "vitest";
import { mapResults } from "@/lib/domain/mappers";
import { resultsToCsv } from "@/lib/server/admin-service";
import { submitBallot } from "@/lib/server/voting-service";
import {
  addCodes,
  ballot,
  closePool,
  createAdmin,
  createTestEvent,
  hasDb,
  importVoters,
  serviceRpc,
  studentRequest,
  submission,
  transition,
  usn,
  votingConfig,
  type TestEvent,
} from "./helpers";

/** picks[i] = participant index per category for voter i */
async function runElection(picks: Record<string, number>[]): Promise<TestEvent> {
  const event = await createTestEvent();
  const identities = picks.map((_, i) => usn(i + 1));
  // At least one registered voter is needed to open an allowlist event.
  await importVoters(event, (identities.length ? identities : [usn(900)]).map((identity) => ({ identity })));
  const codes = await addCodes(event, Math.max(picks.length, 1));
  await transition(event, "OPEN");
  for (let i = 0; i < picks.length; i++) {
    const r = await submitBallot(
      serviceRpc(),
      votingConfig(),
      { ...studentRequest(event, identities[i]!, codes[i]!), ...submission(ballot(event, picks[i])) },
      { ip: "198.51.100.50" },
    );
    expect(r.body.ok).toBe(true);
  }
  await transition(event, "CLOSED");
  return event;
}

async function results(event: TestEvent) {
  const admin = await createAdmin();
  const raw = await admin.rpc.call<{ results: unknown; integrity: { consistent: boolean } }>("admin_get_results", {
    p_event_id: event.id,
  });
  expect(raw.integrity.consistent).toBe(true);
  return mapResults(raw.results, () => null);
}

describe.skipIf(!hasDb)("winner calculation", () => {
  afterAll(closePool);

  it("computes per-category tallies, ranks and a single winner", async () => {
    // 5M: idx1 gets 3, idx0 gets 1, idx2 gets 1  -> winner idx1
    // 5F: idx2 gets 4, idx0 gets 1               -> winner idx2
    const event = await runElection([
      { "5M": 1, "5F": 2, "3M": 0, "3F": 0 },
      { "5M": 1, "5F": 2, "3M": 0, "3F": 1 },
      { "5M": 1, "5F": 2, "3M": 1, "3F": 1 },
      { "5M": 0, "5F": 2, "3M": 1, "3F": 2 },
      { "5M": 2, "5F": 0, "3M": 2, "3F": 2 },
    ]);
    const summary = await results(event);
    expect(summary.ballotsCast).toBe(5);
    expect(summary.votesCast).toBe(20);

    const byCode = Object.fromEntries(summary.categories.map((c) => [c.code, c]));
    expect(summary.categories.map((c) => c.code)).toEqual(["5M", "5F", "3M", "3F"]);

    expect(byCode["5M"]!.outcome).toBe("WINNER");
    expect(byCode["5M"]!.leaderIds).toEqual([event.participants["5M"]![1]]);
    expect(byCode["5M"]!.participants.map((p) => [p.id, p.votes, p.rank, p.isWinner])).toEqual([
      [event.participants["5M"]![1], 3, 1, true],
      [event.participants["5M"]![0], 1, 2, false],
      [event.participants["5M"]![2], 1, 2, false],
    ]);
    expect(byCode["5F"]!.outcome).toBe("WINNER");
    expect(byCode["5F"]!.participants[0]).toMatchObject({ id: event.participants["5F"]![2], votes: 4, isWinner: true });
    expect(byCode["5F"]!.participants.at(-1)).toMatchObject({ votes: 0, rank: 3 });
    expect(byCode["5F"]!.totalVotes).toBe(5);
  });

  it("detects ties for first place and declares no single winner", async () => {
    // 3M: idx0 = 2, idx1 = 2, idx2 = 0 -> tie between idx0 and idx1
    // 3F: three-way tie at 1 each (3 voters) -> 3-way tie
    const event = await runElection([
      { "3M": 0, "3F": 0 },
      { "3M": 1, "3F": 1 },
      { "3M": 0, "3F": 2 },
      { "3M": 1, "3F": 0 },
    ]);
    const summary = await results(event);
    const threeM = summary.categories.find((c) => c.code === "3M")!;
    expect(threeM.outcome).toBe("TIE");
    expect(new Set(threeM.leaderIds)).toEqual(new Set([event.participants["3M"]![0], event.participants["3M"]![1]]));
    expect(threeM.participants.filter((p) => p.isLeader)).toHaveLength(2);
    expect(threeM.participants.some((p) => p.isWinner)).toBe(false);

    const threeF = summary.categories.find((c) => c.code === "3F")!;
    // 3F: idx0 = 2, idx1 = 1, idx2 = 1 -> single winner
    expect(threeF.outcome).toBe("WINNER");

    // All four voters picked index 0 in 5M -> clear winner
    expect(summary.categories.find((c) => c.code === "5M")!.outcome).toBe("WINNER");

    const csv = resultsToCsv("Test", summary);
    expect(csv).toContain("TIE");
    expect(csv.split("\r\n")[0]).toBe("event,category_code,category,outcome,participant_code,participant,votes,rank,winner,tied_leader");
  });

  it("reports zero-vote categories without inventing a winner", async () => {
    const event = await runElection([]);
    const summary = await results(event);
    expect(summary.ballotsCast).toBe(0);
    expect(summary.categories).toHaveLength(4);
    for (const category of summary.categories) {
      expect(category.outcome).toBe("NO_VOTES");
      expect(category.leaderIds).toEqual([]);
      expect(category.totalVotes).toBe(0);
      expect(category.participants).toHaveLength(3);
      expect(category.participants.every((p) => p.votes === 0 && !p.isWinner && !p.isLeader)).toBe(true);
    }
  });
});
