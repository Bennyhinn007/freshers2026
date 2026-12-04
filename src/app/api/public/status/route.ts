import { connection } from "next/server";
import { getPrimaryEventSlug } from "@/lib/server/env";
import { logError } from "@/lib/server/log";
import { getPublicEvent, getPublicResults } from "@/lib/server/public-data";
import { jsonResponse } from "@/lib/server/request";

/**
 * Public event status for the projector view. Candidate tallies are included
 * only after the database reports the event as REVEALED.
 */
export async function GET(): Promise<Response> {
  await connection();
  try {
    const slug = getPrimaryEventSlug();
    const data = await getPublicEvent(slug);
    if (!data) return jsonResponse({ ok: false, error: "EVENT_NOT_FOUND" }, 404);
    const results = data.event.status === "REVEALED" ? await getPublicResults(slug) : null;
    return jsonResponse({
      ok: true,
      event: {
        name: data.event.name,
        college: data.event.college,
        department: data.event.department,
        status: data.event.status,
        openedAt: data.event.openedAt,
        closedAt: data.event.closedAt,
        revealedAt: data.event.revealedAt,
      },
      ballotsCast: data.ballotsCast,
      results: results && results.published ? results.results : null,
    });
  } catch (error) {
    logError("public.status_error", error);
    return jsonResponse({ ok: false, error: "SERVER_ERROR" }, 500);
  }
}
