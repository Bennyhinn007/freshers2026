import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { submitBallot, verifyVoter } from "@/lib/server/voting-service";
import {
  anonRpc,
  ballot,
  closePool,
  createAdmin,
  createTestEvent,
  ctx,
  hasDb,
  importVoters,
  integrity,
  serviceRpc,
  sql,
  submission,
  transition,
  usn,
  votingConfig,
} from "./helpers";

const config = votingConfig();
type Ev = Awaited<ReturnType<typeof createTestEvent>>;

const student = (event: Ev, identity: string, extra: Record<string, unknown> = {}) => ({
  voterType: "STUDENT",
  fullName: `Student ${identity}`,
  usn: identity,
  eventSlug: event.slug,
  ...extra,
});
const faculty = (event: Ev, name: string, extra: Record<string, unknown> = {}) => ({
  voterType: "FACULTY",
  fullName: name,
  usn: ".",
  eventSlug: event.slug,
  ...extra,
});
const submit = (input: Record<string, unknown>, event: Ev, pick = {}) =>
  submitBallot(serviceRpc(), config, { ...input, ...submission(ballot(event, pick)) }, ctx);

async function openCodeless(opts: { allowlist?: boolean; students?: number; faculty?: string[]; maxBallots?: number } = {}) {
  const event = await createTestEvent({ codes: false, allowlist: opts.allowlist ?? true, maxBallots: opts.maxBallots });
  if (opts.allowlist ?? true) {
    await importVoters(event, [
      ...Array.from({ length: opts.students ?? 3 }, (_, i) => ({ identity: usn(i + 1), semester: null })),
      ...(opts.faculty ?? []).map((name) => ({ type: "FACULTY" as const, name, identity: name.replace(/[^A-Za-z0-9]/g, "").toUpperCase() })),
    ]);
  }
  await transition(event, "OPEN");
  return event;
}

