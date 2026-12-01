import { describe, expect, it } from "vitest";
import {
  buildApprovalCanonicalPayload,
  signApprovalEvent,
  signCanonicalRequest,
  verifySignedRequest
} from "../src/crypto/hmac.js";

describe("HMAC request and approval event signing", () => {
  const secret = "a".repeat(64);
  const pathAndQuery = "/api/v1/mod/session/join";
  const body = Buffer.from(JSON.stringify({ username: "Steve" }), "utf8");

  it("verifies a valid signed request within timestamp window", () => {
    const now = 1_750_000_000;
    const nonce = "0123456789abcdef0123456789abcdef";
    const sig = signCanonicalRequest(secret, {
      method: "POST",
      pathAndQuery,
      timestamp: String(now),
      nonce,
      body
    });

    const res = verifySignedRequest({
      secret,
      method: "POST",
      pathAndQuery,
      timestamp: String(now),
      nonce,
      body,
      signatureHex: sig,
      nowSeconds: now + 10
    });
    expect(res).toEqual({ ok: true });
  });

  it("rejects tampered body, tampered path, and stale timestamps", () => {
    const now = 1_750_000_000;
    const nonce = "0123456789abcdef0123456789abcdef";
    const sig = signCanonicalRequest(secret, {
      method: "POST",
      pathAndQuery,
      timestamp: String(now),
      nonce,
      body
    });

    expect(
      verifySignedRequest({
        secret,
        method: "POST",
        pathAndQuery,
        timestamp: String(now),
        nonce,
        body: Buffer.from('{"username":"Alex"}'),
        signatureHex: sig,
        nowSeconds: now
      })
    ).toEqual({ ok: false, reason: "signature_mismatch" });

    expect(
      verifySignedRequest({
        secret,
        method: "POST",
        pathAndQuery: "/api/v1/mod/session/disconnect",
        timestamp: String(now),
        nonce,
        body,
        signatureHex: sig,
        nowSeconds: now
      })
    ).toEqual({ ok: false, reason: "signature_mismatch" });

    expect(
      verifySignedRequest({
        secret,
        method: "POST",
        pathAndQuery,
        timestamp: String(now - 120),
        nonce,
        body,
        signatureHex: sig,
        nowSeconds: now
      })
    ).toEqual({ ok: false, reason: "timestamp_out_of_window" });
  });

  it("signs approval events bound to server, session, user, uuid, timestamp, and nonce", () => {
    const sig1 = signApprovalEvent(secret, {
      serverId: "srv-1",
      connectionSessionId: "11111111-1111-1111-1111-111111111111",
      usernameLower: "steve",
      offlineUuid: "22222222-2222-2222-2222-222222222222",
      approvedAt: "2026-12-01T12:00:00.000Z",
      approvalNonce: "deadbeef".repeat(4)
    });
    const sig2 = signApprovalEvent(secret, {
      serverId: "srv-1",
      connectionSessionId: "99999999-9999-9999-9999-999999999999",
      usernameLower: "steve",
      offlineUuid: "22222222-2222-2222-2222-222222222222",
      approvedAt: "2026-12-01T12:00:00.000Z",
      approvalNonce: "deadbeef".repeat(4)
    });
    expect(sig1).toMatch(/^[0-9a-f]{64}$/);
    expect(sig1).not.toBe(sig2);
    expect(
      buildApprovalCanonicalPayload({
        serverId: "srv-1",
        connectionSessionId: "11111111-1111-1111-1111-111111111111",
        usernameLower: "steve",
        offlineUuid: "22222222-2222-2222-2222-222222222222",
        approvedAt: "2026-12-01T12:00:00.000Z",
        approvalNonce: "deadbeef".repeat(4)
      })
    ).toContain("APPROVE\nsrv-1\n");
  });
});
