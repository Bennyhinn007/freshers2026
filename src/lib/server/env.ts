import "server-only";
import { DEFAULT_EVENT_SLUG } from "@/lib/domain/constants";

/**
 * Server-side configuration. Values are read lazily so that pages which only
 * need public data keep working when, for example, admin secrets are missing.
 * Error messages name the missing variables but never print their values.
 */

export class ConfigError extends Error {
  constructor(readonly missing: string[]) {
    super(`Server configuration incomplete: ${missing.join(", ")}`);
    this.name = "ConfigError";
  }
}

function read(...names: string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name];
    if (value && value.trim() !== "") return value.trim();
  }
  return undefined;
}

/**
 * Supabase key variable names, in priority order. The new key format
 * (sb_publishable_ / sb_secret_) comes first; legacy JWT names are fallbacks.
 * Exported so the proxy and CLI scripts resolve keys identically.
 */
export const SUPABASE_URL_VARS = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"] as const;
export const SUPABASE_PUBLISHABLE_KEY_VARS = [
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_ANON_KEY",
] as const;
export const SUPABASE_SECRET_KEY_VARS = ["SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"] as const;

export interface SupabaseConfig {
  url: string;
  /** Publishable key (or legacy anon key): low privilege, anon/authenticated roles. */
  anonKey: string;
}

export function getSupabaseConfig(): SupabaseConfig {
  const url = read(...SUPABASE_URL_VARS);
  const anonKey = read(...SUPABASE_PUBLISHABLE_KEY_VARS);
  const missing: string[] = [];
  if (!url) missing.push("NEXT_PUBLIC_SUPABASE_URL");
  if (!anonKey) missing.push("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  if (missing.length) throw new ConfigError(missing);
  if (!/^https?:\/\//.test(url!)) throw new ConfigError(["NEXT_PUBLIC_SUPABASE_URL (must be a URL)"]);
  if (/^sb_secret_/.test(anonKey!)) {
    throw new ConfigError(["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY (contains a secret key; use the sb_publishable_ key)"]);
  }
  return { url: url!.replace(/\/+$/, ""), anonKey: anonKey! };
}

/** Secret key (or legacy service_role key): server-only, service_role database role. */
export function getServiceRoleKey(): string {
  const key = read(...SUPABASE_SECRET_KEY_VARS);
  if (!key) throw new ConfigError(["SUPABASE_SECRET_KEY"]);
  if (/^sb_publishable_/.test(key)) {
    throw new ConfigError(["SUPABASE_SECRET_KEY (contains a publishable key; use the sb_secret_ key)"]);
  }
  return key;
}

export interface CodeSecrets {
  /** HMAC-SHA-256 key for voting codes and rate-limit keys (>= 32 chars). */
  hmacSecret: string;
  /** base64-encoded 32-byte AES-256-GCM key for re-printable codes. */
  encryptionKey: string;
}

export function getCodeSecrets(): CodeSecrets {
  const hmacSecret = read("VOTER_CODE_HMAC_SECRET");
  const encryptionKey = read("VOTER_CODE_ENCRYPTION_KEY");
  const missing: string[] = [];
  if (!hmacSecret || hmacSecret.length < 32) missing.push("VOTER_CODE_HMAC_SECRET (min 32 characters)");
  if (!encryptionKey || Buffer.from(encryptionKey, "base64").length !== 32) {
    missing.push("VOTER_CODE_ENCRYPTION_KEY (base64 of exactly 32 bytes)");
  }
  if (missing.length) throw new ConfigError(missing);
  return { hmacSecret: hmacSecret!, encryptionKey: encryptionKey! };
}

export function getPrimaryEventSlug(): string {
  const slug = read("EVENT_SLUG") ?? DEFAULT_EVENT_SLUG;
  return /^[a-z0-9][a-z0-9-]{2,62}$/.test(slug) ? slug : DEFAULT_EVENT_SLUG;
}

/** Test events (slug "test-...") are only votable when explicitly enabled. */
export function allowTestEventVoting(): boolean {
  return read("ALLOW_TEST_EVENT_VOTING") === "true";
}

/**
 * Demo reset (wipes ballots, back to DRAFT). Off unless explicitly enabled;
 * set ALLOW_EVENT_RESET=false (or remove it) before the real ceremony.
 */
export function allowEventReset(): boolean {
  return read("ALLOW_EVENT_RESET") === "true";
}

/** Canonical public URL, used for QR codes and as an extra allowed origin. */
export function getAppUrl(): string | null {
  const url = read("NEXT_PUBLIC_APP_URL", "APP_URL");
  if (url && /^https?:\/\//.test(url)) return url.replace(/\/+$/, "");
  const vercel = read("VERCEL_PROJECT_PRODUCTION_URL");
  return vercel ? `https://${vercel}` : null;
}

function intFromEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = read(name);
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

export interface RateLimitSettings {
  /** All vote API requests from one IP (shared college Wi-Fi => generous). */
  ipRequests: number;
  ipWindowSeconds: number;
  /** All vote API requests for one USN / faculty ID. */
  identityRequests: number;
  identityWindowSeconds: number;
  /** Failed attempts (bad code, not on list, ...) from one IP. */
  ipFailures: number;
  /** Failed attempts for one USN / faculty ID. */
  identityFailures: number;
  failureWindowSeconds: number;
}

export function getRateLimitSettings(): RateLimitSettings {
  return {
    ipRequests: intFromEnv("RATE_LIMIT_IP_REQUESTS", 2000, 10, 1_000_000),
    ipWindowSeconds: 600,
    identityRequests: intFromEnv("RATE_LIMIT_IDENTITY_REQUESTS", 20, 3, 10_000),
    identityWindowSeconds: 900,
    ipFailures: intFromEnv("RATE_LIMIT_IP_FAILURES", 200, 5, 1_000_000),
    identityFailures: intFromEnv("RATE_LIMIT_IDENTITY_FAILURES", 8, 2, 10_000),
    failureWindowSeconds: 900,
  };
}
