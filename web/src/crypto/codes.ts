import { randomBytes, randomInt } from "node:crypto";
import { sha256Hex } from "./hmac.js";

// Crockford Base32 alphabet (32 unambiguous characters; excludes I, L, O, U)
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8;

/** Generates a formatted 8-character CSPRNG registration code (40 bits entropy), e.g. "ABCD-EFGH". */
export function generateRegistrationCode(): string {
  const chars: string[] = [];
  const bytes = randomBytes(CODE_LENGTH);
  for (let i = 0; i < CODE_LENGTH; i++) {
    chars.push(ALPHABET[bytes[i] % ALPHABET.length]);
  }
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

/** Normalizes user-entered codes (uppercase, strips dashes/spaces, maps common typos I/L->1, O->0). */
export function normalizeRegistrationCode(input: string): string | null {
  const cleaned = input
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");

  if (cleaned.length !== CODE_LENGTH) {
    return null;
  }
  for (const ch of cleaned) {
    if (!ALPHABET.includes(ch)) {
      return null;
    }
  }
  return `${cleaned.slice(0, 4)}-${cleaned.slice(4)}`;
}

/** Generates a 6-digit CSPRNG numeric match code for relogin confirmation. */
export function generateMatchCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/** Normalizes a 6-digit numeric match code (strips spaces/dashes). */
export function normalizeMatchCode(input: string): string | null {
  const cleaned = input.trim().replace(/[\s-]+/g, "");
  return /^\d{6}$/.test(cleaned) ? cleaned : null;
}

/** Hashes a normalized registration code or match code so raw active codes are never stored in DB. */
export function hashRegistrationCode(normalizedCode: string): string {
  return sha256Hex(normalizedCode);
}
