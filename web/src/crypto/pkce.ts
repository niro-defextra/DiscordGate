import { createHash, randomBytes } from "node:crypto";

export const DISCORD_ISSUER = "https://discord.com";
export const DISCORD_AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
export const DISCORD_TOKEN_URL = "https://discord.com/api/v10/oauth2/token";
export const DISCORD_USER_ME_URL = "https://discord.com/api/v10/users/@me";

/** Generates a high-entropy OAuth2 state token and RFC 7636 PKCE S256 verifier/challenge pair. */
export function createPkcePair(): {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
} {
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = computeS256Challenge(codeVerifier);
  return { state, codeVerifier, codeChallenge };
}

/** Computes RFC 7636 S256 code_challenge = BASE64URL(SHA256(code_verifier)). */
export function computeS256Challenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
}

/** Validates RFC 9207 issuer parameter returned by Discord on the OAuth2 redirect callback. */
export function isValidDiscordIssuer(iss: unknown): boolean {
  return typeof iss === "string" && iss === DISCORD_ISSUER;
}
