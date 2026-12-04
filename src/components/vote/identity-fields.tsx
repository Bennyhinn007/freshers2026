"use client";

import type { VoterDetails } from "./types";

interface Props {
  value: VoterDetails;
  onChange: (value: VoterDetails) => void;
  errors: Record<string, string>;
  disabled?: boolean;
  showCode: boolean;
}

function Field({
  id,
  label,
  error,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[0.8rem] font-semibold tracking-wide text-[var(--fx-espresso)]">
        {label} <span className="text-[var(--fx-gold)]" aria-hidden="true">*</span>
      </label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-[0.82rem] font-medium text-[var(--fx-danger)]" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Voter identity: full name and USN (plus a code only if the event requires one). */
export function IdentityFields({ value, onChange, errors, disabled, showCode }: Props) {
  const set = (patch: Partial<VoterDetails>) => onChange({ ...value, ...patch });
  return (
    <div className="grid gap-4 sm:grid-cols-[1.4fr_1fr]">
      <Field id="fullName" label="Full Name" error={errors.fullName}>
        <input
          id="fullName"
          name="fullName"
          className="fortis-input"
          value={value.fullName}
          onChange={(e) => set({ fullName: e.target.value })}
          placeholder="As in college records"
          autoComplete="off"
          maxLength={120}
          required
          disabled={disabled}
          aria-invalid={Boolean(errors.fullName)}
          aria-describedby={errors.fullName ? "fullName-error" : undefined}
        />
      </Field>
      <Field id="usn" label="USN" error={errors.usn}>
        <input
          id="usn"
          name="usn"
          className="fortis-input font-medium tracking-wider uppercase placeholder:tracking-normal placeholder:normal-case"
          value={value.usn}
          onChange={(e) => set({ usn: e.target.value })}
          placeholder="e.g. 3GN23IC001"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={30}
          required
          disabled={disabled}
          aria-invalid={Boolean(errors.usn)}
          aria-describedby={errors.usn ? "usn-error" : undefined}
        />
      </Field>
      {showCode ? (
        <div className="sm:col-span-2">
          <Field id="code" label="Voting code" error={errors.code}>
            <input
              id="code"
              name="code"
              className="fortis-input font-mono tracking-[0.2em] uppercase placeholder:normal-case"
              value={value.code}
              onChange={(e) => set({ code: e.target.value.toUpperCase() })}
              placeholder="XXXX-XXXX-XXXX"
              autoComplete="off"
              spellCheck={false}
              maxLength={24}
              disabled={disabled}
              aria-invalid={Boolean(errors.code)}
            />
          </Field>
        </div>
      ) : null}
    </div>
  );
}
