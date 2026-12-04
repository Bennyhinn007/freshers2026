import { randomBytes, randomUUID } from "node:crypto";
import { Pool, type PoolClient } from "pg";
import { inject } from "vitest";
import { RpcError, type RpcClient } from "@/lib/server/rpc";
import { encryptVotingCode, generateVotingCode, hashVotingCode } from "@/lib/server/crypto";
import type { CodeSecrets, RateLimitSettings } from "@/lib/server/env";
import type { VotingConfig } from "@/lib/server/voting-service";

export const dbUrl = inject("dbUrl");
export const hasDb = Boolean(dbUrl);

export const TEST_SECRETS: CodeSecrets = {
  hmacSecret: "test-hmac-secret-0123456789abcdef0123456789abcdef",
  encryptionKey: Buffer.alloc(32, 7).toString("base64"),
};

export const GENEROUS_LIMITS: RateLimitSettings = {
  ipRequests: 1_000_000,
  ipWindowSeconds: 600,
  identityRequests: 10_000,
  identityWindowSeconds: 900,
  ipFailures: 1_000_000,
  identityFailures: 10_000,
  failureWindowSeconds: 900,
};

export function votingConfig(overrides: Partial<VotingConfig> = {}): VotingConfig {
  return {
    primaryEventSlug: "freshers-2026",
    allowTestEvents: true,
    hmacSecret: TEST_SECRETS.hmacSecret,
    rateLimits: GENEROUS_LIMITS,
    ...overrides,
  };
}

let sharedPool: Pool | null = null;

export function pool(): Pool {
  if (!dbUrl) throw new Error("No test database");
  sharedPool ??= new Pool({ connectionString: dbUrl, max: 220 });
  return sharedPool;
}

export async function closePool(): Promise<void> {
  if (sharedPool) {
    await sharedPool.end();
    sharedPool = null;
  }
}

/** Parameters passed as JSON (jsonb) rather than as PostgreSQL arrays. */
const JSONB_PARAMS = new Set(["p_rows", "p_codes", "p_checks", "p_details"]);

type Role = "service_role" | "authenticated" | "anon";

/**
 * RpcClient backed by a direct PostgreSQL connection, emulating PostgREST:
 * each call runs in its own transaction as the given API role with the given
 * JWT claims, and errors surface as RpcError with the SQLSTATE.
 */
