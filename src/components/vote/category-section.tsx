"use client";

import { useRef, type KeyboardEvent } from "react";
import { CandidateCard } from "./candidate-card";
import type { BallotCategory } from "./types";

interface Props {
  category: BallotCategory;
  index: number;
  selectedId: string | undefined;
  onSelect: (participantId: string) => void;
  disabled?: boolean;
  highlightMissing?: boolean;
}

/** One category: a radiogroup of candidate cards (arrow keys move the selection). */
export function CategorySection({ category, index, selectedId, onSelect, disabled, highlightMissing }: Props) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const headingId = `cat-${category.id}`;
  const selectedIndex = category.participants.findIndex((p) => p.id === selectedId);

  const handleKey = (event: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const delta = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!delta) return;
    event.preventDefault();
    const next = (i + delta + category.participants.length) % category.participants.length;
    onSelect(category.participants[next]!.id);
    refs.current[next]?.focus();
  };

  const missing = highlightMissing && !selectedId;

  return (
    <section
      id={`section-${category.id}`}
      aria-labelledby={headingId}
      className={`fortis-panel scroll-mt-24 overflow-hidden transition-shadow ${missing ? "ring-1 ring-[var(--fx-danger)]/50" : ""}`}
    >
      <header className="border-b border-[var(--fx-hairline)] bg-[var(--fx-sand-soft)] px-4 pt-4 pb-4 sm:px-6 sm:pt-5">
        <div className="flex items-center justify-between gap-3">
          <p className="text-[0.68rem] font-semibold tracking-[0.2em] text-[var(--fx-stone)] uppercase">Category {index + 1} of 4</p>
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[0.7rem] font-semibold transition-colors ${
              selectedId
                ? "bg-[var(--fx-espresso)] text-[var(--fx-porcelain)]"
                : missing
                  ? "bg-[#f6ebe4] text-[var(--fx-danger)]"
                  : "bg-[var(--fx-porcelain)] text-[var(--fx-stone)]"
            }`}
          >
            {selectedId ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--fx-gold)]" aria-hidden="true" /> : null}
            {selectedId ? "Chosen" : missing ? "Choose one" : "Pick one"}
          </span>
        </div>
        <h2
          id={headingId}
          className="mt-2 flex items-center gap-3 text-[1.3rem] leading-[1.15] font-extrabold tracking-[0.02em] text-[var(--fx-espresso)] uppercase sm:text-[1.6rem]"
        >
          <span className="h-[1.4em] w-1 shrink-0 rounded-full bg-[var(--fx-gold)]" aria-hidden="true" />
          {category.name}
        </h2>
      </header>
      <div className="p-3 pt-4 sm:p-5 sm:pt-6">      <div role="radiogroup" aria-labelledby={headingId} className="grid grid-cols-3 gap-2 sm:gap-4">
        {category.participants.map((p, i) => (
          <CandidateCard
            key={p.id}
            name={p.displayName}
            code={p.code}
            photoUrl={p.photoUrl}
            selected={p.id === selectedId}
            dimmed={Boolean(selectedId) && p.id !== selectedId}
            disabled={disabled}
            onSelect={() => onSelect(p.id)}
            onKeyDown={(e) => handleKey(e, i)}
            tabIndex={selectedIndex === -1 ? (i === 0 ? 0 : -1) : i === selectedIndex ? 0 : -1}
            ref={(el) => {
              refs.current[i] = el;
            }}
          />
        ))}
      </div>
      </div>
    </section>
  );
}
