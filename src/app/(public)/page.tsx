import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { FortisHero } from "@/components/fortis/hero";
import { FortisStatePanel } from "@/components/fortis/notice";
import { BallotSkeleton } from "@/components/fortis/skeleton";
import { getPrimaryEventSlug } from "@/lib/server/env";
import { logError } from "@/lib/server/log";
import { getPublicEvent } from "@/lib/server/public-data";
import { candidateLabel } from "@/components/vote/labels";

const COLLEGE = "Guru Nanak Dev Engineering College, Bidar";
const DEPARTMENT = "CSE (IoT & Cybersecurity including Blockchain Technology)";

const STATUS_COPY = {
  DRAFT: "Voting opens during the ceremony",
  OPEN: "Voting is now open",
  CLOSED: "Voting has closed",
  REVEALED: "Results announced",
} as const;

export default function HomePage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-4">
      <Suspense fallback={<BallotSkeleton />}>
        <Overview />
      </Suspense>
    </main>
  );
}

async function Overview() {
  await connection();
  let data;
  try {
    data = await getPublicEvent(getPrimaryEventSlug());
  } catch (error) {
    logError("page.home_error", error);
    return (
      <>
        <FortisHero college={COLLEGE} department={DEPARTMENT} />
        <FortisStatePanel title="Service unavailable">Please reload the page in a moment.</FortisStatePanel>
      </>
    );
  }
  if (!data) {
    return (
      <>
        <FortisHero college={COLLEGE} department={DEPARTMENT} />
        <FortisStatePanel title="Coming soon">The FORTIS 2026 ballot has not been set up yet.</FortisStatePanel>
      </>
    );
  }
  const { event, categories } = data;

  return (
    <>
      <FortisHero college={event.college || COLLEGE} department={event.department || DEPARTMENT}>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
          {event.status === "OPEN" ? (
            <Link href="/vote" className="fortis-btn">
              Cast your vote
            </Link>
          ) : null}
          {event.status === "REVEALED" ? (
            <Link href="/results" className="fortis-btn">
              View results
            </Link>
          ) : null}
          <span className="inline-flex items-center gap-2 text-sm font-medium">
            <span className="relative flex h-2 w-2" aria-hidden="true">
              {event.status === "OPEN" ? <span className="absolute inset-0 animate-ping rounded-full bg-[var(--fx-gold)] opacity-60" /> : null}
              <span className="relative h-2 w-2 rounded-full bg-[var(--fx-gold)]" />
            </span>
            {STATUS_COPY[event.status]}
          </span>
        </div>
      </FortisHero>

      <section aria-labelledby="nominees" className="border-t border-[var(--fx-hairline)] pt-8 sm:pt-12">
        <div className="mb-6 grid gap-2 sm:mb-8 sm:grid-cols-[1fr_auto] sm:items-end">
          <div>
            <p className="fortis-eyebrow">The nominees</p>
            <h2 id="nominees" className="fortis-heading mt-3 text-[1.9rem] leading-[1.1] sm:text-4xl">
              Four titles.
              <span className="block font-medium text-[var(--fx-stone)] italic">One unforgettable night.</span>
            </h2>
          </div>
          <p className="max-w-xs text-sm fortis-muted sm:text-right">Twelve freshers across the 3rd and 5th semesters. One vote per person, equal weight.</p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 sm:gap-5">
          {categories.map((category, i) => (
            <article key={category.id} className={`fortis-panel fortis-enter p-3 sm:p-4 ${i % 2 === 1 ? "sm:mt-10" : ""}`}>
              <header className="mb-3 flex items-baseline gap-3 px-1 pt-1">
                <span className="text-3xl leading-none font-light tabular-nums text-[var(--fx-stone)]/55">{String(i + 1).padStart(2, "0")}</span>
                <h3 className="text-[1.05rem] leading-snug font-extrabold tracking-[0.02em] uppercase">{category.name}</h3>
              </header>
              <ul className="grid grid-cols-3 gap-2">
                {category.participants.map((p) => {
                  const l = candidateLabel(p.code, p.displayName);
                  return (
                  <li key={p.id}>
                    <div className="fortis-portrait">
                      {p.photoUrl ? (
                        <Image src={p.photoUrl} alt={l.realName ?? l.label} fill unoptimized sizes="140px" className="object-cover" />
                      ) : (
                        <span className="absolute inset-0 grid place-items-center text-2xl font-light text-[var(--fx-stone)]">{l.number || l.label}</span>
                      )}
                    </div>
                    <p className="mt-2 px-0.5 text-[0.78rem] leading-tight font-semibold">{l.label}</p>
                    {l.realName ? <p className="line-clamp-1 px-0.5 text-[0.72rem] fortis-muted">{l.realName}</p> : null}
                  </li>
                  );
                })}
              </ul>
            </article>
          ))}
        </div>
      </section>

      <section aria-labelledby="how" className="mt-12 grid gap-6 rounded-2xl bg-[var(--fx-sand-soft)] px-5 py-7 sm:grid-cols-[0.8fr_2fr] sm:px-8 sm:py-9">
        <div>
          <p className="fortis-eyebrow">Ballot guide</p>
          <h2 id="how" className="fortis-heading mt-3 text-2xl">How to vote</h2>
        </div>
        <ol className="grid gap-5 sm:grid-cols-3">
          {[
            ["Identify", "Enter your full name and USN on the ballot page."],
            ["Choose", "Pick one candidate in each of the four categories."],
            ["Seal", "Review and confirm. One ballot per person; every vote counts equally."],
          ].map(([title, body], i) => (
            <li key={title} className="border-t border-[var(--fx-hairline-strong)] pt-3">
              <p className="text-sm font-semibold">
                <span className="mr-2 font-light tabular-nums text-[var(--fx-stone)]">{String(i + 1).padStart(2, "0")}</span>
                {title}
              </p>
              <p className="mt-1 text-sm leading-relaxed fortis-muted">{body}</p>
            </li>
          ))}
        </ol>
      </section>
    </>
  );
}