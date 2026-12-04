import { afterAll, describe, expect, it } from "vitest";
import { anonRpc, closePool, hasDb } from "./helpers";

describe.skipIf(!hasDb)("seed data", () => {
  afterAll(closePool);

  it("creates the live Freshers 2026 event with 4 categories and 12 participants", async () => {
    const event = await anonRpc().call<{
      event: { name: string; college: string; department: string; status: string; is_test: boolean; max_ballots: number; allowlist_required: boolean };
      categories: { code: string; name: string; participants: { code: string; display_name: string }[] }[];
    }>("get_public_event", { p_event_slug: "freshers-2026" });

    expect(event.event).toMatchObject({
      name: "FORTIS 2026 \u2013 The Grand Freshers",
      college: "Guru Nanak Dev Engineering College, Bidar",
      department: "CSE (IoT & Cybersecurity including Blockchain Technology)",
      status: "DRAFT",
      is_test: false,
      max_ballots: 180,
      allowlist_required: true,
    });
    expect(event.categories.map((c) => [c.code, c.name, c.participants.map((p) => p.code)])).toEqual([
      ["5M", "5th Semester Mr. Fresher", ["5M1", "5M2", "5M3"]],
      ["5F", "5th Semester Miss Fresher", ["5F1", "5F2", "5F3"]],
      ["3M", "3rd Semester Mr. Fresher", ["3M1", "3M2", "3M3"]],
      ["3F", "3rd Semester Miss Fresher", ["3F1", "3F2", "3F3"]],
    ]);
  });
});
