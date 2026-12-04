import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { CODE_ALPHABET, CODE_LENGTH } from "@/lib/domain/voting-code";

/**
 * Pure Node.js crypto for voting codes. Imported by the app through
 * ./crypto (which adds the server-only guard) and directly by CLI scripts.
 */

/**
 * Generates a voting code with a CSPRNG. The alphabet has exactly 32 symbols,
 * so masking a random byte with 31 is unbiased.
 */
export function generateVotingCode(): string {
  const bytes = randomBytes(CODE_LENGTH);
  let code = "";
  for (const byte of bytes) code += CODE_ALPHABET[byte & 31];
  return code;
}

/** HMAC-SHA-256 of a normalised voting code; the only form the DB stores for lookup. */
export function hashVotingCode(normalizedCode: string, hmacSecret: string): string {
  return createHmac("sha256", hmacSecret).update(`voter-code:v1:${normalizedCode}`).digest("hex");
}

/** Domain-separated HMAC so raw IPs and identities never reach the rate-limit table. */
export function hashRateLimitKey(kind: string, value: string, hmacSecret: string): string {
  return createHmac("sha256", hmacSecret).update(`rate-limit:v1:${kind}:${value}`).digest("hex");
}

const CODE_AAD = Buffer.from("voter-code:v1");

function encryptionKeyBytes(keyBase64: string): Buffer {
  const key = Buffer.from(keyBase64, "base64");
  if (key.length !== 32) throw new Error("VOTER_CODE_ENCRYPTION_KEY must decode to 32 bytes");
  return key;
}

/** AES-256-GCM: "v1.<iv>.<ciphertext>.<tag>" (base64url parts). */
export function encryptVotingCode(normalizedCode: string, keyBase64: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKeyBytes(keyBase64), iv);
  cipher.setAAD(CODE_AAD);
  const ciphertext = Buffer.concat([cipher.update(normalizedCode, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), ciphertext.toString("base64url"), tag.toString("base64url")].join(".");
}

export function decryptVotingCode(payload: string, keyBase64: string): string {
  const [version, iv, ciphertext, tag] = payload.split(".");
  if (version !== "v1" || !iv || !ciphertext || !tag) throw new Error("Unsupported code ciphertext");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKeyBytes(keyBase64), Buffer.from(iv, "base64url"));
  decipher.setAAD(CODE_AAD);
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}
