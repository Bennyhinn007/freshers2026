/**
 * Public-facing candidate labels. Candidate codes (5M1, 3F2, ...) stay the
 * backend identifiers; voters see "Fifth Semester Male #1" etc. instead.
 */
const SEMESTER_WORDS: Record<string, string> = { "3": "Third", "5": "Fifth" };
const GENDER_WORDS: Record<string, string> = { M: "Male", F: "Female" };

export interface CandidateLabel {
  /** e.g. "Fifth Semester Male #1" */
  label: string;
  /** e.g. "#1" */
  number: string;
  /** Admin-entered real name, when it is not just the placeholder code. */
  realName: string | null;
}

export function candidateLabel(code: string, displayName: string): CandidateLabel {
  const match = /^([35])([MF])(\d+)$/.exec(code.trim().toUpperCase());
  const name = displayName.trim();
  const realName = name && name.toUpperCase() !== code.trim().toUpperCase() ? name : null;
  if (!match) return { label: realName ?? code, number: "", realName: null };
  const [, semester, gender, n] = match;
  return {
    label: `${SEMESTER_WORDS[semester!]} Semester ${GENDER_WORDS[gender!]} #${n}`,
    number: `#${n}`,
    realName,
  };
}
