"use server";

import { randomBytes } from "node:crypto";
import { headers } from "next/headers";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { ZodError } from "zod";
import type { ActionState } from "@/lib/admin/action-state";
import { MAX_IMPORT_BYTES } from "@/lib/domain/csv";
import { normalizeIdentity } from "@/lib/domain/identity";
import { formatCodeSerial } from "@/lib/domain/voting-code";
import { AdminAuthError, requireAdminAction, type AdminSession } from "@/lib/server/admin-auth";
import { generateCodes, importVotersCsv, replaceCode } from "@/lib/server/admin-service";
import { ConfigError, allowEventReset, getCodeSecrets, getPrimaryEventSlug } from "@/lib/server/env";
import { hashRateLimitKey } from "@/lib/server/crypto";
import { logError } from "@/lib/server/log";
import { applyRateLimits } from "@/lib/server/rate-limit";
import { getClientIp, isSameOrigin } from "@/lib/server/request";
import { RpcError, supabaseRpc } from "@/lib/server/rpc";
import { createServiceRoleClient, createSessionClient } from "@/lib/server/supabase";
import {
  PHOTO_MAX_BYTES,
  PHOTO_MIME_TYPES,
  assignCodeSchema,
  codeActionSchema,
  generateCodesSchema,
  loginSchema,
  participantSchema,
  settingsSchema,
  transitionSchema,
  uuidField,
} from "@/lib/validation/admin";

/**
 * Admin Server Actions. Every action re-checks the request origin and the
 * admin allowlist (requireAdminAction); the database functions check the
 * allowlist again and write the audit log.
 */

function errorState(error: unknown): ActionState {
  if (error instanceof AdminAuthError) return { status: "error", message: error.message };
  if (error instanceof RpcError) {
    return { status: "error", message: error.isAuthorization ? "Administrator access required." : error.userMessage };
  }
  if (error instanceof ConfigError) return { status: "error", message: error.message };
  if (error instanceof ZodError) {
    return { status: "error", message: "Invalid input.", details: error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  }
  logError("admin.action_error", error);
  return { status: "error", message: "The action failed. Please try again." };
}

async function run(task: (admin: AdminSession) => Promise<string | ActionState>): Promise<ActionState> {
  try {
    const admin = await requireAdminAction();
    const result = await task(admin);
    refresh();
    return typeof result === "string" ? { status: "success", message: result } : result;
  } catch (error) {
    return errorState(error);
  }
}

const field = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

// -----------------------------------------------------------------------------
// Authentication
// -----------------------------------------------------------------------------

export async function loginAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const requestHeaders = await headers();
  if (!isSameOrigin(requestHeaders)) return { status: "error", message: "Request origin not allowed." };

  const parsed = loginSchema.safeParse({ email: field(formData, "email").trim().toLowerCase(), password: field(formData, "password") });
  if (!parsed.success) return { status: "error", message: "Enter a valid email address and password." };

  // Every attempt counts towards per-IP and per-email limits (checked before contacting Supabase Auth).
  try {
    const secret = getCodeSecrets().hmacSecret;
    const outcome = await applyRateLimits(supabaseRpc(createServiceRoleClient()), [
      {
        bucket: "admin_login_ip",
        key: hashRateLimitKey("admin-ip", getClientIp(requestHeaders), secret),
        limit: 30,
        windowSeconds: 900,
        cost: 1,
      },
      {
        bucket: "admin_login_email",
        key: hashRateLimitKey("admin-email", parsed.data.email, secret),
        limit: 10,
        windowSeconds: 900,
        cost: 1,
      },
    ]);
    if (!outcome.allowed) {
      return { status: "error", message: `Too many sign-in attempts. Try again in ${Math.ceil(outcome.retryAfter / 60)} minutes.` };
    }
  } catch (error) {
    return errorState(error);
  }

  try {
    const supabase = await createSessionClient();
    const { error } = await supabase.auth.signInWithPassword(parsed.data);
    if (error) return { status: "error", message: "Invalid email or password." };

    const { data: isAdmin } = await supabase.rpc("is_admin");
    if (isAdmin !== true) {
      await supabase.auth.signOut();
      return { status: "error", message: "This account is not on the administrator allowlist." };
    }

    const dashboard = await supabase.rpc("admin_get_dashboard", { p_event_slug: getPrimaryEventSlug() });
    const eventId = (dashboard.data as { event?: { id?: string } } | null)?.event?.id;
    if (eventId) {
      await supabase.rpc("admin_record_action", { p_event_id: eventId, p_action: "admin.login", p_details: {} });
    }
  } catch (error) {
    return errorState(error);
  }

  redirect("/admin");
}

