import { Router, type Response } from "express";
import { z } from "zod";
import type { PublicDashboardData, Store } from "../db/types.js";
import type { RateLimiter } from "../middleware/rate-limit.js";

export class PublicDashboardCache {
  private cachedAtMs = 0;
  private cachedData: PublicDashboardData | null = null;

  constructor(private readonly ttlMs = 3_000) {}

  invalidate(): void {
    this.cachedAtMs = 0;
    this.cachedData = null;
  }

  async get(store: Store, nowMs = Date.now()): Promise<PublicDashboardData> {
    if (this.cachedData && nowMs - this.cachedAtMs < this.ttlMs) {
      return this.cachedData;
    }
    const fresh = await store.getPublicDashboard(new Date(nowMs).toISOString());
    this.cachedData = fresh;
    this.cachedAtMs = nowMs;
    return fresh;
  }
}

export function createPublicRouter(params: {
  store: Store;
  rateLimiter: RateLimiter;
  dashboardCache: PublicDashboardCache;
}): Router {
  const router = Router();
  const { store, rateLimiter, dashboardCache } = params;

  router.get("/health", (_req, res: Response) => {
    res.json({ ok: true });
  });

  router.get("/stats", async (req, res: Response) => {
    const ip = req.ip ?? "unknown";
    const rl = rateLimiter.consume(`pub_stats:ip:${ip}`, { maxRequests: 60, windowMs: 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSeconds));
      res.status(429).json({ error: "rate_limited" });
      return;
    }
    const stats = await store.getPublicStats();
    res.setHeader("Cache-Control", "public, max-age=3");
    res.json(stats);
  });

  router.get("/dashboard", async (req, res: Response) => {
    const ip = req.ip ?? "unknown";
    const rl = rateLimiter.consume(`pub_dash:ip:${ip}`, { maxRequests: 60, windowMs: 60_000 });
    if (!rl.allowed) {
      res.setHeader("Retry-After", String(rl.retryAfterSeconds));
      res.status(429).json({ error: "rate_limited" });
      return;
    }

    const data = await dashboardCache.get(store);
    res.setHeader("Cache-Control", "public, max-age=3");
    // Enforce strict PII projection (never Discord IDs, Discord usernames, IPs, UUIDs, or login history)
    const sanitized = {
      totalRegisteredPlayers: data.totalRegisteredPlayers,
      totalOnlinePlayers: data.totalOnlinePlayers,
      lastUpdatedAt: data.lastUpdatedAt,
      servers: data.servers.map((s) => ({
        id: s.id,
        name: s.name,
        status: s.status,
        onlineCount: s.onlineCount,
        onlinePlayers: s.onlinePlayers,
        lastSeenAt: s.lastSeenAt
      }))
    };
    res.json(sanitized);
  });

  return router;
}
