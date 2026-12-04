import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigError, getServiceRoleKey, getSupabaseConfig } from "@/lib/server/env";

// Fake, non-functional values for tests only.
const URL_ = "https://example-ref.supabase.co";
const PUB = "sb_publishable_test_only_not_a_real_key";
const SECRET = "sb_secret_test_only_not_a_real_key";
const LEGACY_ANON = "eyJ.legacy-anon.test";
const LEGACY_SERVICE = "eyJ.legacy-service.test";

const ALL = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_ANON_KEY",
  "SUPABASE_SECRET_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
];

function clear() {
  for (const name of ALL) vi.stubEnv(name, "");
}

describe("Supabase key resolution", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("uses the new publishable and secret key names", () => {
    clear();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `${URL_}/`);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", PUB);
    vi.stubEnv("SUPABASE_SECRET_KEY", SECRET);
    expect(getSupabaseConfig()).toEqual({ url: URL_, anonKey: PUB });
    expect(getServiceRoleKey()).toBe(SECRET);
  });

  it("prefers new names over legacy names when both are set", () => {
    clear();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", URL_);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", PUB);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", LEGACY_ANON);
    vi.stubEnv("SUPABASE_SECRET_KEY", SECRET);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", LEGACY_SERVICE);
    expect(getSupabaseConfig().anonKey).toBe(PUB);
    expect(getServiceRoleKey()).toBe(SECRET);
  });

  it("falls back to legacy names, also when the new names are present but empty", () => {
    clear();
    vi.stubEnv("SUPABASE_URL", URL_);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", LEGACY_ANON);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", LEGACY_SERVICE);
    expect(getSupabaseConfig()).toEqual({ url: URL_, anonKey: LEGACY_ANON });
    expect(getServiceRoleKey()).toBe(LEGACY_SERVICE);
  });

  it("reports missing values by their new names without printing values", () => {
    clear();
    expect(() => getSupabaseConfig()).toThrow(/NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY/);
    expect(() => getServiceRoleKey()).toThrow(/SUPABASE_SECRET_KEY/);
  });

  it("rejects keys pasted into the wrong variable", () => {
    clear();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", URL_);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", SECRET);
    vi.stubEnv("SUPABASE_SECRET_KEY", PUB);
    expect(() => getSupabaseConfig()).toThrow(ConfigError);
    expect(() => getServiceRoleKey()).toThrow(ConfigError);
    try {
      getSupabaseConfig();
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(SECRET);
    }
  });
});
