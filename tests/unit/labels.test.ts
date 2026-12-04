import { describe, expect, it } from "vitest";
import { candidateLabel } from "@/components/vote/labels";

describe("public candidate labels", () => {
  it("maps every seeded code to a readable label", () => {
    const expected: Record<string, string> = {
      "5M1": "Fifth Semester Male #1",
      "5M2": "Fifth Semester Male #2",
      "5M3": "Fifth Semester Male #3",
      "5F1": "Fifth Semester Female #1",
      "5F2": "Fifth Semester Female #2",
      "5F3": "Fifth Semester Female #3",
      "3M1": "Third Semester Male #1",
      "3M2": "Third Semester Male #2",
      "3M3": "Third Semester Male #3",
      "3F1": "Third Semester Female #1",
      "3F2": "Third Semester Female #2",
      "3F3": "Third Semester Female #3",
    };
    for (const [code, label] of Object.entries(expected)) {
      expect(candidateLabel(code, code)).toEqual({ label, number: `#${code.at(-1)}`, realName: null });
    }
  });

  it("keeps an admin-entered real name as secondary text", () => {
    expect(candidateLabel("3F2", "Kavya Biradar")).toEqual({ label: "Third Semester Female #2", number: "#2", realName: "Kavya Biradar" });
  });

  it("falls back to the display name for unknown codes", () => {
    expect(candidateLabel("X9", "Guest")).toEqual({ label: "Guest", number: "", realName: null });
  });
});