export function pgRpc(role: Role, claims?: Record<string, unknown>): RpcClient {
  return {
    async call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
      if (!/^[a-z_][a-z0-9_]*$/.test(fn)) throw new Error("bad function name");
      const keys = Object.keys(args);
      for (const k of keys) if (!/^p_[a-z0-9_]+$/.test(k)) throw new Error("bad arg name");
      const values = keys.map((k) => {
        const v = args[k];
        if (v === undefined) return null;
        if (JSONB_PARAMS.has(k)) return JSON.stringify(v);
        return v;
      });
      const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(", ")}) as result`;
      const client = await pool().connect();
      try {
        await client.query("begin");
        await client.query(`set local role ${role}`);
        await client.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify(claims ?? { role }),
        ]);
        const res = await client.query(sql, values);
        await client.query("commit");
        return res.rows[0]?.result as T;
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        const e = error as { message?: string; code?: string; detail?: string };
        throw new RpcError(e.message ?? "RPC_ERROR", e.code, e.detail);
      } finally {
        client.release();
      }
    },
  };
}

export const serviceRpc = () => pgRpc("service_role");
export const anonRpc = () => pgRpc("anon");

/** Runs SQL as the database owner (bypasses grants; triggers still apply). */
export async function sql<T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> {
  const res = await pool().query(text, params);
  return res.rows as T[];
}

export async function withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

export async function createAuthUser(email = `user-${randomUUID()}@example.test`): Promise<string> {
  const id = randomUUID();
  await sql("insert into auth.users (id, email) values ($1, $2)", [id, email]);
  return id;
}

export async function createAdmin(email = `admin-${randomUUID()}@example.test`): Promise<{ id: string; email: string; rpc: RpcClient }> {
  const id = await createAuthUser(email);
  await sql("insert into public.admin_users (user_id, email) values ($1, $2)", [id, email]);
  return { id, email, rpc: pgRpc("authenticated", { sub: id, role: "authenticated", email }) };
}

export function uniqueSlug(prefix = "t"): string {
  return `test-${prefix}-${randomBytes(4).toString("hex")}`;
}

export interface TestEvent {
  id: string;
  slug: string;
  /** participant ids per category code, in display order: { "5M": [id1, id2, id3], ... } */
  participants: Record<string, string[]>;
}

export async function createTestEvent(
  opts: { allowlist?: boolean; maxBallots?: number; prefix?: string; codes?: boolean } = {},
): Promise<TestEvent> {
  const slug = uniqueSlug(opts.prefix);
  const id = await serviceRpc().call<string>("service_create_test_event", {
    p_slug: slug,
    p_allowlist_required: opts.allowlist ?? true,
    p_max_ballots: opts.maxBallots ?? 180,
    p_codes_required: opts.codes ?? true,
  });
  const rows = await sql<{ category: string; id: string }>(
    `select c.code as category, p.id from public.participants p
     join public.categories c on c.id = p.category_id
     where p.event_id = $1 order by c.display_order, p.display_order`,
    [id],
  );
  const participants: Record<string, string[]> = {};
  for (const r of rows) (participants[r.category] ??= []).push(r.id);
  return { id, slug, participants };
}

/** One selection per category; `pick` chooses the participant index (0-2) per category. */
export function ballot(event: TestEvent, pick: Partial<Record<string, number>> = {}): string[] {
  return ["5M", "5F", "3M", "3F"].map((code) => event.participants[code]![pick[code] ?? 0]!);
}

export function usn(n: number, semester = 3): string {
  const year = semester >= 5 ? "22" : "23";
  return `3GN${year}IC${String(n).padStart(3, "0")}`;
}

export interface VoterSpec {
  type?: "STUDENT" | "FACULTY";
  name?: string;
  identity: string;
  semester?: number | null;
}

export async function importVoters(event: TestEvent, voters: VoterSpec[]): Promise<void> {
  const result = await serviceRpc().call<{ error_count: number; errors: unknown[] }>("service_import_test_voters", {
    p_event_id: event.id,
    p_rows: voters.map((v, i) => ({
      row: i + 2,
      voter_type: v.type ?? "STUDENT",
      full_name: v.name ?? `Voter ${v.identity}`,
      identity_number: v.identity,
      semester: (v.type ?? "STUDENT") === "STUDENT" ? (v.semester ?? 3) : null,
    })),
  });
  if (result.error_count > 0) throw new Error(`import errors: ${JSON.stringify(result.errors)}`);
}

/** Creates codes (optionally assigned to voters) and returns the plaintext codes. */
export async function addCodes(event: TestEvent, count: number, assignTo: (string | null)[] = []): Promise<string[]> {
  const codes = Array.from({ length: count }, () => generateVotingCode());
  await serviceRpc().call("service_add_test_codes", {
    p_event_id: event.id,
    p_codes: codes.map((code, i) => ({
      hash: hashVotingCode(code, TEST_SECRETS.hmacSecret),
      ciphertext: encryptVotingCode(code, TEST_SECRETS.encryptionKey),
      voter_id: assignTo[i] ?? null,
    })),
  });
  return codes;
}

export async function voterId(event: TestEvent, identity: string): Promise<string> {
  const rows = await sql<{ id: string }>(
    "select id from public.voters where event_id = $1 and identity_number = $2",
    [event.id, identity],
  );
  if (!rows[0]) throw new Error(`voter ${identity} not found`);
  return rows[0].id;
}

export async function transition(event: TestEvent, to: "OPEN" | "CLOSED" | "REVEALED"): Promise<void> {
  await serviceRpc().call("service_transition_test_event", { p_event_id: event.id, p_to_status: to });
}

export interface Integrity {
  ballots: number;
  votes: number;
  counter: number;
  voters_voted: number;
  codes_used: number;
  incomplete_ballots: number;
  consistent: boolean;
}

export async function integrity(event: TestEvent): Promise<Integrity> {
  const r = await serviceRpc().call<{ integrity: Integrity }>("service_test_results", { p_event_id: event.id });
  return r.integrity;
}

export function studentRequest(
  event: TestEvent,
  identity: string,
  code: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    voterType: "STUDENT",
    fullName: `Voter ${identity}`,
    usn: identity,
    semester: 3,
    code,
    eventSlug: event.slug,
    ...extra,
  };
}

export function facultyRequest(
  event: TestEvent,
  facultyId: string,
  code: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    voterType: "FACULTY",
    fullName: `Faculty ${facultyId}`,
    facultyId,
    code,
    eventSlug: event.slug,
    ...extra,
  };
}

export function submission(selections: string[], idempotencyKey: string = randomUUID()) {
  return { selections, idempotencyKey };
}

export const ctx = { ip: "203.0.113.10" };
