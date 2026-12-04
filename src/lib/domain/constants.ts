export const VOTER_TYPES = ["STUDENT", "FACULTY"] as const;
export type VoterType = (typeof VOTER_TYPES)[number];

export const EVENT_STATUSES = ["DRAFT", "OPEN", "CLOSED", "REVEALED"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const CODE_STATUSES = ["ACTIVE", "USED", "REVOKED"] as const;
export type CodeStatus = (typeof CODE_STATUSES)[number];

export const SEMESTERS = [1, 2, 3, 4, 5, 6, 7, 8] as const;

/** Applied to the normalised identity (upper-case, alphanumeric only). */
export const DEFAULT_USN_PATTERN = "^[1-4][A-Z]{2}[0-9]{2}[A-Z]{2,3}[0-9]{3}$";
/** Faculty are identified by their normalised full name (or a legacy faculty ID). */
export const DEFAULT_FACULTY_ID_PATTERN = "^[A-Z0-9]{2,120}$";

export const DEFAULT_EVENT_SLUG = "freshers-2026";
export const DEFAULT_CODE_BATCH = 180;
export const MAX_CODE_BATCH = 1000;

export const EVENT_STATUS_LABELS: Record<EventStatus, string> = {
  DRAFT: "Draft (voting not open yet)",
  OPEN: "Voting open",
  CLOSED: "Voting closed",
  REVEALED: "Results published",
};

/** Allowed forward transitions: DRAFT -> OPEN -> CLOSED -> REVEALED. */
export const NEXT_EVENT_STATUS: Record<EventStatus, EventStatus | null> = {
  DRAFT: "OPEN",
  OPEN: "CLOSED",
  CLOSED: "REVEALED",
  REVEALED: null,
};
