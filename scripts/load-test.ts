/**
 * HTTP load test for the voting API, run against a SEPARATE TEST EVENT.
 *
 *   npm run load-test -- --base-url https://your-app.vercel.app --voters 180
 *
 * What it does
 *   1. Creates a test event (slug "test-load-...") with the service_role key.
 *   2. Imports N eligible voters and N single-use codes (+ a few extra for attacks).
 *   3. Opens the event and fires N voters at the API simultaneously, each doing
 *      POST /api/vote/verify then POST /api/vote/submit (all from one IP, like
 *      a shared college Wi-Fi).
 *   4. Replays duplicate attacks (same USN with a new code, used code with a new USN).
 *   5. Closes the event and checks: ballots == N, votes == 4N, every ballot
 *      complete, per-candidate tallies equal what the clients submitted.
 *   6. Purges the test event (use --keep to keep it).
 *
 * Requirements
 *   - The app at --base-url must run with ALLOW_TEST_EVENT_VOTING=true.
 *   - Env (or .env.local): NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY (sb_secret_...),
 *     VOTER_CODE_HMAC_SECRET and VOTER_CODE_ENCRYPTION_KEY, identical to the app's.
 *   - Rate limits: N voters make ~2N requests from one IP; keep
 *     RATE_LIMIT_IP_REQUESTS above that (default 2000 per 10 minutes).
 */
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { formatVotingCode } from "../src/lib/domain/voting-code";
import { encryptVotingCode, generateVotingCode, hashVotingCode } from "../src/lib/server/crypto-core";

if (existsSync(".env.local") && typeof process.loadEnvFile === "function") process.loadEnvFile(".env.local");

function arg(name: string, fallback?: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  if (index >= 0 && process.argv[index + 1] && !process.argv[index + 1]!.startsWith("--")) return process.argv[index + 1];
  return process.argv.includes(`--${name}`) ? "true" : fallback;
}

function env(...names: string[]): string {
  for (const n of names) if (process.env[n]) return process.env[n]!;
  throw new Error(`Missing environment variable: ${names[0]}`);
}

const baseUrl = (arg("base-url", process.env.LOAD_TEST_BASE_URL ?? "http://localhost:3000") as string).replace(/\/+$/, "");
const voterCount = Number(arg("voters", "180"));
const keep = arg("keep") === "true";
const attackCount = 10;

const supabase = createClient(env("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"), env("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const hmacSecret = env("VOTER_CODE_HMAC_SECRET");
const encryptionKey = env("VOTER_CODE_ENCRYPTION_KEY");

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw new Error(`${fn}: ${error.message} ${error.details ?? ""}`);
  return data as T;
}

interface Voter {
  type: "STUDENT" | "FACULTY";
  name: string;
  identity: string;
  semester: number | null;
}

function makeVoters(count: number, offset = 0): Voter[] {
  return Array.from({ length: count }, (_, k) => {
    const i = k + offset + 1;
    if (i % 10 === 0) return { type: "FACULTY", name: `Load Faculty ${i}`, identity: `LTFAC${String(i).padStart(4, "0")}`, semester: null };
    const semester = i % 2 === 0 ? 5 : 3;
    return { type: "STUDENT", name: `Load Student ${i}`, identity: `3GN2${semester === 5 ? 3 : 4}LT${String(i).padStart(3, "0")}`, semester };
  });
}

function voterBody(v: Voter, code: string, slug: string): Record<string, unknown> {
  const base = { voterType: v.type, fullName: v.name, code: formatVotingCode(code), eventSlug: slug };
  return v.type === "STUDENT" ? { ...base, usn: v.identity, semester: v.semester } : { ...base, facultyId: v.identity };
}

async function post(path: string, body: unknown): Promise<{ status: number; body: Record<string, unknown>; ms: number }> {
  const started = performance.now();
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: response.status, body: json, ms: performance.now() - started };
}

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0;
}

