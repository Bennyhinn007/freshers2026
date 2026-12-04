import type { Metadata } from "next";
import Image from "next/image";
import { Suspense } from "react";
import { connection } from "next/server";
import { FortisHero } from "@/components/fortis/hero";
import { FortisStatePanel } from "@/components/fortis/notice";
import { BallotSkeleton } from "@/components/fortis/skeleton";
import type { CategoryResult } from "@/lib/domain/types";
import { candidateLabel } from "@/components/vote/labels";
import { getPrimaryEventSlug } from "@/lib/server/env";
import { logError } from "@/lib/server/log";
import { getPublicResults } from "@/lib/server/public-data";

export const metadata: Metadata = { title: "Results" };

const COLLEGE = "Guru Nanak Dev Engineering College, Bidar";
const DEPARTMENT = "CSE (IoT & Cybersecurity including Blockchain Technology)";

export default function ResultsPage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-4">
      <FortisHero compact college={COLLEGE} department={DEPARTMENT} />
      <Suspense fallback={<BallotSkeleton />}>
        <Results />
      </Suspense>
    </main>
  );
}

function WinnerCard({ category, index }: { category: CategoryResult; index: number }) {
  const leaders = category.participants.filter((p) => p.isLeader);
  return (
    <article className="fortis-panel fortis-enter overflow-hidden p-4 sm:p-5">
      <header className="flex items-baseline gap-3">
        <span className="text-3xl leading-none font-light tabular-nums text-[var(--fx-stone)]/55">{String(index + 1).padStart(2, "0")}</span>
        <h2 className="text-[1.1rem] leading-snug font-extrabold tracking-[0.02em] uppercase">{category.name}</h2>
      </header>
      {category.outcome === "NO_VOTES" ? (
        <p className="mt-4 text-sm fortis-muted">No votes were cast in this category.</p>
      ) : (
        <div className="mt-4 flex flex-wrap gap-4">
          {leaders.map((p) => {
            const l = candidateLabel(p.code, p.displayName);
            return (
            <div key={p.id} className="flex items-center gap-3">
              <div className="fortis-portrait w-20 shrink-0 ring-1 ring-[var(--fx-gold)] ring-offset-2 ring-offset-[var(--fx-porcelain)]">
                {p.photoUrl ? (
                  <Image src={p.photoUrl} alt={l.realName ?? l.label} fill unoptimized sizes="80px" className="object-cover" />
                ) : (
                  <span className="absolute inset-0 grid place-items-center text-lg font-light text-[var(--fx-stone)]">{l.number}</span>
                )}
              </div>
              <div>
                <p className="text-[0.65rem] font-semibold tracking-[0.2em] text-[var(--fx-gold)] uppercase">{category.outcome === "TIE" ? "Tied for first" : "Winner"}</p>
                <p className="text-lg leading-tight font-semibold">{l.label}</p>
                <p className="text-xs fortis-muted">
                  {l.realName ? `${l.realName} · ` : ""}
                  {p.votes} votes
                </p>
              </div>
            </div>
            );
          })}
        </div>
      )}
      <ul className="mt-5 space-y-2.5 border-t border-[var(--fx-hairline)] pt-4">
        {category.participants.map((p) => {
          const l = candidateLabel(p.code, p.displayName);
          const share = category.totalVotes ? Math.round((100 * p.votes) / category.totalVotes) : 0;
          return (
            <li key={p.id}>
              <div className="flex justify-between gap-3 text-sm">
                <span className={p.isLeader ? "font-semibold" : "fortis-muted"}>
                  {l.label}
                  {l.realName ? <span className="ml-1 text-xs text-[var(--fx-stone)]">{l.realName}</span> : null}
                </span>
                <span className="tabular-nums">
                  {p.votes} <span className="text-xs fortis-muted">· {share}%</span>
                </span>
              </div>
              <div className="fortis-progress-track mt-1.5">
                <div className="fortis-progress-fill" data-complete={p.isLeader} style={{ "--fx-progress": share / 100 } as React.CSSProperties} />
              </div>
            </li>
          );
        })}
      </ul>
    </article>
  );
}
async function Results() {
  await connection();
  let data;
  try {
    data = await getPublicResults(getPrimaryEventSlug());
  } catch (error) {
    logError("page.results_error", error);
    return <FortisStatePanel title="Results unavailable">Please reload the page in a moment.</FortisStatePanel>;
  }
  if (!data) return <FortisStatePanel title="Event not found" />;
  if (!data.published) {
    return (
      <FortisStatePanel title="Results will be revealed soon">
        {data.status === "OPEN" ? "Voting is still in progress." : "The winners will be announced on stage and published here."}
      </FortisStatePanel>
    );
  }
  return (
    <div className="space-y-4">
      <p className="text-sm fortis-muted">
        {data.results.ballotsCast} ballots · published {new Date(data.revealedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
      </p>
      <div className="grid gap-5 sm:grid-cols-2">
        {data.results.categories.map((category, index) => (
          <WinnerCard key={category.id} category={category} index={index} />
        ))}
      </div>
    </div>
  );
}
