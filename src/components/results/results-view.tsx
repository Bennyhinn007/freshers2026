import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ParticipantPhoto } from "@/components/candidates/participant-photo";
import type { CategoryResult, ResultsSummary } from "@/lib/domain/types";

function OutcomeBadge({ category }: { category: CategoryResult }) {
  if (category.outcome === "NO_VOTES") return <Badge variant="outline">No votes</Badge>;
  if (category.outcome === "TIE") return <Badge variant="destructive">Tie for first place</Badge>;
  return <Badge>Winner decided</Badge>;
}

export function CategoryResultCard({ category }: { category: CategoryResult }) {
  const leaders = category.participants.filter((p) => p.isLeader);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center justify-between gap-2">
          <span>{category.name}</span>
          <OutcomeBadge category={category} />
        </CardTitle>
        <CardDescription>
          {category.outcome === "WINNER" && leaders[0] ? `Winner: ${leaders[0].displayName}` : null}
          {category.outcome === "TIE" ? `Tied: ${leaders.map((p) => p.displayName).join(", ")}` : null}
          {category.outcome === "NO_VOTES" ? "No votes were cast in this category." : null}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-12">Rank</TableHead>
              <TableHead>Participant</TableHead>
              <TableHead className="text-right">Votes</TableHead>
              <TableHead className="text-right">Share</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {category.participants.map((p) => (
              <TableRow key={p.id}>
                <TableCell>{category.outcome === "NO_VOTES" ? "-" : p.rank}</TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <ParticipantPhoto name={p.displayName} url={p.photoUrl} size={32} />
                    <span>
                      {p.displayName} <span className="text-xs text-muted-foreground">({p.code})</span>
                    </span>
                    {p.isWinner ? <Badge>Winner</Badge> : null}
                    {category.outcome === "TIE" && p.isLeader ? <Badge variant="destructive">Tied</Badge> : null}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">{p.votes}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {category.totalVotes > 0 ? `${((100 * p.votes) / category.totalVotes).toFixed(1)}%` : "-"}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

export function ResultsView({ results }: { results: ResultsSummary }) {
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {results.ballotsCast} ballots, {results.votesCast} individual votes.
      </p>
      {results.categories.map((category) => (
        <CategoryResultCard key={category.id} category={category} />
      ))}
    </div>
  );
}
