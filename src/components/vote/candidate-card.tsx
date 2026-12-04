"use client";

import Image from "next/image";
import type { KeyboardEvent, Ref } from "react";
import { HeartToggle } from "./heart-toggle";
import { candidateLabel } from "./labels";

interface Props {
  name: string;
  code: string;
  photoUrl: string | null;
  selected: boolean;
  dimmed: boolean;
  disabled?: boolean;
  onSelect: () => void;
  onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void;
  tabIndex?: number;
  ref?: Ref<HTMLButtonElement>;
}

/** Selectable candidate card; behaves as one radio within its category's radiogroup. */
export function CandidateCard({ name, code, photoUrl, selected, dimmed, disabled, onSelect, onKeyDown, tabIndex, ref }: Props) {
  const { label, number, realName } = candidateLabel(code, name);
  return (
    <button
      ref={ref}
      type="button"
      role="radio"
      aria-checked={selected}
      aria-label={realName ? `${label}, ${realName}` : label}
      data-selected={selected}
      data-dimmed={dimmed}
      disabled={disabled}
      tabIndex={tabIndex}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      className="fortis-card disabled:cursor-not-allowed"
    >
      <span className="fortis-portrait">
        {photoUrl ? (
          <Image src={photoUrl} alt="" fill unoptimized sizes="(max-width: 640px) 32vw, 220px" className="object-cover" />
        ) : (
          <span className="absolute bottom-2 left-3 text-3xl leading-none font-light tracking-tight text-[var(--fx-stone)] sm:bottom-3 sm:left-4 sm:text-4xl">
            {number || label}
          </span>
        )}
      </span>
      <HeartToggle checked={selected} className="fortis-card-heart" />
      <span className="flex flex-col gap-0.5 px-1">
        <span className="text-[0.8rem] leading-tight font-semibold sm:text-[0.92rem]">{label}</span>
        {realName ? <span className="line-clamp-1 text-[0.75rem] leading-tight fortis-muted sm:text-sm">{realName}</span> : null}
      </span>
      <span className="sr-only">{selected ? "Selected" : ""}</span>
    </button>
  );
}
