import { afterAll, describe, expect, it } from "vitest";
import { submitBallot } from "@/lib/server/voting-service";
import { RpcError } from "@/lib/server/rpc";
import {
  addCodes,
  anonRpc,
  ballot,
  closePool,
  createAdmin,
  createAuthUser,
  createTestEvent,
  ctx,
  hasDb,
  importVoters,
  integrity,
  pgRpc,
  serviceRpc,
  sql,
  submission,
  transition,
  usn,
  votingConfig,
  type TestEvent,
} from "./helpers";

const vote = (event: TestEvent, input: Record<string, unknown>, pick = {}) =>
  submitBallot(serviceRpc(), votingConfig(), { eventSlug: event.slug, ...input, ...submission(ballot(event, pick)) }, ctx);

const student = (identity: string) => ({ voterType: "STUDENT", fullName: `Student ${identity}`, usn: identity });
const faculty = (name: string) => ({ voterType: "FACULTY", fullName: name, usn: "." });

describe.skipIf(!hasDb)("demo reset", () => {
  afterAll(closePool);

  it("erases ballots, returns to DRAFT and lets the same identities vote again", async () => {
    const event = await createTestEvent({ codes: false, allowlist: false });
    const admin = await createAdmin();
    await admin.rpc.call("admin_update_participant", {
      p_participant_id: event.participants["5M"]![0],
      p_display_name: "Aarav Patil",
      p_photo_path: null,
      p_set_photo: false,
    });
    await transition(event, "OPEN");
    expect((await vote(event, student(usn(1)))).body).toMatchObject({ ok: true });
    expect((await vote(event, faculty("Dr Meera Rao"))).body).toMatchObject({ ok: true });
    expect((await vote(event, student(usn(1)))).body).toMatchObject({ error: "ALREADY_VOTED" });
    await transition(event, "CLOSED");
    await transition(event, "REVEALED");

    const result = await admin.rpc.call<Record<string, unknown>>("admin_reset_event", { p_event_id: event.id, p_confirm: "RESET" });
    expect(result).toMatchObject({ ok: true, previous_status: "REVEALED", ballots_deleted: 2, votes_deleted: 8, self_registered_voters_deleted: 2 });

    const [ev] = await sql<{ status: string; opened_at: string | null; closed_at: string | null; revealed_at: string | null }>(
      "select status, opened_at, closed_at, revealed_at from public.events where id = $1",
      [event.id],
    );
    expect(ev).toEqual({ status: "DRAFT", opened_at: null, closed_at: null, revealed_at: null });
    expect(await integrity(event)).toMatchObject({ ballots: 0, votes: 0, counter: 0, voters_voted: 0, consistent: true });

    // Candidates and settings survive; results are hidden again.
    const [p] = await sql<{ display_name: string }>("select display_name from public.participants where id = $1", [event.participants["5M"]![0]]);
    expect(p!.display_name).toBe("Aarav Patil");
    expect(await anonRpc().call("get_public_results", { p_event_slug: event.slug })).toEqual({ published: false, status: "DRAFT" });

    // A second demo run: same USN and faculty name vote again.
    await transition(event, "OPEN");
    expect((await vote(event, student(usn(1)), { "5M": 2 })).body).toMatchObject({ ok: true, status: "RECORDED" });
    expect((await vote(event, faculty("dr. meera rao"))).body).toMatchObject({ ok: true, status: "RECORDED" });
    expect(await integrity(event)).toMatchObject({ ballots: 2, votes: 8, consistent: true });

    const actions = await sql<{ action: string }>("select action from public.audit_logs where event_id = $1 and action = 'event.reset'", [event.id]);
    expect(actions).toHaveLength(1);
  });

  it("keeps imported voters (marked not voted) and removes used codes", async () => {
    const event = await createTestEvent({ codes: true, allowlist: true });
    const admin = await createAdmin();
    await importVoters(event, [{ identity: usn(1) }, { identity: usn(2) }]);
    const codes = await addCodes(event, 3);
    await transition(event, "OPEN");
    const r = await vote(event, { ...student(usn(1)), semester: 3, code: codes[0] });
    expect(r.body).toMatchObject({ ok: true });

    await admin.rpc.call("admin_reset_event", { p_event_id: event.id, p_confirm: "RESET" });
    const voters = await sql<{ identity_number: string; has_voted: boolean }>(
      "select identity_number, has_voted from public.voters where event_id = $1 order by identity_number",
      [event.id],
    );
    expect(voters).toEqual([
      { identity_number: usn(1), has_voted: false },
      { identity_number: usn(2), has_voted: false },
    ]);
    const codeRows = await sql<{ status: string }>("select status from public.voter_codes where event_id = $1", [event.id]);
    expect(codeRows.map((c) => c.status)).toEqual(["ACTIVE", "ACTIVE"]);

    await transition(event, "OPEN");
    expect((await vote(event, { ...student(usn(1)), semester: 3, code: codes[1] })).body).toMatchObject({ ok: true });
  });

  it("requires an administrator and the typed confirmation", async () => {
    const event = await createTestEvent({ codes: false, allowlist: false });
    const admin = await createAdmin();
    await expect(admin.rpc.call("admin_reset_event", { p_event_id: event.id, p_confirm: "reset" })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    const nonAdmin = pgRpc("authenticated", { sub: await createAuthUser(), role: "authenticated" });
    await expect(nonAdmin.call("admin_reset_event", { p_event_id: event.id, p_confirm: "RESET" })).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    for (const rpc of [anonRpc(), serviceRpc()]) {
      const error = await rpc.call("admin_reset_event", { p_event_id: event.id, p_confirm: "RESET" }).catch((e) => e);
      expect(error).toBeInstanceOf(RpcError);
      expect((error as RpcError).sqlState).toBe("42501");
    }
  });

  it("does not weaken the integrity rules outside a reset", async () => {
    const event = await createTestEvent({ codes: false, allowlist: false });
    await transition(event, "OPEN");
    await vote(event, student(usn(1)));
    await expect(sql("delete from public.votes where event_id = $1", [event.id])).rejects.toThrow(/BALLOT_IMMUTABLE/);
    await expect(sql("update public.events set status = 'DRAFT', opened_at = null where id = $1", [event.id])).rejects.toThrow(
      /INVALID_TRANSITION/,
    );
    // A reset flag for a different event grants nothing here.
    await expect(
      sql(
        "select set_config('app.resetting_event', gen_random_uuid()::text, false); delete from public.votes where event_id = '" +
          event.id +
          "'",
      ),
    ).rejects.toThrow(/BALLOT_IMMUTABLE/);
  });
});
