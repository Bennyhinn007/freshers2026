import type { ReactNode } from "react";
import { FortisCrest } from "./crest";

/** Inline message for errors and event-state notices. */
export function FortisNotice({
  title,
  children,
  tone = "info",
  action,
}: {
  title: string;
  children?: ReactNode;
  tone?: "info" | "error";
  action?: ReactNode;
}) {
  const error = tone === "error";
  return (
    <div
      role={error ? "alert" : "status"}
      className={`fortis-enter relative overflow-hidden rounded-xl py-4 pr-5 pl-6 ${
        error ? "bg-[#f6ebe4] text-[var(--fx-danger)]" : "bg-[var(--fx-sand-soft)] text-[var(--fx-espresso)]"
      }`}
    >
      <span className={`absolute inset-y-0 left-0 w-1 ${error ? "bg-[var(--fx-danger)]" : "bg-[var(--fx-gold)]"}`} aria-hidden="true" />
      <p className="text-[0.95rem] font-semibold">{title}</p>
      {children ? <p className="mt-1 text-sm leading-relaxed text-[var(--fx-espresso)]/80">{children}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

/** Centred state panel (voting closed, not started, unavailable). */
export function FortisStatePanel({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="fortis-panel fortis-enter mx-auto max-w-xl px-6 py-10 text-center sm:px-10">
      <FortisCrest className="mx-auto h-10 w-10 text-[var(--fx-espresso)]" />
      <p className="fortis-heading mt-4 text-2xl">{title}</p>
      {children ? <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed fortis-muted">{children}</p> : null}
      {action ? <div className="mt-6 flex flex-wrap justify-center gap-3">{action}</div> : null}
    </div>
  );
}
