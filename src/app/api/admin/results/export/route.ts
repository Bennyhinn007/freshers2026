import { connection } from "next/server";
import { mapResults } from "@/lib/domain/mappers";
import { getAdminSession } from "@/lib/server/admin-auth";
import { resultsToCsv } from "@/lib/server/admin-service";
import { getPrimaryEventSlug } from "@/lib/server/env";
import { logError } from "@/lib/server/log";
import { jsonResponse, noStoreHeaders } from "@/lib/server/request";
import { participantPhotoUrl } from "@/lib/server/supabase";

/** GET /api/admin/results/export - category-wise results as CSV (admin only). */
export async function GET(): Promise<Response> {
  await connection();
  const admin = await getAdminSession();
  if (!admin) return jsonResponse({ error: "NOT_AUTHORIZED" }, 401);

  try {
    const dashboard = await admin.rpc.call<{ event: { id: string; name: string } }>("admin_get_dashboard", {
      p_event_slug: getPrimaryEventSlug(),
    });
    const raw = await admin.rpc.call<{ results: unknown }>("admin_get_results", { p_event_id: dashboard.event.id });
    const results = mapResults(raw.results, participantPhotoUrl);
    await admin.rpc.call("admin_record_action", {
      p_event_id: dashboard.event.id,
      p_action: "results.exported",
      p_target_type: "event",
      p_target_id: dashboard.event.id,
      p_details: { ballots_cast: results.ballotsCast },
    });
    return new Response(resultsToCsv(dashboard.event.name, results), {
      headers: noStoreHeaders({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="freshers-2026-results.csv"`,
      }),
    });
  } catch (error) {
    logError("admin.results_export_error", error);
    return jsonResponse({ error: "Export failed." }, 500);
  }
}
