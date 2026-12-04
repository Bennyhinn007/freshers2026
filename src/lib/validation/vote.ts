import { z } from "zod";

/**
 * Request contracts for the public voting API. Objects are strict: unknown
 * keys (for example a client-supplied "weight") are rejected outright.
 *
 * Voters identify themselves with name + USN. Faculty send "." as the USN,
 * which the server replaces by an identity derived from their name; the
 * frontend never shows this to faculty. Voting codes are optional and only
 * checked for events that require them.
 */

const eventSlug = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{2,62}$/)
  .optional();
const fullName = z.string().trim().min(2).max(120);
const code = z.string().trim().min(1).max(24).optional();
const usn = z.string().trim().min(5).max(30);
const semester = z.coerce.number().int().min(1).max(8).optional();

const studentShape = {
  voterType: z.literal("STUDENT"),
  fullName,
  usn,
  semester,
  code,
  eventSlug,
};

const facultyShape = {
  voterType: z.literal("FACULTY"),
  fullName,
  /** Faculty send a single dot. */
  usn: z.literal(".").optional(),
  /** Legacy faculty ID (events that identify faculty by ID). */
  facultyId: z.string().trim().min(2).max(30).optional(),
  code,
  eventSlug,
};

const ballotShape = {
  selections: z.array(z.uuid()).min(1).max(20),
  idempotencyKey: z.uuid(),
};

export const verifyRequestSchema = z.discriminatedUnion("voterType", [
  z.strictObject(studentShape),
  z.strictObject(facultyShape),
]);

export const submitRequestSchema = z.discriminatedUnion("voterType", [
  z.strictObject({ ...studentShape, ...ballotShape }),
  z.strictObject({ ...facultyShape, ...ballotShape }),
]);

export type VerifyRequest = z.infer<typeof verifyRequestSchema>;
export type SubmitRequest = z.infer<typeof submitRequestSchema>;

/** Flattens Zod issues into { field: message } for the form. */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? String(issue.path[0]) : "form";
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}
