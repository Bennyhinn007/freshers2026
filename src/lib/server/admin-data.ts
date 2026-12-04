import "server-only";
import { mapAuditPage, mapCodePage, mapDashboard, mapIntegrity, mapResults, mapVoterPage } from "@/lib/domain/mappers";
import type { EventStatus } from "@/lib/domain/constants";
import type { AuditLogRow, CodeRow, DashboardData, IntegrityReport, Paged, ResultsSummary, VoterRow } from "@/lib/domain/types";
import type { AdminSession } from "./admin-auth";
import { getPrimaryEventSlug } from "./env";
import { participantPhotoUrl } from "./supabase";

/** Read models for the admin pages. All calls run as the signed-in admin. */

export const PAGE_SIZE = 50;

export async function loadDashboard(admin: AdminSession): Promise<DashboardData> {
  return mapDashboard(await admin.rpc.call("admin_get_dashboard", { p_event_slug: getPrimaryEventSlug() }));
}

export async function loadVoters(
  admin: AdminSession,
  eventId: string,
  query: { status: "all" | "voted" | "pending"; q: string; page: number },
): Promise<Paged<VoterRow>> {
  return mapVoterPage(
    await admin.rpc.call("admin_list_voters", {
      p_event_id: eventId,
      p_status: query.status,
      p_search: query.q || null,
      p_limit: PAGE_SIZE,
      p_offset: (query.page - 1) * PAGE_SIZE,
    }),
  );
}

export async function loadCodes(
  admin: AdminSession,
  eventId: string,
  query: { status: "all" | "ACTIVE" | "USED" | "REVOKED"; page: number },
): Promise<Paged<CodeRow>> {
  return mapCodePage(
    await admin.rpc.call("admin_list_codes", {
      p_event_id: eventId,
      p_status: query.status,
      p_limit: PAGE_SIZE,
      p_offset: (query.page - 1) * PAGE_SIZE,
    }),
  );
}

export async function loadResults(
  admin: AdminSession,
  eventId: string,
): Promise<{ status: EventStatus; results: ResultsSummary; integrity: IntegrityReport }> {
  const raw = await admin.rpc.call<{ status: EventStatus; results: unknown; integrity: unknown }>("admin_get_results", {
    p_event_id: eventId,
  });
  return { status: raw.status, results: mapResults(raw.results, participantPhotoUrl), integrity: mapIntegrity(raw.integrity) };
}

export async function loadAuditLogs(admin: AdminSession, eventId: string, page: number, limit = PAGE_SIZE): Promise<Paged<AuditLogRow>> {
  return mapAuditPage(
    await admin.rpc.call("admin_list_audit_logs", { p_event_id: eventId, p_limit: limit, p_offset: (page - 1) * limit }),
  );
}
