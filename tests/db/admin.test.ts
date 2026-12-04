import { afterAll, describe, expect, it } from "vitest";
import { mapDashboard, mapVoterPage } from "@/lib/domain/mappers";
import { normalizeVotingCode } from "@/lib/domain/voting-code";
import { hashVotingCode } from "@/lib/server/crypto";
import { exportCodes, generateCodes, importVotersCsv, replaceCode } from "@/lib/server/admin-service";
import { RpcError } from "@/lib/server/rpc";
import { submitBallot } from "@/lib/server/voting-service";
import {
  TEST_SECRETS,
  addCodes,
  ballot,
  closePool,
  createAdmin,
  createTestEvent,
  hasDb,
  importVoters,
  serviceRpc,
  sql,
  studentRequest,
  submission,
  transition,
  usn,
  voterId,
  votingConfig,
} from "./helpers";

const vote = (event: Parameters<typeof ballot>[0], identity: string, code: string) =>
  submitBallot(serviceRpc(), votingConfig(), { ...studentRequest(event, identity, code), ...submission(ballot(event)) }, {
    ip: "198.51.100.77",
  });

describe.skipIf(!hasDb)("admin workflows", () => {
  afterAll(closePool);

  it("imports the eligible-voter CSV and reports row errors", async () => {
    const event = await createTestEvent();
    const admin = await createAdmin();
    const csv = [
      "full_name,usn,faculty_id,semester",
      "Asha Kumari,3gn23ic001,,3",
      "Rohit Patil,3GN-22-IC-010,,5",
      "Dr. Meera Rao,,GNDF101,",
      "Bad Usn,12345,,3",
      "Bad Semester,3GN23IC002,,9",
      "Duplicate Asha,3GN23IC001,,3",
      "Ambiguous,3GN23IC003,GNDF102,3",
      '"=HYPERLINK(""x"")",3GN23IC004,,3',
    ].join("\n");

    const summary = await importVotersCsv(admin.rpc, event.id, csv);
    expect(summary).toMatchObject({ totalRows: 8, inserted: 4, updated: 0, unchanged: 0 });
    expect(summary.errors).toEqual([
      { row: 5, error: "INVALID_USN" },
      { row: 6, error: "INVALID_SEMESTER" },
      { row: 7, error: "DUPLICATE_IN_FILE" },
      { row: 8, error: "AMBIGUOUS_IDENTITY: both usn and faculty_id given" },
    ]);

    const page = mapVoterPage(await admin.rpc.call("admin_list_voters", { p_event_id: event.id }));
    expect(page.total).toBe(4);
    expect(page.rows.map((r) => r.identityNumber).sort()).toEqual(["3GN22IC010", "3GN23IC001", "3GN23IC004", "GNDF101"]);
    expect(page.rows.find((r) => r.identityNumber === "GNDF101")).toMatchObject({ voterType: "FACULTY", semester: null });

    // Re-importing is idempotent; changed names update unvoted records.
    const again = await importVotersCsv(admin.rpc, event.id, "full_name,usn,semester\nAsha K,3GN23IC001,3\nRohit Patil,3GN22IC010,5");
    expect(again).toMatchObject({ inserted: 0, updated: 1, unchanged: 1, errors: [] });

    const [audit] = await sql<{ details: { inserted: number } }>(
      "select details from public.audit_logs where event_id = $1 and action = 'voters.imported' order by id limit 1",
      [event.id],
    );
    expect(audit!.details.inserted).toBe(4);
  });

  it("generates 180 unique codes, assigns them and exports them decrypted", async () => {
    const event = await createTestEvent();
    const admin = await createAdmin();
    await importVoters(event, Array.from({ length: 180 }, (_, i) => ({ identity: usn(i + 1) })));

    expect(await generateCodes(admin.rpc, TEST_SECRETS, event.id, 180)).toEqual({ created: 180 });
    const [{ count, hashes }] = await sql<{ count: string; hashes: string }>(
      "select count(*) as count, count(distinct code_hash) as hashes from public.voter_codes where event_id = $1",
      [event.id],
    );
    expect([Number(count), Number(hashes)]).toEqual([180, 180]);

    const assigned = await admin.rpc.call<{ assigned: number; voters_without_code: number }>("admin_assign_codes", {
      p_event_id: event.id,
    });
    expect(assigned).toMatchObject({ assigned: 180, voters_without_code: 0 });

    const exported = await exportCodes(admin.rpc, TEST_SECRETS, event.id, "export");
    expect(exported).toHaveLength(180);
    expect(new Set(exported.map((c) => c.code)).size).toBe(180);
    for (const c of exported) {
      expect(c.code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      expect(c.voter).not.toBeNull();
    }
    // Plaintext matches the stored HMAC.
    const sample = exported[17]!;
    const [row] = await sql<{ code_hash: string }>("select code_hash from public.voter_codes where id = $1", [sample.id]);
    expect(row!.code_hash).toBe(hashVotingCode(normalizeVotingCode(sample.code!)!, TEST_SECRETS.hmacSecret));

    // Each voter can vote with the exported code assigned to them.
    await transition(event, "OPEN");
    const result = await vote(event, sample.voter!.identityNumber, sample.code!);
    expect(result.body).toMatchObject({ ok: true });

    // Used codes are no longer exportable and their ciphertext is wiped.
    const afterVote = await exportCodes(admin.rpc, TEST_SECRETS, event.id, "print");
    expect(afterVote).toHaveLength(179);
    const [used] = await sql<{ code_ciphertext: string | null }>("select code_ciphertext from public.voter_codes where id = $1", [
      sample.id,
    ]);
    expect(used!.code_ciphertext).toBeNull();

    const actions = await sql<{ action: string }>(
      "select action from public.audit_logs where event_id = $1 order by id",
      [event.id],
    );
    expect(actions.map((a) => a.action)).toEqual(
      expect.arrayContaining(["codes.generated", "codes.assigned_bulk", "codes.exported", "codes.printed", "event.opened"]),
    );
  });

  it("revokes and replaces unused codes", async () => {
    const event = await createTestEvent();
    const admin = await createAdmin();
    await importVoters(event, [{ identity: usn(1) }, { identity: usn(2) }]);
    const v1 = await voterId(event, usn(1));
    const [oldCode, otherCode] = await addCodes(event, 2, [v1, null]);
    const [{ id: oldId }] = await sql<{ id: string }>("select id from public.voter_codes where event_id = $1 and serial = 1", [
      event.id,
    ]);

    const replacement = await replaceCode(admin.rpc, TEST_SECRETS, oldId, "Slip lost");
    expect(replacement.serial).toBe(3);
    const [exported] = await exportCodes(admin.rpc, TEST_SECRETS, event.id, "export", [replacement.id]);
    expect(exported!.voter?.identityNumber).toBe(usn(1));

    await transition(event, "OPEN");
    expect((await vote(event, usn(1), oldCode!)).body).toMatchObject({ ok: false, error: "INVALID_CODE" });
    expect((await vote(event, usn(1), exported!.code!)).body).toMatchObject({ ok: true });

    // Used codes cannot be revoked; revoked codes cannot be revoked twice.
    const [{ id: usedId }] = await sql<{ id: string }>("select id from public.voter_codes where id = $1", [replacement.id]);
    await expect(admin.rpc.call("admin_revoke_code", { p_code_id: usedId, p_reason: "x" })).rejects.toMatchObject({
      code: "CODE_NOT_ACTIVE",
    });
    await expect(admin.rpc.call("admin_revoke_code", { p_code_id: oldId, p_reason: "x" })).rejects.toBeInstanceOf(RpcError);

    // Plain revoke of an unassigned code.
    const [{ id: otherId }] = await sql<{ id: string }>("select id from public.voter_codes where event_id = $1 and serial = 2", [
      event.id,
    ]);
    await admin.rpc.call("admin_revoke_code", { p_code_id: otherId, p_reason: "Printed twice" });
    expect((await vote(event, usn(2), otherCode!)).body).toMatchObject({ ok: false, error: "INVALID_CODE" });
  });

  it("assigns a specific code to a voter and rejects double assignment", async () => {
    const event = await createTestEvent();
    const admin = await createAdmin();
    await importVoters(event, [{ identity: usn(1) }]);
    const v1 = await voterId(event, usn(1));
    await addCodes(event, 2);
    const codes = await sql<{ id: string }>("select id from public.voter_codes where event_id = $1 order by serial", [event.id]);

    await admin.rpc.call("admin_set_code_assignment", { p_code_id: codes[0]!.id, p_voter_id: v1 });
    await expect(admin.rpc.call("admin_set_code_assignment", { p_code_id: codes[1]!.id, p_voter_id: v1 })).rejects.toMatchObject({
      code: "VOTER_HAS_CODE",
    });
    await admin.rpc.call("admin_set_code_assignment", { p_code_id: codes[0]!.id, p_voter_id: null });
    await admin.rpc.call("admin_set_code_assignment", { p_code_id: codes[1]!.id, p_voter_id: v1 });
  });

  it("reports participation, voted/pending status and settings rules", async () => {
    const event = await createTestEvent();
    const admin = await createAdmin();
    await importVoters(event, [{ identity: usn(1) }, { identity: usn(2) }, { identity: usn(3) }, { type: "FACULTY", identity: "FAC777" }]);
    const codes = await addCodes(event, 4);

    await admin.rpc.call("admin_update_event_settings", { p_event_id: event.id, p_allowlist_required: true, p_max_ballots: 200 });
    await transition(event, "OPEN");
    await expect(
      admin.rpc.call("admin_update_event_settings", { p_event_id: event.id, p_allowlist_required: false, p_max_ballots: 200 }),
    ).rejects.toMatchObject({ code: "EVENT_SETTINGS_LOCKED" });

    await vote(event, usn(2), codes[0]!);

    const dashboard = mapDashboard(await admin.rpc.call("admin_get_dashboard", { p_event_slug: event.slug }));
    expect(dashboard.voters).toEqual({ total: 4, voted: 1, pending: 3, students: 3, faculty: 1 });
    expect(dashboard.codes).toMatchObject({ total: 4, active: 3, used: 1, revoked: 0 });
    expect(dashboard.ballotsCast).toBe(1);
    expect(dashboard.votesCast).toBe(4);
    expect(dashboard.participation).toEqual({ base: 4, baseSource: "registered_voters", percent: 25 });

    const voted = mapVoterPage(await admin.rpc.call("admin_list_voters", { p_event_id: event.id, p_status: "voted" }));
    const pending = mapVoterPage(await admin.rpc.call("admin_list_voters", { p_event_id: event.id, p_status: "pending" }));
    expect(voted.rows.map((r) => r.identityNumber)).toEqual([usn(2)]);
    expect(pending.total).toBe(3);
    const search = mapVoterPage(await admin.rpc.call("admin_list_voters", { p_event_id: event.id, p_search: "fac7" }));
    expect(search.rows.map((r) => r.identityNumber)).toEqual(["FAC777"]);

    // Voted identities cannot be removed; pending ones can.
    const votedId = await voterId(event, usn(2));
    await expect(admin.rpc.call("admin_remove_voter", { p_voter_id: votedId })).rejects.toMatchObject({ code: "VOTER_LOCKED" });
    await admin.rpc.call("admin_remove_voter", { p_voter_id: await voterId(event, usn(3)) });
  });

  it("refuses to open voting before the event is ready", async () => {
    const event = await createTestEvent();
    const admin = await createAdmin();
    await expect(admin.rpc.call("admin_transition_event", { p_event_id: event.id, p_to_status: "OPEN" })).rejects.toMatchObject({
      code: "NOT_READY",
    });
    await importVoters(event, [{ identity: usn(1) }]);
    await expect(admin.rpc.call("admin_transition_event", { p_event_id: event.id, p_to_status: "OPEN" })).rejects.toMatchObject({
      code: "NOT_READY",
    });
    await addCodes(event, 1);
    const opened = await admin.rpc.call<{ status: string; changed: boolean }>("admin_transition_event", {
      p_event_id: event.id,
      p_to_status: "OPEN",
    });
    expect(opened).toMatchObject({ status: "OPEN", changed: true });
    // Double-click is harmless.
    const again = await admin.rpc.call<{ changed: boolean }>("admin_transition_event", { p_event_id: event.id, p_to_status: "OPEN" });
    expect(again.changed).toBe(false);

    const [log] = await sql<{ actor_email: string }>(
      "select actor_email from public.audit_logs where event_id = $1 and action = 'event.opened'",
      [event.id],
    );
    expect(log!.actor_email).toBe(admin.email);
  });
});
