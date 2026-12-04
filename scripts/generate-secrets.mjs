// Prints fresh values for the voting-code secrets. Run once per deployment:
//   npm run secrets:generate
// Keep them identical across environments that share a database; changing
// them invalidates every voting code already issued.
import { randomBytes } from "node:crypto";

console.log(`VOTER_CODE_HMAC_SECRET=${randomBytes(48).toString("base64url")}`);
console.log(`VOTER_CODE_ENCRYPTION_KEY=${randomBytes(32).toString("base64")}`);
