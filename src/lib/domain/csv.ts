import Papa from "papaparse";
import { normalizeIdentity, normalizePersonName } from "./identity";
import type { VoterType } from "./constants";

export const MAX_IMPORT_ROWS = 5000;
export const MAX_IMPORT_BYTES = 1_000_000;

export interface VoterImportRow {
  /** 1-based line number in the CSV file (header is line 1). */
  row: number;
  voter_type: VoterType;
  full_name: string;
  identity_number: string;
  semester: number | null;
}

export interface CsvRowError {
  row: number;
  error: string;
}

export interface ParsedVoterCsv {
  rows: VoterImportRow[];
  errors: CsvRowError[];
  totalRows: number;
}

const HEADER_ALIASES: Record<string, keyof RawRow> = {
  full_name: "full_name",
  fullname: "full_name",
  name: "full_name",
  usn: "usn",
  faculty_id: "faculty_id",
  facultyid: "faculty_id",
  semester: "semester",
  sem: "semester",
  voter_type: "voter_type",
  type: "voter_type",
};

interface RawRow {
  full_name?: string;
  usn?: string;
  faculty_id?: string;
  semester?: string;
  voter_type?: string;
}

function canonicalHeader(header: string): string {
  const key = header
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  return HEADER_ALIASES[key] ?? key;
}

/**
 * Parses the eligible-voter CSV. Columns: full_name, usn, faculty_id, semester
 * and optionally voter_type (STUDENT/FACULTY). When voter_type is absent it is
 * inferred: a USN means STUDENT, a faculty ID means FACULTY.
 * The database re-validates every row against the event's identity patterns.
 */
export function parseEligibleVotersCsv(text: string): ParsedVoterCsv {
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: canonicalHeader,
  });

  const errors: CsvRowError[] = [];
  const rows: VoterImportRow[] = [];
  const fields = parsed.meta.fields ?? [];

  if (!fields.includes("full_name") || (!fields.includes("usn") && !fields.includes("faculty_id"))) {
    return {
      rows: [],
      errors: [{ row: 1, error: "MISSING_COLUMNS: expected full_name and usn and/or faculty_id" }],
      totalRows: 0,
    };
  }

  for (const err of parsed.errors) {
    if (typeof err.row === "number") {
      errors.push({ row: err.row + 2, error: `CSV_${err.code}` });
    }
  }

  const data = parsed.data;
  if (data.length > MAX_IMPORT_ROWS) {
    return {
      rows: [],
      errors: [{ row: 1, error: `TOO_MANY_ROWS: at most ${MAX_IMPORT_ROWS}` }],
      totalRows: data.length,
    };
  }

  data.forEach((record, index) => {
    const line = index + 2;
    const raw: RawRow = {
      full_name: record.full_name ?? "",
      usn: record.usn ?? "",
      faculty_id: record.faculty_id ?? "",
      semester: record.semester ?? "",
      voter_type: record.voter_type ?? "",
    };

    // A single dot in the USN column marks a faculty member, who is identified by name.
    const dotUsn = (raw.usn ?? "").trim() === ".";
    const usn = dotUsn ? "" : normalizeIdentity(raw.usn ?? "");
    const facultyId = normalizeIdentity(raw.faculty_id ?? "");
    const declaredType = (raw.voter_type ?? "").trim().toUpperCase();
    let voterType: VoterType | null = null;

    if (declaredType === "STUDENT" || declaredType === "FACULTY") {
      voterType = declaredType;
    } else if (declaredType !== "") {
      errors.push({ row: line, error: "INVALID_VOTER_TYPE" });
      return;
    } else if (usn && facultyId) {
      errors.push({ row: line, error: "AMBIGUOUS_IDENTITY: both usn and faculty_id given" });
      return;
    } else if (usn) {
      voterType = "STUDENT";
    } else if (facultyId || dotUsn) {
      voterType = "FACULTY";
    }

    if (!voterType) {
      errors.push({ row: line, error: "MISSING_IDENTITY" });
      return;
    }

    const fullName = normalizePersonName(raw.full_name ?? "");
    // Faculty without an ID are identified by their normalised name.
    const identity = voterType === "STUDENT" ? usn : facultyId || normalizeIdentity(fullName);
    if (!identity) {
      errors.push({ row: line, error: voterType === "STUDENT" ? "INVALID_USN" : "INVALID_FACULTY_ID" });
      return;
    }

    const semesterText = (raw.semester ?? "").trim();
    let semester: number | null = null;
    if (voterType === "STUDENT" && semesterText !== "") {
      if (!/^[1-8]$/.test(semesterText)) {
        errors.push({ row: line, error: "INVALID_SEMESTER" });
        return;
      }
      semester = Number(semesterText);
    }
    rows.push({
      row: line,
      voter_type: voterType,
      full_name: fullName,
      identity_number: identity,
      semester,
    });
  });

  return { rows, errors, totalRows: data.length };
}

type CsvCell = string | number | boolean | null | undefined;

/**
 * Serialises rows as RFC 4180 CSV. Cells that a spreadsheet would interpret as
 * a formula (=, +, -, @, tab, CR) are prefixed with a single quote to prevent
 * CSV/formula injection from names entered by users.
 */
export function toCsv(rows: CsvCell[][]): string {
  return (
    rows
      .map((row) =>
        row
          .map((cell) => {
            if (cell === null || cell === undefined) return "";
            if (typeof cell === "number" || typeof cell === "boolean") return String(cell);
            let value = cell;
            if (/^[=+\-@\t\r]/.test(value)) value = `'${value}`;
            if (/[",\r\n]/.test(value)) value = `"${value.replace(/"/g, '""')}"`;
            return value;
          })
          .join(","),
      )
      .join("\r\n") + "\r\n"
  );
}
