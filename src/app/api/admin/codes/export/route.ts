import { getAdminSession } from "@/lib/server/admin-auth";
import { codesToCsv, exportCodes } from "@/lib/server/admin-service";
import { getCodeSecrets, getPrimaryEventSlug } from "@/lib/server/env";
import { logError } from "@/lib/server/log";
import { isSameOrigin, jsonResponse, noStoreHeaders } from "@/lib/server/request";
import { RpcError } from "@/lib/server/rpc";

/**
 * POST /api/admin/codes/export - downloads all unused voting codes as CSV.
 * POST (not GET) so that it is origin-checked and never prefetched or cached;
 * every export is recorded in the audit log by the database.
 */
export async function POST(request: Request): Promise<Response> {
  if (!isSameOrigin(request.headers)) return jsonResponse({ error: "FORBIDDEN_ORIGIN" }, 403);
  const admin = await getAdminSession();
  if (!admin) return jsonResponse({ error: "NOT_AUTHORIZED" }, 401);

  try {
    const dashboard = await admin.rpc.call<{ event: { id: string } }>("admin_get_dashboard", {
      p_event_slug: getPrimaryEventSlug(),
    });
    const codes = await exportCodes(admin.rpc, getCodeSecrets(), dashboard.event.id, "export");
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    return new Response(codesToCsv(codes), {
      headers: noStoreHeaders({
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="voting-codes-${stamp}.csv"`,
      }),
    });
  } catch (error) {
    logError("admin.codes_export_error", error);
    const message = error instanceof RpcError ? error.userMessage : "Export failed.";
    return jsonResponse({ error: message }, error instanceof RpcError && error.isAuthorization ? 403 : 400);
  }
}