export async function logoutAction(): Promise<void> {
  const requestHeaders = await headers();
  if (isSameOrigin(requestHeaders)) {
    const supabase = await createSessionClient();
    await supabase.auth.signOut();
  }
  redirect("/admin/login");
}

// -----------------------------------------------------------------------------
// Event lifecycle and settings
// -----------------------------------------------------------------------------

const TRANSITION_MESSAGES = { OPEN: "Voting is now OPEN.", CLOSED: "Voting is now CLOSED.", REVEALED: "Results are now published." };

export async function transitionEventAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const input = transitionSchema.parse({ eventId: field(formData, "eventId"), toStatus: field(formData, "toStatus") });
    const result = await admin.rpc.call<{ changed: boolean; ballots_cast?: number }>("admin_transition_event", {
      p_event_id: input.eventId,
      p_to_status: input.toStatus,
    });
    if (!result.changed) return `The event is already ${input.toStatus}.`;
    return input.toStatus === "CLOSED"
      ? `${TRANSITION_MESSAGES.CLOSED} Final ballot count: ${result.ballots_cast ?? 0}.`
      : TRANSITION_MESSAGES[input.toStatus];
  });
}

/**
 * Demo reset: back to DRAFT, all ballots erased. Only available when the
 * server is started with ALLOW_EVENT_RESET=true; the database function also
 * checks the admin allowlist and the typed confirmation.
 */
export async function resetEventAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    if (!allowEventReset()) {
      return { status: "error", message: "Demo reset is disabled. Set ALLOW_EVENT_RESET=true on the server to enable it." };
    }
    const eventId = uuidField.parse(field(formData, "eventId"));
    const confirm = field(formData, "confirm").trim();
    if (confirm !== "RESET") return { status: "error", message: "Type RESET (in capitals) to confirm." };
    const result = await admin.rpc.call<{ ballots_deleted: number; voters_reset: number; self_registered_voters_deleted: number }>(
      "admin_reset_event",
      { p_event_id: eventId, p_confirm: confirm },
    );
    return `Event reset to DRAFT. ${result.ballots_deleted} ballots erased; ${
      result.voters_reset + result.self_registered_voters_deleted
    } voters can vote again. Open voting when you are ready.`;
  });
}

export async function updateSettingsAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const input = settingsSchema.parse({
      eventId: field(formData, "eventId"),
      allowlistRequired: formData.get("allowlistRequired") === "on",
      codesRequired: formData.get("codesRequired") === "on",
      maxBallots: field(formData, "maxBallots"),
    });
    await admin.rpc.call("admin_update_event_settings", {
      p_event_id: input.eventId,
      p_allowlist_required: input.allowlistRequired,
      p_codes_required: input.codesRequired,
      p_max_ballots: input.maxBallots,
    });
    return "Settings saved.";
  });
}

// -----------------------------------------------------------------------------
// Voters
// -----------------------------------------------------------------------------

export async function importVotersAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const eventId = uuidField.parse(field(formData, "eventId"));
    const file = formData.get("file");
    if (!(file instanceof File) || file.size === 0) return { status: "error", message: "Choose a CSV file to import." };
    if (file.size > MAX_IMPORT_BYTES) return { status: "error", message: "The CSV file must be smaller than 1 MB." };
    if (!/\.csv$/i.test(file.name) && !/csv|text\/plain/.test(file.type)) {
      return { status: "error", message: "Upload a .csv file." };
    }

    const summary = await importVotersCsv(admin.rpc, eventId, await file.text());
    const message = `Processed ${summary.totalRows} rows: ${summary.inserted} added, ${summary.updated} updated, ${summary.unchanged} unchanged, ${summary.errors.length} rejected.`;
    return {
      status: summary.errors.length > 0 ? "error" : "success",
      message,
      details: summary.errors.slice(0, 100).map((e) => `Line ${e.row}: ${e.error}`),
    };
  });
}

export async function removeVoterAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const voterId = uuidField.parse(field(formData, "voterId"));
    await admin.rpc.call("admin_remove_voter", { p_voter_id: voterId });
    return "Voter removed.";
  });
}

// -----------------------------------------------------------------------------
// Participants
// -----------------------------------------------------------------------------

function detectImageType(bytes: Uint8Array): (typeof PHOTO_MIME_TYPES)[number] | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.slice(from, to));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

const PHOTO_EXTENSION = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;
const PHOTO_BUCKET = "participant-photos";

