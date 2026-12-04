import "server-only";
import QRCode from "qrcode";
import { getAppUrl } from "./env";

/** The common QR code that every voter scans: it only encodes the /vote URL. */
export function getVoteUrl(requestOrigin?: string): string {
  const base = getAppUrl() ?? requestOrigin ?? "http://localhost:3000";
  return `${base.replace(/\/+$/, "")}/vote`;
}

export async function voteQrSvg(url: string): Promise<string> {
  return QRCode.toString(url, { type: "svg", margin: 2, errorCorrectionLevel: "M" });
}

export async function voteQrDataUrl(url: string): Promise<string> {
  const svg = await voteQrSvg(url);
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

export async function voteQrPng(url: string): Promise<Buffer> {
  return QRCode.toBuffer(url, { type: "png", width: 1024, margin: 2, errorCorrectionLevel: "M" });
}
