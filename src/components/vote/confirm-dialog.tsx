"use client";

import { useEffect, useRef } from "react";
import { candidateLabel } from "./labels";
import type { BallotCategory } from "./types";

interface Props {
  open: boolean;
  voterName: string;
  categories: BallotCategory[];
  selections: Record<string, string>;
  pending: boolean;
  statusMessage: string | null;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}

/** Final review before the irreversible submission. */
export function ConfirmDialog({ open, voterName, categories, selections, pending, statusMessage, error, onConfirm, onCancel }: Props) {
  const confirmRef = useRef<HTMLButtonElement>(null);

  // Latest values for the key handler, so the open/close effect below runs only
  // when the dialog opens or closes (previously it re-ran whenever `pending`
  // changed, which moved focus behind the dialog mid-submit).
  const pendingRef = useRef(pending);
  const onCancelRef = useRef(onCancel);
  useEffect(() => {
    pendingRef.current = pending;
    onCancelRef.current = onCancel;
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    confirmRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pendingRef.current) onCancelRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener("keydown", onKey);
      previous?.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;

  return (
    <div className="fortis-backdrop" onClick={() => !pending && onCancel()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-title"
        aria-describedby="confirm-desc"
        className="fortis-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="space-y-5 p-6 sm:p-8">
          <div className="mx-auto h-1 w-10 rounded-full bg-[var(--fx-sand)] sm:hidden" aria-hidden="true" />
          <div>
            <p className="fortis-eyebrow">Final confirmation</p>
            <h2 id="confirm-title" className="fortis-heading mt-3 text-[1.6rem] leading-tight">
              Seal your ballot?
            </h2>
            <p id="confirm-desc" className="mt-2 text-sm leading-relaxed text-[var(--fx-stone)]">
              Voting as <strong className="font-semibold text-[var(--fx-espresso)]">{voterName}</strong>. Once submitted, your choices cannot be changed.
            </p>
          </div>

          <ol className="divide-y divide-[var(--fx-hairline)] border-y border-[var(--fx-hairline)]">
            {categories.map((category, i) => {
              const choice = category.participants.find((p) => p.id === selections[category.id]);
              const label = choice ? candidateLabel(choice.code, choice.displayName) : null;
              return (
                <li key={category.id} className="flex items-center gap-3 py-3">
                  <span className="w-6 text-sm font-light tabular-nums text-[var(--fx-stone)]">{String(i + 1).padStart(2, "0")}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[0.72rem] font-bold tracking-[0.06em] text-[var(--fx-espresso)] uppercase">{category.name}</span>
                    <span className="block truncate text-[0.95rem] font-semibold">{label?.label ?? "-"}</span>
                    {label?.realName ? <span className="block truncate text-xs text-[var(--fx-stone)]">{label.realName}</span> : null}
                  </span>
                </li>
              );
            })}
          </ol>
          {error ? (
            <p role="alert" className="rounded-xl bg-[#f6ebe4] px-4 py-3 text-sm text-[var(--fx-danger)]">
              {error}
            </p>
          ) : null}
          {statusMessage ? (
            <p role="status" className="text-center text-sm text-[var(--fx-stone)]">
              {statusMessage}
            </p>
          ) : null}

          <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
            <button type="button" className="fortis-btn-ghost" onClick={onCancel} disabled={pending}>
              Review again
            </button>
            <button ref={confirmRef} type="button" className="fortis-btn" onClick={onConfirm} disabled={pending}>
              {pending ? "Submitting..." : "Confirm & Submit"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
