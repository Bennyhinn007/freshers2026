import "server-only";
import { VOTE_ERROR_HTTP_STATUS, VOTE_ERROR_MESSAGES, type VoteErrorCode } from "@/lib/domain/vote-errors";
import { allowTestEventVoting, getCodeSecrets, getPrimaryEventSlug, getRateLimitSettings } from "./env";
import { logError } from "./log";
import { getClientIp, isSameOrigin, jsonResponse, readJsonBody } from "./request";
import { supabaseRpc } from "./rpc";
import { createServiceRoleClient } from "./supabase";
import type { VoteContext, VoteServiceResult, VotingConfig } from "./voting-service";
import type { RpcClient } from "./rpc";

function errorResponse(code: VoteErrorCode): Response {
  return jsonResponse({ ok: false, error: code, message: VOTE_ERROR_MESSAGES[code] }, VOTE_ERROR_HTTP_STATUS[code]);
}

export function getVotingConfig(): VotingConfig {
  return {
    primaryEventSlug: getPrimaryEventSlug(),
    allowTestEvents: allowTestEventVoting(),
    hmacSecret: getCodeSecrets().hmacSecret,
    rateLimits: getRateLimitSettings(),
  };
}

type VoteOperation = (rpc: RpcClient, config: VotingConfig, input: unknown, context: VoteContext) => Promise<VoteServiceResult>;

/** Adapts a voting use case to an HTTP POST handler with origin + body checks. */
export function createVoteHandler(operation: VoteOperation, routeName: string) {
  return async function POST(request: Request): Promise<Response> {
    if (!isSameOrigin(request.headers)) return errorResponse("FORBIDDEN_ORIGIN");

    let body: unknown;
    try {
      body = await readJsonBody(request);
    } catch {
      return errorResponse("INVALID_REQUEST");
    }

    let config: VotingConfig;
    let rpc: RpcClient;
    try {
      config = getVotingConfig();
      rpc = supabaseRpc(createServiceRoleClient());
    } catch (error) {
      logError("vote.config_error", error, { route: routeName });
      return errorResponse("SERVER_ERROR");
    }

    const result = await operation(rpc, config, body, { ip: getClientIp(request.headers) });
    return jsonResponse(result.body, result.httpStatus, result.headers);
  };
}
