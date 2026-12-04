import type { ReactNode } from "react";
import { FortisLineArt } from "./line-art";

/**
 * Asymmetric editorial hero. The wordmark (FORTIS 2026) is the only Cinzel text.
 * `compact` is a slimmer masthead for inner pages.
 */
export function FortisHero({
  college,
  department,
  compact,
  children,
}: {
  college: string;
  department: string;
  compact?: boolean;
  children?: ReactNode;
}) {
  if (compact) {
    return (
      <section className="fortis-stagger relative overflow-hidden pt-7 pb-6 sm:pt-10 sm:pb-8">
        <FortisLineArt className="pointer-events-none absolute -top-10 -right-16 h-56 w-auto opacity-70 sm:right-0 sm:h-64" />
        <p className="fortis-eyebrow relative">{college}</p>
        <h1 className="fortis-brand relative mt-3 text-[2.6rem] leading-none sm:text-6xl">
          FORTIS <span className="fortis-gold-text">2026</span>
        </h1>
        <div className="relative mt-3 flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
          <p className="text-base font-medium italic">The Grand Freshers</p>
          <span className="hidden h-px w-8 bg-[var(--fx-hairline-strong)] sm:block" aria-hidden="true" />
          <p className="max-w-md text-sm fortis-muted">{department}</p>
        </div>
      </section>
    );
  }

  return (
    <section className="relative grid gap-6 overflow-hidden pt-8 pb-10 sm:pt-14 md:grid-cols-[1.35fr_1fr] md:items-end md:gap-10 md:pb-16">
      <FortisLineArt className="pointer-events-none absolute -top-4 -right-32 h-80 w-auto opacity-55 md:hidden" />
      <div className="fortis-stagger relative">
        <p className="fortis-eyebrow">{college}</p>
        <h1 className="fortis-brand mt-5 text-[clamp(3.6rem,17vw,7.5rem)] leading-[0.88]">
          FORTIS
          <span className="mt-1 block fortis-gold-text">2026</span>
        </h1>
        <p className="mt-5 text-xl font-medium italic sm:text-2xl">The Grand Freshers</p>
        <p className="mt-2 max-w-md text-sm leading-relaxed fortis-muted">{department}</p>
        {children ? <div className="mt-7">{children}</div> : null}
      </div>
      <div className="relative hidden md:block">
        <FortisLineArt className="ml-auto h-[26rem] w-auto" />
        <p className="absolute right-2 bottom-3 text-right text-[0.68rem] font-semibold tracking-[0.22em] uppercase fortis-muted">
          Department of CSE
          <br />
          Freshers&rsquo; Night
        </p>
      </div>
    </section>
  );
}
