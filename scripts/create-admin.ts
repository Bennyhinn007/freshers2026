/**
 * Creates (or re-activates) an administrator.
 *
 *   npm run create-admin -- --email organiser@example.com
 *   npm run create-admin -- --email organiser@example.com --password "a long passphrase"
 *   npm run create-admin -- --email organiser@example.com --revoke
 *
 * 1. Creates the Supabase Auth user (email pre-confirmed) unless it exists.
 *    Without --password a random password is generated and printed once.
 * 2. Adds the user to the admin allowlist (public.admin_users) through the
 *    service_role-only function service_grant_admin.
 *
 * Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SECRET_KEY (sb_secret_...) in the
 * environment or .env.local. The legacy SUPABASE_SERVICE_ROLE_KEY is a fallback.
 */
import { existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

if (existsSync(".env.local") && typeof process.loadEnvFile === "function") process.loadEnvFile(".env.local");

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const next = process.argv[i + 1];
  return next && !next.startsWith("--") ? next : "true";
}

function env(...names: string[]): string {
  for (const n of names) if (process.env[n]) return process.env[n]!;
  throw new Error(`Missing environment variable: ${names[0]}`);
}

async function main() {
  const email = arg("email")?.trim().toLowerCase();
  if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Pass --email <address>");

  const secretKey = env("SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY");
  if (secretKey.startsWith("sb_publishable_")) throw new Error("SUPABASE_SECRET_KEY contains a publishable key; use the sb_secret_ key.");
  const supabase = createClient(env("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"), secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (arg("revoke") === "true") {
    const { error } = await supabase.rpc("service_revoke_admin", { p_email: email });
    if (error) throw new Error(error.details || error.message);
    console.log(`Administrator access revoked for ${email}.`);
    return;
  }

  let password = arg("password");
  const generated = !password;
  if (!password) password = randomBytes(18).toString("base64url");
  if (password.length < 12) throw new Error("Use a password of at least 12 characters.");

  const { error: createError } = await supabase.auth.admin.createUser({ email, password, email_confirm: true });
  let created = true;
  if (createError) {
    if (!/already|exists|registered/i.test(createError.message)) throw new Error(createError.message);
    created = false;
  }

  const { error } = await supabase.rpc("service_grant_admin", { p_email: email });
  if (error) throw new Error(error.details || error.message);

  console.log(`${email} is now an administrator.`);
  if (created && generated) console.log(`Generated password (shown once, store it safely): ${password}`);
  if (!created) console.log("The Auth user already existed; its password was not changed.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
