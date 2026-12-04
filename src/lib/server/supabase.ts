import "server-only";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getServiceRoleKey, getSupabaseConfig } from "./env";

/** Every Supabase call is a live, uncached request. */
const noStoreFetch: typeof fetch = (input, init) => fetch(input, { ...init, cache: "no-store" });

const statelessAuth = {
  persistSession: false,
  autoRefreshToken: false,
  detectSessionInUrl: false,
} as const;

/** Admin session cookies are httpOnly (no browser Supabase client exists). */
export const AUTH_COOKIE_OPTIONS = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
};

/**
 * service_role client. Server-only: used exclusively for the voting RPCs and
 * rate limiting, which are not executable by anon/authenticated.
 */
export function createServiceRoleClient(): SupabaseClient {
  const { url } = getSupabaseConfig();
  return createClient(url, getServiceRoleKey(), {
    auth: statelessAuth,
    global: { fetch: noStoreFetch },
  });
}

/** anon client for public, read-only RPCs. */
export function createAnonClient(): SupabaseClient {
  const { url, anonKey } = getSupabaseConfig();
  return createClient(url, anonKey, {
    auth: statelessAuth,
    global: { fetch: noStoreFetch },
  });
}

/** Cookie-bound client acting as the signed-in admin (RLS + admin allowlist apply). */
export async function createSessionClient(): Promise<SupabaseClient> {
  // Read cookies first: this marks the render as request-time before any config is touched.
  const cookieStore = await cookies();
  const { url, anonKey } = getSupabaseConfig();
  return createServerClient(url, anonKey, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component, where cookies are read-only.
          // The proxy refreshes the session on the next request.
        }
      },
    },
    global: { fetch: noStoreFetch },
  });
}

export function participantPhotoUrl(path: string | null): string | null {
  if (!path) return null;
  try {
    const { url } = getSupabaseConfig();
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    return `${url}/storage/v1/object/public/participant-photos/${encoded}`;
  } catch {
    return null;
  }
}
