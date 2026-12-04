import type { z } from "zod";
import { normalizeIdentity } from "@/lib/domain/identity";
import { normalizeVotingCode } from "@/lib/domain/voting-code";
import {
  FAILURE_COUNTED_ERRORS,
  VOTE_ERROR_HTTP_STATUS,
  VOTE_ERROR_MESSAGES,
  isVoteErrorCode,
  type VoteErrorCode,
} from "@/lib/domain/vote-errors";
import {
  fieldErrors,
  submitRequestSchema,
  verifyRequestSchema,
  type SubmitRequest,
  type VerifyRequest,
} from "@/lib/validation/vote";
import { hashRateLimitKey, hashVotingCode } from "./crypto";
import type { RateLimitSettings } from "./env";
import { logError, logEvent } from "./log";
import { applyRateLimits, type RateLimitCheck } from "./rate-limit";
import { RpcError, type RpcClient } from "./rpc";

/**
 * Voting use cases (verify identity + code, submit ballot). Framework-agnostic:
 * route handlers adapt HTTP to these functions, and the automated tests call
 * them directly against a real PostgreSQL database.
 */

export interface VotingConfig {
  primaryEventSlug: string;
  allowTestEvents: boolean;
  hmacSecret: string;
  rateLimits: RateLimitSettings;
}

export interface VoteContext {
  ip: string;
}

export interface VoteSuccessBody {
  ok: true;
  status: "VERIFIED" | "RECORDED" | "ALREADY_RECORDED";
  confirmation?: string;
  submittedAt?: string;
}

export interface VoteFailureBody {
  ok: false;
  error: VoteErrorCode;
  message: string;
  retryAfter?: number;
  fieldErrors?: Record<string, string>;
}

export interface VoteServiceResult {
  httpStatus: number;
  body: VoteSuccessBody | VoteFailureBody;
  headers?: Record<string, string>;
}

interface RpcVoteResult {
  ok?: boolean;
  error?: string;
  status?: string;
  confirmation?: string;
  submitted_at?: string;
}

function fail(error: VoteErrorCode, extra: Partial<VoteFailureBody> = {}): VoteServiceResult {
  return {
    httpStatus: VOTE_ERROR_HTTP_STATUS[error],
    body: { ok: false, error, message: VOTE_ERROR_MESSAGES[error], ...extra },
    headers: error === "RATE_LIMITED" && extra.retryAfter ? { "Retry-After": String(extra.retryAfter) } : undefined,
  };
}

function resolveEventSlug(requested: string | undefined, config: VotingConfig): string | null {
  if (!requested || requested === config.primaryEventSlug) return config.primaryEventSlug;
  if (config.allowTestEvents && requested.startsWith("test-")) return requested;
  return null;
}

/** Identity used for per-person rate limits: USN, legacy faculty ID, or the faculty member's name. */
function rawIdentityOf(input: unknown): string | null {
  if (!input || typeof input !== "object") return null;
  const record = input as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === "string" ? normalizeIdentity(v) : "");
  if (record.voterType === "FACULTY") return text(record.facultyId) || text(record.fullName) || null;
  return text(record.usn) || null;
}

interface PreparedRequest<T> {
  data: T;
  eventSlug: string;
  identity: string;
  codeHash: string | null;
  failureChecks: RateLimitCheck[];
}

type Prepared<T> = { ok: true; value: PreparedRequest<T> } | { ok: false; result: VoteServiceResult };

async function recordFailure(rpc: RpcClient, checks: RateLimitCheck[]): Promise<void> {
  try {
    await applyRateLimits(rpc, checks.map((c) => ({ ...c, cost: 1 })));
  } catch (error) {
    logError("vote.rate_limit_record_failed", error);
  }
}

/**
 * Shared front half of both operations: rate limits, schema validation,
 * event resolution, code normalisation and hashing.
 */