async function main() {
  if (voterCount > 999) throw new Error("--voters must be <= 999");
  const slug = `test-load-${Date.now().toString(36)}`;
  console.log(`Target ${baseUrl}, test event ${slug}, ${voterCount} voters`);

  const eventId = await rpc<string>("service_create_test_event", {
    p_slug: slug,
    p_allowlist_required: true,
    p_max_ballots: voterCount,
  });

  try {
    const voters = makeVoters(voterCount);
    const extraVoters = makeVoters(attackCount, voterCount);
    await rpc("service_import_test_voters", {
      p_event_id: eventId,
      p_rows: [...voters, ...extraVoters].map((v, i) => ({
        row: i + 2,
        voter_type: v.type,
        full_name: v.name,
        identity_number: v.identity,
        semester: v.semester,
      })),
    });

    const codes = Array.from({ length: voterCount + attackCount }, () => generateVotingCode());
    for (let i = 0; i < codes.length; i += 500) {
      await rpc("service_add_test_codes", {
        p_event_id: eventId,
        p_codes: codes.slice(i, i + 500).map((c) => ({
          hash: hashVotingCode(c, hmacSecret),
          ciphertext: encryptVotingCode(c, encryptionKey),
        })),
      });
    }

    const event = await rpc<{ categories: { id: string; code: string; participants: { id: string }[] }[] }>("get_public_event", {
      p_event_slug: slug,
    });
    await rpc("service_transition_test_event", { p_event_id: eventId, p_to_status: "OPEN" });

    // Every voter picks one participant per category; remember the expected tallies.
    const expected = new Map<string, number>();
    const ballots = voters.map(() =>
      event.categories.map((c) => {
        const pick = c.participants[Math.floor(Math.random() * c.participants.length)]!.id;
        expected.set(pick, (expected.get(pick) ?? 0) + 1);
        return pick;
      }),
    );

    console.log(`Firing ${voterCount} simultaneous voters...`);
    const started = performance.now();
    const outcomes = await Promise.all(
      voters.map(async (v, i) => {
        const verify = await post("/api/vote/verify", voterBody(v, codes[i]!, slug));
        if (!verify.body.ok) return { ok: false, error: `verify:${String(verify.body.error ?? verify.status)}`, ms: verify.ms };
        const submit = await post("/api/vote/submit", {
          ...voterBody(v, codes[i]!, slug),
          selections: ballots[i],
          idempotencyKey: randomUUID(),
        });
        return {
          ok: submit.body.ok === true && submit.body.status === "RECORDED",
          error: submit.body.ok ? undefined : `submit:${String(submit.body.error ?? submit.status)}`,
          ms: verify.ms + submit.ms,
        };
      }),
    );
    const elapsed = performance.now() - started;

    const successes = outcomes.filter((o) => o.ok).length;
    const errors = new Map<string, number>();
    for (const o of outcomes) if (!o.ok) errors.set(o.error ?? "unknown", (errors.get(o.error ?? "unknown") ?? 0) + 1);
    const latencies = outcomes.map((o) => o.ms);

    console.log(`Voters done in ${(elapsed / 1000).toFixed(2)} s: ${successes}/${voterCount} recorded`);
    console.log(
      `Latency (verify+submit) p50 ${percentile(latencies, 50).toFixed(0)} ms, p95 ${percentile(latencies, 95).toFixed(0)} ms, max ${Math.max(...latencies).toFixed(0)} ms`,
    );
    if (errors.size) console.log("Errors:", Object.fromEntries(errors));

    // Duplicate attacks: all must be refused.
    const attacks = await Promise.all([
      ...extraVoters.map((_, k) =>
        // A voter who already voted tries again with a fresh, valid code.
        post("/api/vote/submit", {
          ...voterBody(voters[k]!, codes[voterCount + k]!, slug),
          selections: ballots[k],
          idempotencyKey: randomUUID(),
        }),
      ),
      ...extraVoters.map((v, k) =>
        // An eligible voter who has not voted tries a code that was already used.
        post("/api/vote/submit", { ...voterBody(v, codes[k]!, slug), selections: ballots[k], idempotencyKey: randomUUID() }),
      ),
    ]);
    const attackOutcomes = attacks.map((a) => String(a.body.error ?? (a.body.ok ? "ACCEPTED" : a.status)));
    const breached = attackOutcomes.filter((o) => o === "ACCEPTED").length;
    console.log("Duplicate-attack outcomes:", Object.fromEntries(attackOutcomes.reduce((m, o) => m.set(o, (m.get(o) ?? 0) + 1), new Map())));

    await rpc("service_transition_test_event", { p_event_id: eventId, p_to_status: "CLOSED" });
    const report = await rpc<{
      integrity: { ballots: number; votes: number; consistent: boolean; incomplete_ballots: number };
      results: { categories: { participants: { id: string; votes: number }[] }[] };
    }>("service_test_results", { p_event_id: eventId });

    const tallyMismatches: string[] = [];
    for (const category of report.results.categories) {
      for (const p of category.participants) {
        if ((expected.get(p.id) ?? 0) !== p.votes) tallyMismatches.push(`${p.id}: expected ${expected.get(p.id) ?? 0}, got ${p.votes}`);
      }
    }

    console.log("Integrity:", report.integrity);
    const checks = [
      [`all ${voterCount} ballots recorded`, successes === voterCount && report.integrity.ballots === voterCount],
      [`exactly ${voterCount * 4} individual votes`, report.integrity.votes === voterCount * 4],
      ["no incomplete ballots, counters consistent", report.integrity.consistent && report.integrity.incomplete_ballots === 0],
      ["every duplicate attempt refused", breached === 0],
      ["tallies match submitted ballots", tallyMismatches.length === 0],
    ] as const;
    for (const [label, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
    if (tallyMismatches.length) console.log(tallyMismatches.slice(0, 10));
    if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
  } finally {
    if (keep) {
      console.log(`Kept test event ${slug} (${eventId}).`);
    } else {
      await rpc("service_purge_test_event", { p_event_id: eventId });
      console.log("Test event purged.");
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
