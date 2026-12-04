import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decryptVotingCode,
  encryptVotingCode,
  generateVotingCode,
  hashRateLimitKey,
  hashVotingCode,
} from "@/lib/server/crypto";
import { CODE_ALPHABET, normalizeVotingCode } from "@/lib/domain/voting-code";
import { getClientIp, isSameOrigin, readJsonBody } from "@/lib/server/request";
import { submitBallot } from "@/lib/server/voting-service";
import type { RpcClient } from "@/lib/server/rpc";

const KEY = Buffer.alloc(32, 9).toString("base64");
const SECRET = "unit-test-secret-unit-test-secret-1234";

describe("voting code crypto", () => {
  it("generates codes from the alphabet with no obvious bias", () => {
    const counts = new Map<string, number>();
    const codes = new Set<string>();
    for (let i = 0; i < 4000; i++) {
      const code = generateVotingCode();
      expect(normalizeVotingCode(code)).toBe(code);
      codes.add(code);
      for (const ch of code) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    }
    expect(codes.size).toBe(4000);
    expect([...counts.keys()].every((c) => CODE_ALPHABET.includes(c))).toBe(true);
    const expected = (4000 * 12) / 32;
    for (const n of counts.values()) expect(Math.abs(n - expected) / expected).toBeLessThan(0.15);
  });

  it("hashes codes with a keyed, domain-separated HMAC", () => {
    const h = hashVotingCode("ABCDEFGHJKMN", SECRET);
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashVotingCode("ABCDEFGHJKMN", SECRET)).toBe(h);
    expect(hashVotingCode("ABCDEFGHJKMN", `${SECRET}x`)).not.toBe(h);
    expect(hashRateLimitKey("code", "ABCDEFGHJKMN", SECRET)).not.toBe(h);
  });

  it("encrypts codes with AES-256-GCM and detects tampering", () => {
    const a = encryptVotingCode("ABCDEFGHJKMN", KEY);
    const b = encryptVotingCode("ABCDEFGHJKMN", KEY);
    expect(a).not.toBe(b); // random IV
    expect(a).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(decryptVotingCode(a, KEY)).toBe("ABCDEFGHJKMN");

    const parts = a.split(".");
    parts[2] = Buffer.from("XXXXXXXXXXXX").toString("base64url");
    expect(() => decryptVotingCode(parts.join("."), KEY)).toThrow();
    expect(() => decryptVotingCode(a, Buffer.alloc(32, 1).toString("base64"))).toThrow();
  });
});

describe("request helpers", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("accepts same-origin requests and rejects cross-site or origin-less ones", () => {
    const h = (entries: Record<string, string>) => new Headers(entries);
    expect(isSameOrigin(h({ origin: "https://vote.example.org", host: "vote.example.org" }))).toBe(true);
    expect(isSameOrigin(h({ origin: "https://evil.example", host: "vote.example.org" }))).toBe(false);
    expect(isSameOrigin(h({ host: "vote.example.org" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "null", host: "vote.example.org" }))).toBe(false);
    expect(isSameOrigin(h({ origin: "https://vote.example.org", "x-forwarded-host": "vote.example.org", host: "internal:3000" }))).toBe(
      true,
    );
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://freshers.example.org");
    expect(isSameOrigin(h({ origin: "https://freshers.example.org", host: "internal:3000" }))).toBe(true);
  });

  it("picks the client IP from proxy headers", () => {
    expect(getClientIp(new Headers({ "x-forwarded-for": "198.51.100.7, 10.0.0.1" }))).toBe("198.51.100.7");
    expect(getClientIp(new Headers({ "x-real-ip": "198.51.100.8", "x-forwarded-for": "1.1.1.1" }))).toBe("198.51.100.8");
    expect(getClientIp(new Headers())).toBe("unknown");
  });

  it("only reads small JSON bodies", async () => {
    const make = (body: string, type = "application/json") =>
      new Request("https://x.test/api", { method: "POST", body, headers: { "content-type": type } });
    await expect(readJsonBody(make('{"a":1}'))).resolves.toEqual({ a: 1 });
    await expect(readJsonBody(make("a=1", "application/x-www-form-urlencoded"))).rejects.toThrow();
    await expect(readJsonBody(make("{bad"))).rejects.toThrow();
    await expect(readJsonBody(make(JSON.stringify({ a: "x".repeat(10_000) })))).rejects.toThrow();
  });
});

describe("voting service error handling", () => {
  const config = {
    primaryEventSlug: "freshers-2026",
    allowTestEvents: false,
    hmacSecret: SECRET,
    rateLimits: {
      ipRequests: 100,
      ipWindowSeconds: 600,
      identityRequests: 100,
      identityWindowSeconds: 900,
      ipFailures: 100,
      identityFailures: 100,
      failureWindowSeconds: 900,
    },
  };
  const request = {
    voterType: "STUDENT",
    fullName: "Asha K",
    usn: "3GN23IC001",
    semester: 3,
    code: "ABCD-EFGH-JKMN",
    selections: [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()],
    idempotencyKey: crypto.randomUUID(),
  };

  it("never sends raw identities or codes to the rate limiter", async () => {
    const calls: { fn: string; args: Record<string, unknown> }[] = [];
    const rpc: RpcClient = {
      async call<T>(fn: string, args: Record<string, unknown> = {}) {
        calls.push({ fn, args });
        if (fn === "rate_limit_check") return { allowed: true, retry_after: 0 } as T;
        return { ok: true, status: "RECORDED", confirmation: "FR26-AAAA-BBBB-CCCC", submitted_at: "now" } as T;
      },
    };
    const result = await submitBallot(rpc, config, request, { ip: "198.51.100.9" });
    expect(result.body).toMatchObject({ ok: true, status: "RECORDED" });
    const limiterPayload = JSON.stringify(calls.filter((c) => c.fn === "rate_limit_check"));
    expect(limiterPayload).not.toContain("3GN23IC001");
    expect(limiterPayload).not.toContain("198.51.100.9");
    const castArgs = calls.find((c) => c.fn === "cast_ballot")!.args;
    expect(JSON.stringify(castArgs)).not.toContain("ABCD");
    expect(castArgs.p_code_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("maps lock timeouts to a retryable 503 and fails closed when rate limiting is unavailable", async () => {
    const { RpcError } = await import("@/lib/server/rpc");
    const busy: RpcClient = {
      async call<T>(fn: string) {
        if (fn === "rate_limit_check") return { allowed: true, retry_after: 0 } as T;
        throw new RpcError("canceling statement due to lock timeout", "55P03");
      },
    };
    const r1 = await submitBallot(busy, config, request, { ip: "1.2.3.4" });
    expect(r1.httpStatus).toBe(503);
    expect(r1.body).toMatchObject({ ok: false, error: "SERVER_BUSY" });

    const down: RpcClient = {
      async call() {
        throw new RpcError("NETWORK_ERROR");
      },
    };
    const r2 = await submitBallot(down, config, request, { ip: "1.2.3.4" });
    expect(r2.body).toMatchObject({ ok: false, error: "SERVER_BUSY" });
  });

  it("rejects unknown event slugs unless test voting is enabled", async () => {
    const rpc: RpcClient = {
      async call<T>() {
        return { allowed: true, retry_after: 0 } as T;
      },
    };
    const r = await submitBallot(rpc, config, { ...request, eventSlug: "test-load" }, { ip: "1.2.3.4" });
    expect(r.body).toMatchObject({ ok: false, error: "EVENT_NOT_FOUND" });
  });
});