export async function updateParticipantAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const input = participantSchema.parse({
      participantId: field(formData, "participantId"),
      displayName: field(formData, "displayName"),
      removePhoto: formData.get("removePhoto") === "on",
    });
    const eventId = uuidField.parse(field(formData, "eventId"));
    const photo = formData.get("photo");

    let newPath: string | null = null;
    let setPhoto = false;
    if (photo instanceof File && photo.size > 0) {
      if (photo.size > PHOTO_MAX_BYTES) return { status: "error", message: "Photos must be 2 MB or smaller." };
      const bytes = new Uint8Array(await photo.arrayBuffer());
      const type = detectImageType(bytes);
      if (!type) return { status: "error", message: "Upload a JPEG, PNG or WebP image." };
      newPath = `${eventId}/${input.participantId}-${randomBytes(6).toString("hex")}.${PHOTO_EXTENSION[type]}`;
      const { error } = await admin.supabase.storage.from(PHOTO_BUCKET).upload(newPath, bytes, {
        contentType: type,
        upsert: false,
        cacheControl: "3600",
      });
      if (error) {
        logError("admin.photo_upload_failed", error);
        return { status: "error", message: "Photo upload failed. Check the storage bucket configuration." };
      }
      setPhoto = true;
    } else if (input.removePhoto) {
      setPhoto = true;
    }

    let result: { previous_photo_path: string | null };
    try {
      result = await admin.rpc.call("admin_update_participant", {
        p_participant_id: input.participantId,
        p_display_name: input.displayName,
        p_photo_path: newPath,
        p_set_photo: setPhoto,
      });
    } catch (error) {
      if (newPath) await admin.supabase.storage.from(PHOTO_BUCKET).remove([newPath]);
      throw error;
    }

    if (setPhoto && result.previous_photo_path && result.previous_photo_path !== newPath) {
      await admin.supabase.storage.from(PHOTO_BUCKET).remove([result.previous_photo_path]);
    }
    return "Participant saved.";
  });
}

// -----------------------------------------------------------------------------
// Voting codes
// -----------------------------------------------------------------------------

export async function generateCodesAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const input = generateCodesSchema.parse({ eventId: field(formData, "eventId"), count: field(formData, "count") });
    const { created } = await generateCodes(admin.rpc, getCodeSecrets(), input.eventId, input.count);
    return `${created} new voting codes generated. Export or print them below.`;
  });
}

export async function assignAllCodesAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const eventId = uuidField.parse(field(formData, "eventId"));
    const result = await admin.rpc.call<{ assigned: number; voters_without_code: number; unassigned_codes: number }>(
      "admin_assign_codes",
      { p_event_id: eventId },
    );
    return `${result.assigned} codes assigned. Voters still without a code: ${result.voters_without_code}. Unassigned codes left: ${result.unassigned_codes}.`;
  });
}

export async function assignCodeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const input = assignCodeSchema.parse({ codeId: field(formData, "codeId"), identity: field(formData, "identity") });
    const eventId = uuidField.parse(field(formData, "eventId"));
    const identity = normalizeIdentity(input.identity);
    const page = await admin.rpc.call<{ rows: { id: string; identity_number: string }[] }>("admin_list_voters", {
      p_event_id: eventId,
      p_status: "all",
      p_search: identity,
      p_limit: 20,
      p_offset: 0,
    });
    const voter = page.rows.find((r) => r.identity_number === identity);
    if (!voter) return { status: "error", message: `No registered voter with USN / faculty ID ${identity}.` };
    await admin.rpc.call("admin_set_code_assignment", { p_code_id: input.codeId, p_voter_id: voter.id });
    return `Code assigned to ${identity}.`;
  });
}

export async function unassignCodeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const { codeId } = codeActionSchema.parse({ codeId: field(formData, "codeId") });
    await admin.rpc.call("admin_set_code_assignment", { p_code_id: codeId, p_voter_id: null });
    return "Code unassigned.";
  });
}

export async function revokeCodeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const input = codeActionSchema.parse({ codeId: field(formData, "codeId"), reason: field(formData, "reason") });
    await admin.rpc.call("admin_revoke_code", { p_code_id: input.codeId, p_reason: input.reason });
    return "Code revoked. It can no longer be used.";
  });
}

export async function replaceCodeAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  return run(async (admin) => {
    const input = codeActionSchema.parse({ codeId: field(formData, "codeId"), reason: field(formData, "reason") });
    const replacement = await replaceCode(admin.rpc, getCodeSecrets(), input.codeId, input.reason);
    return `Old code revoked. Replacement ${formatCodeSerial(replacement.serial)} created; print or export it to hand out.`;
  });
}
