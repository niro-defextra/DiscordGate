import { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { RecoveryRequestRecord, Store, WebSessionRecord } from "../db/types.js";
import { verifySessionCsrf } from "../middleware/admin-auth.js";
import type { RateLimiter } from "../middleware/rate-limit.js";
import type { RegistrationService } from "../services/registration-service.js";
import {
  renderAccountPage,
  renderAdminPage,
  renderDashboardPage,
  renderLandingPage,
  renderVerifyPage
} from "../views/pages.js";
import { SESSION_COOKIE_NAME } from "./auth.js";
import type { PublicDashboardCache } from "./public.js";

const previewSchema = z.object({
  code: z.string().min(4).max(32)
});

const confirmSchema = z.object({
  code: z.string().min(4).max(32),
  confirmPermanent: z.literal(true)
});

const approveSchema = z.object({
  matchCode: z.string().min(6).max(16)
});

async function getSessionFromRequest(store: Store, req: Request): Promise<WebSessionRecord | null> {
  const sessionId = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    return null;
  }
  return store.findWebSession(sessionId, new Date().toISOString());
}

async function getRecoveryWarnings(store: Store, session: WebSessionRecord | null): Promise<RecoveryRequestRecord[]> {
  if (!session) return [];
  const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
  return store.listRecoveryWarningsForDiscord(session.discordUserId, thirtyDaysAgo);
}

async function shouldShowVerifyNav(store: Store, session: WebSessionRecord | null): Promise<boolean> {
  if (!session) return true;
  const link = await store.findPlayerLinkByDiscordId(session.discordUserId);
  if (!link) return true;
  const pending = await store.listPendingLoginRequestsForDiscord(session.discordUserId, new Date().toISOString());
  return pending.length > 0;
}

