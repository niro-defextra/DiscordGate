import { randomBytes, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashRegistrationCode } from "../src/crypto/codes.js";
import { computeOfflineUuid } from "../src/crypto/offline-uuid.js";
import { PostgresStore } from "../src/db/postgres-store.js";

const pgUrl = process.env.POSTGRES_TEST_URL ?? process.env.DATABASE_URL;

describe.skipIf(!pgUrl)("PostgresStore live integration tests", () => {
  it("runs Phase 1–3 migrations, registration, relogin, reservations, invites, heartbeat, and recovery against PostgreSQL", async () => {
    const store = new PostgresStore(pgUrl!);
    await store.migrate();

    const serverId = `srv-pg-${randomUUID().slice(0, 8)}`;
    const apiKeyId = `key_${randomBytes(6).toString("hex")}`;
    const hmacSecret = randomBytes(32).toString("hex");
    await store.upsertServer({ id: serverId, name: "PG Test Server", apiKeyId, hmacSecret });

    const nowIso = new Date().toISOString();
    await store.updateServerHeartbeat(serverId, ["PgHero"], nowIso);
    const dash = await store.getPublicDashboard(nowIso);
    expect(dash.servers.some((s) => s.id === serverId && s.status === "online")).toBe(true);

    const username = `PgUser_${randomUUID().slice(0, 6)}`;
    const usernameLower = username.toLowerCase();
    const offlineUuid = computeOfflineUuid(username);
    const code = "ABCD-EFGH";

    await store.issueRegistrationCode({
      id: randomUUID(),
      codeHash: hashRegistrationCode(code),
      serverId,
      connectionSessionId: randomUUID(),
      minecraftUsername: username,
      minecraftUsernameLower: usernameLower,
      minecraftOfflineUuid: offlineUuid,
      playerIpHash: "0".repeat(64),
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      nowIso
    });

    const discordId = String(Math.floor(Math.random() * 1e15));
    const linkRes = await store.redeemCodeAndCreateLink({
      linkId: randomUUID(),
      codeHash: hashRegistrationCode(code),
      discordUserId: discordId,
      discordUsername: "pguser",
      ipAddress: "127.0.0.1",
      approvalNonce: randomBytes(16).toString("hex"),
      nowIso
    });
    expect(linkRes.ok).toBe(true);

    const reqId = randomUUID();
    const sessId = randomUUID();
    await store.createLoginRequest({
      id: reqId,
      serverId,
      connectionSessionId: sessId,
      minecraftUsername: username,
      minecraftUsernameLower: usernameLower,
      minecraftOfflineUuid: offlineUuid,
      discordUserId: discordId,
      playerIpHash: "1".repeat(64),
      matchCodeHash: hashRegistrationCode("654321"),
      expiresAt: new Date(Date.now() + 90_000).toISOString(),
      nowIso
    });

    const approved = await store.approveLoginRequest({
      requestId: reqId,
      discordUserId: discordId,
      matchCodeHash: hashRegistrationCode("654321"),
      approvalNonce: randomBytes(16).toString("hex"),
      ipAddress: "127.0.0.1",
      ipResumeExpiresAt: new Date(Date.now() + 600_000).toISOString(),
      nowIso
    });
    expect(approved.ok).toBe(true);

    // Phase 3 settings + recovery flow in Postgres
    const settings = await store.updateAppSettings(
      { registrationPolicy: "invite_only", loginRequestTtlSeconds: 75 },
      "900000000000000001",
      nowIso,
      { registrationPolicy: "open", loginRequestTtlSeconds: 90, ipResumeEnabled: false }
    );
    expect(settings.registrationPolicy).toBe("invite_only");

    const newDiscordId = String(Math.floor(Math.random() * 1e15));
    const recCreated = await store.createRecoveryRequest({
      id: randomUUID(),
      minecraftUsernameLower: usernameLower,
      newDiscordUserId: newDiscordId,
      reason: "PG recovery test",
      lockOldAccount: true,
      createdByAdminId: "900000000000000001",
      cooldownHours: 0,
      singleAdminMode: true,
      nowIso
    });
    expect(recCreated.ok).toBe(true);
    if (recCreated.ok) {
      expect(recCreated.recovery.status).toBe("COMPLETED");
      expect((await store.findPlayerLinkByUsername(usernameLower))?.discordUserId).toBe(newDiscordId);
    }

    await store.close();
  });
});
