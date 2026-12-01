import { describe, expect, it } from "vitest";
import {
  generateMatchCode,
  generateRegistrationCode,
  hashRegistrationCode,
  normalizeMatchCode,
  normalizeRegistrationCode
} from "../src/crypto/codes.js";
import { computeOfflineUuid } from "../src/crypto/offline-uuid.js";

describe("Registration codes, match codes & exact-case offline UUIDs", () => {
  it("generates Crockford Base32 codes formatted XXXX-XXXX without ambiguous chars", () => {
    for (let i = 0; i < 100; i++) {
      const code = generateRegistrationCode();
      expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
      expect(code).not.toMatch(/[ILOU]/);
    }
  });

  it("normalizes dashes, spaces, lowercase, and I/L/O typos", () => {
    expect(normalizeRegistrationCode(" abcd efgh ")).toBe("ABCD-EFGH");
    expect(normalizeRegistrationCode("i1l0-o234")).toBe("1110-0234");
    expect(normalizeRegistrationCode("short")).toBeNull();
    expect(normalizeRegistrationCode("ABCD-EFGU")).toBeNull();
  });

  it("generates and normalizes 6-digit numeric match codes", () => {
    for (let i = 0; i < 50; i++) {
      const code = generateMatchCode();
      expect(code).toMatch(/^\d{6}$/);
    }
    expect(normalizeMatchCode(" 123 456 ")).toBe("123456");
    expect(normalizeMatchCode("123-456")).toBe("123456");
    expect(normalizeMatchCode("12345")).toBeNull();
    expect(normalizeMatchCode("12345a")).toBeNull();
  });

  it("produces deterministic SHA-256 hashes for normalized codes", () => {
    const a = normalizeRegistrationCode("abcd efgh")!;
    const b = normalizeRegistrationCode("ABCD-EFGH")!;
    expect(hashRegistrationCode(a)).toBe(hashRegistrationCode(b));
  });

  it("derives Minecraft offline UUID v3 from exact-cased username", () => {
    // Known Minecraft OfflinePlayer:Notch UUIDv3 = 069a79f4-44e9-3726-a5be-fca90e38aaf5? Wait: verify distinctness!
    const notchUpper = computeOfflineUuid("Notch");
    const notchLower = computeOfflineUuid("notch");
    expect(notchUpper).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(notchUpper).not.toBe(notchLower);
    expect(computeOfflineUuid("Notch")).toBe(notchUpper);
  });
});
