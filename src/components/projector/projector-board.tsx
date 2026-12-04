"use client";

import { useEffect, useState } from "react";
import { EVENT_STATUS_LABELS, type EventStatus } from "@/lib/domain/constants";
import type { ResultsSummary } from "@/lib/domain/types";

interface ProjectorStatus {
  event: { name: string; college: string; department: string; status: EventStatus };
  ballotsCast: number;
  results: ResultsSummary | null;
}

const POLL_MS = 5000;

/** Large-format status display. Polls the public status endpoint; tallies only arrive once REVEALED. */
export function ProjectorBoard({ initial, qrSrc, voteUrl }: { initial: ProjectorStatus; qrSrc: string; voteUrl: string }) {
  const [data, setData] = useState<ProjectorStatus>(initial);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      try {
        const response = await fetch("/api/public/status", { cache: "no-store" });
        const body = await response.json();
        if (!cancelled && body?.ok) {
          setData({ event: body.event, ballotsCast: body.ballotsCast, results: body.results });
          setStale(false);
        }
      } catch {
        if (!cancelled) setStale(true);
      }
    };
    const id = setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  const { event, ballotsCast, results } = data;

  return (
    <div className="flex min-h-screen flex-col gap-8 p-6 sm:p-10">
      <header className="space-y-1 text-center">
        <p className="text-lg text-muted-foreground">{event.college}</p>
        <h1 className="text-4xl font-bold sm:text-6xl">{event.name}</h1>
        <p className="text-lg">{event.department}</p>
      </header>

      <section className="text-center">
        <p className="text-2xl font-semibold sm:text-3xl">{EVENT_STATUS_LABELS[event.status]}</p>
        {event.status !== "DRAFT" ? (
          <p className="mt-2 text-5xl font-bold tabular-nums sm:text-7xl">
            {ballotsCast}
            <span className="ml-3 text-2xl font-normal text-muted-foreground">ballots</span>
          </p>
        ) : null}
        {stale ? <p className="mt-2 text-sm text-muted-foreground">Connection lost, retrying...</p> : null}
      </section>

      {event.status === "OPEN" ? (
        <section className="flex flex-col items-center gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element -- same-origin SVG from /api/qr */}
          <img src={qrSrc} alt="QR code linking to the voting page" width={320} height={320} className="bg-white p-2" />
          <p className="font-mono text-xl">{voteUrl}</p>
        </section>
      ) : null}

      {event.status === "REVEALED" && results ? (
        <section className="mx-auto grid w-full max-w-5xl gap-6 sm:grid-cols-2">
          {results.categories.map((category) => {
            const leaders = category.participants.filter((p) => p.isLeader);
            return (
              <div key={category.id} className="rounded-xl border p-6 text-center">
                <p className="text-lg text-muted-foreground">{category.name}</p>
                {category.outcome === "WINNER" ? (
                  <p className="mt-2 text-3xl font-bold">{leaders[0]?.displayName}</p>
                ) : null}
                {category.outcome === "TIE" ? (
                  <p className="mt-2 text-2xl font-bold">Tie: {leaders.map((p) => p.displayName).join(" / ")}</p>
                ) : null}
                {category.outcome === "NO_VOTES" ? <p className="mt-2 text-2xl">No votes</p> : null}
                <ul className="mt-4 space-y-1 text-left">
                  {category.participants.map((p) => (
                    <li key={p.id} className="flex justify-between tabular-nums">
                      <span>{p.displayName}</span>
                      <span>{p.votes}</span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </section>
      ) : null}
    </div>
  );
}
