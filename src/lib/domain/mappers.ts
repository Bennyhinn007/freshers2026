/**
 * Maps the snake_case JSON returned by the database functions to the
 * camelCase domain types used by the UI. Keeping this in one place lets the
 * presentation layer be replaced without touching the data contract.
 */
import type { VoterType } from "./constants";
import type {
  AuditLogRow,
  Category,
  CategoryResult,
  CodeRow,
  DashboardData,
  EventInfo,
  IntegrityReport,
  Paged,
  PublicEvent,
  PublicResults,
  ResultsSummary,
  VoterRow,
} from "./types";

type Json = Record<string, unknown>;
export type PhotoUrlResolver = (path: string | null) => string | null;

const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const strOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);
const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const arr = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const obj = (v: unknown): Json => (v && typeof v === "object" ? (v as Json) : {});

export function mapEventInfo(raw: unknown): EventInfo {
  const e = obj(raw);
  return {
    id: str(e.id),
    slug: str(e.slug),
    name: str(e.name),
    college: str(e.college),
    department: str(e.department),
    status: str(e.status) as EventInfo["status"],
    isTest: Boolean(e.is_test),
    allowlistRequired: Boolean(e.allowlist_required),
    codesRequired: Boolean(e.codes_required),
    maxBallots: num(e.max_ballots),
    usnPattern: str(e.usn_pattern),
    facultyIdPattern: str(e.faculty_id_pattern),
    openedAt: strOrNull(e.opened_at),
    closedAt: strOrNull(e.closed_at),
    revealedAt: strOrNull(e.revealed_at),
  };
}

export function mapPublicEvent(raw: unknown, photoUrl: PhotoUrlResolver): PublicEvent | null {
  if (!raw) return null;
  const r = obj(raw);
  return {
    event: mapEventInfo(r.event),
    ballotsCast: num(r.ballots_cast),
    categories: arr(r.categories).map(
      (c): Category => ({
        id: str(c.id),
        code: str(c.code),
        name: str(c.name),
        semester: numOrNull(c.semester),
        displayOrder: num(c.display_order),
        participants: arr(c.participants).map((p) => ({
          id: str(p.id),
          code: str(p.code),
          displayName: str(p.display_name),
          photoPath: strOrNull(p.photo_path),
          photoUrl: photoUrl(strOrNull(p.photo_path)),
          displayOrder: num(p.display_order),
        })),
      }),
    ),
  };
}

export function mapResults(raw: unknown, photoUrl: PhotoUrlResolver): ResultsSummary {
  const r = obj(raw);
  return {
    ballotsCast: num(r.ballots_cast),
    votesCast: num(r.votes_cast),
    categories: arr(r.categories).map(
      (c): CategoryResult => ({
        id: str(c.id),
        code: str(c.code),
        name: str(c.name),
        semester: numOrNull(c.semester),
        totalVotes: num(c.total_votes),
        outcome: str(c.outcome) as CategoryResult["outcome"],
        leaderIds: Array.isArray(c.leader_ids) ? (c.leader_ids as unknown[]).map(str) : [],
        participants: arr(c.participants).map((p) => ({
          id: str(p.id),
          code: str(p.code),
          displayName: str(p.display_name),
          photoUrl: photoUrl(strOrNull(p.photo_path)),
          votes: num(p.votes),
          rank: num(p.rank),
          isLeader: Boolean(p.is_leader),
          isWinner: Boolean(p.is_winner),
        })),
      }),
    ),
  };
}

export function mapIntegrity(raw: unknown): IntegrityReport {
  const r = obj(raw);
  return {
    ballots: num(r.ballots),
    votes: num(r.votes),
    categories: num(r.categories),
    expectedVotes: num(r.expected_votes),
    counter: num(r.counter),
    votersVoted: num(r.voters_voted),
    codesUsed: num(r.codes_used),
    incompleteBallots: num(r.incomplete_ballots),
    consistent: Boolean(r.consistent),
  };
}

export function mapPublicResults(raw: unknown, photoUrl: PhotoUrlResolver): PublicResults | null {
  if (!raw) return null;
  const r = obj(raw);
  if (!r.published) {
    return { published: false, status: str(r.status) as PublicResults["status"] };
  }
  return {
    published: true,
    status: str(r.status) as PublicResults["status"],
    revealedAt: str(r.revealed_at),
    results: mapResults(r.results, photoUrl),
  };
}

export function mapDashboard(raw: unknown): DashboardData {
  const r = obj(raw);
  const voters = obj(r.voters);
  const codes = obj(r.codes);
  const participation = obj(r.participation);
  return {
    event: mapEventInfo(r.event),
    voters: {
      total: num(voters.total),
      voted: num(voters.voted),
      pending: num(voters.pending),
      students: num(voters.students),
      faculty: num(voters.faculty),
    },
    codes: {
      total: num(codes.total),
      active: num(codes.active),
      used: num(codes.used),
      revoked: num(codes.revoked),
      activeAssigned: num(codes.active_assigned),
      activeUnassigned: num(codes.active_unassigned),
      neverExported: num(codes.never_exported),
    },
    ballotsCast: num(r.ballots_cast),
    votesCast: num(r.votes_cast),
    participation: {
      base: num(participation.base),
      baseSource: str(participation.base_source) as DashboardData["participation"]["baseSource"],
      percent: num(participation.percent),
    },
    adminEmail: str(obj(r.admin).email),
  };
}

function mapPaged<T>(raw: unknown, mapRow: (row: Json) => T): Paged<T> {
  const r = obj(raw);
  return {
    total: num(r.total),
    limit: num(r.limit),
    offset: num(r.offset),
    rows: arr(r.rows).map(mapRow),
  };
}

export function mapVoterPage(raw: unknown): Paged<VoterRow> {
  return mapPaged(raw, (v) => ({
    id: str(v.id),
    voterType: str(v.voter_type) as VoterRow["voterType"],
    identityNumber: str(v.identity_number),
    fullName: str(v.full_name),
    semester: numOrNull(v.semester),
    source: str(v.source) as VoterRow["source"],
    hasVoted: Boolean(v.has_voted),
    votedAt: strOrNull(v.voted_at),
    activeCodeSerial: numOrNull(v.active_code_serial),
  }));
}

export function mapCodePage(raw: unknown): Paged<CodeRow> {
  return mapPaged(raw, (c) => {
    const voter = c.assigned_voter ? obj(c.assigned_voter) : null;
    return {
      id: str(c.id),
      serial: num(c.serial),
      status: str(c.status) as CodeRow["status"],
      assignedVoterId: strOrNull(c.assigned_voter_id),
      assignedVoter: voter
        ? {
            fullName: str(voter.full_name),
            identityNumber: str(voter.identity_number),
            voterType: str(voter.voter_type) as VoterType,
            hasVoted: Boolean(voter.has_voted),
          }
        : null,
      usedAt: strOrNull(c.used_at),
      revokedAt: strOrNull(c.revoked_at),
      revokedReason: strOrNull(c.revoked_reason),
      replacedByCodeId: strOrNull(c.replaced_by_code_id),
      exportedAt: strOrNull(c.exported_at),
      createdAt: str(c.created_at),
    };
  });
}

export function mapAuditPage(raw: unknown): Paged<AuditLogRow> {
  const page = mapPaged(raw, (a) => ({
    id: num(a.id),
    action: str(a.action),
    actorEmail: strOrNull(a.actor_email),
    targetType: strOrNull(a.target_type),
    targetId: strOrNull(a.target_id),
    details: obj(a.details),
    createdAt: str(a.created_at),
  }));
  return page;
}
