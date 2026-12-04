/**
 * Identity normalisation. Must stay identical to private.normalize_identity()
 * and private.normalize_person_name() in the database, which remain the source
 * of truth (the server re-validates everything inside cast_ballot).
 */

/** "3gn-23 ic 001" -> "3GN23IC001" */
export function normalizeIdentity(value: string): string {
  return value.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

/** Drops non-whitespace control characters, then collapses whitespace. */
export function normalizePersonName(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000E-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Client-side hint only; an invalid pattern never blocks submission. */
export function matchesIdentityPattern(identity: string, pattern: string): boolean {
  try {
    return new RegExp(pattern).test(identity);
  } catch {
    return true;
  }
}
