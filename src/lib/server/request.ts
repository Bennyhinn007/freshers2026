import "server-only";
import { getAppUrl } from "./env";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
};

export function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...NO_STORE_HEADERS, ...extraHeaders },
  });
}

export function noStoreHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { ...NO_STORE_HEADERS, ...extra };
}

/**
 * Client IP for rate limiting. On Vercel these headers are set by the edge
 * network and cannot be forged by clients. Behind other proxies, make sure the
 * proxy overwrites X-Forwarded-For.
 */
export function getClientIp(headers: Headers): string {
  const vercel = headers.get("x-vercel-forwarded-for");
  if (vercel) return vercel.split(",")[0]!.trim();
  const realIp = headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return "unknown";
}

/**
 * CSRF / origin protection for state-changing requests. Requires an Origin
 * header (all browsers send it on POST) whose host matches the request host or
 * the configured public app URL.
 */
export function isSameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  if (!origin || origin === "null") return false;

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }

  const requestHost = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0]!.trim().toLowerCase();
  if (requestHost && originHost === requestHost) return true;

  const appUrl = getAppUrl();
  if (appUrl) {
    try {
      if (new URL(appUrl).host.toLowerCase() === originHost) return true;
    } catch {
      // ignore malformed config
    }
  }

  return false;
}

export class RequestBodyError extends Error {}

/** Reads a small JSON body; rejects wrong content types and oversized payloads. */
export async function readJsonBody(request: Request, maxBytes = 8 * 1024): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new RequestBodyError("Expected application/json");
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) throw new RequestBodyError("Body too large");
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw new RequestBodyError("Body too large");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new RequestBodyError("Invalid JSON");
  }
}
