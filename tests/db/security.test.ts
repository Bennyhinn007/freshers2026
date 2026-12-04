import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { submitBallot, verifyVoter } from "@/lib/server/voting-service";
import { RpcError } from "@/lib/server/rpc";
import {
  addCodes,
  anonRpc,
  ballot,
  closePool,
  createAdmin,
  createAuthUser,
  createTestEvent,
  hasDb,
  importVoters,
  pgRpc,
  serviceRpc,
  sql,
  studentRequest,
  submission,
  transition,
  usn,
  votingConfig,
  withClient,
} from "./helpers";

async function expectRpcError(promise: Promise<unknown>, match: { code?: string; sqlState?: string }) {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(RpcError);
    if (match.code) expect((error as RpcError).code).toContain(match.code);
    if (match.sqlState) expect((error as RpcError).sqlState).toBe(match.sqlState);
    return error as RpcError;
  }
  throw new Error("expected the call to fail");
}

async function asRole<T>(role: string, query: string, params: unknown[] = [], claims?: object): Promise<T> {
  return withClient(async (client) => {
    await client.query("begin");
    try {
      await client.query(`set local role ${role}`);
      if (claims) await client.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
      const res = await client.query(query, params);
      return res.rows as T;
    } finally {
      await client.query("rollback");
    }
  });
}

describe.skipIf(!hasDb)("database access control", () => {
  afterAll(closePool);

  it("blocks anonymous and authenticated roles from every table", async () => {
    for (const role of ["anon", "authenticated"]) {
      for (const table of ["voters", "voter_codes", "ballots", "votes", "admin_users", "audit_logs", "events", "participants", "rate_limits"]) {
        await expect(asRole(role, `select * from public.${table} limit 1`)).rejects.toThrow(/permission denied/);
      }
      await expect(asRole(role, "truncate public.votes")).rejects.toThrow(/permission denied/);
      await expect(asRole(role, "insert into public.ballots (event_id) select id from public.events limit 1")).rejects.toThrow(
        /permission denied/,
      );
    }
  });

  it("does not let anon or authenticated users call the voting RPCs", async () => {
    for (const rpc of [anonRpc(), pgRpc("authenticated", { sub: randomUUID(), role: "authenticated" })]) {
      await expectRpcError(
        rpc.call("cast_ballot", {
          p_event_slug: "freshers-2026",
          p_voter_type: "STUDENT",
          p_full_name: "X",
          p_identity: "3GN23IC001",
          p_semester: 3,
          p_code_hash: "a".repeat(64),
          p_participant_ids: [],
          p_idempotency_key: randomUUID(),
        }),
        { sqlState: "42501" },
      );
      await expectRpcError(rpc.call("rate_limit_check", { p_checks: [] }), { sqlState: "42501" });
      await expectRpcError(rpc.call("service_create_test_event", { p_slug: "test-hack" }), { sqlState: "42501" });
    }
  });

  it("rejects admin functions for anonymous users and non-admin accounts", async () => {
    const event = await createTestEvent();
    const nonAdmin = pgRpc("authenticated", { sub: await createAuthUser(), role: "authenticated" });

    await expectRpcError(anonRpc().call("admin_get_dashboard", { p_event_slug: "freshers-2026" }), { sqlState: "42501" });
    for (const [fn, args] of [
      ["admin_get_dashboard", { p_event_slug: "freshers-2026" }],
      ["admin_get_results", { p_event_id: event.id }],
      ["admin_transition_event", { p_event_id: event.id, p_to_status: "OPEN" }],
      ["admin_list_voters", { p_event_id: event.id }],
      ["admin_export_codes", { p_event_id: event.id, p_code_ids: null, p_purpose: "export" }],
      ["admin_import_voters", { p_event_id: event.id, p_rows: [] }],
    ] as const) {
      await expectRpcError(nonAdmin.call(fn, args), { code: "NOT_AUTHORIZED", sqlState: "42501" });
    }
    expect(await nonAdmin.call("is_admin")).toBe(false);

    // A deactivated admin loses access immediately.
    const admin = await createAdmin();
    expect(await admin.rpc.call("is_admin")).toBe(true);
    await sql("update public.admin_users set is_active = false where user_id = $1", [admin.id]);
    await expectRpcError(admin.rpc.call("admin_get_results", { p_event_id: event.id }), { code: "NOT_AUTHORIZED" });
  });

  it("gives admins aggregates only: no function or table exposes individual ballots", async () => {
    const admin = await createAdmin();
    for (const table of ["ballots", "votes"]) {
      await expect(
        asRole("authenticated", `select * from public.${table}`, [], { sub: admin.id, role: "authenticated" }),
      ).rejects.toThrow(/permission denied/);
    }
    // Ballots carry no voter reference and no timestamp at all.
    const columns = await sql<{ table_name: string; column_name: string }>(
      `select table_name, column_name from information_schema.columns
       where table_schema = 'public' and table_name in ('ballots', 'votes') order by 1, 2`,
    );
    expect(columns.map((c) => `${c.table_name}.${c.column_name}`)).toEqual([
      "ballots.event_id",
      "ballots.id",
      "votes.ballot_id",
      "votes.category_id",
      "votes.event_id",
      "votes.id",
      "votes.participant_id",
    ]);
    const fks = await sql<{ conname: string }>(
      `select conname from pg_constraint
       where contype = 'f' and conrelid in ('public.ballots'::regclass, 'public.votes'::regclass)
         and confrelid in ('public.voters'::regclass, 'public.voter_codes'::regclass)`,
    );
    expect(fks).toEqual([]);
  });

  it("lets only the service role grant and revoke administrator access", async () => {
    const email = `new-admin-${randomUUID()}@example.test`;
    const userId = await createAuthUser(email);
    const user = pgRpc("authenticated", { sub: userId, role: "authenticated" });

    await expectRpcError(user.call("service_grant_admin", { p_email: email }), { sqlState: "42501" });
    expect(await user.call("is_admin")).toBe(false);

    await serviceRpc().call("service_grant_admin", { p_email: email.toUpperCase() });
    expect(await user.call("is_admin")).toBe(true);

    await serviceRpc().call("service_revoke_admin", { p_email: email });
    expect(await user.call("is_admin")).toBe(false);
    await expectRpcError(serviceRpc().call("service_grant_admin", { p_email: "nobody@example.test" }), { code: "USER_NOT_FOUND" });
  });

  it("refuses service-role test helpers on the live event", async () => {
    const [live] = await sql<{ id: string }>("select id from public.events where slug = 'freshers-2026'");
    await expectRpcError(serviceRpc().call("service_transition_test_event", { p_event_id: live!.id, p_to_status: "OPEN" }), {
      code: "NOT_A_TEST_EVENT",
    });
    await expectRpcError(serviceRpc().call("service_purge_test_event", { p_event_id: live!.id }), { code: "NOT_A_TEST_EVENT" });
    await expectRpcError(serviceRpc().call("service_create_test_event", { p_slug: "freshers-2027" }), { code: "INVALID_INPUT" });
  });
});

