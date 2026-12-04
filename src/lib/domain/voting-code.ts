/**
 * Voting code format: 12 symbols from a 32-character alphabet without the
 * look-alike characters 0/O and 1/I (60 bits of entropy), shown as
 * XXXX-XXXX-XXXX. Spaces and hyphens are ignored when typed.
 */
export const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 12;

export function normalizeVotingCode(input: string): string | null {
  const compact = input.toUpperCase().replace(/[\s-]/g, "");
  if (compact.length !== CODE_LENGTH) return null;
  for (const ch of compact) {
    if (!CODE_ALPHABET.includes(ch)) return null;
  }
  return compact;
}

export function formatVotingCode(normalized: string): string {
  return normalized.match(/.{1,4}/g)?.join("-") ?? normalized;
}

export function formatCodeSerial(serial: number): string {
  return `C-${String(serial).padStart(4, "0")}`;
}
