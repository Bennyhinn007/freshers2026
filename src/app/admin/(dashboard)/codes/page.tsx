import type { Metadata } from "next";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { AdminLoadError } from "@/components/admin/load-error";
import { Pagination } from "@/components/admin/pagination";
import { LoadingBlock } from "@/components/site/notices";
import { PageContainer, PageTitle } from "@/components/site/page-container";
import {
  assignAllCodesAction,
  assignCodeAction,
  generateCodesAction,
  replaceCodeAction,
  revokeCodeAction,
  unassignCodeAction,
} from "@/app/admin/actions";
import { DEFAULT_CODE_BATCH, MAX_CODE_BATCH } from "@/lib/domain/constants";
import type { CodeRow } from "@/lib/domain/types";
import { formatCodeSerial } from "@/lib/domain/voting-code";
import { requireAdminPage } from "@/lib/server/admin-auth";
import { PAGE_SIZE, loadCodes, loadDashboard } from "@/lib/server/admin-data";
import { getVoteUrl, voteQrDataUrl } from "@/lib/server/qr";
import { codeListQuerySchema } from "@/lib/validation/admin";

export const metadata: Metadata = { title: "Voting codes" };

export default function CodesPage({ searchParams }: PageProps<"/admin/codes">) {
  return (
    <PageContainer wide>
      <PageTitle description="Codes are stored as HMAC hashes. Unused codes can be exported or printed by admins; every export is audited.">
        Voting codes
      </PageTitle>
      <Suspense fallback={<LoadingBlock />}>
        <Codes searchParams={searchParams} />
      </Suspense>
    </PageContainer>
  );
}

const STATUS_VARIANT = { ACTIVE: "outline", USED: "default", REVOKED: "destructive" } as const;

function CodeActions({ code, eventId }: { code: CodeRow; eventId: string }) {
  if (code.status !== "ACTIVE") return null;
  return (
    <div className="flex flex-wrap gap-2">
      {code.assignedVoterId ? (
        <ActionForm action={unassignCodeAction} inline>
          <input type="hidden" name="codeId" value={code.id} />
          <SubmitButton size="xs" variant="outline" pendingLabel="...">
            Unassign
          </SubmitButton>
        </ActionForm>
      ) : (
        <ActionForm action={assignCodeAction} inline>
          <input type="hidden" name="codeId" value={code.id} />
          <input type="hidden" name="eventId" value={eventId} />
          <Input name="identity" placeholder="USN / faculty ID" className="h-7 w-36 text-xs" required aria-label="Assign to" />
          <SubmitButton size="xs" variant="outline" pendingLabel="...">
            Assign
          </SubmitButton>
        </ActionForm>
      )}
      <ActionForm
        action={replaceCodeAction}
        inline
        confirmMessage={`Revoke ${formatCodeSerial(code.serial)} and create a replacement for the same voter?`}
      >
        <input type="hidden" name="codeId" value={code.id} />
        <input type="hidden" name="reason" value="Replaced by admin" />
        <SubmitButton size="xs" variant="secondary" pendingLabel="...">
          Replace
        </SubmitButton>
      </ActionForm>
      <ActionForm action={revokeCodeAction} inline confirmMessage={`Revoke ${formatCodeSerial(code.serial)}? It will stop working immediately.`}>
        <input type="hidden" name="codeId" value={code.id} />
        <input type="hidden" name="reason" value="Revoked by admin" />
        <SubmitButton size="xs" variant="destructive" pendingLabel="...">
          Revoke
        </SubmitButton>
      </ActionForm>
    </div>
  );
}

