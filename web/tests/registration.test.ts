import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { signCanonicalRequest } from "../src/crypto/hmac.js";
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

describe("Registration flow, exact offline UUID check, and transition to relogin approval", () => {
  let store: SqliteStore | null = null;
  const apiKeyId = "srv_test_1";
  const secret = "b".repeat(64);

  afterEach(async () => {
    await store?.close();
    store = null;
  });

  async function setup(discordId = "123456789012345678", discordName = "alice") {
    store = new SqliteStore(":memory:");
    await store.migrate();
    await store.upsertServer({
      id: "survival-1",
      name: "Survival",
      apiKeyId,
      hmacSecret: secret
    });

    const eventBus = new ModEventBus();
    const config = loadConfig({
      DISCORD_CLIENT_ID: "client123",
      DISCORD_REDIRECT_URI: "http://localhost:3000/auth/discord/callback",
      PUBLIC_BASE_URL: "https://gate.example.com"
    });

    let currentDiscord = { id: discordId, username: discordName, globalName: discordName };
    const mockDiscord: DiscordOAuthClient = {
      buildAuthorizeUrl: ({ state }) => `https://discord.com/oauth2/authorize?state=${state}`,
      exchangeCodeAndFetchUser: async () => currentDiscord
    };

    const app = createApp({ config, store, discordClient: mockDiscord, eventBus });
    return {
      app,
      store,
      eventBus,
      setDiscordUser: (id: string, username: string) => {
        currentDiscord = { id, username, globalName: username };
      }
    };
  }

  async function loginWithCsrf(app: ReturnType<typeof createApp>): Promise<{ cookie: string; csrfToken: string }> {
    const start = await request(app).get("/auth/discord/start");
    const state = new URL(start.headers.location).searchParams.get("state")!;
    const cb = await request(app).get(
      `/auth/discord/callback?code=c1&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(DISCORD_ISSUER)}`
    );
    const cookie = (cb.headers["set-cookie"] as unknown as string[])[0].split(";")[0];
    const me = await request(app).get("/api/v1/web/me").set("Cookie", cookie);
    return { cookie, csrfToken: me.body.csrfToken };
  }

  it("rejects mismatched offline UUID, completes registration with signed event, and triggers PENDING_APPROVAL on relogin", async () => {
    const { app, eventBus, setDiscordUser } = await setup();
    const sessionId = randomUUID();
    const notchUuid = computeOfflineUuid("Notch");

    // Spoofed offline UUID must be rejected
    const badJoinBody = {
      connectionSessionId: sessionId,
      username: "Notch",
      offlineUuid: randomUUID(),
      playerIp: "203.0.113.10"
    };
    const badJoinRes = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", badJoinBody))
      .send(badJoinBody);
    expect(badJoinRes.status).toBe(200);
    expect(badJoinRes.body).toEqual({ status: "REJECTED", reason: "invalid_offline_uuid" });

    const emitted: string[] = [];
    eventBus.subscribe("survival-1", {
      write: (chunk: string) => {
        emitted.push(chunk);
        return true;
      }
    } as never);

    const joinBody = {
      connectionSessionId: sessionId,
      username: "Notch",
      offlineUuid: notchUuid,
      playerIp: "203.0.113.10"
    };
    const headers = modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", joinBody);
    const joinRes = await request(app).post("/api/v1/mod/session/join").set(headers).send(joinBody);
    expect(joinRes.status).toBe(200);
    expect(joinRes.body.status).toBe("UNREGISTERED");
    expect(joinRes.body.verifyUrl).toContain(`/verify?code=${joinRes.body.code}`);

    // Opening clickable chat link while signed out preserves ?code= across Discord OAuth returnTo
    const unauthVerify = await request(app).get(`/verify?code=${joinRes.body.code}`);
    expect(unauthVerify.status).toBe(200);
    expect(unauthVerify.text).toContain(encodeURIComponent(`/verify?code=${joinRes.body.code}`));

    // Replaying exact same signed request (same nonce) fails with 401
    const replayRes = await request(app).post("/api/v1/mod/session/join").set(headers).send(joinBody);
    expect(replayRes.status).toBe(401);
    expect(replayRes.body.error).toBe("nonce_replayed");

    // Player signs in via Discord OAuth2 and previews/confirms code with CSRF token
    const { cookie, csrfToken } = await loginWithCsrf(app);
    const previewRes = await request(app)
      .post("/api/v1/web/code/preview")
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ code: joinRes.body.code.toLowerCase().replace("-", " ") });
    expect(previewRes.status).toBe(200);
    expect(previewRes.body.minecraftUsername).toBe("Notch");

    const confirmRes = await request(app)
      .post("/api/v1/web/code/confirm")
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ code: previewRes.body.normalizedCode, confirmPermanent: true });
    expect(confirmRes.status).toBe(200);
    expect(confirmRes.body.ok).toBe(true);

    // Verified account with no pending login requests hides Verify nav and shows Account Already Verified
    const homeAfterVerify = await request(app).get("/").set("Cookie", cookie);
    expect(homeAfterVerify.text).not.toContain('href="/verify"');
    const verifyAfterLink = await request(app).get("/verify").set("Cookie", cookie);
    expect(verifyAfterLink.text).toContain("Account Already Verified");

    // Mod received signed player_linked SSE notification
    expect(
      emitted.some(
        (msg) =>
          msg.includes("event: player_linked") &&
          msg.includes(sessionId) &&
          msg.includes("approvalSignature")
      )
    ).toBe(true);

    // Code cannot be reused
    setDiscordUser("999999999999999999", "bob");
    const bobSession = await loginWithCsrf(app);
    const reuseRes = await request(app)
      .post("/api/v1/web/code/confirm")
      .set("Cookie", bobSession.cookie)
      .set("X-DG-CSRF-Token", bobSession.csrfToken)
      .send({ code: joinRes.body.code, confirmPermanent: true });
    expect(reuseRes.status).toBe(400);

    // Subsequent join with different casing ("notch") uses exact-case offline UUID for "notch"
    // and is matched case-insensitively to require relogin approval
    const secondJoin = {
      connectionSessionId: randomUUID(),
      username: "notch",
      offlineUuid: computeOfflineUuid("notch"),
      playerIp: "203.0.113.10"
    };
    const secondRes = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", secondJoin))
      .send(secondJoin);
    expect(secondRes.status).toBe(200);

    // Pending relogin request restores Verify nav link, emits ?otp= link, and supports /?otp= redirect
    const homePending = await request(app).get("/").set("Cookie", cookie);
    expect(homePending.text).toContain('href="/verify"');
    const rootOtpRedirect = await request(app).get(`/?otp=${secondRes.body.matchCode}`);
    expect(rootOtpRedirect.status).toBe(302);
    expect(rootOtpRedirect.headers.location).toBe(`/verify?otp=${secondRes.body.matchCode}`);
    const verifyPending = await request(app)
      .get(`/verify?otp=${secondRes.body.matchCode}`)
      .set("Cookie", cookie);
    expect(verifyPending.text).toContain("Pending Login Approvals");
    expect(verifyPending.text).toContain(`data-prefill-otp="${secondRes.body.matchCode}"`);
    expect(secondRes.body.status).toBe("PENDING_APPROVAL");
    expect(secondRes.body.matchCode).toMatch(/^\d{6}$/);
    expect(secondRes.body.verifyUrl).toContain(`/verify?otp=${secondRes.body.matchCode}`);
  });

  it("invalidates active registration code when player disconnects", async () => {
    const { app } = await setup();
    const sessionId = randomUUID();
    const joinBody = {
      connectionSessionId: sessionId,
      username: "Steve",
      offlineUuid: computeOfflineUuid("Steve"),
      playerIp: "203.0.113.11"
    };
    const joinRes = await request(app)
      .post("/api/v1/mod/session/join")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/join", joinBody))
      .send(joinBody);

    const discBody = { connectionSessionId: sessionId, username: "Steve" };
    await request(app)
      .post("/api/v1/mod/session/disconnect")
      .set(modHeaders(apiKeyId, secret, "POST", "/api/v1/mod/session/disconnect", discBody))
      .send(discBody);

    const { cookie, csrfToken } = await loginWithCsrf(app);
    const previewRes = await request(app)
      .post("/api/v1/web/code/preview")
      .set("Cookie", cookie)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({ code: joinRes.body.code });
    expect(previewRes.status).toBe(400);
  });
});