describe.skipIf(!hasDb)("result confidentiality", () => {
  afterAll(closePool);

  it("hides tallies until results are officially revealed", async () => {
    const event = await createTestEvent();
    await importVoters(event, [{ identity: usn(1) }]);
    const [code] = await addCodes(event, 1);

    const check = async () => anonRpc().call<Record<string, unknown>>("get_public_results", { p_event_slug: event.slug });
    expect(await check()).toEqual({ published: false, status: "DRAFT" });

    await transition(event, "OPEN");
    await submitBallot(serviceRpc(), votingConfig(), { ...studentRequest(event, usn(1), code!), ...submission(ballot(event)) }, {
      ip: "198.51.100.1",
    });
    expect(await check()).toEqual({ published: false, status: "OPEN" });

    await transition(event, "CLOSED");
    expect(await check()).toEqual({ published: false, status: "CLOSED" });

    await transition(event, "REVEALED");
    const revealed = (await check()) as {
      published: boolean;
      results: { ballots_cast: number; categories: { participants: { votes: number }[] }[] };
    };
    expect(revealed.published).toBe(true);
    expect(revealed.results.ballots_cast).toBe(1);
    for (const category of revealed.results.categories) {
      expect(category.participants.reduce((sum, p) => sum + p.votes, 0)).toBe(1);
    }
  });

  it("never includes voter data or tallies in the public event payload", async () => {
    const event = await createTestEvent();
    await importVoters(event, [{ identity: usn(5), name: "Secret Person" }]);
    const payload = JSON.stringify(await anonRpc().call("get_public_event", { p_event_slug: event.slug }));
    expect(payload).not.toContain("Secret Person");
    expect(payload).not.toContain(usn(5));
    expect(payload).not.toMatch(/"votes"/);
  });
});

