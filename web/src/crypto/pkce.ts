import { createHash, randomBytes } from "node:crypto";

export const DISCORD_ISSUER = "https://discord.com";
export const DISCORD_AUTHORIZE_URL = "https://discord.com/oauth2/authorize";
export const DISCORD_TOKEN_URL = "https://discord.com/api/v10/oauth2/token";
export const DISCORD_USER_ME_URL = "https://discord.com/api/v10/users/@me";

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

export function computeS256Challenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
}

export function isValidDiscordIssuer(iss: unknown): boolean {
  return typeof iss === "string" && iss === DISCORD_ISSUER;
}
