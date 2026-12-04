import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { submitBallot, verifyVoter } from "@/lib/server/voting-service";
import {
  addCodes,
  ballot,
  closePool,
  createTestEvent,
  ctx,
  facultyRequest,
  hasDb,
  importVoters,
  integrity,
  serviceRpc,
  sql,
  studentRequest,
  submission,
  transition,
  usn,
  voterId,
  votingConfig,
  withClient,
} from "./helpers";

const config = votingConfig();
const submit = (input: Record<string, unknown>) => submitBallot(serviceRpc(), config, input, ctx);
const verify = (input: Record<string, unknown>) => verifyVoter(serviceRpc(), config, input, ctx);

async function openEventWithVoters(count: number, opts: { allowlist?: boolean; maxBallots?: number; assign?: boolean } = {}) {
  const event = await createTestEvent({ allowlist: opts.allowlist ?? true, maxBallots: opts.maxBallots });
  const identities = Array.from({ length: count }, (_, i) => usn(i + 1));
  if (opts.allowlist ?? true) await importVoters(event, identities.map((identity) => ({ identity })));
  const assignTo = opts.assign ? await Promise.all(identities.map((id) => voterId(event, id))) : [];
  const codes = await addCodes(event, count, assignTo);
  await transition(event, "OPEN");
  return { event, identities, codes };
}