async function prepare<S extends z.ZodType<VerifyRequest | SubmitRequest>>(
  rpc: RpcClient,
  config: VotingConfig,
  schema: S,
  input: unknown,
  context: VoteContext,
): Promise<Prepared<z.infer<S>>> {
  const limits = config.rateLimits;
  const secret = config.hmacSecret;
  const ipKey = hashRateLimitKey("ip", context.ip, secret);
  const rawIdentity = rawIdentityOf(input);
  const requestedSlug =
    input && typeof input === "object" && typeof (input as { eventSlug?: unknown }).eventSlug === "string"
      ? ((input as { eventSlug: string }).eventSlug as string)
      : config.primaryEventSlug;
  const identityKey = rawIdentity ? hashRateLimitKey("identity", `${requestedSlug}:${rawIdentity}`, secret) : null;

  const failureChecks: RateLimitCheck[] = [
    { bucket: "vote_fail_ip", key: ipKey, limit: limits.ipFailures, windowSeconds: limits.failureWindowSeconds, cost: 0 },
  ];
  const checks: RateLimitCheck[] = [
    { bucket: "vote_ip", key: ipKey, limit: limits.ipRequests, windowSeconds: limits.ipWindowSeconds, cost: 1 },
    ...failureChecks,
  ];
  if (identityKey) {
    const identityFailure: RateLimitCheck = {
      bucket: "vote_fail_identity",
      key: identityKey,
      limit: limits.identityFailures,
      windowSeconds: limits.failureWindowSeconds,
      cost: 0,
    };
    failureChecks.push(identityFailure);
    checks.push(
      {
        bucket: "vote_identity",
        key: identityKey,
        limit: limits.identityRequests,
        windowSeconds: limits.identityWindowSeconds,
        cost: 1,
      },
      identityFailure,
    );
  }

  let limit;
  try {
    limit = await applyRateLimits(rpc, checks);
  } catch (error) {
    logError("vote.rate_limit_failed", error);
    return { ok: false, result: fail("SERVER_BUSY") };
  }
  if (!limit.allowed) {
    logEvent("vote.rate_limited", { outcome: "RATE_LIMITED" });
    return { ok: false, result: fail("RATE_LIMITED", { retryAfter: limit.retryAfter }) };
  }

  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    await recordFailure(rpc, failureChecks);
    return { ok: false, result: fail("INVALID_REQUEST", { fieldErrors: fieldErrors(parsed.error) }) };
  }
  const data = parsed.data as VerifyRequest | SubmitRequest;

  const eventSlug = resolveEventSlug(data.eventSlug, config);
  if (!eventSlug) {
    return { ok: false, result: fail("EVENT_NOT_FOUND") };
  }

  // Codes are optional: events that do not require them ignore the hash, events
  // that do require them reject a missing or malformed one (INVALID_CODE).
  const code = data.code ? normalizeVotingCode(data.code) : null;

  return {
    ok: true,
    value: {
      data: parsed.data,
      eventSlug,
      identity: data.voterType === "STUDENT" ? data.usn : (data.facultyId ?? data.usn ?? "."),
      codeHash: code ? hashVotingCode(code, secret) : null,
      failureChecks,
    },
  };
}

async function finish(
  rpc: RpcClient,
  operation: "verify" | "submit",
  call: () => Promise<RpcVoteResult>,
  failureChecks: RateLimitCheck[],
): Promise<VoteServiceResult> {
  let result: RpcVoteResult;
  try {
    result = await call();
  } catch (error) {
    const transient = error instanceof RpcError && error.isTransient;
    logError(`vote.${operation}_rpc_error`, error, { retryable: transient });
    return fail(transient ? "SERVER_BUSY" : "SERVER_ERROR");
  }

  if (result?.ok) {
    const status = result.status === "ALREADY_RECORDED" ? "ALREADY_RECORDED" : operation === "verify" ? "VERIFIED" : "RECORDED";
    logEvent(`vote.${operation}`, { outcome: status });
    return {
      httpStatus: 200,
      body: {
        ok: true,
        status,
        confirmation: result.confirmation,
        submittedAt: result.submitted_at,
      },
    };
  }

  const code: VoteErrorCode = isVoteErrorCode(result?.error) ? result.error : "SERVER_ERROR";
  logEvent(`vote.${operation}`, { outcome: code });
  if (FAILURE_COUNTED_ERRORS.has(code)) await recordFailure(rpc, failureChecks);
  return fail(code);
}

/** Read-only pre-check so the ballot can be shown. Nothing is reserved. */
export async function verifyVoter(
  rpc: RpcClient,
  config: VotingConfig,
  input: unknown,
  context: VoteContext,
): Promise<VoteServiceResult> {
  const prepared = await prepare(rpc, config, verifyRequestSchema, input, context);
  if (!prepared.ok) return prepared.result;
  const { data, eventSlug, identity, codeHash, failureChecks } = prepared.value;

  return finish(
    rpc,
    "verify",
    () =>
      rpc.call<RpcVoteResult>("verify_voter", {
        p_event_slug: eventSlug,
        p_voter_type: data.voterType,
        p_full_name: data.fullName,
        p_identity: identity,
        p_semester: data.voterType === "STUDENT" ? (data.semester ?? null) : null,
        p_code_hash: codeHash,
      }),
    failureChecks,
  );
}

/**
 * Submits a ballot through the atomic cast_ballot RPC. Safe to retry with the
 * same idempotencyKey: a ballot that was already recorded returns its original
 * confirmation instead of an error.
 */
export async function submitBallot(
  rpc: RpcClient,
  config: VotingConfig,
  input: unknown,
  context: VoteContext,
): Promise<VoteServiceResult> {
  const prepared = await prepare(rpc, config, submitRequestSchema, input, context);
  if (!prepared.ok) return prepared.result;
  const { data, eventSlug, identity, codeHash, failureChecks } = prepared.value;

  return finish(
    rpc,
    "submit",
    () =>
      rpc.call<RpcVoteResult>("cast_ballot", {
        p_event_slug: eventSlug,
        p_voter_type: data.voterType,
        p_full_name: data.fullName,
        p_identity: identity,
        p_semester: data.voterType === "STUDENT" ? (data.semester ?? null) : null,
        p_code_hash: codeHash,
        p_participant_ids: data.selections,
        p_idempotency_key: data.idempotencyKey,
      }),
    failureChecks,
  );
}
