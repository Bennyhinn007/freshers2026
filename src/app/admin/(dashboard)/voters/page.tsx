import type { Metadata } from "next";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { AdminLoadError } from "@/components/admin/load-error";
import { Pagination } from "@/components/admin/pagination";
import { LoadingBlock } from "@/components/site/notices";
import { PageContainer, PageTitle } from "@/components/site/page-container";
import { importVotersAction, removeVoterAction } from "@/app/admin/actions";
import { formatCodeSerial } from "@/lib/domain/voting-code";
import { requireAdminPage } from "@/lib/server/admin-auth";
import { PAGE_SIZE, loadDashboard, loadVoters } from "@/lib/server/admin-data";
import { voterListQuerySchema } from "@/lib/validation/admin";

export const metadata: Metadata = { title: "Voters" };

export default function VotersPage({ searchParams }: PageProps<"/admin/voters">) {
  return (
    <PageContainer wide>
      <PageTitle description="Eligible voters, and whether each identity has voted. Ballot choices are never shown here.">
        Voters
      </PageTitle>
      <Suspense fallback={<LoadingBlock />}>
        <Voters searchParams={searchParams} />
      </Suspense>
    </PageContainer>
  );
}

async function Voters({ searchParams }: { searchParams: PageProps<"/admin/voters">["searchParams"] }) {
  const admin = await requireAdminPage();
  const query = voterListQuerySchema.parse(await searchParams);
  let dashboard;
  let page;
  try {
    dashboard = await loadDashboard(admin);
    page = await loadVoters(admin, dashboard.event.id, query);
  } catch (error) {
    return <AdminLoadError error={error} />;
  }
  const { event, voters } = dashboard;
  const canEdit = event.status === "DRAFT" || event.status === "OPEN";

  return (
    <div className="space-y-8">
      <Card>
        <CardHeader>
          <CardTitle>Import eligible voters</CardTitle>
          <CardDescription>
            CSV columns: <code>full_name, usn, faculty_id, semester</code> (optional <code>voter_type</code>). Students need a
            USN (semester optional); for faculty put a single dot in the usn column, and they are matched by full name. Re-importing updates names of voters who have not voted.{" "}
            <a href="/templates/eligible-voters-template.csv" download className="underline">
              Download the template
            </a>
            .
          </CardDescription>
        </CardHeader>
        <CardContent>
          {canEdit ? (
            <ActionForm action={importVotersAction}>
              <input type="hidden" name="eventId" value={event.id} />
              <Input type="file" name="file" accept=".csv,text/csv" required className="max-w-sm" />
              <SubmitButton pendingLabel="Importing...">Import CSV</SubmitButton>
            </ActionForm>
          ) : (
            <p className="text-sm text-muted-foreground">Voting has closed; the voter list is final.</p>
          )}
        </CardContent>
      </Card>

      <section className="space-y-3">
        <p className="text-sm">
          {voters.total} registered: <strong>{voters.voted}</strong> voted, <strong>{voters.pending}</strong> pending.
        </p>
        <form className="flex flex-wrap items-end gap-2" method="get">
          <select
            name="status"
            defaultValue={query.status}
            aria-label="Status filter"
            className="h-9 rounded-lg border border-input bg-transparent px-2 text-sm"
          >
            <option value="all">All</option>
            <option value="voted">Voted</option>
            <option value="pending">Pending</option>
          </select>
          <Input name="q" defaultValue={query.q} placeholder="Search name, USN or faculty ID" className="max-w-xs" />
          <Button type="submit" variant="outline">
            Filter
          </Button>
        </form>

        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>USN / Faculty ID</TableHead>
                <TableHead>Sem</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Active code</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.rows.map((v) => (
                <TableRow key={v.id}>
                  <TableCell>
                    {v.fullName}
                    {v.source === "SELF_REGISTERED" ? <span className="block text-xs text-muted-foreground">self-registered</span> : null}
                  </TableCell>
                  <TableCell>{v.voterType === "STUDENT" ? "Student" : "Faculty"}</TableCell>
                  <TableCell className="font-mono">{v.identityNumber}</TableCell>
                  <TableCell>{v.semester ?? "-"}</TableCell>
                  <TableCell>
                    {v.hasVoted ? <Badge>Voted</Badge> : <Badge variant="outline">Pending</Badge>}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{v.activeCodeSerial ? formatCodeSerial(v.activeCodeSerial) : "-"}</TableCell>
                  <TableCell>
                    {!v.hasVoted && canEdit ? (
                      <ActionForm action={removeVoterAction} inline confirmMessage={`Remove ${v.fullName} from the voter list?`}>
                        <input type="hidden" name="voterId" value={v.id} />
                        <SubmitButton size="xs" variant="ghost" pendingLabel="...">
                          Remove
                        </SubmitButton>
                      </ActionForm>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
              {page.rows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground">
                    No voters match.
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
          </Table>
        </div>
        <Pagination
          basePath="/admin/voters"
          page={query.page}
          total={page.total}
          pageSize={PAGE_SIZE}
          params={{ status: query.status, q: query.q }}
        />
      </section>
    </div>
  );
}
