import Link from "next/link";
import { FortisCrest } from "./crest";
import { NavLinks } from "./nav-links";

export function FortisHeader() {
  return (
    <header className="sticky top-0 z-30 border-b border-[var(--fx-hairline)] bg-[rgb(245_242_235/0.86)] backdrop-blur-md">
      <div className="mx-auto flex h-14 w-full max-w-5xl items-center justify-between px-4 sm:h-16">
        <Link href="/" className="flex items-center gap-2 text-[var(--fx-espresso)]" aria-label="FORTIS 2026 home">
          <FortisCrest className="h-7 w-7" />
          <span className="fortis-brand text-base tracking-[0.14em]">
            FORTIS <span className="fortis-gold-text">2026</span>
          </span>
        </Link>
        <NavLinks />
      </div>
    </header>
  );
}

export function FortisFooter() {
  return (
    <footer className="mt-16 bg-[var(--fx-sand)]">
      <div className="mx-auto grid w-full max-w-5xl gap-4 px-4 py-8 text-sm sm:grid-cols-[auto_1fr] sm:items-end sm:gap-10">
        <div className="flex items-center gap-3 text-[var(--fx-espresso)]">
          <FortisCrest className="h-9 w-9" />
          <div>
            <p className="fortis-brand text-base tracking-[0.14em]">FORTIS 2026</p>
            <p className="text-xs fortis-muted">The Grand Freshers</p>
          </div>
        </div>
        <p className="text-xs leading-relaxed fortis-muted sm:text-right">
          Department of CSE (IoT &amp; Cybersecurity including Blockchain Technology)
          <br />
          Guru Nanak Dev Engineering College, Bidar
        </p>
      </div>
    </footer>
  );
}
