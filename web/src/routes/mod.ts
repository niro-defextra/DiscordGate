import { Router, type Response } from "express";
import { z } from "zod";
import type { Store } from "../db/types.js";
import { createHmacAuthMiddleware, type AuthenticatedModRequest } from "../middleware/hmac-auth.js";
import type { RateLimiter } from "../middleware/rate-limit.js";
import type { ModEventBus } from "../services/event-bus.js";
import type { RegistrationService } from "../services/registration-service.js";
import type { PublicDashboardCache } from "./public.js";

const joinSchema = z.object({
  connectionSessionId: z.string().uuid(),
  username: z.string().regex(/^[A-Za-z0-9_]{1,16}$/),
  offlineUuid: z.string().uuid(),
  playerIp: z.string().min(1).max(64)
});

const disconnectSchema = z.object({
  connectionSessionId: z.string().uuid(),
  username: z.string().regex(/^[A-Za-z0-9_]{1,16}$/)
});

const heartbeatSchema = z.object({
  onlineUsernames: z.array(z.string().regex(/^[A-Za-z0-9_]{1,16}$/)).max(500)
});

export function createModRouter(params: {
  store: Store;
  registrationService: RegistrationService;
  eventBus: ModEventBus;
  rateLimiter: RateLimiter;
  dashboardCache?: PublicDashboardCache;
}): Router {
  const router = Router();
  const { store, registrationService, eventBus, rateLimiter, dashboardCache } = params;

  router.use(createHmacAuthMiddleware(store));

  router.get("/health", (req: AuthenticatedModRequest, res: Response) => {
    res.json({
      ok: true,
      serverId: req.modServer!.id,
      returnEffectsEnabled: req.modServer!.returnEffectsEnabled
    });
  });

  router.post("/heartbeat", async (req: AuthenticatedModRequest, res: Response) => {
    const rl = rateLimiter.consume(`mod_hb:srv:${req.modServer!.id}`, { maxRequests: 30, windowMs: 60_000 });
    if (!rl.allowed) {
      res.status(429).json({ error: "rate_limited" });
      return;
    }

    const parsed = heartbeatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_payload" });
      return;
    }

    await store.updateServerHeartbeat(req.modServer!.id, parsed.data.onlineUsernames, new Date().toISOString());
    dashboardCache?.invalidate();
    res.json({ ok: true, returnEffectsEnabled: req.modServer!.returnEffectsEnabled });
  });

  router.post("/session/join", async (req: AuthenticatedModRequest, res: Response) => {
    const parsed = joinSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_payload", issues: parsed.error.flatten() });
      return;
    }

    const { connectionSessionId, username, offlineUuid, playerIp } = parsed.data;
    const usernameLower = username.toLowerCase();

    const ipLimit = rateLimiter.consume(`mod_join:ip:${playerIp}`, { maxRequests: 20, windowMs: 60_000 });
    const userLimit = rateLimiter.consume(`mod_join:user:${usernameLower}`, { maxRequests: 10, windowMs: 60_000 });
    if (!ipLimit.allowed || !userLimit.allowed) {
      const retryAfter = Math.max(ipLimit.retryAfterSeconds, userLimit.retryAfterSeconds);
      await store.writeAuditLog({
        eventType: "RATE_LIMITED",
        serverId: req.modServer!.id,
        minecraftUsernameLower: usernameLower,
        ipAddress: playerIp,
        details: { endpoint: "/api/v1/mod/session/join" }
      });
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({ error: "rate_limited", retryAfterSeconds: retryAfter });
      return;
    }

    const result = await registrationService.handleModJoin({
      server: req.modServer!,
      connectionSessionId,
      username,
      offlineUuid,
      playerIp
    });

    res.json(result);
  });

  router.post("/session/disconnect", async (req: AuthenticatedModRequest, res: Response) => {
    const rl = rateLimiter.consume(`mod_disc:srv:${req.modServer!.id}`, { maxRequests: 120, windowMs: 60_000 });
    if (!rl.allowed) {
      res.status(429).json({ error: "rate_limited" });
      return;
    }

    const parsed = disconnectSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_payload" });
      return;
    }

    await registrationService.handleModDisconnect({
      serverId: req.modServer!.id,
      connectionSessionId: parsed.data.connectionSessionId
    });
    res.json({ ok: true });
  });

  router.get("/session/:connectionSessionId", async (req: AuthenticatedModRequest, res: Response) => {
    const rl = rateLimiter.consume(`mod_status:srv:${req.modServer!.id}`, { maxRequests: 300, windowMs: 60_000 });
    if (!rl.allowed) {
      res.status(429).json({ error: "rate_limited" });
      return;
    }

    const parsed = z.string().uuid().safeParse(req.params.connectionSessionId);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_session_id" });
      return;
    }

    const status = await store.checkSessionStatus(req.modServer!.id, parsed.data, new Date().toISOString());
    res.json(status);
  });

  router.get("/events", (req: AuthenticatedModRequest, res: Response) => {
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    res.write(": connected\n\n");
    const unsubscribe = eventBus.subscribe(req.modServer!.id, res);
    const keepalive = setInterval(() => {
      res.write(": keepalive\n\n");
    }, 20_000);
    keepalive.unref();

    req.on("close", () => {
      clearInterval(keepalive);
      unsubscribe();
    });
  });

  return router;
}
