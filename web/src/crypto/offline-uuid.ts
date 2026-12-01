import { createHash } from "node:crypto";

/**
 * Computes Minecraft's standard offline-mode UUID v3:
 * UUID.nameUUIDFromBytes(("OfflinePlayer:" + username).getBytes(UTF_8))
 * Case-sensitive on the exact username provided.
 */
export function computeOfflineUuid(exactUsername: string): string {
  const digest = createHash("md5")
    .update(`OfflinePlayer:${exactUsername}`, "utf8")
    .digest();

  // Set version to 3 (name-based MD5) and variant to RFC 4122 (IETF)
  digest[6] = (digest[6] & 0x0f) | 0x30;
  digest[8] = (digest[8] & 0x3f) | 0x80;

  const hex = digest.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
