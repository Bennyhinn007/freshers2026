import type { Metadata } from "next";
import { Suspense } from "react";
import { AdminLoadError } from "@/components/admin/load-error";
import { PrintButton } from "@/components/admin/print-button";
import { LoadingBlock, Notice } from "@/components/site/notices";
import { PageContainer } from "@/components/site/page-container";
import { formatCodeSerial } from "@/lib/domain/voting-code";
import { requireAdminPage } from "@/lib/server/admin-auth";
import { exportCodes } from "@/lib/server/admin-service";
import { loadDashboard } from "@/lib/server/admin-data";
import { getCodeSecrets } from "@/lib/server/env";
import { getVoteUrl, voteQrDataUrl } from "@/lib/server/qr";

export const metadata: Metadata = { title: "Print voting codes" };

/** Printable slips for every unused code. Rendering this page is recorded in the audit log. */
export default function PrintCodesPage() {
  return (
    <PageContainer wide>
      <Suspense fallback={<LoadingBlock label="Preparing slips..." />}>
        <Slips />
      </Suspense>
    </PageContainer>
  );
}

async function Slips() {
  const admin = await requireAdminPage();
  let dashboard;
  let codes;
  try {
    dashboard = await loadDashboard(admin);
    codes = await exportCodes(admin.rpc, getCodeSecrets(), dashboard.event.id, "print");
  } catch (error) {
    return <AdminLoadError error={error} />;
  }
  const voteUrl = getVoteUrl();
  const qr = await voteQrDataUrl(voteUrl);

  if (codes.length === 0) return <Notice title="No unused codes to print" />;

  return (
    <div className="space-y-4">
      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm">
          {codes.length} unused codes. Keep printed slips secure; each code works only once.
        </p>
        <PrintButton />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 print:grid-cols-3">
        {codes.map((c) => (
          <div key={c.id} className="print-slip space-y-1 rounded border border-dashed p-3 text-sm">
            <p className="font-semibold">{dashboard.event.name}</p>
            <p className="text-xs">{formatCodeSerial(c.serial)}</p>
            {c.voter ? (
              <p className="text-xs">
                {c.voter.fullName} ({c.voter.identityNumber})
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">Unassigned code</p>
            )}
            <p className="font-mono text-lg font-bold tracking-wider">{c.code ?? "UNAVAILABLE"}</p>
            <div className="flex items-center gap-2">
              {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL */}
              <img src={qr} alt="" width={56} height={56} />
              <span className="text-xs break-all">{voteUrl}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
