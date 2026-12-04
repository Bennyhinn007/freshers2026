import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { AuditLogTable } from "@/components/admin/audit-log-table";
import { AutoRefresh } from "@/components/admin/auto-refresh";
import { EventControls } from "@/components/admin/event-controls";
import { AdminLoadError } from "@/components/admin/load-error";
import { StatCard, StatGrid } from "@/components/admin/stat-card";
import { LoadingBlock } from "@/components/site/notices";
import { PageContainer, PageTitle } from "@/components/site/page-container";
import { StatusBadge } from "@/components/site/status-badge";
import { resetEventAction, updateSettingsAction } from "@/app/admin/actions";
import { requireAdminPage } from "@/lib/server/admin-auth";
import { loadAuditLogs, loadDashboard } from "@/lib/server/admin-data";
import { allowEventReset } from "@/lib/server/env";

export const metadata: Metadata = { title: "Admin dashboard" };

export default function AdminDashboardPage() {
  return (
    <PageContainer wide>
      <PageTitle>Dashboard</PageTitle>
      <Suspense fallback={<LoadingBlock />}>
        <Dashboard />
      </Suspense>
    </PageContainer>
  );
}

async function Dashboard() {
  const admin = await requireAdminPage();
  let dashboard;
  let audit;
  try {
    dashboard = await loadDashboard(admin);
    audit = await loadAuditLogs(admin, dashboard.event.id, 1, 10);
  } catch (error) {
    return <AdminLoadError error={error} />;
  }
  const { event, voters, codes, participation } = dashboard;

  return (
    <div className="space-y-8">
      <section className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="text-xl font-semibold">{event.name}</h2>
          <StatusBadge status={event.status} />
        </div>
        <p className="text-sm text-muted-foreground">
          Signed in as {dashboard.adminEmail}. Voting codes are <strong>{event.codesRequired ? "required" : "not required"}</strong>. Allowlist verification is{" "}
          <strong>{event.allowlistRequired ? "enabled" : "disabled"}</strong>. Maximum ballots: {event.maxBallots}.
        </p>
        <EventControls eventId={event.id} status={event.status} />
        {event.status === "OPEN" ? <AutoRefresh /> : null}
      </section>

      <StatGrid>
        <StatCard label="Ballots submitted" value={dashboard.ballotsCast} hint={`${dashboard.votesCast} individual votes`} />
        <StatCard
          label="Participation"
          value={`${participation.percent}%`}
          hint={`of ${participation.base} ${participation.baseSource === "registered_voters" ? "registered voters" : participation.baseSource === "issued_codes" ? "issued codes" : "maximum ballots"}`}
        />
        <StatCard label="Voted / pending" value={`${voters.voted} / ${voters.pending}`} hint={`${voters.students} students, ${voters.faculty} faculty`} />
        <StatCard
          label="Codes active / used / revoked"
          value={`${codes.active} / ${codes.used} / ${codes.revoked}`}
          hint={`${codes.activeUnassigned} active codes unassigned, ${codes.neverExported} never exported`}
        />
      </StatGrid>

      <section className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Voting rules</CardTitle>
            <CardDescription>Editable only while the event is in DRAFT.</CardDescription>
          </CardHeader>
          <CardContent>
            {event.status === "DRAFT" ? (
              <ActionForm action={updateSettingsAction}>
                <input type="hidden" name="eventId" value={event.id} />
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="allowlistRequired" defaultChecked={event.allowlistRequired} className="size-4" />
                  Require identities to match the imported eligible-voter list
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="codesRequired" defaultChecked={event.codesRequired} className="size-4" />
                  Also require a single-use voting code (voters enter name and USN only when off)
                </label>
                <div className="space-y-2">
                  <Label htmlFor="maxBallots">Maximum ballots</Label>
                  <Input id="maxBallots" name="maxBallots" type="number" min={1} max={100000} defaultValue={event.maxBallots} className="w-40" />
                </div>
                <SubmitButton>Save settings</SubmitButton>
              </ActionForm>
            ) : (
              <p className="text-sm text-muted-foreground">Voting rules are locked because voting has opened.</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Checklist before opening</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="list-decimal space-y-1 pl-5 text-sm">
              <li>
                <Link href="/admin/participants" className="underline">
                  Set participant names and photos
                </Link>
              </li>
              <li>
                <Link href="/admin/voters" className="underline">
                  Import the eligible-voter CSV
                </Link>{" "}
                ({voters.total} registered)
              </li>
              <li>
                <Link href="/admin/codes" className="underline">
                  Generate, assign and print voting codes
                </Link>{" "}
                ({codes.total} created)
              </li>
              <li>Open voting, then close it when the session ends</li>
              <li>
                <Link href="/admin/results" className="underline">
                  Check the results
                </Link>{" "}
                and publish them
              </li>
            </ol>
          </CardContent>
        </Card>
      </section>

      {allowEventReset() ? (
        <Card className="border-destructive/40">
          <CardHeader>
            <CardTitle>Demo reset</CardTitle>
            <CardDescription>
              Returns the event to DRAFT and erases every ballot, so the same USNs and faculty names can vote again. Candidate names,
              photos, settings and imported voters are kept; self-registered voters and used codes are removed. The reset is recorded in
              the audit log. Turn this off (ALLOW_EVENT_RESET=false) before the real ceremony.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ActionForm
              action={resetEventAction}
              confirmMessage={`Erase all ${dashboard.ballotsCast} ballots and return the event to DRAFT? This cannot be undone.`}
            >
              <input type="hidden" name="eventId" value={event.id} />
              <div className="space-y-2">
                <Label htmlFor="confirm">Type RESET to confirm</Label>
                <Input id="confirm" name="confirm" autoComplete="off" required className="w-40 font-mono" placeholder="RESET" />
              </div>
              <SubmitButton variant="destructive" pendingLabel="Resetting...">
                Reset event for a new demo
              </SubmitButton>
            </ActionForm>
          </CardContent>
        </Card>
      ) : null}

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">Recent activity</h2>
          <Link href="/admin/audit" className="text-sm underline">
            Full audit log
          </Link>
        </div>
        <AuditLogTable rows={audit.rows} />
      </section>
    </div>
  );
}
