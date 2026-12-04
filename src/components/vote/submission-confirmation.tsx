"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import { FortisCrest } from "@/components/fortis/crest";
import { FortisLineArt } from "@/components/fortis/line-art";
import { CONFIRMATION_STORAGE_KEY, type StoredConfirmation } from "@/lib/client/vote-api";

type Stored = StoredConfirmation & { name?: string };

function readStored(): string | null {
  try {
    return sessionStorage.getItem(CONFIRMATION_STORAGE_KEY);
  } catch {
    return null;
  }
}
const subscribe = () => () => undefined;

const CONFETTI_COLORS = ["#B79858", "#E5DED2", "#817970", "#382E25", "#D8CBB0"];
// Deterministic layout so server and client render the same markup.
const CONFETTI = Array.from({ length: 26 }, (_, i) => ({
  left: (i * 37 + 7) % 100,
  delay: ((i * 53) % 14) / 10,
  drift: ((i * 29) % 100) - 50,
  spin: 300 + ((i * 71) % 420),
  color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
  round: i % 4 === 0,
}));

/** Celebratory success screen; reads the confirmation kept in this tab only. */
export function SubmissionConfirmation() {
  // `undefined` on the server and during hydration: the browser storage has not
  // been read yet. Rendering "no submission" in that state made it flash
  // before the thank-you screen.
  const raw = useSyncExternalStore<string | null | undefined>(subscribe, readStored, () => undefined);
  if (raw === undefined) {
    return <div className="fortis-panel mx-auto h-96 max-w-2xl fortis-shimmer" aria-busy="true" aria-label="Loading confirmation" />;
  }
  let stored: Stored | null = null;
  try {
    stored = raw ? (JSON.parse(raw) as Stored) : null;
  } catch {
    stored = null;
  }

  const finish = () => {
    try {
      sessionStorage.removeItem(CONFIRMATION_STORAGE_KEY);
    } catch {
      // ignore
    }
    window.location.replace("/");
  };

  if (!stored) {
    return (
      <div className="fortis-panel fortis-enter mx-auto max-w-lg px-6 py-10 text-center">
        <FortisCrest className="mx-auto h-10 w-10" />
        <h1 className="fortis-heading mt-4 text-2xl">No submission on this device</h1>
        <p className="mt-2 text-sm fortis-muted">If you have already voted, your ballot is safely recorded.</p>
        <div className="mt-6 flex justify-center">
          <Link href="/" className="fortis-btn-ghost">
            Back to home
          </Link>
        </div>
      </div>
    );
  }

  const firstName = stored.name?.split(" ")[0];

  return (
    <div className="relative">
      <div className="pointer-events-none fixed inset-0 z-10 overflow-hidden" aria-hidden="true">
        {CONFETTI.map((c, i) => (
          <span
            key={i}
            className="fortis-confetti"
            style={
              {
                left: `${c.left}%`,
                background: c.color,
                width: c.round ? 7 : 5,
                height: c.round ? 7 : 11,
                borderRadius: c.round ? 999 : 1,
                animationDelay: `${c.delay}s`,
                "--drift": `${c.drift}px`,
                "--spin": `${c.spin}deg`,
              } as React.CSSProperties
            }
          />
        ))}
      </div>

      <div className="fortis-panel relative mx-auto max-w-2xl overflow-hidden">
        <FortisLineArt className="pointer-events-none absolute -top-16 -right-20 h-72 w-auto opacity-70" />
        <div className="fortis-stagger relative px-6 pt-10 pb-8 sm:px-10 sm:pt-12">
          <div className="fortis-pop relative grid h-16 w-16 place-items-center rounded-full bg-[var(--fx-espresso)] text-[var(--fx-porcelain)] ring-4 ring-[rgb(183_152_88/0.28)] ring-offset-4 ring-offset-[var(--fx-porcelain)]">
            <svg viewBox="0 0 24 24" className="h-7 w-7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 12.5l4.5 4.5L19 7.5" />
            </svg>
          </div>
          <p className="fortis-eyebrow mt-8">{stored.alreadyRecorded ? "Already recorded" : "Vote recorded"}</p>
          <h1 className="fortis-heading mt-3 text-[2.2rem] leading-[1.05] sm:text-5xl">
            Thank you{firstName ? `, ${firstName}` : ""}.
            <span className="mt-1 block font-medium text-[var(--fx-stone)] italic">Your ballot is sealed.</span>
          </h1>
          <p className="mt-4 max-w-md text-sm leading-relaxed fortis-muted">
            Your choices for <span className="fortis-brand text-[0.95rem] text-[var(--fx-espresso)]">FORTIS 2026</span> are stored anonymously and cannot be changed.
          </p>

          {stored.confirmation ? (
            <div className="mt-7 flex flex-wrap items-end justify-between gap-4 border-t border-[var(--fx-hairline)] pt-5">
              <div>
                <p className="text-[0.65rem] font-semibold tracking-[0.2em] text-[var(--fx-stone)] uppercase">Confirmation reference</p>
                <p className="mt-1 font-mono text-lg font-semibold tracking-[0.08em] sm:text-xl">{stored.confirmation}</p>
              </div>
              {stored.submittedAt ? (
                <p className="text-xs fortis-muted">
                  {new Date(stored.submittedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="mt-8 flex flex-col gap-3 sm:flex-row">
            <button type="button" onClick={finish} className="fortis-btn">
              Done
            </button>
            <Link href="/results" className="fortis-btn-ghost">
              Results page
            </Link>
          </div>
          <p className="mt-6 text-xs fortis-muted">Winners will be announced on stage and published on the results page.</p>
        </div>
      </div>
    </div>
  );
}
