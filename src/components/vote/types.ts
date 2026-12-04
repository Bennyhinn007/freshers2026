/** Voter details as typed on the ballot page. */
export interface VoterDetails {
  fullName: string;
  usn: string;
  /** Only used when an administrator has enabled voting codes for the event. */
  code: string;
}

export const EMPTY_VOTER: VoterDetails = { fullName: "", usn: "", code: "" };

/** Ballot candidates as needed by the voting UI (serialisable props). */
export interface BallotCategory {
  id: string;
  code: string;
  name: string;
  participants: { id: string; code: string; displayName: string; photoUrl: string | null }[];
}

/** Faculty members type a single dot in the USN field. */
export function isFacultyEntry(usn: string): boolean {
  return usn.trim() === ".";
}

/** Builds the API payload. Faculty are identified by name on the server. */
export function voterPayload(details: VoterDetails, includeCode: boolean): Record<string, unknown> {
  const faculty = isFacultyEntry(details.usn);
  const payload: Record<string, unknown> = {
    voterType: faculty ? "FACULTY" : "STUDENT",
    fullName: details.fullName.trim(),
    usn: faculty ? "." : details.usn.trim(),
  };
  if (includeCode && details.code.trim()) payload.code = details.code.trim();
  return payload;
}
