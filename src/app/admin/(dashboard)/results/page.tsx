import type { Metadata } from "next";
import { Suspense } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { AutoRefresh } from "@/components/admin/auto-refresh";
import { EventControls } from "@/components/admin/event-controls";
import { AdminLoadError } from "@/components/admin/load-error";
import { StatCard, StatGrid } from "@/components/admin/stat-card";
import { ResultsView } from "@/components/results/results-view";
import { LoadingBlock, Notice } from "@/components/site/notices";
import { PageContainer, PageTitle } from "@/components/site/page-container";
import { StatusBadge } from "@/components/site/status-badge";
import { requireAdminPage } from "@/lib/server/admin-auth";
import { loadDashboard, loadResults } from "@/lib/server/admin-data";

export const metadata: Metadata = { title: "Admin results" };

export default function AdminResultsPage() {
  return (
    <PageContainer wide>
      <PageTitle description="Aggregated counts only. Individual ballots are never available to admins.">Vote counting</PageTitle>
      <Suspense fallback={<LoadingBlock />}>
        <Results />
      </Suspense>
    </PageContainer>
  );
}

async function Results() {
  const admin = await requireAdminPage();
  let dashboard;
  let data;
  try {
    dashboard = await loadDashboard(admin);
    data = await loadResults(admin, dashboard.event.id);
  } catch (error) {
    return <AdminLoadError error={error} />;
  }
  const { event, participation } = dashboard;
  const { integrity, results } = data;

  return (
    <div className="space-y-8">
      <section className="flex flex-wrap items-center gap-3">
        <StatusBadge status={event.status} />
        {event.status === "OPEN" ? <AutoRefresh /> : null}
        <Button asChild variant="outline">
          <a href="/api/admin/results/export">Export results (CSV)</a>
        </Button>
      </section>

      {event.status === "CLOSED" ? (
        <Card>
          <CardHeader>
            <CardTitle>Publish official results</CardTitle>
            <CardDescription>After publishing, counts and winners appear on /results and /projector.</CardDescription>
          </CardHeader>
          <CardContent>
            <EventControls eventId={event.id} status={event.status} />
          </CardContent>
        </Card>
      ) : null}
      {event.status === "OPEN" ? (
        <Notice title="Voting is still open">These are live, unofficial counts. They are not visible to the public.</Notice>
      ) : null}

      <StatGrid>
        <StatCard label="Ballots" value={integrity.ballots} hint={`max ${event.maxBallots}`} />
        <StatCard label="Individual votes" value={integrity.votes} hint={`expected ${integrity.expectedVotes}`} />
        <StatCard label="Participation" value={`${participation.percent}%`} hint={`base ${participation.base}`} />
        <StatCard
          label="Integrity check"
          value={integrity.consistent ? "OK" : "MISMATCH"}
          hint={`ballots ${integrity.ballots}, identities voted ${integrity.votersVoted}, codes used ${integrity.codesUsed}, incomplete ${integrity.incompleteBallots}`}
        />
      </StatGrid>

      <ResultsView results={results} />
    </div>
  );
}
