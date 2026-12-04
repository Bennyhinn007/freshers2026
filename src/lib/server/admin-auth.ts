import "server-only";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { connection } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isSameOrigin } from "./request";
import { supabaseRpc, type RpcClient } from "./rpc";
import { createSessionClient } from "./supabase";

export interface AdminSession {
  userId: string;
  email: string;
  rpc: RpcClient;
  /** Session-bound client (storage uploads); RLS and storage policies apply. */
  supabase: SupabaseClient;
}

/**
 * Verifies the Supabase session with the Auth server (getUser, not just the
 * cookie) and checks the admin allowlist in the database. Returns null when
 * either check fails. Every admin page, action and route calls this; the proxy
 * redirect is only a convenience.
 */
export async function getAdminSession(): Promise<AdminSession | null> {
  const supabase = await createSessionClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;

  const { data: isAdmin, error: adminError } = await supabase.rpc("is_admin");
  if (adminError || isAdmin !== true) return null;

  return { userId: data.user.id, email: data.user.email ?? "", rpc: supabaseRpc(supabase), supabase };
}

/** For pages: redirect to the login page when not an authorized admin. */
export async function requireAdminPage(): Promise<AdminSession> {
  await connection();
  const session = await getAdminSession();
  if (!session) redirect("/admin/login");
  return session;
}

export class AdminAuthError extends Error {
  constructor(message = "Administrator access required.") {
    super(message);
    this.name = "AdminAuthError";
  }
}

/** For Server Actions: same-origin check plus admin authorization. */
export async function requireAdminAction(): Promise<AdminSession> {
  const requestHeaders = await headers();
  if (!isSameOrigin(requestHeaders)) throw new AdminAuthError("Request origin not allowed.");
  const session = await getAdminSession();
  if (!session) throw new AdminAuthError();
  return session;
}
