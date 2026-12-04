import type { CodeStatus, EventStatus, VoterType } from "./constants";

export interface EventInfo {
  id: string;
  slug: string;
  name: string;
  college: string;
  department: string;
  status: EventStatus;
  isTest: boolean;
  allowlistRequired: boolean;
  codesRequired: boolean;
  maxBallots: number;
  usnPattern: string;
  facultyIdPattern: string;
  openedAt: string | null;
  closedAt: string | null;
  revealedAt: string | null;
}

export interface Participant {
  id: string;
  code: string;
  displayName: string;
  photoPath: string | null;
  photoUrl: string | null;
  displayOrder: number;
}

export interface Category {
  id: string;
  code: string;
  name: string;
  semester: number | null;
  displayOrder: number;
  participants: Participant[];
}

export interface PublicEvent {
  event: EventInfo;
  ballotsCast: number;
  categories: Category[];
}

export type CategoryOutcome = "NO_VOTES" | "WINNER" | "TIE";

export interface ParticipantResult {
  id: string;
  code: string;
  displayName: string;
  photoUrl: string | null;
  votes: number;
  rank: number;
  isLeader: boolean;
  isWinner: boolean;
}

export interface CategoryResult {
  id: string;
  code: string;
  name: string;
  semester: number | null;
  totalVotes: number;
  outcome: CategoryOutcome;
  leaderIds: string[];
  participants: ParticipantResult[];
}

export interface ResultsSummary {
  ballotsCast: number;
  votesCast: number;
  categories: CategoryResult[];
}

export interface IntegrityReport {
  ballots: number;
  votes: number;
  categories: number;
  expectedVotes: number;
  counter: number;
  votersVoted: number;
  codesUsed: number;
  incompleteBallots: number;
  consistent: boolean;
}

export type PublicResults =
  | { published: false; status: EventStatus }
  | { published: true; status: EventStatus; revealedAt: string; results: ResultsSummary };

export interface DashboardData {
  event: EventInfo;
  voters: { total: number; voted: number; pending: number; students: number; faculty: number };
  codes: {
    total: number;
    active: number;
    used: number;
    revoked: number;
    activeAssigned: number;
    activeUnassigned: number;
    neverExported: number;
  };
  ballotsCast: number;
  votesCast: number;
  participation: { base: number; baseSource: "registered_voters" | "issued_codes" | "max_ballots"; percent: number };
  adminEmail: string;
}

export interface VoterRow {
  id: string;
  voterType: VoterType;
  identityNumber: string;
  fullName: string;
  semester: number | null;
  source: "ALLOWLIST" | "SELF_REGISTERED";
  hasVoted: boolean;
  votedAt: string | null;
  activeCodeSerial: number | null;
}

export interface CodeRow {
  id: string;
  serial: number;
  status: CodeStatus;
  assignedVoterId: string | null;
  assignedVoter: {
    fullName: string;
    identityNumber: string;
    voterType: VoterType;
    hasVoted: boolean;
  } | null;
  usedAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  replacedByCodeId: string | null;
  exportedAt: string | null;
  createdAt: string;
}

export interface AuditLogRow {
  id: number;
  action: string;
  actorEmail: string | null;
  targetType: string | null;
  targetId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface Paged<T> {
  total: number;
  limit: number;
  offset: number;
  rows: T[];
}

/** Decrypted code ready for export or printing (admin only, never cached). */
export interface ExportedCode {
  id: string;
  serial: number;
  code: string | null;
  voter: {
    fullName: string;
    identityNumber: string;
    voterType: VoterType;
    semester: number | null;
  } | null;
}
