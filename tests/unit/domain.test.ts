import { describe, expect, it } from "vitest";
import { parseEligibleVotersCsv, toCsv } from "@/lib/domain/csv";
import { matchesIdentityPattern, normalizeIdentity, normalizePersonName } from "@/lib/domain/identity";
import { DEFAULT_USN_PATTERN } from "@/lib/domain/constants";
import { CODE_ALPHABET, formatCodeSerial, formatVotingCode, normalizeVotingCode } from "@/lib/domain/voting-code";
import { submitRequestSchema, verifyRequestSchema } from "@/lib/validation/vote";

describe("identity normalisation", () => {
  it("normalises USNs and faculty IDs", () => {
    expect(normalizeIdentity(" 3gn-23 ic.001 ")).toBe("3GN23IC001");
    expect(normalizeIdentity("GNDEC/F/012")).toBe("GNDECF012");
    expect(normalizeIdentity("")).toBe("");
  });

  it("validates VTU-style USNs with the default pattern", () => {
    for (const ok of ["3GN23IC001", "3GN22CS120", "1AB21ECE045", "3GN24IC400"]) {
      expect(matchesIdentityPattern(ok, DEFAULT_USN_PATTERN)).toBe(true);
    }
    for (const bad of ["3GN23IC01", "5GN23IC001", "GN23IC0011", "3GN2AIC001", "3GN23I0001"]) {
      expect(matchesIdentityPattern(bad, DEFAULT_USN_PATTERN)).toBe(false);
    }
  });

  it("cleans names", () => {
    expect(normalizePersonName("  Asha\t\tK \u0007 ")).toBe("Asha K");
    expect(normalizePersonName("Asha\u0000\u0008K\n Rao")).toBe("AshaK Rao");
  });
});

describe("voting codes", () => {
  it("accepts formatted, spaced and lower-case input", () => {
    expect(normalizeVotingCode("abcd-efgh-jkmn")).toBe("ABCDEFGHJKMN");
    expect(normalizeVotingCode(" ABCD EFGH JKMN ")).toBe("ABCDEFGHJKMN");
  });

  it("rejects wrong lengths and look-alike characters", () => {
    expect(normalizeVotingCode("ABCD-EFGH-JKM")).toBeNull();
    expect(normalizeVotingCode("ABCD-EFGH-JKMNP")).toBeNull();
    expect(normalizeVotingCode("ABCD-EFGH-JK0N")).toBeNull();
    expect(normalizeVotingCode("ABCD-EFGH-JKIN")).toBeNull();
    expect(normalizeVotingCode("ABCD-EFGH-JKON")).toBeNull();
    expect(normalizeVotingCode("ABCD-EFGH-JK1N")).toBeNull();
  });

  it("uses a 32-symbol alphabet without 0/O/1/I", () => {
    expect(CODE_ALPHABET).toHaveLength(32);
    expect(new Set(CODE_ALPHABET).size).toBe(32);
    expect(CODE_ALPHABET).not.toMatch(/[01IO]/);
  });

  it("formats codes and serials", () => {
    expect(formatVotingCode("ABCDEFGHJKMN")).toBe("ABCD-EFGH-JKMN");
    expect(formatCodeSerial(7)).toBe("C-0007");
  });
});