describe.skipIf(!hasDb)("integrity guarantees", () => {
  afterAll(closePool);

  it("makes ballots and votes immutable, even for the table owner", async () => {
    const event = await createTestEvent();
    await importVoters(event, [{ identity: usn(1) }]);
    const [code] = await addCodes(event, 1);
    await transition(event, "OPEN");
    await submitBallot(serviceRpc(), votingConfig(), { ...studentRequest(event, usn(1), code!), ...submission(ballot(event)) }, {
      ip: "198.51.100.2",
    });

    await expect(sql("update public.votes set participant_id = participant_id where event_id = $1", [event.id])).rejects.toThrow(
      /BALLOT_IMMUTABLE/,
    );
    await expect(sql("delete from public.votes where event_id = $1", [event.id])).rejects.toThrow(/BALLOT_IMMUTABLE/);
    await expect(sql("delete from public.ballots where event_id = $1", [event.id])).rejects.toThrow(/BALLOT_IMMUTABLE/);
    await expect(sql("update public.voters set has_voted = false where event_id = $1", [event.id])).rejects.toThrow(/VOTER_LOCKED/);
    await expect(sql("update public.voter_codes set status = 'ACTIVE' where event_id = $1", [event.id])).rejects.toThrow(
      /CODE_FINALISED|violates check/,
    );
  });

  it("rejects partial ballots at commit time (deferred completeness check)", async () => {
    const event = await createTestEvent();
    await addCodes(event, 1);
    await importVoters(event, [{ identity: usn(1) }]);
    await transition(event, "OPEN");

    await withClient(async (client) => {
      await client.query("begin");
      const [{ id }] = (await client.query("insert into public.ballots (event_id) values ($1) returning id", [event.id])).rows;
      const picks = ballot(event).slice(0, 3);
      await client.query(
        `insert into public.votes (ballot_id, event_id, category_id, participant_id)
         select $1, $2, p.category_id, p.id from public.participants p where p.id = any($3::uuid[])`,
        [id, event.id, picks],
      );
      await expect(client.query("commit")).rejects.toThrow(/BALLOT_INCOMPLETE/);
    });
    const [{ count }] = await sql<{ count: string }>("select count(*) from public.ballots where event_id = $1", [event.id]);
    expect(Number(count)).toBe(0);
  });

  it("rejects direct ballot inserts when the event is not OPEN", async () => {
    const event = await createTestEvent();
    await expect(sql("insert into public.ballots (event_id) values ($1)", [event.id])).rejects.toThrow(/EVENT_NOT_OPEN/);
  });

  it("enforces DRAFT -> OPEN -> CLOSED -> REVEALED only", async () => {
    const event = await createTestEvent();
    await importVoters(event, [{ identity: usn(1) }]);
    await addCodes(event, 1);
    await expectRpcError(serviceRpc().call("service_transition_test_event", { p_event_id: event.id, p_to_status: "CLOSED" }), {
      code: "INVALID_TRANSITION",
    });
    await transition(event, "OPEN");
    await expectRpcError(serviceRpc().call("service_transition_test_event", { p_event_id: event.id, p_to_status: "DRAFT" }), {
      code: "INVALID_TRANSITION",
    });
    await expectRpcError(serviceRpc().call("service_transition_test_event", { p_event_id: event.id, p_to_status: "REVEALED" }), {
      code: "INVALID_TRANSITION",
    });
    await transition(event, "CLOSED");
    await transition(event, "REVEALED");
    await expect(sql("update public.events set status = 'OPEN' where id = $1", [event.id])).rejects.toThrow(/INVALID_TRANSITION/);
  });

  it("locks participant identities once voting opens", async () => {
    const event = await createTestEvent();
    const admin = await createAdmin();
    const participantId = event.participants["5M"]![0]!;
    await admin.rpc.call("admin_update_participant", {
      p_participant_id: participantId,
      p_display_name: "Rahul S",
      p_photo_path: null,
      p_set_photo: false,
    });
    await importVoters(event, [{ identity: usn(1) }]);
    await addCodes(event, 1);
    await transition(event, "OPEN");

    await expectRpcError(
      admin.rpc.call("admin_update_participant", {
        p_participant_id: participantId,
        p_display_name: "Someone Else",
        p_photo_path: null,
        p_set_photo: false,
      }),
      { code: "CANDIDATES_LOCKED" },
    );
    await expect(sql("update public.participants set display_name = 'X' where id = $1", [participantId])).rejects.toThrow(
      /CANDIDATES_LOCKED/,
    );
    await expect(sql("delete from public.participants where id = $1", [participantId])).rejects.toThrow(/CANDIDATES_LOCKED/);
    const [p] = await sql<{ display_name: string }>("select display_name from public.participants where id = $1", [participantId]);
    expect(p!.display_name).toBe("Rahul S");
  });

  it("keeps the audit log append-only", async () => {
    await createTestEvent();
    await expect(sql("update public.audit_logs set action = 'x.y'")).rejects.toThrow(/AUDIT_LOG_APPEND_ONLY/);
    await expect(sql("delete from public.audit_logs")).rejects.toThrow(/AUDIT_LOG_APPEND_ONLY/);
  });
});

