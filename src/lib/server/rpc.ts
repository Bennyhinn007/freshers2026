import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Minimal RPC abstraction over the database functions. The app uses the
 * Supabase (PostgREST) adapter; the automated tests use a direct PostgreSQL
 * adapter with the same contract, so service logic is tested against the real
 * SQL functions.
 */
export interface RpcClient {
  call<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T>;
}

export class RpcError extends Error {
  constructor(
    /** Exception message raised by the function, e.g. "NOT_AUTHORIZED". */
    readonly code: string,
    /** PostgreSQL SQLSTATE when available, e.g. "42501", "55P03". */
    readonly sqlState?: string,
    readonly detail?: string,
  ) {
    super(code);
    this.name = "RpcError";
  }

  get isAuthorization(): boolean {
    return this.sqlState === "42501" || this.code === "NOT_AUTHORIZED";
  }

  /** Lock timeout / serialization / connection problems: safe to retry. */
  get isTransient(): boolean {
    return (
      this.code === "NETWORK_ERROR" ||
      this.sqlState === "55P03" ||
      this.sqlState === "40001" ||
      this.sqlState === "40P01" ||
      this.sqlState === "57014" ||
      (this.sqlState?.startsWith("08") ?? false)
    );
  }

  /** Safe, human-readable explanation from the function's DETAIL field. */
  get userMessage(): string {
    return this.detail && this.detail !== this.code ? this.detail : this.code;
  }
}

export function supabaseRpc(client: SupabaseClient): RpcClient {
  return {
    async call<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
      const { data, error } = await client.rpc(fn, args);
      if (error) {
        const sqlState = error.code || undefined;
        const network = !sqlState && /fetch|network|ECONN|timeout/i.test(error.message ?? "");
        throw new RpcError(network ? "NETWORK_ERROR" : error.message || "RPC_ERROR", sqlState, error.details ?? undefined);
      }
      return data as T;
    },
  };
}
