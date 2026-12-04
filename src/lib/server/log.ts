import "server-only";

/**
 * Structured server logging that never includes voter names, USNs, faculty
 * IDs, voting codes, selections or IP addresses. Only event names, outcome
 * codes and coarse metadata are allowed through.
 */
type SafeValue = string | number | boolean | null;

const ALLOWED_KEYS = new Set(["outcome", "status", "sqlState", "route", "action", "count", "durationMs", "retryable"]);

export function logEvent(event: string, fields: Record<string, SafeValue | undefined> = {}): void {
  const safe: Record<string, SafeValue> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (ALLOWED_KEYS.has(key) && value !== undefined) safe[key] = value;
  }
  console.info(JSON.stringify({ event, ...safe }));
}

export function logError(event: string, error: unknown, fields: Record<string, SafeValue | undefined> = {}): void {
  const name = error instanceof Error ? error.name : typeof error;
  const code =
    error && typeof error === "object" && "code" in error && typeof (error as { code: unknown }).code === "string"
      ? (error as { code: string }).code
      : undefined;
  const sqlState =
    error && typeof error === "object" && "sqlState" in error ? String((error as { sqlState: unknown }).sqlState) : undefined;
  const safe: Record<string, SafeValue> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (ALLOWED_KEYS.has(key) && value !== undefined) safe[key] = value;
  }
  console.error(JSON.stringify({ event, error: name, code: code ?? null, sqlState: sqlState ?? null, ...safe }));
}