export function createWebRouter(params: {
  store: Store;
  config: AppConfig;
  registrationService: RegistrationService;
  rateLimiter: RateLimiter;
  dashboardCache: PublicDashboardCache;
}): Router {
  const router = Router();
  const { store, config, registrationService, rateLimiter, dashboardCache } = params;
  const isAdminSession = (session: WebSessionRecord | null) =>
    Boolean(session && config.ADMIN_DISCORD_IDS.includes(session.discordUserId));

  router.get("/", async (req: Request, res: Response) => {
    const rawOtp = typeof req.query.otp === "string" ? req.query.otp.trim() : "";
    if (/^[0-9]{4,8}$/.test(rawOtp)) {
      res.redirect(302, `/verify?otp=${encodeURIComponent(rawOtp)}`);
      return;
    }
    const rawCode = typeof req.query.code === "string" ? req.query.code.trim() : "";
    if (/^[A-Za-z0-9-]{4,16}$/.test(rawCode)) {
      res.redirect(302, `/verify?code=${encodeURIComponent(rawCode.toUpperCase())}`);
      return;
    }
    const session = await getSessionFromRequest(store, req);
    const [dashboard, settings, recoveryWarnings, showVerifyNav] = await Promise.all([
      dashboardCache.get(store),
      store.getAppSettings(registrationService.defaultSettings()),
      getRecoveryWarnings(store, session),
      shouldShowVerifyNav(store, session)
    ]);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(
      renderLandingPage({
        session,
        isAdmin: isAdminSession(session),
        showVerifyNav,
        dashboard,
        policy: settings.registrationPolicy,
        recoveryWarnings
      })
    );
  });

  router.get("/dashboard", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    const [dashboard, recoveryWarnings, showVerifyNav] = await Promise.all([
      dashboardCache.get(store),
      getRecoveryWarnings(store, session),
      shouldShowVerifyNav(store, session)
    ]);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(
      renderDashboardPage({
        session,
        isAdmin: isAdminSession(session),
        showVerifyNav,
        dashboard,
        recoveryWarnings
      })
    );
  });

  router.get("/verify", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    const rawCodeParam = typeof req.query.code === "string" ? req.query.code.trim() : "";
    const prefillCode = /^[A-Za-z0-9-]{4,16}$/.test(rawCodeParam) ? rawCodeParam.toUpperCase() : "";
    const rawOtpParam = typeof req.query.otp === "string" ? req.query.otp.trim() : "";
    const prefillOtp = /^[0-9]{4,8}$/.test(rawOtpParam) ? rawOtpParam : "";
    const [link, settings, recoveryWarnings, pendingRequests] = await Promise.all([
      session ? store.findPlayerLinkByDiscordId(session.discordUserId) : Promise.resolve(null),
      store.getAppSettings(registrationService.defaultSettings()),
      getRecoveryWarnings(store, session),
      session
        ? store.listPendingLoginRequestsForDiscord(session.discordUserId, new Date().toISOString())
        : Promise.resolve([])
    ]);
    const hasPendingRequests = pendingRequests.length > 0;
    const showVerifyNav = !session || !link || hasPendingRequests;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(
      renderVerifyPage({
        session,
        isAdmin: isAdminSession(session),
        showVerifyNav,
        link,
        hasPendingRequests,
        prefillCode,
        prefillOtp,
        policy: settings.registrationPolicy,
        recoveryWarnings
      })
    );
  });

  router.get("/account", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    const [recoveryWarnings, showVerifyNav] = await Promise.all([
      getRecoveryWarnings(store, session),
      shouldShowVerifyNav(store, session)
    ]);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(
      renderAccountPage({
        session,
        isAdmin: isAdminSession(session),
        showVerifyNav,
        recoveryWarnings
      })
    );
  });

  router.get("/admin", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    if (!session) {
      res.redirect(302, "/auth/discord/start?returnTo=/admin");
      return;
    }
    if (!config.ADMIN_DISCORD_IDS.includes(session.discordUserId)) {
      await store.writeAuditLog({
        eventType: "ADMIN_UNAUTHORIZED",
        discordUserId: session.discordUserId,
        ipAddress: req.ip ?? null,
        details: { path: "/admin", method: "GET" }
      });
      res.status(403).send("Forbidden: Discord account is not on the admin allowlist.");
      return;
    }
    const adminMaxAgeMs = config.ADMIN_SESSION_TTL_MINUTES * 60_000;
    if (Date.now() - Date.parse(session.createdAt) > adminMaxAgeMs) {
      res.redirect(302, "/auth/discord/start?returnTo=/admin");
      return;
    }

    const [recoveryWarnings, showVerifyNav] = await Promise.all([
      getRecoveryWarnings(store, session),
      shouldShowVerifyNav(store, session)
    ]);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(renderAdminPage({ session, showVerifyNav, recoveryWarnings }));
  });

  router.get("/api/v1/web/me", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    if (!session) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }
    const link = await store.findPlayerLinkByDiscordId(session.discordUserId);
    res.json({
      discordUsername: session.discordUsername,
      isAdmin: isAdminSession(session),
      csrfToken: session.csrfToken,
      linkedAccount: link
        ? { minecraftUsername: link.minecraftUsername, status: link.status, lastSeenAt: link.lastSeenAt }
        : null
    });
  });

  router.get("/api/v1/web/account", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    if (!session) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }

    const ip = req.ip ?? "unknown";
    const rl = rateLimiter.consume(`web_acct:discord:${session.discordUserId}`, {
      maxRequests: 30,
      windowMs: 60_000
    });
    const ipRl = rateLimiter.consume(`web_acct:ip:${ip}`, { maxRequests: 30, windowMs: 60_000 });
    if (!rl.allowed || !ipRl.allowed) {
      res.status(429).json({ error: "rate_limited" });
      return;
    }

    const [link, recentLoginAttempts, recoveryWarnings] = await Promise.all([
      store.findPlayerLinkByDiscordId(session.discordUserId),
      store.listRecentLoginAttemptsForDiscord(session.discordUserId, 15),
      getRecoveryWarnings(store, session)
    ]);

    res.json({
      isAdmin: isAdminSession(session),
      serverIpResumeAllowed: true,
      ipResumeTtlSeconds: config.IP_RESUME_TTL_SECONDS,
      linkedAccount: link
        ? {
            minecraftUsername: link.minecraftUsername,
            status: link.status,
            ipResumeEnabled: link.ipResumeEnabled,
            linkedAt: link.linkedAt,
            lastSeenAt: link.lastSeenAt
          }
        : null,
      recentLoginAttempts,
      recoveryWarnings: recoveryWarnings.map((w) => ({
        id: w.id,
        minecraftUsername: w.minecraftUsername,
        status: w.status,
        executeAfter: w.executeAfter,
        createdAt: w.createdAt
      }))
    });
  });

  router.post("/api/v1/web/account/preferences", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    if (!session) {
      res.status(401).json({ error: "unauthenticated" });
      return;
    }
    if (!verifySessionCsrf(session, req)) {
      res.status(403).json({ error: "csrf_check_failed", message: "Invalid or missing CSRF token." });
      return;
    }

    const ip = req.ip ?? "unknown";
    const rl = rateLimiter.consume(`web_prefs:discord:${session.discordUserId}`, {
      maxRequests: 20,
      windowMs: 60_000
    });
    const ipRl = rateLimiter.consume(`web_prefs:ip:${ip}`, { maxRequests: 20, windowMs: 60_000 });
    if (!rl.allowed || !ipRl.allowed) {
      res.status(429).json({ error: "rate_limited" });
      return;
    }

    const parsed = z.object({ ipResumeEnabled: z.boolean() }).safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_payload" });
      return;
    }

    const updated = await store.setPlayerIpResumePreference(
      session.discordUserId,
      parsed.data.ipResumeEnabled,
      new Date().toISOString()
    );
    if (!updated) {
      res.status(404).json({ error: "account_not_linked" });
      return;
    }

    res.json({
      ok: true,
      ipResumeEnabled: updated.ipResumeEnabled,
      serverIpResumeAllowed: true
    });
  });

  router.get("/api/v1/web/login-requests", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    if (!session) {
      res.status(401).json({ error: "unauthenticated", message: "Please sign in with Discord first." });
      return;
    }
    const ip = req.ip ?? "unknown";
    const ipRl = rateLimiter.consume(`web_req_list:ip:${ip}`, { maxRequests: 30, windowMs: 60_000 });
    const discordRl = rateLimiter.consume(`web_req_list:discord:${session.discordUserId}`, {
      maxRequests: 30,
      windowMs: 60_000
    });
    if (!ipRl.allowed || !discordRl.allowed) {
      res.status(429).json({ error: "rate_limited", message: "Too many requests." });
      return;
    }

    const requests = await registrationService.listPendingLoginRequests(session.discordUserId);
    res.json({ requests });
  });

  router.post("/api/v1/web/login-requests/:id/approve", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    if (!session) {
      res.status(401).json({ error: "unauthenticated", message: "Please sign in with Discord first." });
      return;
    }
    if (!verifySessionCsrf(session, req)) {
      res.status(403).json({ error: "csrf_check_failed", message: "Invalid or missing CSRF token." });
      return;
    }

    const requestIdParsed = z.string().uuid().safeParse(req.params.id);
    if (!requestIdParsed.success) {
      res.status(400).json({ error: "invalid_request_id", message: "Invalid login request ID." });
      return;
    }

    const ip = req.ip ?? "unknown";
    const ipRl = rateLimiter.consume(`web_approve:ip:${ip}`, { maxRequests: 10, windowMs: 60_000 });
    const discordRl = rateLimiter.consume(`web_approve:discord:${session.discordUserId}`, {
      maxRequests: 10,
      windowMs: 60_000
    });
    if (!ipRl.allowed || !discordRl.allowed) {
      res.status(429).json({ error: "rate_limited", message: "Too many approval attempts." });
      return;
    }

    const parsed = approveSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_match_code_format", message: "Enter the 6-digit match code from chat." });
      return;
    }

    const result = await registrationService.approveLoginRequest({
      requestId: requestIdParsed.data,
      discordUserId: session.discordUserId,
      rawMatchCode: parsed.data.matchCode,
      ipAddress: ip
    });

    if (!result.ok) {
      const status = result.reason === "forbidden_wrong_user" ? 403 : result.reason === "too_many_attempts" ? 429 : 400;
      res.status(status).json({
        error: result.reason,
        message: "Approval rejected: " + result.reason.replaceAll("_", " ")
      });
      return;
    }

    res.json({
      ok: true,
      minecraftUsername: result.minecraftUsername,
      approvedAt: result.approvedAt
    });
  });

  router.post("/api/v1/web/login-requests/:id/deny", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    if (!session) {
      res.status(401).json({ error: "unauthenticated", message: "Please sign in with Discord first." });
      return;
    }
    if (!verifySessionCsrf(session, req)) {
      res.status(403).json({ error: "csrf_check_failed", message: "Invalid or missing CSRF token." });
      return;
    }

    const requestIdParsed = z.string().uuid().safeParse(req.params.id);
    if (!requestIdParsed.success) {
      res.status(400).json({ error: "invalid_request_id", message: "Invalid login request ID." });
      return;
    }

    const ip = req.ip ?? "unknown";
    const ipRl = rateLimiter.consume(`web_deny:ip:${ip}`, { maxRequests: 15, windowMs: 60_000 });
    const discordRl = rateLimiter.consume(`web_deny:discord:${session.discordUserId}`, {
      maxRequests: 15,
      windowMs: 60_000
    });
    if (!ipRl.allowed || !discordRl.allowed) {
      res.status(429).json({ error: "rate_limited", message: "Too many requests." });
      return;
    }

    const result = await registrationService.denyLoginRequest({
      requestId: requestIdParsed.data,
      discordUserId: session.discordUserId,
      ipAddress: ip
    });

    if (!result.ok) {
      const status = result.reason === "forbidden_wrong_user" ? 403 : 400;
      res.status(status).json({ error: result.reason, message: "Could not deny request." });
      return;
    }

    res.json({ ok: true, minecraftUsername: result.minecraftUsername });
  });

  router.post("/api/v1/web/code/preview", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    if (!session) {
      res.status(401).json({ error: "unauthenticated", message: "Please sign in with Discord first." });
      return;
    }
    if (!verifySessionCsrf(session, req)) {
      res.status(403).json({ error: "csrf_check_failed", message: "Invalid or missing CSRF token." });
      return;
    }

    const ip = req.ip ?? "unknown";
    const ipRl = rateLimiter.consume(`web_preview:ip:${ip}`, { maxRequests: 15, windowMs: 60_000 });
    const discordRl = rateLimiter.consume(`web_preview:discord:${session.discordUserId}`, {
      maxRequests: 10,
      windowMs: 60_000
    });
    if (!ipRl.allowed || !discordRl.allowed) {
      res.status(429).json({ error: "rate_limited", message: "Too many attempts. Please wait a minute." });
      return;
    }

    const parsed = previewSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_code_format", message: "Enter the 8-character code shown in chat." });
      return;
    }

    const result = await registrationService.previewCode({
      rawCode: parsed.data.code,
      discordUserId: session.discordUserId
    });

    if (!result.ok) {
      const messageMap: Record<typeof result.reason, string> = {
        invalid_code_format: "Invalid code format. Enter the 8-character code from Minecraft chat.",
        code_not_found: "Code not found, expired, or disconnected. Rejoin the server for a fresh code.",
        discord_already_linked: "This Discord account is already permanently linked to a Minecraft username.",
        minecraft_already_linked: "That Minecraft username is already permanently linked."
      };
      res.status(400).json({ error: result.reason, message: messageMap[result.reason] });
      return;
    }

    res.json({
      normalizedCode: result.normalizedCode,
      minecraftUsername: result.minecraftUsername,
      expiresAt: result.expiresAt
    });
  });

  router.post("/api/v1/web/code/confirm", async (req: Request, res: Response) => {
    const session = await getSessionFromRequest(store, req);
    if (!session) {
      res.status(401).json({ error: "unauthenticated", message: "Please sign in with Discord first." });
      return;
    }
    if (!verifySessionCsrf(session, req)) {
      res.status(403).json({ error: "csrf_check_failed", message: "Invalid or missing CSRF token." });
      return;
    }

    const ip = req.ip ?? "unknown";
    const ipRl = rateLimiter.consume(`web_confirm:ip:${ip}`, { maxRequests: 10, windowMs: 60_000 });
    const discordRl = rateLimiter.consume(`web_confirm:discord:${session.discordUserId}`, {
      maxRequests: 5,
      windowMs: 60_000
    });
    if (!ipRl.allowed || !discordRl.allowed) {
      res.status(429).json({ error: "rate_limited", message: "Too many confirmation attempts. Please wait." });
      return;
    }

    const parsed = confirmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "confirmation_required", message: "You must confirm the permanent link." });
      return;
    }

    const result = await registrationService.confirmCode({
      rawCode: parsed.data.code,
      discordUserId: session.discordUserId,
      discordUsername: session.discordUsername,
      ipAddress: ip
    });

    if (!result.ok) {
      res.status(400).json({
        error: result.reason,
        message: "Could not complete linking (" + result.reason.replaceAll("_", " ") + ")."
      });
      return;
    }

    dashboardCache.invalidate();

    res.json({
      ok: true,
      minecraftUsername: result.link.minecraftUsername,
      linkedAt: result.link.linkedAt
    });
  });

  return router;
}
