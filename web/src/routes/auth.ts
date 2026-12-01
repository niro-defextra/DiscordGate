import { randomBytes, timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import { sha256Hex } from "../crypto/hmac.js";
import { createPkcePair, isValidDiscordIssuer } from "../crypto/pkce.js";
import type { Store } from "../db/types.js";
import type { RateLimiter } from "../middleware/rate-limit.js";
import type { DiscordOAuthClient } from "../services/discord-oauth.js";

export const SESSION_COOKIE_NAME = "dg_session";
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const ALLOWED_RETURN_PATHS = new Set(["/verify", "/account", "/admin"]);
const VERIFY_WITH_CODE_RE = /^\/verify\?code=[A-Za-z0-9-]{4,16}$/;

function normalizeReturnTo(raw: unknown): string {
  if (typeof raw === "string") {
    if (ALLOWED_RETURN_PATHS.has(raw) || VERIFY_WITH_CODE_RE.test(raw)) {
      return raw;
    }
  }
  return "/verify";
}

function safeTokenMatch(expected: string, provided: unknown): boolean {
  if (typeof provided !== "string" || provided.length === 0 || expected.length === 0) {
    return false;
  }
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(provided, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function createAuthRouter(params: {
  store: Store;
  discordClient: DiscordOAuthClient;
  rateLimiter: RateLimiter;
  secureCookies: boolean;
  webSessionTtlMinutes: number;
}): Router {
  const router = Router();
  const { store, discordClient, rateLimiter, secureCookies, webSessionTtlMinutes } = params;
  const sessionTtlMs = webSessionTtlMinutes * 60 * 1000;

  router.get("/discord/start", async (req: Request, res: Response) => {
    const ip = req.ip ?? "unknown";
    const rl = rateLimiter.consume(`oauth_start:ip:${ip}`, { maxRequests: 20, windowMs: 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSeconds));
      res.status(429).send("Too many login attempts. Please wait a minute.");
      return;
    }

    const returnTo = normalizeReturnTo(req.query.returnTo);
    const { state, codeVerifier, codeChallenge } = createPkcePair();
    const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString();

    await store.createOAuthState({
      state,
      codeVerifier,
      ipHash: sha256Hex(ip),
      returnTo,
      expiresAt
    });

    const authorizeUrl = discordClient.buildAuthorizeUrl({ state, codeChallenge });
    res.redirect(302, authorizeUrl);
  });

  router.get("/discord/callback", async (req: Request, res: Response) => {
    const ip = req.ip ?? "unknown";
    const rl = rateLimiter.consume(`oauth_cb:ip:${ip}`, { maxRequests: 20, windowMs: 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSeconds));
      res.status(429).send("Too many callback requests.");
      return;
    }

    if (typeof req.query.error === "string") {
      res.status(400).send("Discord authorization was cancelled or denied.");
      return;
    }

    const code = typeof req.query.code === "string" ? req.query.code : null;
    const state = typeof req.query.state === "string" ? req.query.state : null;
    const iss = req.query.iss;

    if (!code || !state) {
      res.status(400).send("Missing OAuth2 code or state.");
      return;
    }

    if (!isValidDiscordIssuer(iss)) {
      await store.writeAuditLog({
        eventType: "OAUTH_ISSUER_MISMATCH",
        ipAddress: ip,
        details: { iss: typeof iss === "string" ? iss : null }
      });
      res.status(400).send("Invalid OAuth2 issuer parameter.");
      return;
    }

    const nowIso = new Date().toISOString();
    const stateRecord = await store.consumeOAuthState(state, nowIso);
    if (!stateRecord) {
      res.status(400).send("Invalid or expired OAuth2 state. Please sign in again.");
      return;
    }

    try {
      const user = await discordClient.exchangeCodeAndFetchUser({
        code,
        codeVerifier: stateRecord.codeVerifier,
        iss
      });

      const oldSessionId = req.cookies?.[SESSION_COOKIE_NAME];
      if (typeof oldSessionId === "string" && oldSessionId.length > 0) {
        await store.deleteWebSession(oldSessionId);
      }

      const sessionId = randomBytes(32).toString("base64url");
      const csrfToken = randomBytes(24).toString("base64url");
      const nowMs = Date.now();
      const createdAt = new Date(nowMs).toISOString();
      await store.createWebSession({
        id: sessionId,
        discordUserId: user.id,
        discordUsername: user.username,
        csrfToken,
        lastReauthAt: createdAt,
        createdAt,
        expiresAt: new Date(nowMs + sessionTtlMs).toISOString()
      });

      await store.writeAuditLog({
        eventType: "OAUTH_LOGIN",
        discordUserId: user.id,
        ipAddress: ip,
        details: { discordUsername: user.username }
      });

      res.cookie(SESSION_COOKIE_NAME, sessionId, {
        httpOnly: true,
        sameSite: "lax",
        secure: secureCookies,
        path: "/",
        maxAge: sessionTtlMs
      });

      res.redirect(302, normalizeReturnTo(stateRecord.returnTo));
    } catch (err) {
      await store.writeAuditLog({
        eventType: "OAUTH_FAILED",
        ipAddress: ip,
        details: { message: err instanceof Error ? err.message : "unknown" }
      });
      res.status(502).send("Could not complete Discord login. Please try again.");
    }
  });

  router.post("/logout", async (req: Request, res: Response) => {
    const ip = req.ip ?? "unknown";
    const rl = rateLimiter.consume(`oauth_logout:ip:${ip}`, { maxRequests: 30, windowMs: 60_000 });
    if (!rl.allowed) {
      res.status(429).send("Too many requests.");
      return;
    }

    const sessionId = req.cookies?.[SESSION_COOKIE_NAME];
    if (typeof sessionId === "string" && sessionId.length > 0) {
      const session = await store.findWebSession(sessionId, new Date().toISOString());
      if (session) {
        const providedCsrf = req.header("x-dg-csrf-token") ?? req.body?._csrf;
        if (!safeTokenMatch(session.csrfToken, providedCsrf)) {
          res.status(403).send("Invalid CSRF token.");
          return;
        }
        await store.deleteWebSession(sessionId);
      }
    }
    res.clearCookie(SESSION_COOKIE_NAME, { path: "/" });
    res.redirect(302, "/");
  });

  return router;
}
