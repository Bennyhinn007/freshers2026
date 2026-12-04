"use client";

import { useEffect, useState } from "react";

const SESSION_KEY = "fortis2026.loader-shown";
const DURATION_MS = 2000;

/**
 * Runs during HTML parsing, before first paint: if the intro already played
 * in this tab, mark <html> so CSS hides the loader immediately. Without this,
 * every full page load (e.g. the redirect to /success) flashed the intro for
 * a frame before React hydrated.
 */
const SKIP_SCRIPT = `try{if(sessionStorage.getItem(${JSON.stringify(SESSION_KEY)})==="1")document.documentElement.setAttribute("data-fortis-intro","seen")}catch(e){}`;

/**
 * Two-second FORTIS intro, shown once per browser tab: a hairline ring draws
 * itself, the wordmark settles, a gold rule extends. Decorative only.
 */
export function FortisLoader() {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    let seen = false;
    try {
      seen = sessionStorage.getItem(SESSION_KEY) === "1";
      sessionStorage.setItem(SESSION_KEY, "1");
    } catch {
      // storage unavailable: show once per page load
    }
    const id = setTimeout(() => setVisible(false), seen ? 0 : DURATION_MS);
    return () => clearTimeout(id);
  }, []);

  if (!visible) return null;
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: SKIP_SCRIPT }} />
      <div className="fortis-loader" role="status" aria-label="Loading FORTIS 2026">
        <div className="relative grid place-items-center">
          <svg viewBox="0 0 120 120" className="absolute h-56 w-56" aria-hidden="true" fill="none">
            <circle className="fortis-loader-ring" cx="60" cy="60" r="54" stroke="#382E25" strokeOpacity="0.22" strokeWidth="0.6" />
            <circle cx="60" cy="6" r="1.4" fill="#B79858" />
          </svg>
          <div className="text-center">
            <p className="fortis-brand fortis-loader-mark text-4xl sm:text-5xl">FORTIS</p>
            <div className="fortis-loader-line" />
            <p className="mt-3 text-[0.65rem] font-semibold tracking-[0.32em] uppercase fortis-muted">The Grand Freshers · 2026</p>
          </div>
        </div>
      </div>
    </>
  );
}
