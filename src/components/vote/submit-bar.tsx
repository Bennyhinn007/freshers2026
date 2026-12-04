"use client";

interface Props {
  done: number;
  total: number;
  pending: boolean;
  disabled?: boolean;
  onSubmit: () => void;
}

/** Sticky bottom bar with voting progress (x/4) and the Submit Vote button. */
export function SubmitBar({ done, total, pending, disabled, onSubmit }: Props) {
  const percent = total ? Math.round((done / total) * 100) : 0;
  const complete = total > 0 && done === total;
  return (
    <div className="sticky bottom-0 z-20 -mx-4 mt-6 border-t border-[var(--fx-hairline)] bg-[rgb(245_242_235/0.97)] px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:mx-0 sm:mb-4 sm:rounded-2xl sm:border sm:bg-[rgb(252_251_248/0.97)] sm:shadow-[var(--fx-shadow-lift)]">
      <div className="mx-auto flex max-w-5xl items-center gap-4">
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <span className="text-[0.7rem] font-semibold tracking-[0.18em] text-[var(--fx-stone)] uppercase">Progress</span>
            <span className="text-sm font-semibold tabular-nums" aria-live="polite">
              <span className="text-lg">{done}</span>
              <span className="text-[var(--fx-stone)]">/{total}</span>
            </span>
          </div>
          <div
            className="fortis-progress-track"
            role="progressbar"
            aria-label="Categories completed"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
          >
            <div className="fortis-progress-fill" data-complete={complete} style={{ "--fx-progress": percent / 100 } as React.CSSProperties} />
          </div>
        </div>
        <button type="button" className="fortis-btn shrink-0 px-5 sm:px-7" onClick={onSubmit} disabled={pending || disabled}>
          {pending ? "Checking..." : "Submit Vote"}
        </button>
      </div>
    </div>
  );
}
