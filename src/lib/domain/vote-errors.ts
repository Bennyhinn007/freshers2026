export const VOTE_ERROR_CODES = [
  "INVALID_REQUEST",
  "FORBIDDEN_ORIGIN",
  "EVENT_NOT_FOUND",
  "EVENT_NOT_OPEN",
  "INVALID_VOTER_TYPE",
  "INVALID_NAME",
  "INVALID_USN",
  "INVALID_SEMESTER",
  "INVALID_FACULTY_ID",
  "INVALID_CODE",
  "NOT_ELIGIBLE",
  "IDENTITY_MISMATCH",
  "ALREADY_VOTED",
  "CODE_ALREADY_USED",
  "CODE_NOT_FOR_IDENTITY",
  "INVALID_BALLOT",
  "BALLOT_LIMIT_REACHED",
  "RATE_LIMITED",
  "SERVER_BUSY",
  "SERVER_ERROR",
] as const;

export type VoteErrorCode = (typeof VOTE_ERROR_CODES)[number];

export function isVoteErrorCode(value: unknown): value is VoteErrorCode {
  return typeof value === "string" && (VOTE_ERROR_CODES as readonly string[]).includes(value);
}

const NOT_ON_LIST =
  "These details do not match the registered voter list. Please contact the organisers.";

export const VOTE_ERROR_MESSAGES: Record<VoteErrorCode, string> = {
  INVALID_REQUEST: "Some details are missing or invalid. Please check the form.",
  FORBIDDEN_ORIGIN: "This request was blocked. Please reload the page and try again.",
  EVENT_NOT_FOUND: "This voting event could not be found.",
  EVENT_NOT_OPEN: "Voting is not open right now.",
  INVALID_VOTER_TYPE: "Choose whether you are a student or a faculty member.",
  INVALID_NAME: "Enter your full name (2 to 120 characters).",
  INVALID_USN: "Enter a valid USN, for example 3GN23IC001.",
  INVALID_SEMESTER: "Select your semester.",
  INVALID_FACULTY_ID: "Enter a valid faculty ID.",
  INVALID_CODE: "This voting code is not valid. Check it and try again.",
  NOT_ELIGIBLE: NOT_ON_LIST,
  IDENTITY_MISMATCH: NOT_ON_LIST,
  ALREADY_VOTED: "A ballot has already been submitted for this USN or faculty ID.",
  CODE_ALREADY_USED: "This voting code has already been used.",
  CODE_NOT_FOR_IDENTITY: "This voting code was issued to someone else.",
  INVALID_BALLOT: "Choose exactly one candidate in every category.",
  BALLOT_LIMIT_REACHED: "The maximum number of ballots for this event has been reached.",
  RATE_LIMITED: "Too many attempts. Please wait a few minutes and try again.",
  SERVER_BUSY:
    "The server is busy. Please retry. If your ballot was already recorded, you will see the same confirmation.",
  SERVER_ERROR: "Something went wrong. Please try again.",
};

export const VOTE_ERROR_HTTP_STATUS: Record<VoteErrorCode, number> = {
  INVALID_REQUEST: 400,
  FORBIDDEN_ORIGIN: 403,
  EVENT_NOT_FOUND: 404,
  EVENT_NOT_OPEN: 409,
  INVALID_VOTER_TYPE: 422,
  INVALID_NAME: 422,
  INVALID_USN: 422,
  INVALID_SEMESTER: 422,
  INVALID_FACULTY_ID: 422,
  INVALID_CODE: 403,
  NOT_ELIGIBLE: 403,
  IDENTITY_MISMATCH: 403,
  ALREADY_VOTED: 409,
  CODE_ALREADY_USED: 409,
  CODE_NOT_FOR_IDENTITY: 403,
  INVALID_BALLOT: 422,
  BALLOT_LIMIT_REACHED: 409,
  RATE_LIMITED: 429,
  SERVER_BUSY: 503,
  SERVER_ERROR: 500,
};

/** Outcomes that count towards the "failed attempts" rate limits. */
export const FAILURE_COUNTED_ERRORS: ReadonlySet<VoteErrorCode> = new Set<VoteErrorCode>([
  "INVALID_REQUEST",
  "INVALID_USN",
  "INVALID_FACULTY_ID",
  "INVALID_CODE",
  "NOT_ELIGIBLE",
  "IDENTITY_MISMATCH",
  "ALREADY_VOTED",
  "CODE_ALREADY_USED",
  "CODE_NOT_FOR_IDENTITY",
]);

/** Outcomes where retrying the same request later may succeed. */
export const RETRYABLE_ERRORS: ReadonlySet<VoteErrorCode> = new Set<VoteErrorCode>([
  "SERVER_BUSY",
  "SERVER_ERROR",
]);