describe.skipIf(!hasDb)("code-less voting", () => {
  afterAll(closePool);

  it("lets a student vote with only name and USN, no code and no semester", async () => {
    const event = await openCodeless();
    const result = await submit(student(event, "3gn-23-ic-001"), event);
    expect(result.body).toMatchObject({ ok: true, status: "RECORDED" });
    expect(await integrity(event)).toMatchObject({ ballots: 1, votes: 4, voters_voted: 1, codes_used: 0, consistent: true });
  });

  it("opens an event without any voting codes", async () => {
    const event = await createTestEvent({ codes: false });
    await importVoters(event, [{ identity: usn(1) }]);
    await expect(transition(event, "OPEN")).resolves.toBeUndefined();
  });

  it("identifies faculty by name when the USN is a dot, ignoring case, spacing and punctuation", async () => {
    const event = await openCodeless({ faculty: ["Dr. Meera Rao"] });
    const ok = await submit(faculty(event, "  dr  MEERA rao "), event);
    expect(ok.body).toMatchObject({ ok: true, status: "RECORDED" });
    const [voter] = await sql<{ identity_number: string; voter_type: string }>(
      "select identity_number, voter_type from public.voters where event_id = $1 and has_voted",
      [event.id],
    );
    expect(voter).toEqual({ identity_number: "DRMEERARAO", voter_type: "FACULTY" });
  });

  it("refuses a second ballot from the same student or the same faculty name", async () => {
    const event = await openCodeless({ faculty: ["Prof Anil Kumar"] });
    expect((await submit(student(event, usn(1)), event)).body).toMatchObject({ ok: true });
    const again = await submit(student(event, usn(1).toLowerCase(), { fullName: "Someone Else" }), event, { "5M": 2 });
    expect(again).toMatchObject({ httpStatus: 409, body: { ok: false, error: "ALREADY_VOTED" } });

    expect((await submit(faculty(event, "Prof Anil Kumar"), event)).body).toMatchObject({ ok: true });
    const dup = await submit(faculty(event, "prof. anil kumar"), event);
    expect(dup.body).toMatchObject({ ok: false, error: "ALREADY_VOTED" });
    expect(await integrity(event)).toMatchObject({ ballots: 2, votes: 8, consistent: true });
  });

  it("enforces the allowlist for students and faculty when enabled", async () => {
    const event = await openCodeless({ faculty: ["Dr Listed"] });
    expect((await submit(student(event, usn(99)), event)).body).toMatchObject({ error: "NOT_ELIGIBLE" });
    expect((await submit(faculty(event, "Dr Unlisted"), event)).body).toMatchObject({ error: "NOT_ELIGIBLE" });
    expect((await submit(faculty(event, "Dr Listed"), event)).body).toMatchObject({ ok: true });
  });

  it("self-registers voters when the allowlist is off, still one ballot per identity", async () => {
    const event = await openCodeless({ allowlist: false });
    expect((await submit(student(event, usn(7)), event)).body).toMatchObject({ ok: true });
    expect((await submit(student(event, usn(7)), event)).body).toMatchObject({ error: "ALREADY_VOTED" });
    expect((await submit(faculty(event, "New Faculty"), event)).body).toMatchObject({ ok: true });
  });

  it("validates input: bad USN, short names, faculty-only fields and extras", async () => {
    const event = await openCodeless({ allowlist: false });
    expect((await submit(student(event, "12345"), event)).body).toMatchObject({ error: expect.stringMatching(/INVALID_USN|INVALID_REQUEST/) });
    expect((await submit(student(event, usn(1), { fullName: "A" }), event)).body).toMatchObject({ error: "INVALID_REQUEST" });
    expect((await submit(faculty(event, "Dr X", { weight: 3 }), event)).body).toMatchObject({ error: "INVALID_REQUEST" });
    expect((await submit(faculty(event, "!!"), event)).body).toMatchObject({ ok: false });
    const incomplete = await submitBallot(serviceRpc(), config, { ...student(event, usn(2)), ...submission(ballot(event).slice(0, 3)) }, ctx);
    expect(incomplete.body).toMatchObject({ ok: false });
    expect((await integrity(event)).ballots).toBe(0);
  });

  it("verifies identities read-only and replays safely", async () => {
    const event = await openCodeless();
    const verified = await verifyVoter(serviceRpc(), config, student(event, usn(1)), ctx);
    expect(verified.body).toMatchObject({ ok: true, status: "VERIFIED" });
    const key = randomUUID();
    const request = { ...student(event, usn(1)), ...submission(ballot(event), key) };
    const first = await submitBallot(serviceRpc(), config, request, ctx);
    const retry = await submitBallot(serviceRpc(), config, request, ctx);
    expect(retry.body).toMatchObject({ ok: true, status: "ALREADY_RECORDED" });
    expect((retry.body as { confirmation: string }).confirmation).toBe((first.body as { confirmation: string }).confirmation);
    await transition(event, "CLOSED");
    expect((await submitBallot(serviceRpc(), config, request, ctx)).body).toMatchObject({ ok: true, status: "ALREADY_RECORDED" });
    expect((await verifyVoter(serviceRpc(), config, student(event, usn(2)), ctx)).body).toMatchObject({ error: "EVENT_NOT_OPEN" });
  });

  it("rejects voting when closed", async () => {
    const event = await openCodeless();
    await transition(event, "CLOSED");
    expect((await submit(student(event, usn(1)), event)).body).toMatchObject({ error: "EVENT_NOT_OPEN" });
  });

  it("accepts exactly one of many concurrent submissions for the same student and the same faculty name", async () => {
    const event = await openCodeless({ faculty: ["Dr Racer"] });
    const students = await Promise.all(Array.from({ length: 20 }, () => submit(student(event, usn(1)), event)));
    const faculties = await Promise.all(Array.from({ length: 20 }, () => submit(faculty(event, "Dr Racer"), event)));
    expect(students.filter((r) => r.body.ok)).toHaveLength(1);
    expect(faculties.filter((r) => r.body.ok)).toHaveLength(1);
    expect(await integrity(event)).toMatchObject({ ballots: 2, votes: 8, consistent: true });
  });

  it("records 180 simultaneous code-less voters as 180 ballots and 720 votes", async () => {
    const event = await openCodeless({ students: 162, faculty: Array.from({ length: 18 }, (_, i) => `Faculty Member ${i + 1}`) });
    const results = await Promise.all([
      ...Array.from({ length: 162 }, (_, i) => submit(student(event, usn(i + 1)), event, { "5M": i % 3, "3F": (i + 1) % 3 })),
      ...Array.from({ length: 18 }, (_, i) => submit(faculty(event, `Faculty Member ${i + 1}`), event, { "5F": i % 3 })),
    ]);
    expect(results.filter((r) => !r.body.ok).map((r) => r.body)).toEqual([]);
    expect(await integrity(event)).toMatchObject({ ballots: 180, votes: 720, counter: 180, voters_voted: 180, consistent: true });
    const extra = await submit(student(event, usn(500)), event);
    expect(extra.body).toMatchObject({ ok: false });
  }, 180_000);

  it("exposes codes_required publicly and lets admins change it only in DRAFT", async () => {
    const event = await createTestEvent({ codes: false });
    const pub = await anonRpc().call<{ event: { codes_required: boolean } }>("get_public_event", { p_event_slug: event.slug });
    expect(pub.event.codes_required).toBe(false);
    const admin = await createAdmin();
    await admin.rpc.call("admin_update_event_settings", { p_event_id: event.id, p_allowlist_required: false, p_max_ballots: 180, p_codes_required: true });
    const dash = await admin.rpc.call<{ event: { codes_required: boolean } }>("admin_get_dashboard", { p_event_slug: event.slug });
    expect(dash.event.codes_required).toBe(true);
    await admin.rpc.call("admin_update_event_settings", { p_event_id: event.id, p_allowlist_required: false, p_max_ballots: 180, p_codes_required: false });
    await transition(event, "OPEN");
    await expect(
      admin.rpc.call("admin_update_event_settings", { p_event_id: event.id, p_allowlist_required: false, p_max_ballots: 180, p_codes_required: true }),
    ).rejects.toMatchObject({ code: "EVENT_SETTINGS_LOCKED" });
  });
});