describe.skipIf(!hasDb)("rate limiting", () => {
  afterAll(closePool);

  it("limits repeated failed attempts per identity without blocking other voters on the same Wi-Fi", async () => {
    const event = await createTestEvent();
    await importVoters(event, [{ identity: usn(1) }, { identity: usn(2) }]);
    const codes = await addCodes(event, 2);
    await transition(event, "OPEN");

    const config = votingConfig({
      rateLimits: {
        ipRequests: 1000,
        ipWindowSeconds: 600,
        identityRequests: 1000,
        identityWindowSeconds: 900,
        ipFailures: 1000,
        identityFailures: 3,
        failureWindowSeconds: 900,
      },
    });
    const sharedWifi = { ip: `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };

    const errors: string[] = [];
    for (let i = 0; i < 5; i++) {
      const r = await verifyVoter(serviceRpc(), config, studentRequest(event, usn(1), "ABCD-EFGH-JKLM"), sharedWifi);
      errors.push((r.body as { error: string }).error);
    }
    expect(errors).toEqual(["INVALID_CODE", "INVALID_CODE", "INVALID_CODE", "RATE_LIMITED", "RATE_LIMITED"]);

    // Even the correct code is refused while the identity is locked out...
    const locked = await submitBallot(serviceRpc(), config, { ...studentRequest(event, usn(1), codes[0]!), ...submission(ballot(event)) }, sharedWifi);
    expect(locked.httpStatus).toBe(429);
    expect(locked.headers?.["Retry-After"]).toBeDefined();

    // ...but a different student behind the same IP can still vote.
    const other = await submitBallot(serviceRpc(), config, { ...studentRequest(event, usn(2), codes[1]!), ...submission(ballot(event)) }, sharedWifi);
    expect(other.body).toMatchObject({ ok: true });
  });

  it("caps total requests per IP", async () => {
    const event = await createTestEvent();
    const config = votingConfig({
      rateLimits: {
        ipRequests: 5,
        ipWindowSeconds: 600,
        identityRequests: 1000,
        identityWindowSeconds: 900,
        ipFailures: 1000,
        identityFailures: 1000,
        failureWindowSeconds: 900,
      },
    });
    const ip = { ip: `192.0.2.${Math.floor(Math.random() * 250)}` };
    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await verifyVoter(serviceRpc(), config, studentRequest(event, usn(100 + i), "ABCD-EFGH-JKLM"), ip);
      statuses.push(r.httpStatus);
    }
    expect(statuses.slice(0, 5).every((s) => s !== 429)).toBe(true);
    expect(statuses.slice(5)).toEqual([429, 429]);
    // Rate-limit rows store only HMACs.
    const rows = await sql<{ key_hash: string }>("select key_hash from public.rate_limits");
    expect(rows.every((r) => /^[0-9a-f]{64}$/.test(r.key_hash))).toBe(true);
  });
});
