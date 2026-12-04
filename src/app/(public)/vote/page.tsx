import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { FortisHero } from "@/components/fortis/hero";
import { FortisStatePanel } from "@/components/fortis/notice";
import { BallotSkeleton } from "@/components/fortis/skeleton";
import { VoteFlow } from "@/components/vote/vote-flow";
import type { BallotCategory } from "@/components/vote/types";
import { getPrimaryEventSlug } from "@/lib/server/env";
import { logError } from "@/lib/server/log";
import { getPublicEvent } from "@/lib/server/public-data";

export const metadata: Metadata = { title: "Vote" };

const COLLEGE = "Guru Nanak Dev Engineering College, Bidar";
const DEPARTMENT = "CSE (IoT & Cybersecurity including Blockchain Technology)";

export default function VotePage() {
  return (
    <main className="mx-auto w-full max-w-5xl px-4">
      <Suspense fallback={<BallotSkeleton />}>
        <Ballot />
      </Suspense>
    </main>
  );
}

async function Ballot() {
  await connection();
  let data;
  try {
    data = await getPublicEvent(getPrimaryEventSlug());
  } catch (error) {
    logError("page.vote_error", error);
    return (
      <>
        <FortisHero compact college={COLLEGE} department={DEPARTMENT} />
        <FortisStatePanel title="Voting is temporarily unavailable" action={<Link href="/vote" className="fortis-btn">Try again</Link>}>
          We could not reach the voting service. Please wait a moment and reload this page.
        </FortisStatePanel>
      </>
    );
  }
  if (!data) {
    return (
      <>
        <FortisHero compact college={COLLEGE} department={DEPARTMENT} />
        <FortisStatePanel title="Event not found">The ballot has not been set up yet.</FortisStatePanel>
      </>
    );
  }

  const { event } = data;
  const hero = <FortisHero compact college={event.college || COLLEGE} department={event.department || DEPARTMENT} />;

  if (event.status !== "OPEN") {
    const copy = {
      DRAFT: { title: "Voting opens soon", body: "The ballot will open during the ceremony. Please check back when the organisers announce it." },
      CLOSED: { title: "Voting is closed", body: "Thank you to everyone who voted. Results will be announced shortly." },
      REVEALED: { title: "Voting is closed", body: "The official results have been announced." },
    }[event.status];
    return (
      <>
        {hero}
        <FortisStatePanel
          title={copy.title}
          action={
            event.status === "REVEALED" ? (
              <Link href="/results" className="fortis-btn">
                View results
              </Link>
            ) : (
              <Link href="/" className="fortis-btn-ghost">
                Back to home
              </Link>
            )
          }
        >
          {copy.body}
        </FortisStatePanel>
      </>
    );
  }

  const categories: BallotCategory[] = data.categories.map((c) => ({
    id: c.id,
    code: c.code,
    name: c.name,
    participants: c.participants.map((p) => ({ id: p.id, code: p.code, displayName: p.displayName, photoUrl: p.photoUrl })),
  }));

  return (
    <>
      {hero}
      <ol className="mb-5 grid grid-cols-3 gap-2 border-y border-[var(--fx-hairline)] py-3 text-[0.72rem] leading-snug fortis-muted sm:mb-6 sm:text-sm">
        <li><span className="mr-1 font-semibold text-[var(--fx-espresso)]">01</span> Your details</li>
        <li><span className="mr-1 font-semibold text-[var(--fx-espresso)]">02</span> One pick per category</li>
        <li><span className="mr-1 font-semibold text-[var(--fx-espresso)]">03</span> Confirm &amp; submit</li>
      </ol>
      <VoteFlow categories={categories} usnPattern={event.usnPattern} codesRequired={event.codesRequired} />
    </>
  );
}
