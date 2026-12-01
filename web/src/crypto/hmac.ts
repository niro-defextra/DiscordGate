import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const DEFAULT_MAX_TIMESTAMP_SKEW_SECONDS = 60;
const HEX_64_RE = /^[0-9a-f]{64}$/;

/** Computes lowercase hex SHA-256 of raw bytes or UTF-8 string. */
export function sha256Hex(input: Buffer | string): string {
  return createHash("sha256").update(input).digest("hex");
}

/**
 * Builds the canonical string signed by both the Minecraft mod and verified by the backend:
 * METHOD\nPATH_AND_QUERY\nTIMESTAMP\nNONCE\nSHA256_HEX_OF_BODY
 */
export function buildCanonicalPayload(params: {
  method: string;
  pathAndQuery: string;
  timestamp: string;
  nonce: string;
  bodyHashHex: string;
}): string {
  return [
    params.method.toUpperCase(),
    params.pathAndQuery,
    params.timestamp,
    params.nonce,
    params.bodyHashHex.toLowerCase()
  ].join("\n");
}

/** Computes lowercase hex HMAC-SHA256 over the canonical request string. */
export function signCanonicalRequest(
  secret: string,
  params: {
    method: string;
    pathAndQuery: string;
    timestamp: string;
    nonce: string;
    body: Buffer | string;
  }
): string {
  const canonical = buildCanonicalPayload({
    method: params.method,
    pathAndQuery: params.pathAndQuery,
    timestamp: params.timestamp,
    nonce: params.nonce,
    bodyHashHex: sha256Hex(params.body)
  });
  return createHmac("sha256", secret).update(canonical, "utf8").digest("hex");
}

/** Builds canonical approval payload signed by backend and verified by mod before unfreezing. */
export function buildApprovalCanonicalPayload(params: {
  serverId: string;
  connectionSessionId: string;
  usernameLower: string;
  offlineUuid: string;
  approvedAt: string;
  approvalNonce: string;
}): string {
  return [
    "APPROVE",
    params.serverId,
    params.connectionSessionId,
    params.usernameLower,
    params.offlineUuid.toLowerCase(),
    params.approvedAt,
    params.approvalNonce
  ].join("\n");
}

/** Signs an approval event so the mod only unfreezes on a valid per-server signed approval. */
export function signApprovalEvent(
  secret: string,
  params: {
    serverId: string;
    connectionSessionId: string;
    usernameLower: string;
    offlineUuid: string;
    approvedAt: string;
    approvalNonce: string;
  }
): string {
  return createHmac("sha256", secret)
    .update(buildApprovalCanonicalPayload(params), "utf8")
    .digest("hex");
}

/** Constant-time equality check for two 64-hex SHA-256 digests. */
export function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  const aNorm = aHex.toLowerCase();
  const bNorm = bHex.toLowerCase();
  if (!HEX_64_RE.test(aNorm) || !HEX_64_RE.test(bNorm)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(aNorm, "hex"), Buffer.from(bNorm, "hex"));
}

/** Verifies timestamp freshness and constant-time HMAC-SHA256 signature equality. */
export function verifySignedRequest(params: {
  secret: string;
  method: string;
  pathAndQuery: string;
  timestamp: string;
  nonce: string;
  body: Buffer;
  signatureHex: string;
  nowSeconds?: number;
  maxSkewSeconds?: number;
}): { ok: true } | { ok: false; reason: string } {
  if (!/^\d+$/.test(params.timestamp)) {
    return { ok: false, reason: "invalid_timestamp" };
  }
  const ts = Number(params.timestamp);
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxSkew = params.maxSkewSeconds ?? DEFAULT_MAX_TIMESTAMP_SKEW_SECONDS;
  if (Math.abs(now - ts) > maxSkew) {
    return { ok: false, reason: "timestamp_out_of_window" };
  }

  if (!/^[A-Za-z0-9_-]{16,128}$/.test(params.nonce)) {
    return { ok: false, reason: "invalid_nonce" };
  }

  const expectedHex = signCanonicalRequest(params.secret, {
    method: params.method,
    pathAndQuery: params.pathAndQuery,
    timestamp: params.timestamp,
    nonce: params.nonce,
    body: params.body
  });

  if (!timingSafeHexEquals(expectedHex, params.signatureHex)) {
    return {
      ok: false,
      reason: HEX_64_RE.test(params.signatureHex.toLowerCase())
        ? "signature_mismatch"
        : "invalid_signature_format"
    };
  }

  return { ok: true };
}
