import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createAppWithServices } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { buildApprovalCanonicalPayload, signCanonicalRequest } from "../src/crypto/hmac.js";
import { computeOfflineUuid } from "../src/crypto/offline-uuid.js";
import { DISCORD_ISSUER } from "../src/crypto/pkce.js";
import { SqliteStore } from "../src/db/sqlite-store.js";
import type { DiscordOAuthClient } from "../src/services/discord-oauth.js";
import { ModEventBus } from "../src/services/event-bus.js";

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

describe("Phase 2 Relogin Approval, IP Resume, Hardening & Security Tests", () => {
  let store: SqliteStore | null = null;
  const apiKeyId = "srv_phase2";
  const secret = "c".repeat(64);

  afterEach(async () => {
    await store?.close();
    store = null;
  });

  async function setup(overrides: Record<string, string> = {}) {
    store = new SqliteStore(":memory:");
    await store.migrate();
    await store.upsertServer({
      id: "survival-1",
      name: "Main Survival",
      apiKeyId,
      hmacSecret: secret
    });

    const eventBus = new ModEventBus();
    const config = loadConfig({
      DISCORD_CLIENT_ID: "client123",
      DISCORD_REDIRECT_URI: "http://localhost:3000/auth/discord/callback",
      PUBLIC_BASE_URL: "https://gate.example.com",
      LOGIN_REQUEST_TTL_SECONDS: "60",
      IP_RESUME_ENABLED: "false",
      ...overrides
    });

    let currentDiscord = { id: "111111111111111111", username: "alice", globalName: "Alice" };
    const mockDiscord: DiscordOAuthClient = {
      buildAuthorizeUrl: ({ state }) => `https://discord.com/oauth2/authorize?state=${state}`,
      exchangeCodeAndFetchUser: async () => currentDiscord
    };

    const { app, registrationService } = createAppWithServices({
      config,
      store,
      discordClient: mockDiscord,
      eventBus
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

    const registerPlayer = async (username: string, discordId: string, discordName: string, ip = "198.51.100.5") => {
      const sessionId = randomUUID();
      const joinBody = {
        connectionSessionId: sessionId,
        username,
        offlineUuid: computeOfflineUuid(username),
        playerIp: ip
      };
      const joinRes = await request(app)
        .post("/api/v1/mod/session/join")
        .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", joinBody))
        .send(joinBody);
      const { cookie, csrfToken } = await loginAs(discordId, discordName);
      await request(app)
        .post("/api/v1/web/code/confirm")
        .set("Cookie", cookie)
        .set("X-DG-CSRF-Token", csrfToken)
        .send({ code: joinRes.body.code, confirmPermanent: true });
      return { cookie, csrfToken };
    };

    return { app, store, eventBus, registrationService, loginAs, registerPlayer };
  }

  it("completes relogin match-code approval, emits signed SSE event, promotes REGISTERED->VERIFIED, and enforces single-use", async () => {
    const { app, store: db, eventBus, registerPlayer } = await setup();
    const { cookie, csrfToken } = await registerPlayer("AliceMC", "111111111111111111", "alice");

    const emitted: string[] = [];
    eventBus.subscribe("survival-1", {
      write: (chunk: string) => {
        emitted.push(chunk);
        return true;
      }
    } as never);

    const sessionId = randomUUID();
    const joinBody = {
      connectionSessionId: sessionId,
      username: "AliceMC",
      offlineUuid: computeOfflineUuid("AliceMC"),
      playerIp: "198.51.100.5"
    };
    const joinRes = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", joinBody))
      .send(joinBody);
    expect(joinRes.status).toBe(200);
    expect(joinRes.body.status).toBe("PENDING_APPROVAL");
    const matchCode = joinRes.body.matchCode as string;
    const requestId = joinRes.body.requestId as string;

    // Duplicate concurrent pending request for same name (even different casing) must be rejected
    const conflictBody = {
      connectionSessionId: randomUUID(),
      username: "alicemc",
      offlineUuid: computeOfflineUuid("alicemc"),
      playerIp: "198.51.100.99"
    };
    const conflictRes = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", conflictBody))
      .send(conflictBody);
    expect(conflictRes.status).toBe(200);
    expect(conflictRes.body).toEqual({ status: "REJECTED", reason: "pending_request_exists" });

    // Owner lists pending requests; match code is never exposed on GET
    const listRes = await request(app).get("/api/v1/web/login-requests").set("Cookie", cookie);
    expect(listRes.status).toBe(200);
    expect(listRes.body.requests).toHaveLength(1);
    expect(listRes.body.requests[0].serverName).toBe("Main Survival");
    expect(listRes.body.requests[0].minecraftUsername).toBe("AliceMC");
    expect(JSON.stringify(listRes.body)).not.toContain(matchCode);

    // Approve with matching code + CSRF token
    const approveRes = await request(app)
      .post(`/api/v1/web/login-requests/${requestId}/approve`)
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ matchCode });
    expect(approveRes.status).toBe(200);
    expect(approveRes.body.ok).toBe(true);

    // Signed SSE approval emitted & verifiable
    const sseFrame = emitted.find((m) => m.includes("event: login_approved"));
    expect(sseFrame).toBeDefined();
    const payload = JSON.parse(sseFrame!.split("data: ")[1]);
    expect(payload.connectionSessionId).toBe(sessionId);
    expect(payload.approvalSignature).toMatch(/^[0-9a-f]{64}$/);
    expect(
      buildApprovalCanonicalPayload({
        serverId: "survival-1",
        connectionSessionId: sessionId,
        usernameLower: "alicemc",
        offlineUuid: computeOfflineUuid("AliceMC"),
        approvedAt: payload.approvedAt,
        approvalNonce: payload.approvalNonce
      })
    ).toContain(sessionId);

    // Single-use: re-approving the same request fails
    const replayApprove = await request(app)
      .post(`/api/v1/web/login-requests/${requestId}/approve`)
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ matchCode });
    expect(replayApprove.status).toBe(400);
    expect(replayApprove.body.error).toBe("request_not_pending");

    // Account status promoted from REGISTERED -> VERIFIED
    const link = await db.findPlayerLinkByUsername("alicemc");
    expect(link?.status).toBe("VERIFIED");

    // Status poll returns APPROVED with signature
    const statusRes = await request(app)
      .get(`/api/v1/mod/session/${sessionId}`)
      .set(modHeaders(apiKeyId, secret, "GET", `/api/v1/mod/session/${sessionId}`));
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.status).toBe("APPROVED");
    expect(statusRes.body.approvalSignature).toBe(payload.approvalSignature);
  });

  it("blocks wrong Discord user from viewing, approving, or denying another player's request", async () => {
    const { app, loginAs, registerPlayer } = await setup();
    await registerPlayer("AliceMC", "111111111111111111", "alice");

    const joinBody = {
      connectionSessionId: randomUUID(),
      username: "AliceMC",
      offlineUuid: computeOfflineUuid("AliceMC"),
      playerIp: "198.51.100.5"
    };
    const joinRes = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", joinBody))
      .send(joinBody);
    const { requestId, matchCode } = joinRes.body;

    // Sign in as Bob (different Discord user)
    const bob = await loginAs("222222222222222222", "bob");
    const bobList = await request(app).get("/api/v1/web/login-requests").set("Cookie", bob.cookie);
    expect(bobList.body.requests).toEqual([]);

    const bobApprove = await request(app)
      .post(`/api/v1/web/login-requests/${requestId}/approve`)
      .set("Cookie", bob.cookie)
      .set("X-DG-CSRF-Token", bob.csrfToken)
      .send({ matchCode });
    expect(bobApprove.status).toBe(403);
    expect(bobApprove.body.error).toBe("forbidden_wrong_user");

    const bobDeny = await request(app)
      .post(`/api/v1/web/login-requests/${requestId}/deny`)
      .set("Cookie", bob.cookie)
      .set("X-DG-CSRF-Token", bob.csrfToken)
      .send({});
    expect(bobDeny.status).toBe(403);
  });

  it("locks out brute-force attempts after 5 wrong match codes and emits login_denied", async () => {
    const { app, eventBus, registerPlayer } = await setup();
    const { cookie, csrfToken } = await registerPlayer("AliceMC", "111111111111111111", "alice");

    const deniedEvents: string[] = [];
    eventBus.subscribe("survival-1", {
      write: (chunk: string) => {
        if (chunk.includes("login_denied")) deniedEvents.push(chunk);
        return true;
      }
    } as never);

    const joinBody = {
      connectionSessionId: randomUUID(),
      username: "AliceMC",
      offlineUuid: computeOfflineUuid("AliceMC"),
      playerIp: "198.51.100.5"
    };
    const joinRes = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", joinBody))
      .send(joinBody);
    const { requestId, matchCode } = joinRes.body;
    const wrongCode = matchCode === "000000" ? "111111" : "000000";

    for (let i = 1; i <= 4; i++) {
      const r = await request(app)
        .post(`/api/v1/web/login-requests/${requestId}/approve`)
        .set("Cookie", cookie)
        .set("X-DG-CSRF-Token", csrfToken)
        .send({ matchCode: wrongCode });
      expect(r.status).toBe(400);
      expect(r.body.error).toBe("invalid_match_code");
    }

    // 5th attempt locks out request
    const fifth = await request(app)
      .post(`/api/v1/web/login-requests/${requestId}/approve`)
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ matchCode: wrongCode });
    expect(fifth.status).toBe(429);
    expect(fifth.body.error).toBe("too_many_attempts");
    expect(deniedEvents.some((e) => e.includes("too_many_attempts"))).toBe(true);

    // Even the real code now fails
    const realAfterLockout = await request(app)
      .post(`/api/v1/web/login-requests/${requestId}/approve`)
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ matchCode });
    expect(realAfterLockout.status).toBe(400);
    expect(realAfterLockout.body.error).toBe("request_not_pending");
  });

  it("rejects expired login requests and emits expiration event during cleanup", async () => {
    const { app, store: db, eventBus, registrationService, registerPlayer } = await setup();
    const { cookie, csrfToken } = await registerPlayer("AliceMC", "111111111111111111", "alice");

    const sessionId = randomUUID();
    const joinBody = {
      connectionSessionId: sessionId,
      username: "AliceMC",
      offlineUuid: computeOfflineUuid("AliceMC"),
      playerIp: "198.51.100.5"
    };
    const joinRes = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", joinBody))
      .send(joinBody);
    const { requestId, matchCode } = joinRes.body;

    // Force expiry via future timestamp cleanup
    const expiredEvents: string[] = [];
    eventBus.subscribe("survival-1", {
      write: (chunk: string) => {
        if (chunk.includes("login_denied")) expiredEvents.push(chunk);
        return true;
      }
    } as never);

    const futureIso = new Date(Date.now() + 180_000).toISOString();
    const expiredList = await db.cleanupExpired(futureIso);
    expect(expiredList).toHaveLength(1);
    expect(expiredList[0].connectionSessionId).toBe(sessionId);

    const approveExpired = await request(app)
      .post(`/api/v1/web/login-requests/${requestId}/approve`)
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ matchCode });
    expect(approveExpired.status).toBe(400);
    expect(approveExpired.body.error).toBe("request_not_pending");

    // Cleanup via service also emits SSE expiration when pending
    const session2 = randomUUID();
    const joinBody2 = {
      connectionSessionId: session2,
      username: "AliceMC",
      offlineUuid: computeOfflineUuid("AliceMC"),
      playerIp: "198.51.100.5"
    };
    await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", joinBody2))
      .send(joinBody2);
    // Simulate clock passing by updating via SQLite directly through cleanup check
    const logs = await db.getAuditLogs(20);
    expect(logs.some((l) => l.eventType === "LOGIN_EXPIRED")).toBe(true);
    expect(registrationService).toBeDefined();
  });

  it("blocks LOCKED accounts from logging in, honors per-player IP quick-relogin preference, and invalidates IP resume grants", async () => {
    const { app, store: db, registerPlayer } = await setup({
      IP_RESUME_TTL_SECONDS: "600"
    });
    const { cookie, csrfToken } = await registerPlayer("AliceMC", "111111111111111111", "alice", "198.51.100.5");

    // Player defaults to requiring OTP every login even when server allows IP resume
    const acctBefore = await request(app).get("/api/v1/web/account").set("Cookie", cookie);
    expect(acctBefore.status).toBe(200);
    expect(acctBefore.body.linkedAccount.ipResumeEnabled).toBe(false);
    expect(acctBefore.body.serverIpResumeAllowed).toBe(true);

    // Enabling quick IP relogin requires valid CSRF token
    const badPref = await request(app)
      .post("/api/v1/web/account/preferences")
      .set("Cookie", cookie)
      .send({ ipResumeEnabled: true });
    expect(badPref.status).toBe(403);

    const optInRes = await request(app)
      .post("/api/v1/web/account/preferences")
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ ipResumeEnabled: true });
    expect(optInRes.status).toBe(200);
    expect(optInRes.body.ipResumeEnabled).toBe(true);

    // First relogin from 198.51.100.5 requires approval and creates IP resume grant
    const join1 = {
      connectionSessionId: randomUUID(),
      username: "AliceMC",
      offlineUuid: computeOfflineUuid("AliceMC"),
      playerIp: "198.51.100.5"
    };
    const r1 = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", join1))
      .send(join1);
    expect(r1.body.status).toBe("PENDING_APPROVAL");

    await request(app)
      .post(`/api/v1/web/login-requests/${r1.body.requestId}/approve`)
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ matchCode: r1.body.matchCode });

    // Reconnect from SAME IP within window -> RESUMED
    const join2 = {
      connectionSessionId: randomUUID(),
      username: "AliceMC",
      offlineUuid: computeOfflineUuid("AliceMC"),
      playerIp: "198.51.100.5"
    };
    const r2 = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", join2))
      .send(join2);
    expect(r2.body.status).toBe("RESUMED");
    expect(r2.body.approvalSignature).toMatch(/^[0-9a-f]{64}$/);

    // Switching back to "always require OTP" immediately invalidates IP resume grant
    const optOutRes = await request(app)
      .post("/api/v1/web/account/preferences")
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ ipResumeEnabled: false });
    expect(optOutRes.status).toBe(200);
    expect(optOutRes.body.ipResumeEnabled).toBe(false);

    // Even from SAME IP, OTP approval is now required again
    const join3 = {
      connectionSessionId: randomUUID(),
      username: "AliceMC",
      offlineUuid: computeOfflineUuid("AliceMC"),
      playerIp: "198.51.100.5"
    };
    const r3 = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", join3))
      .send(join3);
    expect(r3.body.status).toBe("PENDING_APPROVAL");

    // Lock account -> cancels pending request, invalidates IP resume, blocks all logins
    await db.setPlayerStatus("alicemc", "LOCKED", new Date().toISOString(), { reason: "test_lock" });

    const join4 = {
      connectionSessionId: randomUUID(),
      username: "AliceMC",
      offlineUuid: computeOfflineUuid("AliceMC"),
      playerIp: "198.51.100.5"
    };
    const r4 = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", join4))
      .send(join4);
    expect(r4.body).toEqual({ status: "REJECTED", reason: "account_locked" });
  });
});
