import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { AppConfig } from "../config.js";
import type { Store, WebSessionRecord } from "../db/types.js";
import type { RateLimiter } from "../middleware/rate-limit.js";
import { SESSION_COOKIE_NAME } from "../routes/auth.js";

export interface AuthenticatedAdminRequest extends Request {
  adminSession?: WebSessionRecord;
}

export function verifySessionCsrf(session: WebSessionRecord, req: Request): boolean {
  const provided = req.header("x-dg-csrf-token");
  if (!provided || !session.csrfToken) {
    return false;
  }
  const a = Buffer.from(session.csrfToken, "utf8");
  const b = Buffer.from(provided, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Enforces Discord OAuth2 login, short-lived admin session window,
 * strict env allowlist membership, and per-IP/per-Discord-ID rate limits.
 */
export function createAdminAuthMiddleware(params: {
  store: Store;
  config: AppConfig;
  rateLimiter: RateLimiter;
}) {
  const { store, config, rateLimiter } = params;
  const adminMaxAgeMs = config.ADMIN_SESSION_TTL_MINUTES * 60_000;

  return async (req: AuthenticatedAdminRequest, res: Response, next: NextFunction): Promise<void> => {
    const ip = req.ip ?? "unknown";
    const ipRl = rateLimiter.consume(`admin:ip:${ip}`, { maxRequests: 60, windowMs: 60_000 });
    if (!ipRl.allowed) {
      res.status(429).json({ error: "rate_limited", message: "Too many admin requests." });
      return;
    }

    const sessionId = req.cookies?.[SESSION_COOKIE_NAME];
    if (typeof sessionId !== "string" || sessionId.length === 0) {
      res.status(401).json({ error: "unauthenticated", message: "Admin sign-in required." });
      return;
    }

    const nowMs = Date.now();
    const session = await store.findWebSession(sessionId, new Date(nowMs).toISOString());
    if (!session) {
      res.status(401).json({ error: "unauthenticated", message: "Session expired. Sign in again." });
      return;
    }

    // Enforce short-lived admin session window independent of regular player session
    const sessionAgeMs = nowMs - Date.parse(session.createdAt);
    if (sessionAgeMs > adminMaxAgeMs) {
      res.status(401).json({
        error: "admin_session_expired",
        message: "Admin session timed out. Re-authenticate with Discord.",
        reauthUrl: "/auth/discord/start?returnTo=/admin"
      });
      return;
    }

    if (!config.ADMIN_DISCORD_IDS.includes(session.discordUserId)) {
      await store.writeAuditLog({
        eventType: "ADMIN_UNAUTHORIZED",
        discordUserId: session.discordUserId,
        ipAddress: ip,
        details: { path: req.originalUrl, method: req.method }
      });
      res.status(403).json({ error: "forbidden", message: "Discord account is not on the admin allowlist." });
      return;
    }

    const adminRl = rateLimiter.consume(`admin:discord:${session.discordUserId}`, {
      maxRequests: 120,
      windowMs: 60_000
    });
    if (!adminRl.allowed) {
      res.status(429).json({ error: "rate_limited", message: "Too many admin requests." });
      return;
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      if (!verifySessionCsrf(session, req)) {
        res.status(403).json({ error: "csrf_check_failed", message: "Invalid or missing CSRF token." });
        return;
      }
    }

    req.adminSession = session;
    next();
  };
}

/** Requires a recent Discord OAuth2 re-authentication for sensitive admin actions (lock/unlock/unlink/recovery). */
export function createReauthMiddleware(config: AppConfig) {
  const maxAgeMs = config.ADMIN_REAUTH_MAX_AGE_SECONDS * 1000;
  return (req: AuthenticatedAdminRequest, res: Response, next: NextFunction): void => {
    const session = req.adminSession;
    if (!session) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }
    const reauthAgeMs = Date.now() - Date.parse(session.lastReauthAt || session.createdAt);
    if (reauthAgeMs > maxAgeMs) {
      res.status(401).json({
        error: "reauth_required",
        message: "Recent Discord re-authentication required for this sensitive action.",
        reauthUrl: "/auth/discord/start?returnTo=/admin"
      });
      return;
    }
    next();
  };
}
