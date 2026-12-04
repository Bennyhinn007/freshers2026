/**
 * Browser client for the voting API. Submissions carry an idempotency key, so
 * retrying after a network failure or a 503 can never create a second ballot:
 * the server answers ALREADY_RECORDED with the original confirmation.
 */

export interface VoteApiSuccess {
  ok: true;
  status: "VERIFIED" | "RECORDED" | "ALREADY_RECORDED";
  confirmation?: string;
  submittedAt?: string;
}

export interface VoteApiFailure {
  ok: false;
  error: string;
  message: string;
  retryAfter?: number;
  fieldErrors?: Record<string, string>;
}

export type VoteApiResult = VoteApiSuccess | VoteApiFailure;

const RETRYABLE = new Set(["SERVER_BUSY", "SERVER_ERROR"]);
const NETWORK_FAILURE: VoteApiFailure = {
  ok: false,
  error: "NETWORK_ERROR",
  message: "Network problem. Check your connection and press the button again. You cannot be counted twice.",
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function postVoteApi(
  path: "/api/vote/verify" | "/api/vote/submit",
  body: unknown,
  options: { retries?: number; onRetry?: (attempt: number) => void } = {},
): Promise<VoteApiResult> {
  const retries = options.retries ?? 0;
  for (let attempt = 0; ; attempt++) {
    const canRetry = attempt < retries;
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 20_000);
      const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        credentials: "same-origin",
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      const data = (await response.json().catch(() => null)) as VoteApiResult | null;
      if (data && typeof data.ok === "boolean") {
        if (!data.ok && RETRYABLE.has(data.error) && canRetry) {
          options.onRetry?.(attempt + 1);
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        return data;
      }
      if (response.status >= 500 && canRetry) {
        options.onRetry?.(attempt + 1);
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      return { ok: false, error: "SERVER_ERROR", message: "Unexpected server response. Please try again." };
    } catch {
      if (!canRetry) return NETWORK_FAILURE;
      options.onRetry?.(attempt + 1);
      await sleep(1000 * 2 ** attempt);
    }
  }
}

export const CONFIRMATION_STORAGE_KEY = "freshers2026.confirmation";

export interface StoredConfirmation {
  confirmation: string;
  submittedAt: string | null;
  alreadyRecorded: boolean;
}
