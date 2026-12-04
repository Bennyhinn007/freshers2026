import type { RpcClient } from "./rpc";

export interface RateLimitCheck {
  bucket: string;
  /** HMAC (64 hex chars) of the limited subject, never the raw value. */
  key: string;
  limit: number;
  windowSeconds: number;
  /** 0 = only check, do not count this request. */
  cost: number;
}

export interface RateLimitOutcome {
  allowed: boolean;
  retryAfter: number;
}

/** Applies all checks atomically in one database round trip (fails closed on errors). */
export async function applyRateLimits(rpc: RpcClient, checks: RateLimitCheck[]): Promise<RateLimitOutcome> {
  if (checks.length === 0) return { allowed: true, retryAfter: 0 };
  const result = await rpc.call<{ allowed: boolean; retry_after: number }>("rate_limit_check", {
    p_checks: checks.map((c) => ({
      bucket: c.bucket,
      key: c.key,
      limit: c.limit,
      window: c.windowSeconds,
      cost: c.cost,
    })),
  });
  return { allowed: Boolean(result?.allowed), retryAfter: Number(result?.retry_after ?? 0) };
}
