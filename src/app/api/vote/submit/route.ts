import { createVoteHandler } from "@/lib/server/vote-route";
import { submitBallot } from "@/lib/server/voting-service";

export const POST = createVoteHandler(submitBallot, "vote.submit");
