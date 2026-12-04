import { createVoteHandler } from "@/lib/server/vote-route";
import { verifyVoter } from "@/lib/server/voting-service";

export const POST = createVoteHandler(verifyVoter, "vote.verify");