describe.skipIf(!hasDb)("ballot submission", () => {
  afterAll(closePool);

  it("records a valid student ballot and returns a safe confirmation", async () => {
    const { event, identities, codes } = await openEventWithVoters(1);
    const verified = await verify(studentRequest(event, identities[0]!, codes[0]!));
    expect(verified.body).toMatchObject({ ok: true, status: "VERIFIED" });

    const result = await submit({ ...studentRequest(event, identities[0]!, codes[0]!), ...submission(ballot(event)) });
    expect(result.httpStatus).toBe(200);
    expect(result.body).toMatchObject({ ok: true, status: "RECORDED" });
    if (!result.body.ok) throw new Error("unreachable");
    expect(result.body.confirmation).toMatch(/^FR26-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    // The confirmation carries no ballot id or selections.
    expect(Object.keys(result.body).sort()).toEqual(["confirmation", "ok", "status", "submittedAt"]);

    expect(await integrity(event)).toMatchObject({ ballots: 1, votes: 4, voters_voted: 1, codes_used: 1, consistent: true });
  });

  it("records a faculty ballot (no semester) and normalises identity input", async () => {
    const event = await createTestEvent();
    await importVoters(event, [{ type: "FACULTY", identity: "GNDFAC042" }]);
    const [code] = await addCodes(event, 1);
    await transition(event, "OPEN");

    const result = await submit({
      ...facultyRequest(event, " gnd-fac 042 ", code!.toLowerCase().replace(/(.{4})/g, "$1 ")),
      ...submission(ballot(event, { "5M": 1, "3F": 2 })),
    });
    expect(result.body).toMatchObject({ ok: true, status: "RECORDED" });
  });

  it("rejects an invalid USN", async () => {
    const { event, codes } = await openEventWithVoters(1);
    for (const bad of ["12345", "XGN23IC001", "3GN23IC01", "3GN2XIC001", "3GN23IC0001"]) {
      const result = await submit({ ...studentRequest(event, bad, codes[0]!), ...submission(ballot(event)) });
      expect(result.body).toMatchObject({ ok: false });
      expect(["INVALID_USN", "INVALID_REQUEST"]).toContain((result.body as { error: string }).error);
    }
    expect((await integrity(event)).ballots).toBe(0);
  });

  it("rejects identities that are not on the allowlist when verification is enabled", async () => {
    const { event, codes } = await openEventWithVoters(1);
    const result = await submit({ ...studentRequest(event, usn(999), codes[0]!), ...submission(ballot(event)) });
    expect(result.body).toMatchObject({ ok: false, error: "NOT_ELIGIBLE" });
    expect(result.httpStatus).toBe(403);
  });

  it("rejects details that contradict the registered record (semester, voter type)", async () => {
    const { event, identities, codes } = await openEventWithVoters(1);
    const wrongSemester = await submit({
      ...studentRequest(event, identities[0]!, codes[0]!, { semester: 5 }),
      ...submission(ballot(event)),
    });
    expect(wrongSemester.body).toMatchObject({ ok: false, error: "IDENTITY_MISMATCH" });
  });

  it("allows self-registration when allowlist verification is disabled", async () => {
    const { event, codes } = await openEventWithVoters(2, { allowlist: false });
    const result = await submit({ ...studentRequest(event, usn(77), codes[0]!), ...submission(ballot(event)) });
    expect(result.body).toMatchObject({ ok: true, status: "RECORDED" });
    const [voter] = await sql<{ source: string; has_voted: boolean }>(
      "select source, has_voted from public.voters where event_id = $1",
      [event.id],
    );
    expect(voter).toEqual({ source: "SELF_REGISTERED", has_voted: true });
  });

  it("rejects invalid voting codes (malformed, unknown, revoked, other event)", async () => {
    const { event, identities } = await openEventWithVoters(1);
    const other = await openEventWithVoters(1);

    const malformed = await submit({ ...studentRequest(event, identities[0]!, "ABCD-EFGH-IJK0"), ...submission(ballot(event)) });
    expect(malformed.body).toMatchObject({ ok: false, error: "INVALID_CODE" });

    const unknown = await submit({ ...studentRequest(event, identities[0]!, "ABCD-EFGH-JKLM"), ...submission(ballot(event)) });
    expect(unknown.body).toMatchObject({ ok: false, error: "INVALID_CODE" });

    const foreign = await submit({ ...studentRequest(event, identities[0]!, other.codes[0]!), ...submission(ballot(event)) });
    expect(foreign.body).toMatchObject({ ok: false, error: "INVALID_CODE" });
  });

  it("rejects a code that is assigned to another voter", async () => {
    const { event, identities, codes } = await openEventWithVoters(2, { assign: true });
    // identities[0] tries to use the code assigned to identities[1]
    const result = await submit({ ...studentRequest(event, identities[0]!, codes[1]!), ...submission(ballot(event)) });
    expect(result.body).toMatchObject({ ok: false, error: "CODE_NOT_FOR_IDENTITY" });
    // ...and the owner can still use it
    const owner = await submit({ ...studentRequest(event, identities[1]!, codes[1]!), ...submission(ballot(event)) });
    expect(owner.body).toMatchObject({ ok: true });
  });

  it("does not let a USN vote twice with a different code", async () => {
    const { event, identities, codes } = await openEventWithVoters(2);
    const first = await submit({ ...studentRequest(event, identities[0]!, codes[0]!), ...submission(ballot(event)) });
    expect(first.body).toMatchObject({ ok: true });

    const second = await submit({ ...studentRequest(event, identities[0]!, codes[1]!), ...submission(ballot(event, { "5M": 2 })) });
    expect(second.body).toMatchObject({ ok: false, error: "ALREADY_VOTED" });
    expect(second.httpStatus).toBe(409);

    // Formatting tricks resolve to the same identity.
    const disguised = await submit({
      ...studentRequest(event, identities[0]!.toLowerCase().split("").join(" "), codes[1]!),
      ...submission(ballot(event)),
    });
    expect(disguised.body).toMatchObject({ ok: false, error: "ALREADY_VOTED" });

    const verified = await verify(studentRequest(event, identities[0]!, codes[1]!));
    expect(verified.body).toMatchObject({ ok: false, error: "ALREADY_VOTED" });

    expect(await integrity(event)).toMatchObject({ ballots: 1, votes: 4, codes_used: 1, consistent: true });
  });

  it("does not let a faculty ID vote twice", async () => {
    const event = await createTestEvent();
    await importVoters(event, [{ type: "FACULTY", identity: "FAC1001" }]);
    const codes = await addCodes(event, 2);
    await transition(event, "OPEN");

    const first = await submit({ ...facultyRequest(event, "FAC1001", codes[0]!), ...submission(ballot(event)) });
    expect(first.body).toMatchObject({ ok: true });
    const second = await submit({ ...facultyRequest(event, "fac-1001", codes[1]!), ...submission(ballot(event)) });
    expect(second.body).toMatchObject({ ok: false, error: "ALREADY_VOTED" });
  });

  it("does not let one code be used by two different identities", async () => {
    const { event, identities, codes } = await openEventWithVoters(2);
    const first = await submit({ ...studentRequest(event, identities[0]!, codes[0]!), ...submission(ballot(event)) });
    expect(first.body).toMatchObject({ ok: true });
    const second = await submit({ ...studentRequest(event, identities[1]!, codes[0]!), ...submission(ballot(event)) });
    expect(second.body).toMatchObject({ ok: false, error: "CODE_ALREADY_USED" });
    expect(await integrity(event)).toMatchObject({ ballots: 1, codes_used: 1 });
  });

  it("rejects incomplete or malformed ballots without recording anything", async () => {
    const { event, identities, codes } = await openEventWithVoters(1);
    const base = studentRequest(event, identities[0]!, codes[0]!);
    const full = ballot(event);
    const cases: unknown[][] = [
      full.slice(0, 3), // three selections
      [...full, event.participants["5M"]![1]!], // five selections
      [full[0], event.participants["5M"]![1], full[2], full[3]], // two in one category, none in another
      [full[0], full[0], full[2], full[3]], // duplicate
      [full[0], full[1], full[2], randomUUID()], // unknown participant
      [], // empty
    ];
    for (const selections of cases) {
      const result = await submit({ ...base, selections, idempotencyKey: randomUUID() });
      expect(result.body).toMatchObject({ ok: false });
      expect(["INVALID_BALLOT", "INVALID_REQUEST"]).toContain((result.body as { error: string }).error);
    }
    // Participant from another event
    const other = await createTestEvent();
    const foreign = await submit({ ...base, ...submission([full[0]!, full[1]!, full[2]!, other.participants["3F"]![0]!]) });
    expect(foreign.body).toMatchObject({ ok: false, error: "INVALID_BALLOT" });

    expect(await integrity(event)).toMatchObject({ ballots: 0, votes: 0, codes_used: 0, voters_voted: 0 });
    // The identity and code are still usable afterwards.
    const ok = await submit({ ...base, ...submission(full) });
    expect(ok.body).toMatchObject({ ok: true });
  });

  it("rejects client-controlled extras such as vote weights", async () => {
    const { event, identities, codes } = await openEventWithVoters(1);
    const result = await submit({
      ...studentRequest(event, identities[0]!, codes[0]!),
      ...submission(ballot(event)),
      weight: 10,
    });
    expect(result.body).toMatchObject({ ok: false, error: "INVALID_REQUEST" });
  });

  it("refuses voting before the event opens and after it closes", async () => {
    const event = await createTestEvent();
    await importVoters(event, [{ identity: usn(1) }, { identity: usn(2) }]);
    const codes = await addCodes(event, 2);

    const draft = await submit({ ...studentRequest(event, usn(1), codes[0]!), ...submission(ballot(event)) });
    expect(draft.body).toMatchObject({ ok: false, error: "EVENT_NOT_OPEN" });

    await transition(event, "OPEN");
    await transition(event, "CLOSED");
    const closed = await submit({ ...studentRequest(event, usn(2), codes[1]!), ...submission(ballot(event)) });
    expect(closed.body).toMatchObject({ ok: false, error: "EVENT_NOT_OPEN" });

    await transition(event, "REVEALED");
    const revealed = await submit({ ...studentRequest(event, usn(2), codes[1]!), ...submission(ballot(event)) });
    expect(revealed.body).toMatchObject({ ok: false, error: "EVENT_NOT_OPEN" });
    expect((await integrity(event)).ballots).toBe(0);
  });

  it("only allows the configured primary event or enabled test events", async () => {
    const { event, identities, codes } = await openEventWithVoters(1);
    const locked = await submitBallot(serviceRpc(), votingConfig({ allowTestEvents: false }), {
      ...studentRequest(event, identities[0]!, codes[0]!),
      ...submission(ballot(event)),
    }, ctx);
    expect(locked.body).toMatchObject({ ok: false, error: "EVENT_NOT_FOUND" });
  });

  it("returns the original confirmation when the same submission is retried", async () => {
    const { event, identities, codes } = await openEventWithVoters(1);
    const key = randomUUID();
    const request = { ...studentRequest(event, identities[0]!, codes[0]!), ...submission(ballot(event), key) };

    const first = await submit(request);
    const retry = await submit(request);
    expect(first.body).toMatchObject({ ok: true, status: "RECORDED" });
    expect(retry.body).toMatchObject({ ok: true, status: "ALREADY_RECORDED" });
    expect((retry.body as { confirmation: string }).confirmation).toBe((first.body as { confirmation: string }).confirmation);

    // A retry that arrives after voting closed still gets its confirmation.
    await transition(event, "CLOSED");
    const late = await submit(request);
    expect(late.body).toMatchObject({ ok: true, status: "ALREADY_RECORDED" });

    expect(await integrity(event)).toMatchObject({ ballots: 1, votes: 4, consistent: true });
  });

  it("enforces the maximum number of ballots", async () => {
    const { event, identities, codes } = await openEventWithVoters(5, { maxBallots: 3 });
    const results = [];
    for (let i = 0; i < 5; i++) {
      results.push(await submit({ ...studentRequest(event, identities[i]!, codes[i]!), ...submission(ballot(event)) }));
    }
    expect(results.filter((r) => r.body.ok)).toHaveLength(3);
    expect(results.slice(3).map((r) => (r.body as { error?: string }).error)).toEqual([
      "BALLOT_LIMIT_REACHED",
      "BALLOT_LIMIT_REACHED",
    ]);
    expect(await integrity(event)).toMatchObject({ ballots: 3, votes: 12, codes_used: 3, consistent: true });
  });
});

describe.skipIf(!hasDb)("concurrency", () => {
  afterAll(closePool);

  it("accepts exactly one of many concurrent duplicate submissions", async () => {
    const { event, identities, codes } = await openEventWithVoters(1);
    const request = studentRequest(event, identities[0]!, codes[0]!);
    const results = await Promise.all(
      Array.from({ length: 25 }, () => submit({ ...request, ...submission(ballot(event)) })),
    );
    const ok = results.filter((r) => r.body.ok);
    expect(ok).toHaveLength(1);
    const errors = results.filter((r) => !r.body.ok).map((r) => (r.body as { error: string }).error);
    expect(new Set(errors)).toEqual(new Set(["ALREADY_VOTED"]));
    expect(await integrity(event)).toMatchObject({ ballots: 1, votes: 4, consistent: true });
  });

  it("handles concurrent retries of the same submission idempotently", async () => {
    const { event, identities, codes } = await openEventWithVoters(1);
    const request = { ...studentRequest(event, identities[0]!, codes[0]!), ...submission(ballot(event)) };
    const results = await Promise.all(Array.from({ length: 10 }, () => submit(request)));
    expect(results.every((r) => r.body.ok)).toBe(true);
    const statuses = results.map((r) => (r.body as { status: string }).status);
    expect(statuses.filter((s) => s === "RECORDED")).toHaveLength(1);
    expect(new Set(results.map((r) => (r.body as { confirmation: string }).confirmation)).size).toBe(1);
    expect((await integrity(event)).ballots).toBe(1);
  });

  it("lets one code be consumed by only one of many concurrent identities", async () => {
    const { event, identities, codes } = await openEventWithVoters(15);
    const results = await Promise.all(
      identities.map((identity) => submit({ ...studentRequest(event, identity, codes[0]!), ...submission(ballot(event)) })),
    );
    expect(results.filter((r) => r.body.ok)).toHaveLength(1);
    expect(await integrity(event)).toMatchObject({ ballots: 1, codes_used: 1, consistent: true });
  });

  it("records 180 simultaneous unique voters as exactly 180 ballots and 720 votes", async () => {
    const { event, identities, codes } = await openEventWithVoters(180, { assign: true });
    const started = Date.now();
    const results = await Promise.all(
      identities.map((identity, i) =>
        submit({
          ...studentRequest(event, identity, codes[i]!),
          ...submission(ballot(event, { "5M": i % 3, "5F": (i + 1) % 3, "3M": (i * 7) % 3, "3F": i % 2 })),
        }),
      ),
    );
    const elapsed = Date.now() - started;
    const failures = results.filter((r) => !r.body.ok).map((r) => r.body);
    expect(failures).toEqual([]);

    const report = await integrity(event);
    expect(report).toMatchObject({
      ballots: 180,
      votes: 720,
      counter: 180,
      voters_voted: 180,
      codes_used: 180,
      incomplete_ballots: 0,
      consistent: true,
    });
    const [{ votes }] = await sql<{ votes: string }>("select count(*) as votes from public.votes where event_id = $1", [event.id]);
    expect(Number(votes)).toBe(720);
    console.info(`[load] 180 concurrent ballots committed in ${elapsed} ms`);

    // The 181st voter is refused by the 180-ballot cap even with a valid code.
    await importVoters(event, [{ identity: usn(181) }]);
    const [extraCode] = await addCodes(event, 1);
    const extra = await submit({ ...studentRequest(event, usn(181), extraCode!), ...submission(ballot(event)) });
    expect(extra.body).toMatchObject({ ok: false, error: "BALLOT_LIMIT_REACHED" });
    expect((await integrity(event)).votes).toBe(720);
  }, 180_000);

  it("synchronises closing with in-flight ballots (no ballot commits after CLOSED)", async () => {
    const { event, identities, codes } = await openEventWithVoters(120);
    const submissions = identities.map((identity, i) =>
      submit({ ...studentRequest(event, identity, codes[i]!), ...submission(ballot(event)) }),
    );
    // Close while the burst is in flight.
    await new Promise((r) => setTimeout(r, 15));
    const closing = transition(event, "CLOSED");
    const results = await Promise.all(submissions);
    await closing;

    const accepted = results.filter((r) => r.body.ok).length;
    const rejected = results.filter((r) => !r.body.ok);
    expect(rejected.every((r) => (r.body as { error: string }).error === "EVENT_NOT_OPEN")).toBe(true);
    const report = await integrity(event);
    expect(report.ballots).toBe(accepted);
    expect(report).toMatchObject({ votes: accepted * 4, consistent: true });

    // The close transaction recorded the number of ballots it waited for.
    const [log] = await sql<{ details: { ballots_cast: number } }>(
      "select details from public.audit_logs where event_id = $1 and action = 'event.closed'",
      [event.id],
    );
    expect(log!.details.ballots_cast).toBe(accepted);
  });

  it("makes CLOSE wait for a ballot transaction that is still running", async () => {
    const { event, identities, codes } = await openEventWithVoters(2);
    const { hashVotingCode } = await import("@/lib/server/crypto");
    const { TEST_SECRETS } = await import("./helpers");

    await withClient(async (voterTx) => {
      await voterTx.query("begin");
      await voterTx.query("set local role service_role");
      const vote = await voterTx.query(
        `select public.cast_ballot($1, 'STUDENT', 'Voter One', $2, 3, $3, $4::uuid[], $5) as r`,
        [event.slug, identities[0], hashVotingCode(codes[0]!, TEST_SECRETS.hmacSecret), ballot(event), randomUUID()],
      );
      expect(vote.rows[0].r).toMatchObject({ ok: true, status: "RECORDED" });

      // Ballot transaction is open (holding FOR SHARE on the event): CLOSE must block.
      let closed = false;
      const closing = transition(event, "CLOSED").then(() => {
        closed = true;
      });
      await new Promise((r) => setTimeout(r, 300));
      expect(closed).toBe(false);

      await voterTx.query("commit");
      await closing;
      expect(closed).toBe(true);
    });

    expect(await integrity(event)).toMatchObject({ ballots: 1, consistent: true });
    const after = await submit({ ...studentRequest(event, identities[1]!, codes[1]!), ...submission(ballot(event)) });
    expect(after.body).toMatchObject({ ok: false, error: "EVENT_NOT_OPEN" });
  });
});
