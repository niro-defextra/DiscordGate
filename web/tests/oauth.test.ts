import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { computeS256Challenge, createPkcePair, DISCORD_ISSUER } from "../src/crypto/pkce.js";
import { SqliteStore } from "../src/db/sqlite-store.js";
import { FetchDiscordOAuthClient, type DiscordOAuthClient } from "../src/services/discord-oauth.js";

describe("Discord OAuth2 PKCE S256, iss verification, and session CSRF", () => {
  let store: SqliteStore | null = null;

  afterEach(async () => {
    await store?.close();
    store = null;
  });

  it("generates valid S256 code_challenge and builds identify-only authorize URL", () => {
    const { state, codeVerifier, codeChallenge } = createPkcePair();
    expect(codeChallenge).toBe(computeS256Challenge(codeVerifier));

    const client = new FetchDiscordOAuthClient("client123", "https://example.com/auth/discord/callback");
    const url = new URL(client.buildAuthorizeUrl({ state, codeChallenge }));
    expect(url.origin + url.pathname).toBe("https://discord.com/oauth2/authorize");
    expect(url.searchParams.get("scope")).toBe("identify");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("code_challenge")).toBe(codeChallenge);
    expect(url.searchParams.get("state")).toBe(state);
  });

  it("rejects wrong iss, enforces single-use state, sets HttpOnly cookie, and enforces CSRF on logout", async () => {
    store = new SqliteStore(":memory:");
    await store.migrate();

    const config = loadConfig({
      DISCORD_CLIENT_ID: "client123",
      DISCORD_REDIRECT_URI: "http://localhost:3000/auth/discord/callback",
      PUBLIC_BASE_URL: "http://localhost:3000"
    });

    const mockDiscord: DiscordOAuthClient = {
      buildAuthorizeUrl: ({ state, codeChallenge }) =>
        `https://discord.com/oauth2/authorize?state=${state}&code_challenge=${codeChallenge}`,
      exchangeCodeAndFetchUser: vi.fn(async ({ iss }) => {
        if (iss !== DISCORD_ISSUER) {
          throw new Error("bad issuer");
        }
        return { id: "9988776655", username: "discord_user", globalName: "Discord User" };
      })
    };

    const app = createApp({ config, store, discordClient: mockDiscord });
    const startRes = await request(app).get("/auth/discord/start");
    expect(startRes.status).toBe(302);
    const state = new URL(startRes.headers.location).searchParams.get("state")!;

    // Wrong iss must be rejected without consuming state
    const badIssRes = await request(app).get(
      `/auth/discord/callback?code=abc&state=${encodeURIComponent(state)}&iss=https://evil.example`
    );
    expect(badIssRes.status).toBe(400);

    // Valid iss succeeds and sets HttpOnly session cookie
    const okRes = await request(app).get(
      `/auth/discord/callback?code=abc&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(DISCORD_ISSUER)}`
    );
    expect(okRes.status).toBe(302);
    const cookies = okRes.headers["set-cookie"] as unknown as string[];
    const cookieHeader = cookies[0].split(";")[0];
    expect(cookies.some((c) => c.startsWith("dg_session=") && c.includes("HttpOnly"))).toBe(true);

    // Replaying the same state fails
    const replayRes = await request(app).get(
      `/auth/discord/callback?code=abc&state=${encodeURIComponent(state)}&iss=${encodeURIComponent(DISCORD_ISSUER)}`
    );
    expect(replayRes.status).toBe(400);

    // Logout without CSRF token is rejected
    const badLogout = await request(app).post("/auth/logout").set("Cookie", cookieHeader).send({});
    expect(badLogout.status).toBe(403);

    // Fetch CSRF token from /api/v1/web/me and logout cleanly
    const meRes = await request(app).get("/api/v1/web/me").set("Cookie", cookieHeader);
    expect(meRes.status).toBe(200);
    const csrfToken = meRes.body.csrfToken;

    const okLogout = await request(app)
      .post("/auth/logout")
      .set("Cookie", cookieHeader)
      .set("X-DG-CSRF-Token", csrfToken)
      .send({});
    expect(okLogout.status).toBe(302);

    // Session no longer valid after logout
    const meAfterLogout = await request(app).get("/api/v1/web/me").set("Cookie", cookieHeader);
    expect(meAfterLogout.status).toBe(401);
  });
});
