import { noStoreHeaders } from "@/lib/server/request";
import { getVoteUrl, voteQrPng, voteQrSvg } from "@/lib/server/qr";

/** GET /api/qr?format=svg|png&download=1 - common voting QR code (public URL only). */
export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const format = url.searchParams.get("format") === "png" ? "png" : "svg";
  const download = url.searchParams.get("download") === "1";
  const voteUrl = getVoteUrl(url.origin);

  const disposition: Record<string, string> = download
    ? { "Content-Disposition": `attachment; filename="freshers-2026-vote-qr.${format}"` }
    : {};

  if (format === "png") {
    const png = await voteQrPng(voteUrl);
    return new Response(new Uint8Array(png), {
      headers: noStoreHeaders({ "Content-Type": "image/png", ...disposition }),
    });
  }
  const svg = await voteQrSvg(voteUrl);
  return new Response(svg, {
    headers: noStoreHeaders({ "Content-Type": "image/svg+xml; charset=utf-8", ...disposition }),
  });
}