describe("vote request validation", () => {
  const base = {
    voterType: "STUDENT",
    fullName: "Asha K",
    usn: "3GN23IC001",
    semester: 3,
    code: "ABCD-EFGH-JKMN",
  };
  const selections = [
    "6f1c8a4e-1b2c-4d3e-8f90-123456789abc",
    "7f1c8a4e-1b2c-4d3e-8f90-123456789abc",
    "8f1c8a4e-1b2c-4d3e-8f90-123456789abc",
    "9f1c8a4e-1b2c-4d3e-8f90-123456789abc",
  ];

  it("accepts student and faculty requests", () => {
    expect(verifyRequestSchema.safeParse(base).success).toBe(true);
    expect(
      verifyRequestSchema.safeParse({ voterType: "FACULTY", fullName: "Dr. Rao", facultyId: "GNDF101", code: base.code }).success,
    ).toBe(true);
  });

  it("requires conditional fields per voter type", () => {
    expect(verifyRequestSchema.safeParse({ ...base, usn: undefined }).success).toBe(false);
    expect(verifyRequestSchema.safeParse({ ...base, semester: 9 }).success).toBe(false);
    expect(verifyRequestSchema.safeParse({ voterType: "FACULTY", fullName: "Dr. Rao", usn: "x" }).success).toBe(false);
    expect(verifyRequestSchema.safeParse({ ...base, voterType: "ALUMNI" }).success).toBe(false);
  });

  it("rejects unknown fields such as client-supplied weights", () => {
    expect(verifyRequestSchema.safeParse({ ...base, weight: 5 }).success).toBe(false);
    expect(
      submitRequestSchema.safeParse({ ...base, selections, idempotencyKey: crypto.randomUUID(), weights: [2, 2, 2, 2] }).success,
    ).toBe(false);
  });

  it("accepts code-less requests: students need name + USN, faculty only a name and a dot", () => {
    expect(verifyRequestSchema.safeParse({ voterType: "STUDENT", fullName: "Asha K", usn: "3GN23IC001" }).success).toBe(true);
    expect(verifyRequestSchema.safeParse({ voterType: "FACULTY", fullName: "Dr. Rao", usn: "." }).success).toBe(true);
    expect(verifyRequestSchema.safeParse({ voterType: "FACULTY", fullName: "Dr. Rao" }).success).toBe(true);
    expect(verifyRequestSchema.safeParse({ voterType: "STUDENT", fullName: "Asha K" }).success).toBe(false);
    expect(verifyRequestSchema.safeParse({ voterType: "STUDENT", fullName: "A", usn: "3GN23IC001" }).success).toBe(false);
  });

  it("requires uuid selections and an idempotency key", () => {
    expect(submitRequestSchema.safeParse({ ...base, selections, idempotencyKey: crypto.randomUUID() }).success).toBe(true);
    expect(submitRequestSchema.safeParse({ ...base, selections }).success).toBe(false);
    expect(submitRequestSchema.safeParse({ ...base, selections: ["x"], idempotencyKey: crypto.randomUUID() }).success).toBe(false);
  });
});

describe("eligible voter CSV", () => {
  it("parses students and faculty with inferred types", () => {
    const parsed = parseEligibleVotersCsv(
      "\uFEFFFull Name,USN,Faculty ID,Semester\r\nAsha,3gn23ic001,,3\r\nDr. Rao,,gndf-101,\r\n\r\n",
    );
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      { row: 2, voter_type: "STUDENT", full_name: "Asha", identity_number: "3GN23IC001", semester: 3 },
      { row: 3, voter_type: "FACULTY", full_name: "Dr. Rao", identity_number: "GNDF101", semester: null },
    ]);
  });

  it("treats a dot in the USN column as faculty identified by name; semester is optional", () => {
    const parsed = parseEligibleVotersCsv("full_name,usn,faculty_id,semester\nDr. Meera Rao,.,,\nAsha,3GN23IC001,,");
    expect(parsed.errors).toEqual([]);
    expect(parsed.rows).toEqual([
      { row: 2, voter_type: "FACULTY", full_name: "Dr. Meera Rao", identity_number: "DRMEERARAO", semester: null },
      { row: 3, voter_type: "STUDENT", full_name: "Asha", identity_number: "3GN23IC001", semester: null },
    ]);
  });

  it("reports missing columns and bad rows", () => {
    expect(parseEligibleVotersCsv("name,email\nA,b").errors[0]!.error).toMatch(/MISSING_COLUMNS/);
    const parsed = parseEligibleVotersCsv("full_name,usn,semester,voter_type\nA,,3,\nB,3GN23IC002,x,\nC,3GN23IC003,3,alumni");
    expect(parsed.errors).toEqual([
      { row: 2, error: "MISSING_IDENTITY" },
      { row: 3, error: "INVALID_SEMESTER" },
      { row: 4, error: "INVALID_VOTER_TYPE" },
    ]);
  });
});

describe("CSV export", () => {
  it("quotes values and neutralises spreadsheet formulas", () => {
    const csv = toCsv([
      ["name", "votes"],
      ["=cmd|' /C calc'!A0", 3],
      ["Rao, Meera", 0],
      ['Say "hi"', null],
      ["@SUM(A1)", 1],
      ["-1+2", 2],
    ]);
    expect(csv.split("\r\n")).toEqual([
      "name,votes",
      "'=cmd|' /C calc'!A0,3",
      '"Rao, Meera",0',
      '"Say ""hi""",',
      "'@SUM(A1),1",
      "'-1+2,2",
      "",
    ]);
  });
});
