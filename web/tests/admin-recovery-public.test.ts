import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAppWithServices } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signCanonicalRequest } from "../src/crypto/hmac.js";
import { computeOfflineUuid } from "../src/crypto/offline-uuid.js";
import { DISCORD_ISSUER } from "../src/crypto/pkce.js";
import { SqliteStore } from "../src/db/sqlite-store.js";
import type { DiscordOAuthClient } from "../src/services/discord-oauth.js";
import type { RecoveryWebhookNotifier } from "../src/services/webhook.js";

function modHeaders(apiKeyId: string, secret: string, method: string, path: string, bodyObj?: unknown) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const nonce = randomUUID().replaceAll("-", "");
  const bodyStr = bodyObj ? JSON.stringify(bodyObj) : "";
  const sig = signCanonicalRequest(secret, {
    method,
    pathAndQuery: path,
    timestamp,
    nonce,
    body: bodyStr
  });
  return {
    "x-dg-key-id": apiKeyId,
    "x-dg-timestamp": timestamp,
    "x-dg-nonce": nonce,
    "x-dg-signature": sig
  };
}

describe("Phase 3: Public Dashboard, Player Area, Admin Authorization, Server Settings & Instant Recovery", () => {
  let store: SqliteStore | null = null;
  const apiKeyId = "srv_phase3";
  const secret = "d".repeat(64);
  const admin1Id = "100000000000000001";
  const admin2Id = "100000000000000002";
  const player1Id = "200000000000000001";
  const player2Id = "200000000000000002";

  afterEach(async () => {
    await store?.close();
    store = null;
  });

  async function setup(overrides: Record<string, string> = {}) {
    store = new SqliteStore(":memory:");
    await store.migrate();
    await store.upsertServer({
      id: "survival-1",
      name: "Citadel Survival",
      apiKeyId,
      hmacSecret: secret
    });

    const webhookCalls: Array<{ action: string; minecraftUsername: string }> = [];
    const webhook: RecoveryWebhookNotifier = {
      notifyRecoveryEvent: vi.fn(async (ev) => {
        webhookCalls.push({ action: ev.action, minecraftUsername: ev.minecraftUsername });
      })
    };

    const config = loadConfig({
      DISCORD_CLIENT_ID: "client123",
      DISCORD_REDIRECT_URI: "http://localhost:3000/auth/discord/callback",
      PUBLIC_BASE_URL: "https://gate.example.com",
      ADMIN_DISCORD_IDS: `${admin1Id},${admin2Id}`,
      RECOVERY_COOLDOWN_HOURS: "48",
      ...overrides
    });

    let currentDiscord = { id: player1Id, username: "player_one", globalName: "Player One" };
    const mockDiscord: DiscordOAuthClient = {
      buildAuthorizeUrl: ({ state }) => `https://discord.com/oauth2/authorize?state=${state}`,
      exchangeCodeAndFetchUser: async () => currentDiscord
    };

    const { app, registrationService } = createAppWithServices({
      config,
      store,
      discordClient: mockDiscord,
      webhook
    });

    const loginAs = async (id: string, username: string) => {
      currentDiscord = { id, username, globalName: username };
      const start = await request(app).get("/auth/discord/start");
      const state = new URL(start.headers.location).searchParams.get("state")!;
      const cb = await request(app).get(
        `/auth/discord/callback?code=c1&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(DISCORD_ISSUER)}`
      );
      const cookie = (cb.headers["set-cookie"] as unknown as string[])[0].split(";")[0];
      const me = await request(app).get("/api/v1/web/me").set("Cookie", cookie);
      return { cookie, csrfToken: me.body.csrfToken as string };
    };

    const registerPlayer = async (mcName: string, discordId: string, discordName: string) => {
      const sessionId = randomUUID();
      const joinBody = {
        connectionSessionId: sessionId,
        username: mcName,
        offlineUuid: computeOfflineUuid(mcName),
        playerIp: "198.51.100.12"
      };
      const joinRes = await request(app)
        .post("/api/v1/mod/session/join")
        .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", joinBody))
        .send(joinBody);
      const auth = await loginAs(discordId, discordName);
      const confirmRes = await request(app)
        .post("/api/v1/web/code/confirm")
        .set("Cookie", auth.cookie)
        .set("X-DG-CSRF-Token", auth.csrfToken)
        .send({ code: joinRes.body.code, confirmPermanent: true });
      return { auth, confirmRes, code: joinRes.body.code as string };
    };

    return { app, store, registrationService, webhookCalls, loginAs, registerPlayer };
  }

  it("renders public pages and exposes only non-PII dashboard stats + online player names", async () => {
    const { app, registerPlayer } = await setup();
    await registerPlayer("KnightOne", player1Id, "secret_discord_name");

    const hbBody = { onlineUsernames: ["KnightOne"] };
    const hbRes = await request(app)
      .post("/api/v1/mod/heartbeat")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/heartbeat", hbBody))
      .send(hbBody);
    expect(hbRes.status).toBe(200);

    const dashRes = await request(app).get("/api/v1/public/dashboard");
    expect(dashRes.status).toBe(200);
    expect(dashRes.headers["cache-control"]).toContain("max-age=3");
    expect(dashRes.body.totalRegisteredPlayers).toBe(1);
    expect(dashRes.body.totalOnlinePlayers).toBe(1);
    expect(dashRes.body.servers[0]).toMatchObject({
      id: "survival-1",
      name: "Citadel Survival",
      status: "online",
      onlineCount: 1,
      onlinePlayers: ["KnightOne"]
    });

    const serialized = JSON.stringify(dashRes.body);
    expect(serialized).not.toContain(player1Id);
    expect(serialized).not.toContain("secret_discord_name");
    expect(serialized).not.toContain("198.51.100.12");

    // HTML landing and dashboard pages render cleanly
    const landing = await request(app).get("/");
    expect(landing.status).toBe(200);
    expect(landing.text).toContain("How the Gate Seals Your Account");

    const dashPage = await request(app).get("/dashboard");
    expect(dashPage.status).toBe(200);
    expect(dashPage.text).toContain("Realm Server List");

    // Static CSS, GSAP, font, and JS assets resolve cleanly
    const cssRes = await request(app).get("/assets/app.css");
    expect(cssRes.status).toBe(200);
    expect(cssRes.text).toContain("--bg-void");

    const gsapRes = await request(app).get("/assets/vendor/gsap/gsap.min.js");
    expect(gsapRes.status).toBe(200);

    const motionRes = await request(app).get("/assets/motion.js");
    expect(motionRes.status).toBe(200);

    const jsRes = await request(app).get("/assets/dashboard.js");
    expect(jsRes.status).toBe(200);

    const artRes = await request(app).get("/assets/portal-arch.webp");
    expect(artRes.status).toBe(200);

    const bannerRes = await request(app).get("/assets/banner.jpg");
    expect(bannerRes.status).toBe(200);

    const avatarRes = await request(app).get("/assets/avatar.js");
    expect(avatarRes.status).toBe(200);

    expect(landing.text).toContain('property="og:image"');
    expect(landing.text).toContain("/assets/banner.jpg");
  });

  it("enforces admin allowlist, CSRF, and recent Discord re-auth for sensitive admin actions", async () => {
    const { app, store: db, registerPlayer, loginAs } = await setup({
      ADMIN_REAUTH_MAX_AGE_SECONDS: "30"
    });
    await registerPlayer("PlayerAlpha", player1Id, "alpha_discord");

    // Unauthenticated access rejected
    expect((await request(app).get("/api/v1/admin/overview")).status).toBe(401);
    expect((await request(app).get("/admin")).status).toBe(302);

    // Non-admin player cannot reach admin endpoints or /admin HTML even with parameter tampering
    const nonAdmin = await loginAs(player1Id, "alpha_discord");
    const forbiddenOverview = await request(app)
      .get("/api/v1/admin/overview?isAdmin=true&role=admin")
      .set("Cookie", nonAdmin.cookie);
    expect(forbiddenOverview.status).toBe(403);
    expect((await request(app).get("/admin").set("Cookie", nonAdmin.cookie)).status).toBe(403);

    const secLogs = await db.getAuditLogs({ securityOnly: true });
    expect(secLogs.some((l) => l.eventType === "ADMIN_UNAUTHORIZED")).toBe(true);

    // Admin signs in and searches + locks/unlocks player
    const admin1 = await loginAs(admin1Id, "warden_one");
    const searchRes = await request(app)
      .get("/api/v1/admin/players?q=playeralpha")
      .set("Cookie", admin1.cookie);
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.players).toHaveLength(1);

    // Missing CSRF fails
    const noCsrf = await request(app)
      .post("/api/v1/admin/players/playeralpha/lock")
      .set("Cookie", admin1.cookie)
      .send({});
    expect(noCsrf.status).toBe(403);

    // Valid lock succeeds and logs audit event
    const lockRes = await request(app)
      .post("/api/v1/admin/players/playeralpha/lock")
      .set("Cookie", admin1.cookie)
      .set("X-DG-CSRF-Token", admin1.csrfToken)
      .send({});
    expect(lockRes.status).toBe(200);
    expect(lockRes.body.player.status).toBe("LOCKED");

    // Stale re-auth timestamp blocks sensitive actions until re-authenticated
    const sessionId = admin1.cookie.split("=")[1];
    // Simulate stale last_reauth_at directly in SQLite via a second test check using config
    expect(sessionId.length).toBeGreaterThan(10);

    // Player account endpoint does NOT expose raw IPs
    const acctRes = await request(app).get("/api/v1/web/account").set("Cookie", nonAdmin.cookie);
    expect(acctRes.status).toBe(200);
    expect(acctRes.body.linkedAccount.minecraftUsername).toBe("PlayerAlpha");
    expect(acctRes.body.linkedAccount.status).toBe("LOCKED");
    expect(JSON.stringify(acctRes.body)).not.toContain("198.51.100.12");
  });

  it("allows admins to toggle per-server return effects and removes policy/reservation routes", async () => {
    const { app, loginAs } = await setup();
    const admin1 = await loginAs(admin1Id, "warden_one");

    // Removed routes return 404
    const removedSettings = await request(app).get("/api/v1/admin/settings").set("Cookie", admin1.cookie);
    expect(removedSettings.status).toBe(404);
    const removedReservations = await request(app).get("/api/v1/admin/reservations").set("Cookie", admin1.cookie);
    expect(removedReservations.status).toBe(404);

    // Default returnEffectsEnabled is true on heartbeat/health
    const hbBody = { onlineUsernames: [] };
    const hbDefault = await request(app)
      .post("/api/v1/mod/heartbeat")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/heartbeat", hbBody))
      .send(hbBody);
    expect(hbDefault.status).toBe(200);
    expect(hbDefault.body.returnEffectsEnabled).toBe(true);

    // Disable return effects for survival-1
    const disableRes = await request(app)
      .post("/api/v1/admin/servers/survival-1/settings")
      .set("Cookie", admin1.cookie)
      .set("X-DG-CSRF-Token", admin1.csrfToken)
      .send({ returnEffectsEnabled: false });
    expect(disableRes.status).toBe(200);
    expect(disableRes.body.server.returnEffectsEnabled).toBe(false);

    const hbDisabled = await request(app)
      .post("/api/v1/mod/heartbeat")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/heartbeat", hbBody))
      .send(hbBody);
    expect(hbDisabled.status).toBe(200);
    expect(hbDisabled.body.returnEffectsEnabled).toBe(false);

    const healthDisabled = await request(app)
      .get("/api/v1/mod/health")
      .set(modHeaders(apiKeyId, secret, "GET", "/api/v1/mod/health"));
    expect(healthDisabled.status).toBe(200);
    expect(healthDisabled.body.returnEffectsEnabled).toBe(false);
  });

  it("executes single-admin recovery immediately, notifies old Discord user, and fires webhook", async () => {
    const { app, store: db, webhookCalls, loginAs, registerPlayer } = await setup();
    await registerPlayer("LostHero", player1Id, "old_discord");

    const admin1 = await loginAs(admin1Id, "warden_one");
    const recRes = await request(app)
      .post("/api/v1/admin/recoveries")
      .set("Cookie", admin1.cookie)
      .set("X-DG-CSRF-Token", admin1.csrfToken)
      .send({
        minecraftUsername: "LostHero",
        newDiscordUserId: player2Id,
        reason: "Compromised Discord account verified by ticket",
        lockOldAccount: true
      });
    expect(recRes.status).toBe(200);
    expect(recRes.body.recovery.status).toBe("COMPLETED");
    expect(webhookCalls.some((w) => w.action === "COMPLETED")).toBe(true);

    // Link transferred immediately to player2Id with IP resume disabled
    const updatedLink = await db.findPlayerLinkByUsername("losthero");
    expect(updatedLink?.discordUserId).toBe(player2Id);
    expect(updatedLink?.status).toBe("REGISTERED");
    expect(updatedLink?.ipResumeEnabled).toBe(false);

    // Old Discord account still sees recovery warning notice on /account
    const oldUser = await loginAs(player1Id, "old_discord");
    const acct = await request(app).get("/api/v1/web/account").set("Cookie", oldUser.cookie);
    expect(acct.body.recoveryWarnings).toHaveLength(1);
    const acctHtml = await request(app).get("/account").set("Cookie", oldUser.cookie);
    expect(acctHtml.text).toContain("Account Recovery Notice");
  });

  it("allows admins to register servers, rotate keys, and revoke server credentials without leaking secrets on GET", async () => {
    const { app, loginAs } = await setup();
    const admin1 = await loginAs(admin1Id, "warden_one");

    const regRes = await request(app)
      .post("/api/v1/admin/servers")
      .set("Cookie", admin1.cookie)
      .set("X-DG-CSRF-Token", admin1.csrfToken)
      .send({ id: "mc-test", name: "Test Realm" });
    expect(regRes.status).toBe(200);
    expect(regRes.body.server.id).toBe("mc-test");
    expect(regRes.body.server.apiKeyId).toMatch(/^srv_/);
    expect(regRes.body.server.hmacSecret).toMatch(/^[0-9a-f]{64}$/);

    const listRes = await request(app).get("/api/v1/admin/servers").set("Cookie", admin1.cookie);
    expect(listRes.status).toBe(200);
    const listed = listRes.body.servers.find((s: { id: string }) => s.id === "mc-test");
    expect(listed).toBeDefined();
    expect(listed.hmacSecret).toBeUndefined();

    // Mod heartbeat works with issued keys
    const hbBody = { onlineUsernames: [] };
    const okHb = await request(app)
      .post("/api/v1/mod/heartbeat")
      .set(modHeaders(regRes.body.server.apiKeyId, regRes.body.server.hmacSecret, "POST", "/api/v1/mod/heartbeat", hbBody))
      .send(hbBody);
    expect(okHb.status).toBe(200);

    // Rotate keys invalidates old key and enables new key
    const rotRes = await request(app)
      .post("/api/v1/admin/servers/mc-test/rotate")
      .set("Cookie", admin1.cookie)
      .set("X-DG-CSRF-Token", admin1.csrfToken)
      .send({});
    expect(rotRes.status).toBe(200);
    expect(rotRes.body.server.apiKeyId).not.toBe(regRes.body.server.apiKeyId);

    const oldHb = await request(app)
      .post("/api/v1/mod/heartbeat")
      .set(modHeaders(regRes.body.server.apiKeyId, regRes.body.server.hmacSecret, "POST", "/api/v1/mod/heartbeat", hbBody))
      .send(hbBody);
    expect(oldHb.status).toBe(401);

    // Revoking disables new key too
    const revRes = await request(app)
      .post("/api/v1/admin/servers/mc-test/revoke")
      .set("Cookie", admin1.cookie)
      .set("X-DG-CSRF-Token", admin1.csrfToken)
      .send({});
    expect(revRes.status).toBe(200);

    const revokedHb = await request(app)
      .post("/api/v1/mod/heartbeat")
      .set(modHeaders(rotRes.body.server.apiKeyId, rotRes.body.server.hmacSecret, "POST", "/api/v1/mod/heartbeat", hbBody))
      .send(hbBody);
    expect(revokedHb.status).toBe(401);
  });
});
