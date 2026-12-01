import { randomBytes, randomUUID } from "node:crypto";
import { Router, type Response } from "express";
import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { Store } from "../db/types.js";
import {
  createAdminAuthMiddleware,
  createReauthMiddleware,
  type AuthenticatedAdminRequest
} from "../middleware/admin-auth.js";
import type { RateLimiter } from "../middleware/rate-limit.js";
import type { ModEventBus } from "../services/event-bus.js";
import type { RegistrationService } from "../services/registration-service.js";
import type { RecoveryWebhookNotifier } from "../services/webhook.js";

const recoveryCreateSchema = z.object({
  minecraftUsername: z.string().regex(/^[A-Za-z0-9_]{1,16}$/),
  newDiscordUserId: z.string().regex(/^\d{15,22}$/),
  reason: z.string().min(3).max(300),
  lockOldAccount: z.boolean().optional().default(true)
});

const serverRegisterSchema = z.object({
  id: z.string().trim().regex(/^[a-zA-Z0-9_-]{2,48}$/),
  name: z.string().trim().min(1).max(80)
});

const serverSettingsSchema = z.object({
  returnEffectsEnabled: z.boolean()
});

export function createAdminRouter(params: {
  store: Store;
  config: AppConfig;
  rateLimiter: RateLimiter;
  registrationService: RegistrationService;
  eventBus: ModEventBus;
  webhook?: RecoveryWebhookNotifier;
}): Router {
  const router = Router();
  const { store, config, rateLimiter, eventBus, webhook } = params;
  const requireReauth = createReauthMiddleware(config);

  router.use(createAdminAuthMiddleware({ store, config, rateLimiter }));

  router.get("/overview", async (req: AuthenticatedAdminRequest, res: Response) => {
    const nowIso = new Date().toISOString();
    const [dashboard, recoveries, servers] = await Promise.all([
      store.getPublicDashboard(nowIso),
      store.listRecoveryRequests(50),
      store.listServers()
    ]);

    res.json({
      adminDiscordId: req.adminSession!.discordUserId,
      singleAdminRecoveryMode: true,
      recoveryCooldownHours: 0,
      publicBaseUrl: config.PUBLIC_BASE_URL,
      onlineServers: dashboard.servers,
      servers,
      totalRegisteredPlayers: dashboard.totalRegisteredPlayers,
      totalOnlinePlayers: dashboard.totalOnlinePlayers,
      recoveries
    });
  });

  router.get("/servers", async (_req: AuthenticatedAdminRequest, res: Response) => {
    const servers = await store.listServers();
    res.json({ servers });
  });

  router.post("/servers", requireReauth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const parsed = serverRegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_payload", issues: parsed.error.flatten() });
      return;
    }

    const apiKeyId = `srv_${randomBytes(10).toString("hex")}`;
    const hmacSecret = randomBytes(32).toString("hex");
    const server = await store.upsertServer({
      id: parsed.data.id,
      name: parsed.data.name,
      apiKeyId,
      hmacSecret
    });

    await store.writeAuditLog(
      {
        eventType: "SERVER_REGISTERED",
        serverId: server.id,
        discordUserId: req.adminSession!.discordUserId,
        details: { name: server.name, apiKeyId }
      },
      new Date().toISOString()
    );

    res.json({
      ok: true,
      server: {
        id: server.id,
        name: server.name,
        apiKeyId: server.apiKeyId,
        hmacSecret: server.hmacSecret,
        createdAt: server.createdAt
      }
    });
  });

  router.post("/servers/:id/rotate", requireReauth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const idParsed = serverRegisterSchema.shape.id.safeParse(req.params.id);
    if (!idParsed.success) {
      res.status(400).json({ error: "invalid_server_id" });
      return;
    }

    const servers = await store.listServers();
    const existing = servers.find((s) => s.id === idParsed.data);
    if (!existing) {
      res.status(404).json({ error: "server_not_found" });
      return;
    }

    const apiKeyId = `srv_${randomBytes(10).toString("hex")}`;
    const hmacSecret = randomBytes(32).toString("hex");
    const updated = await store.upsertServer({
      id: existing.id,
      name: existing.name,
      apiKeyId,
      hmacSecret
    });

    await store.writeAuditLog(
      {
        eventType: "SERVER_KEY_ROTATED",
        serverId: updated.id,
        discordUserId: req.adminSession!.discordUserId,
        details: { name: updated.name, apiKeyId }
      },
      new Date().toISOString()
    );

    res.json({
      ok: true,
      server: {
        id: updated.id,
        name: updated.name,
        apiKeyId: updated.apiKeyId,
        hmacSecret: updated.hmacSecret,
        createdAt: updated.createdAt
      }
    });
  });

  router.post("/servers/:id/revoke", requireReauth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const idParsed = serverRegisterSchema.shape.id.safeParse(req.params.id);
    if (!idParsed.success) {
      res.status(400).json({ error: "invalid_server_id" });
      return;
    }

    const revoked = await store.revokeServer(
      idParsed.data,
      req.adminSession!.discordUserId,
      new Date().toISOString()
    );
    if (!revoked) {
      res.status(404).json({ error: "server_not_found_or_already_revoked" });
      return;
    }
    res.json({ ok: true });
  });

  router.post("/servers/:id/settings", requireReauth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const idParsed = serverRegisterSchema.shape.id.safeParse(req.params.id);
    if (!idParsed.success) {
      res.status(400).json({ error: "invalid_server_id" });
      return;
    }

    const parsed = serverSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_payload", issues: parsed.error.flatten() });
      return;
    }

    const updated = await store.setServerReturnEffects(
      idParsed.data,
      parsed.data.returnEffectsEnabled,
      req.adminSession!.discordUserId,
      new Date().toISOString()
    );
    if (!updated) {
      res.status(404).json({ error: "server_not_found" });
      return;
    }

    eventBus.emitServerSettings(updated.id, {
      returnEffectsEnabled: updated.returnEffectsEnabled
    });

    res.json({ ok: true, server: updated });
  });

  router.get("/players", async (req: AuthenticatedAdminRequest, res: Response) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const players = await store.searchPlayerLinks(q, 50);
    res.json({ players });
  });

  router.get("/players/:username", async (req: AuthenticatedAdminRequest, res: Response) => {
    const usernameLower = String(req.params.username ?? "").trim().toLowerCase();
    const player = await store.findPlayerLinkByUsername(usernameLower);
    if (!player) {
      res.status(404).json({ error: "player_not_found" });
      return;
    }
    const recentLogins = await store.listRecentLoginAttemptsForPlayer(usernameLower, 20);
    res.json({ player, recentLogins });
  });

  router.post("/players/:username/lock", requireReauth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const usernameLower = String(req.params.username ?? "").trim().toLowerCase();
    const nowIso = new Date().toISOString();
    const updated = await store.setPlayerStatus(usernameLower, "LOCKED", nowIso, {
      adminDiscordId: req.adminSession!.discordUserId
    });
    if (!updated) {
      res.status(404).json({ error: "player_not_found" });
      return;
    }

    // Notify connected servers if player has any pending/active session
    const dashboard = await store.getPublicDashboard(nowIso);
    for (const srv of dashboard.servers) {
      if (srv.onlinePlayers.some((n) => n.toLowerCase() === usernameLower)) {
        eventBus.emitLoginDenied(srv.id, {
          connectionSessionId: "00000000-0000-0000-0000-000000000000",
          username: updated.minecraftUsername,
          reason: "locked"
        });
      }
    }

    res.json({ ok: true, player: updated });
  });

  router.post("/players/:username/unlock", requireReauth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const usernameLower = String(req.params.username ?? "").trim().toLowerCase();
    const updated = await store.setPlayerStatus(usernameLower, "VERIFIED", new Date().toISOString(), {
      adminDiscordId: req.adminSession!.discordUserId
    });
    if (!updated) {
      res.status(404).json({ error: "player_not_found" });
      return;
    }
    res.json({ ok: true, player: updated });
  });

  router.post("/players/:username/unlink", requireReauth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const usernameLower = String(req.params.username ?? "").trim().toLowerCase();
    const removed = await store.unlinkPlayer(usernameLower, req.adminSession!.discordUserId, new Date().toISOString());
    if (!removed) {
      res.status(404).json({ error: "player_not_found" });
      return;
    }
    res.json({ ok: true, unlinkedUsername: removed.minecraftUsername });
  });

  router.get("/audit-logs", async (req: AuthenticatedAdminRequest, res: Response) => {
    const logs = await store.getAuditLogs({
      eventType: typeof req.query.eventType === "string" && req.query.eventType ? req.query.eventType : undefined,
      actor: typeof req.query.actor === "string" && req.query.actor ? req.query.actor : undefined,
      from: typeof req.query.from === "string" && req.query.from ? req.query.from : undefined,
      to: typeof req.query.to === "string" && req.query.to ? req.query.to : undefined,
      securityOnly: req.query.securityOnly === "true",
      limit: req.query.limit ? Math.min(Number(req.query.limit) || 50, 200) : 100
    });
    res.json({ logs });
  });

  router.get("/security-events", async (_req: AuthenticatedAdminRequest, res: Response) => {
    const logs = await store.getAuditLogs({ securityOnly: true, limit: 100 });
    res.json({ logs });
  });

  router.get("/recoveries", async (_req: AuthenticatedAdminRequest, res: Response) => {
    const recoveries = await store.listRecoveryRequests(50);
    res.json({ recoveries, singleAdminMode: true });
  });

  router.post("/recoveries", requireReauth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const parsed = recoveryCreateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid_payload", issues: parsed.error.flatten() });
      return;
    }
    const result = await store.createRecoveryRequest({
      id: randomUUID(),
      minecraftUsernameLower: parsed.data.minecraftUsername.toLowerCase(),
      newDiscordUserId: parsed.data.newDiscordUserId,
      reason: parsed.data.reason,
      lockOldAccount: parsed.data.lockOldAccount,
      createdByAdminId: req.adminSession!.discordUserId,
      cooldownHours: 0,
      singleAdminMode: true,
      nowIso: new Date().toISOString()
    });

    if (!result.ok) {
      res.status(400).json({ error: result.reason });
      return;
    }

    await webhook?.notifyRecoveryEvent({
      action: "COMPLETED",
      recoveryId: result.recovery.id,
      minecraftUsername: result.recovery.minecraftUsername,
      actorDiscordId: req.adminSession!.discordUserId,
      details: `New Discord ID: ${result.recovery.newDiscordUserId} | Status: ${result.recovery.status}`
    });

    res.json({ ok: true, recovery: result.recovery });
  });

  router.post("/recoveries/:id/approve", requireReauth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const idParsed = z.string().uuid().safeParse(req.params.id);
    if (!idParsed.success) {
      res.status(400).json({ error: "invalid_recovery_id" });
      return;
    }
    const result = await store.approveRecoveryRequest({
      recoveryId: idParsed.data,
      approverAdminId: req.adminSession!.discordUserId,
      singleAdminMode: config.RECOVERY_SINGLE_ADMIN_MODE,
      nowIso: new Date().toISOString()
    });

    if (!result.ok) {
      const status = result.reason === "same_admin_cannot_approve" ? 403 : 400;
      res.status(status).json({ error: result.reason });
      return;
    }

    await webhook?.notifyRecoveryEvent({
      action: "APPROVED",
      recoveryId: result.recovery.id,
      minecraftUsername: result.recovery.minecraftUsername,
      actorDiscordId: req.adminSession!.discordUserId,
      details: `Cooldown active until ${result.recovery.executeAfter}`
    });

    res.json({ ok: true, recovery: result.recovery });
  });

  router.post("/recoveries/:id/cancel", requireReauth, async (req: AuthenticatedAdminRequest, res: Response) => {
    const idParsed = z.string().uuid().safeParse(req.params.id);
    if (!idParsed.success) {
      res.status(400).json({ error: "invalid_recovery_id" });
      return;
    }
    const result = await store.cancelRecoveryRequest({
      recoveryId: idParsed.data,
      adminDiscordId: req.adminSession!.discordUserId,
      nowIso: new Date().toISOString()
    });
    if (!result.ok) {
      res.status(400).json({ error: result.reason });
      return;
    }

    await webhook?.notifyRecoveryEvent({
      action: "CANCELLED",
      recoveryId: result.recovery.id,
      minecraftUsername: result.recovery.minecraftUsername,
      actorDiscordId: req.adminSession!.discordUserId,
      details: `Recovery request cancelled.`
    });

    res.json({ ok: true, recovery: result.recovery });
  });

  return router;
}
