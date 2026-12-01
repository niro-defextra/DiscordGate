import type { NextFunction, Request, Response } from "express";
import { verifySignedRequest } from "../crypto/hmac.js";
import type { ServerRecord, Store } from "../db/types.js";

export interface AuthenticatedModRequest extends Request {
  rawBody?: Buffer;
  modServer?: ServerRecord;
}

/** Creates Express middleware enforcing per-server API key, timestamp, single-use nonce, and HMAC-SHA256. */
export function createHmacAuthMiddleware(store: Store) {
  return async (req: AuthenticatedModRequest, res: Response, next: NextFunction): Promise<void> => {
    const keyId = req.header("x-dg-key-id");
    const timestamp = req.header("x-dg-timestamp");
    const nonce = req.header("x-dg-nonce");
    const signature = req.header("x-dg-signature");

    if (!keyId || !timestamp || !nonce || !signature) {
      res.status(401).json({ error: "missing_auth_headers" });
      return;
    }

    const server = await store.findServerByApiKeyId(keyId);
    if (!server) {
      await store.writeAuditLog({
        eventType: "HMAC_AUTH_FAILED",
        ipAddress: req.ip ?? null,
        details: { reason: "unknown_key_id", keyId }
      });
      res.status(401).json({ error: "invalid_server_credentials" });
      return;
    }

    const body = req.rawBody ?? Buffer.alloc(0);
    const verification = verifySignedRequest({
      secret: server.hmacSecret,
      method: req.method,
      pathAndQuery: req.originalUrl,
      timestamp,
      nonce,
      body,
      signatureHex: signature
    });

    if (!verification.ok) {
      await store.writeAuditLog({
        eventType: "HMAC_AUTH_FAILED",
        serverId: server.id,
        ipAddress: req.ip ?? null,
        details: { reason: verification.reason }
      });
      res.status(401).json({ error: verification.reason });
      return;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const nonceExpiresAt = new Date(nowMs + 120_000).toISOString();
    const freshNonce = await store.consumeNonce(server.id, nonce, nonceExpiresAt, nowIso);
    if (!freshNonce) {
      await store.writeAuditLog({
        eventType: "HMAC_AUTH_FAILED",
        serverId: server.id,
        ipAddress: req.ip ?? null,
        details: { reason: "nonce_replayed" }
      });
      res.status(401).json({ error: "nonce_replayed" });
      return;
    }

    req.modServer = server;
    next();
  };
}
