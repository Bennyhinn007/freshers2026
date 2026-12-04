import { afterAll, describe, expect, it } from "vitest";
import { normalizeIdentity, normalizePersonName } from "@/lib/domain/identity";
import { DEFAULT_FACULTY_ID_PATTERN, DEFAULT_USN_PATTERN } from "@/lib/domain/constants";
import { closePool, hasDb, sql } from "./helpers";

const SAMPLES = [
  " 3gn-23 ic.001 ",
  "3GN23IC001",
  "gndec/f/012",
  "Asha\t\tK",
  "  Dr.  Meera   Rao  ",
  "Asha\u0000\u0008K\n Rao",
  "Ünïcödé Name",
  "",
];

describe.skipIf(!hasDb)("TypeScript and SQL normalisation parity", () => {
  afterAll(closePool);

  it("normalises identities and names identically", async () => {
    for (const sample of SAMPLES) {
      const clean = sample.replace(/\u0000/g, ""); // PostgreSQL text cannot hold NUL
      const [row] = await sql<{ identity: string; name: string }>(
        "select private.normalize_identity($1) as identity, private.normalize_person_name($1) as name",
        [clean],
      );
      expect(row!.identity).toBe(normalizeIdentity(clean));
      expect(row!.name).toBe(normalizePersonName(clean));
    }
  });

  it("uses the same default identity patterns", async () => {
    const [row] = await sql<{ usn: string; faculty: string }>(
      "select column_default as usn from information_schema.columns where table_name = 'events' and column_name = 'usn_pattern'",
    );
    expect(row!.usn).toContain(DEFAULT_USN_PATTERN);
    const [faculty] = await sql<{ d: string }>(
      "select column_default as d from information_schema.columns where table_name = 'events' and column_name = 'faculty_id_pattern'",
    );
    expect(faculty!.d).toContain(DEFAULT_FACULTY_ID_PATTERN);
  });
});