async function Codes({ searchParams }: { searchParams: PageProps<"/admin/codes">["searchParams"] }) {
  const admin = await requireAdminPage();
  const query = codeListQuerySchema.parse(await searchParams);
  let dashboard;
  let page;
  try {
    dashboard = await loadDashboard(admin);
    page = await loadCodes(admin, dashboard.event.id, query);
  } catch (error) {
    return <AdminLoadError error={error} />;
  }
  const { event, codes } = dashboard;
  const editable = event.status === "DRAFT" || event.status === "OPEN";
  const voteUrl = getVoteUrl();
  const qr = await voteQrDataUrl(voteUrl);

  return (
    <div className="space-y-8">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>Generate codes</CardTitle>
            <CardDescription>
              {codes.total} created: {codes.active} unused, {codes.used} used, {codes.revoked} revoked.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {editable ? (
              <ActionForm action={generateCodesAction} confirmMessage="Generate new voting codes?">
                <input type="hidden" name="eventId" value={event.id} />
                <div className="space-y-1">
                  <Label htmlFor="count">Number of codes</Label>
                  <Input id="count" name="count" type="number" min={1} max={MAX_CODE_BATCH} defaultValue={DEFAULT_CODE_BATCH} className="w-32" />
                </div>
                <SubmitButton pendingLabel="Generating...">Generate</SubmitButton>
              </ActionForm>
            ) : (
              <p className="text-sm text-muted-foreground">Voting has closed; codes can no longer change.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Assign and distribute</CardTitle>
            <CardDescription>
              {codes.activeAssigned} unused codes assigned to voters, {codes.activeUnassigned} unassigned.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {editable ? (
              <>
                <ActionForm action={assignAllCodesAction} confirmMessage="Assign one unused code to every registered voter who has none?">
                  <input type="hidden" name="eventId" value={event.id} />
                  <SubmitButton variant="outline" pendingLabel="Assigning...">
                    Assign codes to all voters
                  </SubmitButton>
                </ActionForm>
                <form action="/api/admin/codes/export" method="post">
                  <Button type="submit" variant="outline">
                    Export unused codes (CSV)
                  </Button>
                </form>
                <Button asChild variant="outline">
                  <a href="/admin/codes/print" target="_blank" rel="noopener">
                    Print code slips
                  </a>
                </Button>
                <p className="text-xs text-muted-foreground">
                  Exports contain live voting codes. Store printed slips securely and delete downloaded files after printing.
                </p>
              </>
            ) : null}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Common voting QR code</CardTitle>
            <CardDescription className="break-all">{voteUrl}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- inline data URL */}
            <img src={qr} alt="QR code for the voting page" width={180} height={180} className="bg-white p-1" />
            <div className="flex gap-3 text-sm">
              <a href="/api/qr?format=png&download=1" className="underline">
                Download PNG
              </a>
              <a href="/api/qr?format=svg&download=1" className="underline">
                Download SVG
              </a>
            </div>
          </CardContent>
        </Card>
      </div>

      <section className="space-y-3">
        <form className="flex items-center gap-2" method="get">
          <select
            name="status"
            defaultValue={query.status}
            aria-label="Status filter"
            className="h-9 rounded-lg border border-input bg-transparent px-2 text-sm"
          >
            <option value="all">All codes</option>
            <option value="ACTIVE">Unused</option>
            <option value="USED">Used</option>
            <option value="REVOKED">Revoked</option>
          </select>
          <Button type="submit" variant="outline">
            Filter
          </Button>
        </form>
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Serial</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Assigned to</TableHead>
                <TableHead>Exported</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.rows.map((code) => (
                <TableRow key={code.id}>
                  <TableCell className="font-mono">{formatCodeSerial(code.serial)}</TableCell>
                  <TableCell>
                    <Badge variant={STATUS_VARIANT[code.status]}>{code.status === "ACTIVE" ? "Unused" : code.status === "USED" ? "Used" : "Revoked"}</Badge>
                    {code.revokedReason ? <span className="block text-xs text-muted-foreground">{code.revokedReason}</span> : null}
                  </TableCell>
                  <TableCell>
                    {code.assignedVoter ? (
                      <>
                        {code.assignedVoter.fullName}
                        <span className="block font-mono text-xs text-muted-foreground">{code.assignedVoter.identityNumber}</span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">Unassigned</span>
                    )}
                  </TableCell>
                  <TableCell className="text-xs">{code.exportedAt ? new Date(code.exportedAt).toLocaleString("en-IN") : "-"}</TableCell>
                  <TableCell>{editable ? <CodeActions code={code} eventId={event.id} /> : null}</TableCell>
                </TableRow>
              ))}
              {page.rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="text-center text-muted-foreground">
                    No codes yet.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
        <Pagination basePath="/admin/codes" page={query.page} total={page.total} pageSize={PAGE_SIZE} params={{ status: query.status }} />
      </section>
    </div>
  );
}
