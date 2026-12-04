import type { Metadata } from "next";
import { Suspense } from "react";
import { z } from "zod";
import { AuditLogTable } from "@/components/admin/audit-log-table";
import { AdminLoadError } from "@/components/admin/load-error";
import { Pagination } from "@/components/admin/pagination";
import { LoadingBlock } from "@/components/site/notices";
import { PageContainer, PageTitle } from "@/components/site/page-container";
import { requireAdminPage } from "@/lib/server/admin-auth";
import { PAGE_SIZE, loadAuditLogs, loadDashboard } from "@/lib/server/admin-data";

export const metadata: Metadata = { title: "Audit log" };

const querySchema = z.object({ page: z.coerce.number().int().min(1).max(10000).catch(1) });

export default function AuditPage({ searchParams }: PageProps<"/admin/audit">) {
  return (
    <PageContainer wide>
      <PageTitle description="Append-only record of administrative actions. Votes are not logged here.">Audit log</PageTitle>
      <Suspense fallback={<LoadingBlock />}>
        <Audit searchParams={searchParams} />
      </Suspense>
    </PageContainer>
  );
}

async function Audit({ searchParams }: { searchParams: PageProps<"/admin/audit">["searchParams"] }) {
  const admin = await requireAdminPage();
  const { page } = querySchema.parse(await searchParams);
  let logs;
  try {
    const dashboard = await loadDashboard(admin);
    logs = await loadAuditLogs(admin, dashboard.event.id, page);
  } catch (error) {
    return <AdminLoadError error={error} />;
  }
  return (
    <div className="space-y-4">
      <AuditLogTable rows={logs.rows} />
      <Pagination basePath="/admin/audit" page={page} total={logs.total} pageSize={PAGE_SIZE} params={{}} />
    </div>
  );
}
