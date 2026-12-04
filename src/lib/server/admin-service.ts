import { MAX_CODE_BATCH } from "@/lib/domain/constants";
import { parseEligibleVotersCsv, toCsv, type CsvRowError } from "@/lib/domain/csv";
import { formatCodeSerial, formatVotingCode } from "@/lib/domain/voting-code";
import type { ExportedCode, ResultsSummary } from "@/lib/domain/types";
import { decryptVotingCode, encryptVotingCode, generateVotingCode, hashVotingCode } from "./crypto";
import type { CodeSecrets } from "./env";
import { RpcError, type RpcClient } from "./rpc";

/**
 * Admin use cases that need server-side secrets (code generation, export) or
 * pre-processing (CSV parsing). Authorization is enforced by the database
 * functions themselves (admin allowlist), so these helpers are only ever given
 * an RpcClient bound to the signed-in admin's session.
 */

function buildCodeBatch(count: number, secrets: CodeSecrets, voterIds: (string | null)[] = []) {
  const seen = new Set<string>();
  const batch: { hash: string; ciphertext: string; voter_id: string | null }[] = [];
  while (batch.length < count) {
    const code = generateVotingCode();
    if (seen.has(code)) continue;
    seen.add(code);
    batch.push({
      hash: hashVotingCode(code, secrets.hmacSecret),
      ciphertext: encryptVotingCode(code, secrets.encryptionKey),
      voter_id: voterIds[batch.length] ?? null,
    });
  }
  return batch;
}

export async function generateCodes(
  rpc: RpcClient,
  secrets: CodeSecrets,
  eventId: string,
  count: number,
): Promise<{ created: number }> {
  if (!Number.isInteger(count) || count < 1 || count > MAX_CODE_BATCH) {
    throw new RpcError("INVALID_INPUT", undefined, `Generate between 1 and ${MAX_CODE_BATCH} codes at a time.`);
  }
  // A 60-bit collision is practically impossible; retry once anyway.
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await rpc.call<{ created: number }>("admin_create_codes", {
        p_event_id: eventId,
        p_codes: buildCodeBatch(count, secrets),
      });
      return { created: Number(result.created) };
    } catch (error) {
      if (attempt < 1 && error instanceof RpcError && error.code === "CODE_COLLISION") continue;
      throw error;
    }
  }
}

export async function replaceCode(
  rpc: RpcClient,
  secrets: CodeSecrets,
  codeId: string,
  reason: string,
): Promise<{ id: string; serial: number }> {
  const [fresh] = buildCodeBatch(1, secrets);
  const result = await rpc.call<{ id: string; serial: number }>("admin_replace_code", {
    p_code_id: codeId,
    p_new_hash: fresh!.hash,
    p_new_ciphertext: fresh!.ciphertext,
    p_reason: reason || "Replaced",
  });
  return { id: result.id, serial: Number(result.serial) };
}

interface RawExportRow {
  id: string;
  serial: number;
  ciphertext: string | null;
  voter: { full_name: string; identity_number: string; voter_type: "STUDENT" | "FACULTY"; semester: number | null } | null;
}

/** Fetches unused codes (audited in the DB) and decrypts them server-side. */
export async function exportCodes(
  rpc: RpcClient,
  secrets: CodeSecrets,
  eventId: string,
  purpose: "export" | "print",
  codeIds?: string[],
): Promise<ExportedCode[]> {
  const rows = await rpc.call<RawExportRow[]>("admin_export_codes", {
    p_event_id: eventId,
    p_code_ids: codeIds && codeIds.length > 0 ? codeIds : null,
    p_purpose: purpose,
  });
  return (rows ?? []).map((row) => {
    let code: string | null = null;
    if (row.ciphertext) {
      try {
        code = formatVotingCode(decryptVotingCode(row.ciphertext, secrets.encryptionKey));
      } catch {
        code = null; // wrong/rotated key: cannot be shown, revoke & replace instead
      }
    }
    return {
      id: row.id,
      serial: Number(row.serial),
      code,
      voter: row.voter
        ? {
            fullName: row.voter.full_name,
            identityNumber: row.voter.identity_number,
            voterType: row.voter.voter_type,
            semester: row.voter.semester,
          }
        : null,
    };
  });
}

export function codesToCsv(codes: ExportedCode[]): string {
  return toCsv([
    ["serial", "voting_code", "voter_type", "full_name", "usn_or_faculty_id", "semester"],
    ...codes.map((c) => [
      formatCodeSerial(c.serial),
      c.code ?? "UNAVAILABLE",
      c.voter?.voterType ?? "",
      c.voter?.fullName ?? "",
      c.voter?.identityNumber ?? "",
      c.voter?.semester ?? "",
    ]),
  ]);
}

export interface ImportSummary {
  totalRows: number;
  inserted: number;
  updated: number;
  unchanged: number;
  errors: CsvRowError[];
}

export async function importVotersCsv(rpc: RpcClient, eventId: string, csvText: string): Promise<ImportSummary> {
  const parsed = parseEligibleVotersCsv(csvText);
  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
  const errors = [...parsed.errors];

  if (parsed.rows.length > 0) {
    const result = await rpc.call<{
      inserted: number;
      updated: number;
      unchanged: number;
      errors: CsvRowError[];
    }>("admin_import_voters", { p_event_id: eventId, p_rows: parsed.rows });
    inserted = Number(result.inserted);
    updated = Number(result.updated);
    unchanged = Number(result.unchanged);
    errors.push(...(result.errors ?? []));
  }

  errors.sort((a, b) => a.row - b.row);
  return { totalRows: parsed.totalRows, inserted, updated, unchanged, errors };
}

export function resultsToCsv(eventName: string, results: ResultsSummary): string {
  const rows: (string | number)[][] = [
    ["event", "category_code", "category", "outcome", "participant_code", "participant", "votes", "rank", "winner", "tied_leader"],
  ];
  for (const category of results.categories) {
    for (const p of category.participants) {
      rows.push([
        eventName,
        category.code,
        category.name,
        category.outcome,
        p.code,
        p.displayName,
        p.votes,
        p.rank,
        p.isWinner ? "yes" : "no",
        category.outcome === "TIE" && p.isLeader ? "yes" : "no",
      ]);
    }
  }
  rows.push([]);
  rows.push(["ballots_cast", results.ballotsCast]);
  rows.push(["votes_cast", results.votesCast]);
  return toCsv(rows);
}
