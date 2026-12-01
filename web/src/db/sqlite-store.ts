import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { signApprovalEvent, timingSafeHexEquals } from "../crypto/hmac.js";
import { SQLITE_MIGRATIONS } from "./schema.js";
import type {
  AccountStatus,
  AppSettings,
  ApproveLoginRequestResult,
  ApproveRecoveryResult,
  AuditLogFilter,
  AuditLogInput,
  AuditLogRow,
  CancelRecoveryResult,
  CreateLoginRequestResult,
  CreateRecoveryResult,
  DenyLoginRequestResult,
  ExpiredLoginNotification,
  OAuthStateRecord,
  PendingLoginRequestView,
  PlayerLinkRecord,
  PlayerLoginAttemptView,
  PublicDashboardData,
  PublicServerStatus,
  PublicStats,
  RecoveryRequestRecord,
  RedeemCodeResult,
  RegistrationCodeRecord,
  RegistrationPolicy,
  ServerRecord,
  ServerSummaryRecord,
  SessionCheckResult,
  Store,
  WebSessionRecord
} from "./types.js";

const MAX_MATCH_CODE_ATTEMPTS = 5;

/** SQLite Store backed by Node.js built-in node:sqlite (for local dev and fast tests). */
export class SqliteStore implements Store {
  private readonly db: DatabaseSync;

  constructor(filePath: string) {
    if (filePath !== ":memory:") {
      mkdirSync(dirname(filePath), { recursive: true });
    }
    this.db = new DatabaseSync(filePath);
  }

  async migrate(): Promise<void> {
    this.db.exec(SQLITE_MIGRATIONS);
    this.ensureColumn("servers", "return_effects_enabled", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("player_links", "status", "TEXT NOT NULL DEFAULT 'REGISTERED'");
    this.ensureColumn("player_links", "ip_resume_enabled", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("player_links", "updated_at", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("player_links", "last_seen_at", "TEXT NULL");
    this.ensureColumn("oauth_states", "return_to", "TEXT NOT NULL DEFAULT '/verify'");
    this.ensureColumn("web_sessions", "csrf_token", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("web_sessions", "last_reauth_at", "TEXT NOT NULL DEFAULT ''");
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }

  private withTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async upsertServer(
    server: Omit<ServerRecord, "createdAt" | "revokedAt" | "returnEffectsEnabled"> & {
      returnEffectsEnabled?: boolean;
    }
  ): Promise<ServerRecord> {
    const nowIso = new Date().toISOString();
    const effectsVal = server.returnEffectsEnabled === false ? 0 : 1;
    this.db
      .prepare(
        `INSERT INTO servers (id, name, api_key_id, hmac_secret, return_effects_enabled, created_at, revoked_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           api_key_id = excluded.api_key_id,
           hmac_secret = excluded.hmac_secret,
           revoked_at = NULL`
      )
      .run(server.id, server.name, server.apiKeyId, server.hmacSecret, effectsVal, nowIso);

    const row = this.db
      .prepare(
        `SELECT id, name, api_key_id, hmac_secret, return_effects_enabled, created_at, revoked_at
         FROM servers WHERE id = ?`
      )
      .get(server.id) as Record<string, unknown>;
    return mapServer(row);
  }

  async findServerByApiKeyId(apiKeyId: string): Promise<ServerRecord | null> {
    const row = this.db
      .prepare(
        `SELECT id, name, api_key_id, hmac_secret, return_effects_enabled, created_at, revoked_at
         FROM servers WHERE api_key_id = ? AND revoked_at IS NULL`
      )
      .get(apiKeyId) as Record<string, unknown> | undefined;
    return row ? mapServer(row) : null;
  }

  async listServers(): Promise<ServerSummaryRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT id, name, api_key_id, return_effects_enabled, created_at, revoked_at
         FROM servers ORDER BY created_at DESC`
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      apiKeyId: String(row.api_key_id),
      returnEffectsEnabled: Boolean(Number(row.return_effects_enabled ?? 1)),
      createdAt: String(row.created_at),
      revokedAt: row.revoked_at ? String(row.revoked_at) : null
    }));
  }

  async setServerReturnEffects(
    serverId: string,
    enabled: boolean,
    adminDiscordId: string,
    nowIso: string
  ): Promise<ServerSummaryRecord | null> {
    return this.withTransaction(() => {
      const res = this.db
        .prepare(`UPDATE servers SET return_effects_enabled = ? WHERE id = ?`)
        .run(enabled ? 1 : 0, serverId);
      if (Number(res.changes) === 0) {
        return null;
      }
      this.db
        .prepare(
          `INSERT INTO audit_logs (
            event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
          ) VALUES ('SERVER_SETTINGS_UPDATED', ?, NULL, ?, NULL, ?, ?)`
        )
        .run(serverId, adminDiscordId, JSON.stringify({ returnEffectsEnabled: enabled }), nowIso);
      const row = this.db
        .prepare(
          `SELECT id, name, api_key_id, return_effects_enabled, created_at, revoked_at
           FROM servers WHERE id = ?`
        )
        .get(serverId) as Record<string, unknown>;
      return {
        id: String(row.id),
        name: String(row.name),
        apiKeyId: String(row.api_key_id),
        returnEffectsEnabled: Boolean(Number(row.return_effects_enabled ?? 1)),
        createdAt: String(row.created_at),
        revokedAt: row.revoked_at ? String(row.revoked_at) : null
      };
    });
  }

  async revokeServer(serverId: string, adminDiscordId: string, nowIso: string): Promise<boolean> {
    return this.withTransaction(() => {
      const res = this.db
        .prepare(`UPDATE servers SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL`)
        .run(nowIso, serverId);
      if (Number(res.changes) === 0) {
        return false;
      }
      this.db
        .prepare(
          `INSERT INTO audit_logs (
            event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
          ) VALUES (?, ?, NULL, ?, NULL, ?, ?)`
        )
        .run("SERVER_REVOKED", serverId, adminDiscordId, JSON.stringify({ adminDiscordId }), nowIso);
      return true;
    });
  }

  async consumeNonce(serverId: string, nonce: string, expiresAt: string, nowIso: string): Promise<boolean> {
    return this.withTransaction(() => {
      this.db.prepare(`DELETE FROM used_nonces WHERE expires_at <= ?`).run(nowIso);
      const res = this.db
        .prepare(`INSERT OR IGNORE INTO used_nonces (server_id, nonce, expires_at) VALUES (?, ?, ?)`)
        .run(serverId, nonce, expiresAt);
      return Number(res.changes) === 1;
    });
  }

  async updateServerHeartbeat(serverId: string, onlineUsernames: string[], nowIso: string): Promise<void> {
    this.withTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO server_heartbeats (server_id, online_players_json, online_count, last_heartbeat_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(server_id) DO UPDATE SET
             online_players_json = excluded.online_players_json,
             online_count = excluded.online_count,
             last_heartbeat_at = excluded.last_heartbeat_at`
        )
        .run(serverId, JSON.stringify(onlineUsernames), onlineUsernames.length, nowIso);

      for (const name of onlineUsernames) {
        this.db
          .prepare(`UPDATE player_links SET last_seen_at = ? WHERE minecraft_username_lower = ?`)
          .run(nowIso, name.toLowerCase());
      }
    });
  }

  async getPublicDashboard(nowIso: string, staleAfterSeconds = 45): Promise<PublicDashboardData> {
    const totalRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM player_links`).get() as { cnt: number };
    const rows = this.db
      .prepare(
        `SELECT s.id, s.name, hb.online_players_json, hb.online_count, hb.last_heartbeat_at
         FROM servers s
         LEFT JOIN server_heartbeats hb ON hb.server_id = s.id
         WHERE s.revoked_at IS NULL
         ORDER BY s.name ASC`
      )
      .all() as Array<Record<string, unknown>>;

    const cutoffIso = new Date(Date.parse(nowIso) - staleAfterSeconds * 1000).toISOString();
    let totalOnlinePlayers = 0;

    const servers: PublicServerStatus[] = rows.map((r) => {
      const lastHb = r.last_heartbeat_at ? String(r.last_heartbeat_at) : null;
      const isOnline = Boolean(lastHb && lastHb > cutoffIso);
      const onlinePlayers = isOnline && r.online_players_json
        ? (JSON.parse(String(r.online_players_json)) as string[])
        : [];
      const onlineCount = isOnline ? onlinePlayers.length : 0;
      totalOnlinePlayers += onlineCount;
      return {
        id: String(r.id),
        name: String(r.name),
        status: isOnline ? "online" : "offline",
        onlineCount,
        onlinePlayers,
        lastSeenAt: lastHb
      };
    });

    return {
      totalRegisteredPlayers: Number(totalRow.cnt),
      totalOnlinePlayers,
      lastUpdatedAt: nowIso,
      servers
    };
  }

  async findPlayerLinkByUsername(usernameLower: string): Promise<PlayerLinkRecord | null> {
    const row = this.db
      .prepare(
        `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
         FROM player_links WHERE minecraft_username_lower = ?`
      )
      .get(usernameLower) as Record<string, string | null> | undefined;
    return row ? mapPlayerLink(row) : null;
  }

  async findPlayerLinkByDiscordId(discordUserId: string): Promise<PlayerLinkRecord | null> {
    const row = this.db
      .prepare(
        `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
         FROM player_links WHERE discord_user_id = ?`
      )
      .get(discordUserId) as Record<string, string | null> | undefined;
    return row ? mapPlayerLink(row) : null;
  }

  async searchPlayerLinks(query: string, limit = 25): Promise<PlayerLinkRecord[]> {
    const trimmed = query.trim();
    const pattern = `%${trimmed.toLowerCase()}%`;
    const rows = (trimmed.length === 0
      ? this.db
          .prepare(
            `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                    discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
             FROM player_links ORDER BY linked_at DESC LIMIT ?`
          )
          .all(limit)
      : this.db
          .prepare(
            `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                    discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
             FROM player_links
             WHERE minecraft_username_lower LIKE ? OR discord_user_id = ?
             ORDER BY linked_at DESC LIMIT ?`
          )
          .all(pattern, trimmed, limit)) as Array<Record<string, string | null>>;
    return rows.map(mapPlayerLink);
  }

  async updateLastSeen(usernameLower: string, nowIso: string): Promise<void> {
    this.db
      .prepare(`UPDATE player_links SET last_seen_at = ? WHERE minecraft_username_lower = ?`)
      .run(nowIso, usernameLower);
  }

  async setPlayerStatus(
    usernameLower: string,
    status: AccountStatus,
    nowIso: string,
    actorDetails: Record<string, unknown> = {}
  ): Promise<PlayerLinkRecord | null> {
    return this.withTransaction(() => {
      const res = this.db
        .prepare(
          `UPDATE player_links SET status = ?, updated_at = ?
           WHERE minecraft_username_lower = ?`
        )
        .run(status, nowIso, usernameLower);
      if (Number(res.changes) !== 1) {
        return null;
      }

      if (status === "LOCKED") {
        this.db
          .prepare(
            `UPDATE ip_resume_grants SET invalidated_at = ?
             WHERE minecraft_username_lower = ? AND invalidated_at IS NULL`
          )
          .run(nowIso, usernameLower);
        this.db
          .prepare(
            `UPDATE login_requests SET status = 'DENIED'
             WHERE minecraft_username_lower = ? AND status = 'PENDING'`
          )
          .run(usernameLower);
      }

      const row = this.db
        .prepare(
          `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                  discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
           FROM player_links WHERE minecraft_username_lower = ?`
        )
        .get(usernameLower) as Record<string, string | null>;

      this.db
        .prepare(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES (?, NULL, ?, ?, NULL, ?, ?)`
        )
        .run(
          status === "LOCKED" ? "ACCOUNT_LOCKED" : status === "VERIFIED" ? "ACCOUNT_VERIFIED" : "ACCOUNT_UNLOCKED",
          usernameLower,
          String(actorDetails.adminDiscordId ?? row.discord_user_id ?? ""),
          JSON.stringify({ status, targetDiscordId: row.discord_user_id, ...actorDetails }),
          nowIso
        );

      return mapPlayerLink(row);
    });
  }

  async setPlayerIpResumePreference(
    discordUserId: string,
    enabled: boolean,
    nowIso: string
  ): Promise<PlayerLinkRecord | null> {
    return this.withTransaction(() => {
      const existing = this.db
        .prepare(`SELECT minecraft_username_lower FROM player_links WHERE discord_user_id = ?`)
        .get(discordUserId) as { minecraft_username_lower: string } | undefined;
      if (!existing) {
        return null;
      }

      this.db
        .prepare(`UPDATE player_links SET ip_resume_enabled = ?, updated_at = ? WHERE discord_user_id = ?`)
        .run(enabled ? 1 : 0, nowIso, discordUserId);

      if (!enabled) {
        this.db
          .prepare(
            `UPDATE ip_resume_grants SET invalidated_at = ?
             WHERE minecraft_username_lower = ? AND invalidated_at IS NULL`
          )
          .run(nowIso, existing.minecraft_username_lower);
      }

      const row = this.db
        .prepare(
          `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                  discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
           FROM player_links WHERE discord_user_id = ?`
        )
        .get(discordUserId) as Record<string, string | null>;

      this.db
        .prepare(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES ('PLAYER_IP_RESUME_UPDATED', NULL, ?, ?, NULL, ?, ?)`
        )
        .run(
          existing.minecraft_username_lower,
          discordUserId,
          JSON.stringify({ ipResumeEnabled: enabled }),
          nowIso
        );

      return mapPlayerLink(row);
    });
  }

  async unlinkPlayer(usernameLower: string, adminDiscordId: string, nowIso: string): Promise<PlayerLinkRecord | null> {
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                  discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
           FROM player_links WHERE minecraft_username_lower = ?`
        )
        .get(usernameLower) as Record<string, string | null> | undefined;
      if (!row) {
        return null;
      }

      this.db
        .prepare(
          `UPDATE ip_resume_grants SET invalidated_at = ?
           WHERE minecraft_username_lower = ? AND invalidated_at IS NULL`
        )
        .run(nowIso, usernameLower);
      this.db
        .prepare(
          `UPDATE login_requests SET status = 'DENIED'
           WHERE minecraft_username_lower = ? AND status = 'PENDING'`
        )
        .run(usernameLower);
      this.db.prepare(`DELETE FROM player_links WHERE minecraft_username_lower = ?`).run(usernameLower);

      this.db
        .prepare(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES ('ACCOUNT_UNLINKED', NULL, ?, ?, NULL, ?, ?)`
        )
        .run(
          usernameLower,
          adminDiscordId,
          JSON.stringify({ previousDiscordId: row.discord_user_id, adminDiscordId }),
          nowIso
        );

      return mapPlayerLink(row);
    });
  }

  async issueRegistrationCode(input: {
    id: string;
    codeHash: string;
    serverId: string;
    connectionSessionId: string;
    minecraftUsername: string;
    minecraftUsernameLower: string;
    minecraftOfflineUuid: string;
    playerIpHash: string;
    expiresAt: string;
    nowIso: string;
  }): Promise<RegistrationCodeRecord> {
    return this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE registration_codes
           SET invalidated_at = ?
           WHERE server_id = ?
             AND (connection_session_id = ? OR minecraft_username_lower = ?)
             AND redeemed_at IS NULL
             AND invalidated_at IS NULL`
        )
        .run(input.nowIso, input.serverId, input.connectionSessionId, input.minecraftUsernameLower);

      this.db
        .prepare(
          `INSERT INTO registration_codes (
             id, code_hash, server_id, connection_session_id,
             minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
             player_ip_hash, expires_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          input.id,
          input.codeHash,
          input.serverId,
          input.connectionSessionId,
          input.minecraftUsername,
          input.minecraftUsernameLower,
          input.minecraftOfflineUuid,
          input.playerIpHash,
          input.expiresAt,
          input.nowIso
        );

      return {
        id: input.id,
        codeHash: input.codeHash,
        serverId: input.serverId,
        connectionSessionId: input.connectionSessionId,
        minecraftUsername: input.minecraftUsername,
        minecraftUsernameLower: input.minecraftUsernameLower,
        minecraftOfflineUuid: input.minecraftOfflineUuid,
        playerIpHash: input.playerIpHash,
        expiresAt: input.expiresAt,
        redeemedAt: null,
        redeemedByDiscordId: null,
        invalidatedAt: null,
        createdAt: input.nowIso
      };
    });
  }

  async invalidateSessionCodes(serverId: string, connectionSessionId: string, nowIso: string): Promise<void> {
    this.db
      .prepare(
        `UPDATE registration_codes
         SET invalidated_at = ?
         WHERE server_id = ?
           AND connection_session_id = ?
           AND redeemed_at IS NULL
           AND invalidated_at IS NULL`
      )
      .run(nowIso, serverId, connectionSessionId);
  }

  async findActiveCodeByHash(codeHash: string, nowIso: string): Promise<RegistrationCodeRecord | null> {
    const row = this.db
      .prepare(
        `SELECT id, code_hash, server_id, connection_session_id,
                minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                player_ip_hash, expires_at, redeemed_at, redeemed_by_discord_id,
                invalidated_at, created_at
         FROM registration_codes
         WHERE code_hash = ?
           AND redeemed_at IS NULL
           AND invalidated_at IS NULL
           AND expires_at > ?`
      )
      .get(codeHash, nowIso) as Record<string, string | null> | undefined;
    return row ? mapCode(row) : null;
  }

  async redeemCodeAndCreateLink(input: {
    linkId: string;
    codeHash: string;
    discordUserId: string;
    discordUsername: string;
    ipAddress: string | null;
    approvalNonce: string;
    nowIso: string;
  }): Promise<RedeemCodeResult> {
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT rc.id, rc.code_hash, rc.server_id, rc.connection_session_id,
                  rc.minecraft_username, rc.minecraft_username_lower, rc.minecraft_offline_uuid,
                  rc.player_ip_hash, rc.expires_at, rc.redeemed_at, rc.invalidated_at,
                  s.hmac_secret
           FROM registration_codes rc
           JOIN servers s ON s.id = rc.server_id
           WHERE rc.code_hash = ?`
        )
        .get(input.codeHash) as Record<string, string | null> | undefined;

      if (!row) {
        return { ok: false, reason: "code_not_found" };
      }
      if (row.redeemed_at || row.invalidated_at) {
        return { ok: false, reason: "code_already_used" };
      }
      if (row.expires_at! <= input.nowIso) {
        return { ok: false, reason: "code_expired" };
      }

      const usernameLower = row.minecraft_username_lower!;
      const existingMc = this.db
        .prepare(`SELECT id FROM player_links WHERE minecraft_username_lower = ?`)
        .get(usernameLower);
      if (existingMc) {
        return { ok: false, reason: "minecraft_already_linked" };
      }

      const existingDiscord = this.db
        .prepare(`SELECT id FROM player_links WHERE discord_user_id = ?`)
        .get(input.discordUserId);
      if (existingDiscord) {
        return { ok: false, reason: "discord_already_linked" };
      }

      const updateRes = this.db
        .prepare(
          `UPDATE registration_codes
           SET redeemed_at = ?, redeemed_by_discord_id = ?
           WHERE id = ? AND redeemed_at IS NULL AND invalidated_at IS NULL AND expires_at > ?`
        )
        .run(input.nowIso, input.discordUserId, row.id!, input.nowIso);

      if (Number(updateRes.changes) !== 1) {
        return { ok: false, reason: "code_already_used" };
      }

      this.db
        .prepare(
          `INSERT INTO player_links (
             id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
             discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
           ) VALUES (?, ?, ?, ?, ?, ?, 'REGISTERED', 0, ?, ?, ?)`
        )
        .run(
          input.linkId,
          row.minecraft_username!,
          usernameLower,
          row.minecraft_offline_uuid!,
          input.discordUserId,
          input.discordUsername,
          input.nowIso,
          input.nowIso,
          input.nowIso
        );

      const approvalSignature = signApprovalEvent(row.hmac_secret!, {
        serverId: row.server_id!,
        connectionSessionId: row.connection_session_id!,
        usernameLower,
        offlineUuid: row.minecraft_offline_uuid!,
        approvedAt: input.nowIso,
        approvalNonce: input.approvalNonce
      });

      this.db
        .prepare(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          "LINK_CREATED",
          row.server_id!,
          usernameLower,
          input.discordUserId,
          input.ipAddress,
          JSON.stringify({
            connectionSessionId: row.connection_session_id,
            offlineUuid: row.minecraft_offline_uuid
          }),
          input.nowIso
        );

      return {
        ok: true,
        serverId: row.server_id!,
        connectionSessionId: row.connection_session_id!,
        approvalNonce: input.approvalNonce,
        approvalSignature,
        link: {
          id: input.linkId,
          minecraftUsername: row.minecraft_username!,
          minecraftUsernameLower: usernameLower,
          minecraftOfflineUuid: row.minecraft_offline_uuid!,
          discordUserId: input.discordUserId,
          discordUsername: input.discordUsername,
          status: "REGISTERED",
          ipResumeEnabled: false,
          linkedAt: input.nowIso,
          updatedAt: input.nowIso,
          lastSeenAt: input.nowIso
        }
      };
    });
  }

  async createLoginRequest(input: {
    id: string;
    serverId: string;
    connectionSessionId: string;
    minecraftUsername: string;
    minecraftUsernameLower: string;
    minecraftOfflineUuid: string;
    discordUserId: string;
    playerIpHash: string;
    matchCodeHash: string;
    expiresAt: string;
    nowIso: string;
  }): Promise<CreateLoginRequestResult> {
    return this.withTransaction(() => {
      this.db
        .prepare(
          `UPDATE login_requests
           SET status = 'EXPIRED'
           WHERE minecraft_username_lower = ? AND status = 'PENDING' AND expires_at <= ?`
        )
        .run(input.minecraftUsernameLower, input.nowIso);

      const existing = this.db
        .prepare(
          `SELECT id FROM login_requests
           WHERE minecraft_username_lower = ? AND status = 'PENDING' AND expires_at > ?`
        )
        .get(input.minecraftUsernameLower, input.nowIso);

      if (existing) {
        return { ok: false, reason: "pending_request_exists" };
      }

      this.db
        .prepare(
          `INSERT INTO login_requests (
             id, server_id, connection_session_id,
             minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
             discord_user_id, player_ip_hash, match_code_hash,
             failed_attempts, status, expires_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'PENDING', ?, ?)`
        )
        .run(
          input.id,
          input.serverId,
          input.connectionSessionId,
          input.minecraftUsername,
          input.minecraftUsernameLower,
          input.minecraftOfflineUuid,
          input.discordUserId,
          input.playerIpHash,
          input.matchCodeHash,
          input.expiresAt,
          input.nowIso
        );

      return {
        ok: true,
        request: {
          id: input.id,
          serverId: input.serverId,
          connectionSessionId: input.connectionSessionId,
          minecraftUsername: input.minecraftUsername,
          minecraftUsernameLower: input.minecraftUsernameLower,
          minecraftOfflineUuid: input.minecraftOfflineUuid,
          discordUserId: input.discordUserId,
          playerIpHash: input.playerIpHash,
          matchCodeHash: input.matchCodeHash,
          failedAttempts: 0,
          status: "PENDING",
          approvalNonce: null,
          approvalSignature: null,
          approvedAt: null,
          expiresAt: input.expiresAt,
          createdAt: input.nowIso
        }
      };
    });
  }

  async cancelSessionLoginRequests(serverId: string, connectionSessionId: string, _nowIso: string): Promise<void> {
    this.db
      .prepare(
        `UPDATE login_requests
         SET status = 'CANCELLED'
         WHERE server_id = ? AND connection_session_id = ? AND status = 'PENDING'`
      )
      .run(serverId, connectionSessionId);
  }

  async listPendingLoginRequestsForDiscord(
    discordUserId: string,
    nowIso: string
  ): Promise<PendingLoginRequestView[]> {
    const rows = this.db
      .prepare(
        `SELECT lr.id, s.name AS server_name, lr.minecraft_username, lr.created_at, lr.expires_at, lr.failed_attempts
         FROM login_requests lr
         JOIN servers s ON s.id = lr.server_id
         WHERE lr.discord_user_id = ?
           AND lr.status = 'PENDING'
           AND lr.expires_at > ?
         ORDER BY lr.created_at DESC`
      )
      .all(discordUserId, nowIso) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      serverName: String(r.server_name),
      minecraftUsername: String(r.minecraft_username),
      createdAt: String(r.created_at),
      expiresAt: String(r.expires_at),
      failedAttempts: Number(r.failed_attempts)
    }));
  }

  async listRecentLoginAttemptsForDiscord(discordUserId: string, limit = 15): Promise<PlayerLoginAttemptView[]> {
    const rows = this.db
      .prepare(
        `SELECT lr.id, s.name AS server_name, lr.status, lr.created_at, lr.approved_at
         FROM login_requests lr
         JOIN servers s ON s.id = lr.server_id
         WHERE lr.discord_user_id = ?
         ORDER BY lr.created_at DESC
         LIMIT ?`
      )
      .all(discordUserId, limit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      serverName: String(r.server_name),
      status: String(r.status) as PlayerLoginAttemptView["status"],
      createdAt: String(r.created_at),
      approvedAt: r.approved_at ? String(r.approved_at) : null
    }));
  }

  async listRecentLoginAttemptsForPlayer(usernameLower: string, limit = 15): Promise<PlayerLoginAttemptView[]> {
    const rows = this.db
      .prepare(
        `SELECT lr.id, s.name AS server_name, lr.status, lr.created_at, lr.approved_at
         FROM login_requests lr
         JOIN servers s ON s.id = lr.server_id
         WHERE lr.minecraft_username_lower = ?
         ORDER BY lr.created_at DESC
         LIMIT ?`
      )
      .all(usernameLower, limit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      serverName: String(r.server_name),
      status: String(r.status) as PlayerLoginAttemptView["status"],
      createdAt: String(r.created_at),
      approvedAt: r.approved_at ? String(r.approved_at) : null
    }));
  }

  async approveLoginRequest(input: {
    requestId: string;
    discordUserId: string;
    matchCodeHash: string;
    approvalNonce: string;
    ipAddress: string | null;
    ipResumeExpiresAt: string | null;
    nowIso: string;
  }): Promise<ApproveLoginRequestResult> {
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT lr.id, lr.server_id, lr.connection_session_id, lr.minecraft_username,
                  lr.minecraft_username_lower, lr.minecraft_offline_uuid, lr.discord_user_id,
                  lr.player_ip_hash, lr.match_code_hash, lr.failed_attempts, lr.status, lr.expires_at,
                  s.hmac_secret, pl.status AS account_status
           FROM login_requests lr
           JOIN servers s ON s.id = lr.server_id
           JOIN player_links pl ON pl.minecraft_username_lower = lr.minecraft_username_lower
           WHERE lr.id = ?`
        )
        .get(input.requestId) as Record<string, unknown> | undefined;

      if (!row) {
        return { ok: false, reason: "request_not_found" };
      }

      const serverId = String(row.server_id);
      const connectionSessionId = String(row.connection_session_id);
      const minecraftUsername = String(row.minecraft_username);
      const usernameLower = String(row.minecraft_username_lower);
      const offlineUuid = String(row.minecraft_offline_uuid);

      if (String(row.discord_user_id) !== input.discordUserId) {
        this.db
          .prepare(
            `INSERT INTO audit_logs (
               event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            "LOGIN_APPROVE_FAILED",
            serverId,
            usernameLower,
            input.discordUserId,
            input.ipAddress,
            JSON.stringify({ reason: "forbidden_wrong_user", requestId: input.requestId }),
            input.nowIso
          );
        return { ok: false, reason: "forbidden_wrong_user" };
      }

      if (String(row.status) !== "PENDING") {
        return { ok: false, reason: "request_not_pending" };
      }

      if (String(row.expires_at) <= input.nowIso) {
        this.db.prepare(`UPDATE login_requests SET status = 'EXPIRED' WHERE id = ?`).run(input.requestId);
        return {
          ok: false,
          reason: "request_expired",
          serverId,
          connectionSessionId,
          minecraftUsername
        };
      }

      if (String(row.account_status) === "LOCKED") {
        this.db.prepare(`UPDATE login_requests SET status = 'DENIED' WHERE id = ?`).run(input.requestId);
        return {
          ok: false,
          reason: "account_locked",
          serverId,
          connectionSessionId,
          minecraftUsername
        };
      }

      const currentAttempts = Number(row.failed_attempts);
      if (currentAttempts >= MAX_MATCH_CODE_ATTEMPTS) {
        this.db.prepare(`UPDATE login_requests SET status = 'DENIED' WHERE id = ?`).run(input.requestId);
        return {
          ok: false,
          reason: "too_many_attempts",
          serverId,
          connectionSessionId,
          minecraftUsername,
          remainingAttempts: 0
        };
      }

      if (!timingSafeHexEquals(String(row.match_code_hash), input.matchCodeHash)) {
        const nextAttempts = currentAttempts + 1;
        const lockedOut = nextAttempts >= MAX_MATCH_CODE_ATTEMPTS;
        this.db
          .prepare(`UPDATE login_requests SET failed_attempts = ?, status = ? WHERE id = ?`)
          .run(nextAttempts, lockedOut ? "DENIED" : "PENDING", input.requestId);

        this.db
          .prepare(
            `INSERT INTO audit_logs (
               event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            "LOGIN_APPROVE_FAILED",
            serverId,
            usernameLower,
            input.discordUserId,
            input.ipAddress,
            JSON.stringify({
              reason: lockedOut ? "too_many_attempts" : "invalid_match_code",
              attempts: nextAttempts,
              requestId: input.requestId
            }),
            input.nowIso
          );

        return {
          ok: false,
          reason: lockedOut ? "too_many_attempts" : "invalid_match_code",
          serverId,
          connectionSessionId,
          minecraftUsername,
          remainingAttempts: Math.max(0, MAX_MATCH_CODE_ATTEMPTS - nextAttempts)
        };
      }

      const approvalSignature = signApprovalEvent(String(row.hmac_secret), {
        serverId,
        connectionSessionId,
        usernameLower,
        offlineUuid,
        approvedAt: input.nowIso,
        approvalNonce: input.approvalNonce
      });

      const updateRes = this.db
        .prepare(
          `UPDATE login_requests
           SET status = 'APPROVED', approved_at = ?, approval_nonce = ?, approval_signature = ?
           WHERE id = ? AND status = 'PENDING'`
        )
        .run(input.nowIso, input.approvalNonce, approvalSignature, input.requestId);

      if (Number(updateRes.changes) !== 1) {
        return { ok: false, reason: "request_not_pending" };
      }

      this.db
        .prepare(
          `UPDATE player_links
           SET status = CASE WHEN status = 'REGISTERED' THEN 'VERIFIED' ELSE status END,
               updated_at = ?,
               last_seen_at = ?
           WHERE minecraft_username_lower = ?`
        )
        .run(input.nowIso, input.nowIso, usernameLower);

      if (input.ipResumeExpiresAt) {
        this.db
          .prepare(
            `INSERT INTO ip_resume_grants (
               minecraft_username_lower, server_id, ip_hash, expires_at, invalidated_at, created_at
             ) VALUES (?, ?, ?, ?, NULL, ?)
             ON CONFLICT(minecraft_username_lower, server_id) DO UPDATE SET
               ip_hash = excluded.ip_hash,
               expires_at = excluded.expires_at,
               invalidated_at = NULL,
               created_at = excluded.created_at`
          )
          .run(usernameLower, serverId, String(row.player_ip_hash), input.ipResumeExpiresAt, input.nowIso);
      }

      this.db
        .prepare(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          "LOGIN_APPROVED",
          serverId,
          usernameLower,
          input.discordUserId,
          input.ipAddress,
          JSON.stringify({ connectionSessionId, requestId: input.requestId }),
          input.nowIso
        );

      return {
        ok: true,
        serverId,
        connectionSessionId,
        minecraftUsername,
        offlineUuid,
        approvedAt: input.nowIso,
        approvalNonce: input.approvalNonce,
        approvalSignature
      };
    });
  }

  async denyLoginRequest(input: {
    requestId: string;
    discordUserId: string;
    ipAddress: string | null;
    nowIso: string;
  }): Promise<DenyLoginRequestResult> {
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT id, server_id, connection_session_id, minecraft_username, minecraft_username_lower,
                  discord_user_id, status
           FROM login_requests WHERE id = ?`
        )
        .get(input.requestId) as Record<string, string> | undefined;

      if (!row) {
        return { ok: false, reason: "request_not_found" };
      }
      if (row.discord_user_id !== input.discordUserId) {
        return { ok: false, reason: "forbidden_wrong_user" };
      }
      if (row.status !== "PENDING") {
        return { ok: false, reason: "request_not_pending" };
      }

      this.db.prepare(`UPDATE login_requests SET status = 'DENIED' WHERE id = ?`).run(input.requestId);
      this.db
        .prepare(
          `UPDATE ip_resume_grants SET invalidated_at = ?
           WHERE minecraft_username_lower = ? AND invalidated_at IS NULL`
        )
        .run(input.nowIso, row.minecraft_username_lower);

      this.db
        .prepare(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          "LOGIN_DENIED",
          row.server_id,
          row.minecraft_username_lower,
          input.discordUserId,
          input.ipAddress,
          JSON.stringify({ connectionSessionId: row.connection_session_id, requestId: input.requestId }),
          input.nowIso
        );

      return {
        ok: true,
        serverId: row.server_id,
        connectionSessionId: row.connection_session_id,
        minecraftUsername: row.minecraft_username
      };
    });
  }

  async findValidIpResumeGrant(
    usernameLower: string,
    serverId: string,
    ipHash: string,
    nowIso: string
  ): Promise<boolean> {
    const row = this.db
      .prepare(
        `SELECT ip_hash, expires_at, invalidated_at
         FROM ip_resume_grants
         WHERE minecraft_username_lower = ? AND server_id = ?`
      )
      .get(usernameLower, serverId) as Record<string, string | null> | undefined;

    if (!row || row.invalidated_at || !row.expires_at || row.expires_at <= nowIso) {
      return false;
    }

    if (!timingSafeHexEquals(row.ip_hash!, ipHash)) {
      this.db
        .prepare(
          `UPDATE ip_resume_grants SET invalidated_at = ?
           WHERE minecraft_username_lower = ? AND server_id = ?`
        )
        .run(nowIso, usernameLower, serverId);
      return false;
    }

    return true;
  }

  async invalidateIpResumeGrants(usernameLower: string, nowIso: string): Promise<void> {
    this.db
      .prepare(
        `UPDATE ip_resume_grants SET invalidated_at = ?
         WHERE minecraft_username_lower = ? AND invalidated_at IS NULL`
      )
      .run(nowIso, usernameLower);
  }

  async checkSessionStatus(serverId: string, connectionSessionId: string, nowIso: string): Promise<SessionCheckResult> {
    const loginReq = this.db
      .prepare(
        `SELECT status, minecraft_username, minecraft_offline_uuid,
                approved_at, approval_nonce, approval_signature, expires_at
         FROM login_requests
         WHERE server_id = ? AND connection_session_id = ?`
      )
      .get(serverId, connectionSessionId) as Record<string, string | null> | undefined;

    if (loginReq) {
      if (loginReq.status === "APPROVED" && loginReq.approval_nonce && loginReq.approval_signature) {
        return {
          status: "APPROVED",
          username: loginReq.minecraft_username!,
          offlineUuid: loginReq.minecraft_offline_uuid!,
          approvedAt: loginReq.approved_at!,
          approvalNonce: loginReq.approval_nonce,
          approvalSignature: loginReq.approval_signature
        };
      }
      if (loginReq.status === "DENIED" || loginReq.status === "CANCELLED") {
        return { status: "DENIED" };
      }
      if (loginReq.status === "EXPIRED" || (loginReq.status === "PENDING" && loginReq.expires_at! <= nowIso)) {
        return { status: "EXPIRED" };
      }
      return { status: "PENDING" };
    }

    const row = this.db
      .prepare(
        `SELECT rc.minecraft_username, rc.minecraft_username_lower, rc.minecraft_offline_uuid,
                rc.expires_at, rc.redeemed_at, rc.invalidated_at, s.hmac_secret
         FROM registration_codes rc
         JOIN servers s ON s.id = rc.server_id
         WHERE rc.server_id = ? AND rc.connection_session_id = ?
         ORDER BY rc.created_at DESC
         LIMIT 1`
      )
      .get(serverId, connectionSessionId) as Record<string, string | null> | undefined;

    if (!row) {
      return { status: "INVALID" };
    }
    if (row.redeemed_at) {
      const link = await this.findPlayerLinkByUsername(row.minecraft_username_lower!);
      if (link) {
        const approvalNonce = `reg_${connectionSessionId.replaceAll("-", "")}`;
        const approvalSignature = signApprovalEvent(row.hmac_secret!, {
          serverId,
          connectionSessionId,
          usernameLower: link.minecraftUsernameLower,
          offlineUuid: link.minecraftOfflineUuid,
          approvedAt: link.linkedAt,
          approvalNonce
        });
        return {
          status: "APPROVED",
          username: link.minecraftUsername,
          offlineUuid: link.minecraftOfflineUuid,
          approvedAt: link.linkedAt,
          approvalNonce,
          approvalSignature
        };
      }
      return { status: "INVALID" };
    }
    if (row.invalidated_at || (row.expires_at && row.expires_at <= nowIso)) {
      return { status: "INVALID" };
    }
    return { status: "PENDING" };
  }

  async createOAuthState(record: Omit<OAuthStateRecord, "consumedAt">): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO oauth_states (state, code_verifier, ip_hash, return_to, expires_at, consumed_at)
         VALUES (?, ?, ?, ?, ?, NULL)`
      )
      .run(record.state, record.codeVerifier, record.ipHash, record.returnTo, record.expiresAt);
  }

  async consumeOAuthState(state: string, nowIso: string): Promise<OAuthStateRecord | null> {
    return this.withTransaction(() => {
      const row = this.db
        .prepare(
          `SELECT state, code_verifier, ip_hash, return_to, expires_at, consumed_at
           FROM oauth_states
           WHERE state = ? AND consumed_at IS NULL AND expires_at > ?`
        )
        .get(state, nowIso) as Record<string, string | null> | undefined;

      if (!row) {
        return null;
      }

      const res = this.db
        .prepare(`UPDATE oauth_states SET consumed_at = ? WHERE state = ? AND consumed_at IS NULL`)
        .run(nowIso, state);

      if (Number(res.changes) !== 1) {
        return null;
      }

      return {
        state: row.state!,
        codeVerifier: row.code_verifier!,
        ipHash: row.ip_hash!,
        returnTo: row.return_to ?? "/verify",
        expiresAt: row.expires_at!,
        consumedAt: nowIso
      };
    });
  }

  async createWebSession(record: WebSessionRecord): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO web_sessions (id, discord_user_id, discord_username, csrf_token, last_reauth_at, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.discordUserId,
        record.discordUsername,
        record.csrfToken,
        record.lastReauthAt,
        record.expiresAt,
        record.createdAt
      );
  }

  async findWebSession(id: string, nowIso: string): Promise<WebSessionRecord | null> {
    const row = this.db
      .prepare(
        `SELECT id, discord_user_id, discord_username, csrf_token, last_reauth_at, expires_at, created_at
         FROM web_sessions WHERE id = ? AND expires_at > ?`
      )
      .get(id, nowIso) as Record<string, string> | undefined;
    if (!row) {
      return null;
    }
    return {
      id: row.id,
      discordUserId: row.discord_user_id,
      discordUsername: row.discord_username,
      csrfToken: row.csrf_token,
      lastReauthAt: row.last_reauth_at || row.created_at,
      expiresAt: row.expires_at,
      createdAt: row.created_at
    };
  }

  async deleteWebSession(id: string): Promise<void> {
    this.db.prepare(`DELETE FROM web_sessions WHERE id = ?`).run(id);
  }

  async getAppSettings(defaults: AppSettings): Promise<AppSettings> {
    const rows = this.db.prepare(`SELECT key, value FROM app_settings`).all() as Array<{ key: string; value: string }>;
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const policy = map.get("registration_policy");
    const ttlRaw = map.get("login_request_ttl_seconds");
    const ipResumeRaw = map.get("ip_resume_enabled");

    return {
      registrationPolicy: policy === "invite_only" || policy === "open" ? policy : defaults.registrationPolicy,
      loginRequestTtlSeconds:
        ttlRaw && Number.isInteger(Number(ttlRaw)) && Number(ttlRaw) >= 60 && Number(ttlRaw) <= 120
          ? Number(ttlRaw)
          : defaults.loginRequestTtlSeconds,
      ipResumeEnabled:
        ipResumeRaw === "true" ? true : ipResumeRaw === "false" ? false : defaults.ipResumeEnabled
    };
  }

  async updateAppSettings(
    patch: Partial<AppSettings>,
    adminDiscordId: string,
    nowIso: string,
    defaults: AppSettings
  ): Promise<AppSettings> {
    return this.withTransaction(() => {
      const upsert = this.db.prepare(
        `INSERT INTO app_settings (key, value, updated_by_admin_id, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value = excluded.value,
           updated_by_admin_id = excluded.updated_by_admin_id,
           updated_at = excluded.updated_at`
      );
      if (patch.registrationPolicy !== undefined) {
        upsert.run("registration_policy", patch.registrationPolicy, adminDiscordId, nowIso);
      }
      if (patch.loginRequestTtlSeconds !== undefined) {
        upsert.run("login_request_ttl_seconds", String(patch.loginRequestTtlSeconds), adminDiscordId, nowIso);
      }
      if (patch.ipResumeEnabled !== undefined) {
        upsert.run("ip_resume_enabled", String(patch.ipResumeEnabled), adminDiscordId, nowIso);
      }

      this.db
        .prepare(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES ('SETTINGS_UPDATED', NULL, NULL, ?, NULL, ?, ?)`
        )
        .run(adminDiscordId, JSON.stringify(patch), nowIso);

      const rows = this.db.prepare(`SELECT key, value FROM app_settings`).all() as Array<{ key: string; value: string }>;
      const map = new Map(rows.map((r) => [r.key, r.value]));
      return {
        registrationPolicy: (map.get("registration_policy") as RegistrationPolicy) ?? defaults.registrationPolicy,
        loginRequestTtlSeconds: map.has("login_request_ttl_seconds")
          ? Number(map.get("login_request_ttl_seconds"))
          : defaults.loginRequestTtlSeconds,
        ipResumeEnabled: map.has("ip_resume_enabled")
          ? map.get("ip_resume_enabled") === "true"
          : defaults.ipResumeEnabled
      };
    });
  }

  async createRecoveryRequest(input: {
    id: string;
    minecraftUsernameLower: string;
    newDiscordUserId: string;
    reason: string;
    lockOldAccount: boolean;
    createdByAdminId: string;
    cooldownHours: number;
    singleAdminMode: boolean;
    nowIso: string;
  }): Promise<CreateRecoveryResult> {
    return this.withTransaction(() => {
      const link = this.db
        .prepare(
          `SELECT minecraft_username, discord_user_id FROM player_links WHERE minecraft_username_lower = ?`
        )
        .get(input.minecraftUsernameLower) as { minecraft_username: string; discord_user_id: string } | undefined;
      if (!link) {
        return { ok: false, reason: "account_not_found" };
      }
      if (link.discord_user_id === input.newDiscordUserId) {
        return { ok: false, reason: "same_discord_id" };
      }

      const existingNew = this.db
        .prepare(`SELECT id FROM player_links WHERE discord_user_id = ?`)
        .get(input.newDiscordUserId);
      if (existingNew) {
        return { ok: false, reason: "new_discord_already_linked" };
      }

      const active = this.db
        .prepare(
          `SELECT id FROM recovery_requests
           WHERE minecraft_username_lower = ? AND status IN ('AWAITING_SECOND_ADMIN', 'COOLDOWN')`
        )
        .get(input.minecraftUsernameLower);
      if (active) {
        return { ok: false, reason: "active_recovery_exists" };
      }

      // Instant single-admin recovery: transfer link immediately and invalidate old grants/pending requests
      this.db
        .prepare(
          `UPDATE player_links
           SET discord_user_id = ?, discord_username = ?, status = 'REGISTERED',
               ip_resume_enabled = 0, updated_at = ?
           WHERE minecraft_username_lower = ?`
        )
        .run(input.newDiscordUserId, `discord:${input.newDiscordUserId}`, input.nowIso, input.minecraftUsernameLower);

      this.db
        .prepare(
          `UPDATE ip_resume_grants SET invalidated_at = ?
           WHERE minecraft_username_lower = ? AND invalidated_at IS NULL`
        )
        .run(input.nowIso, input.minecraftUsernameLower);

      this.db
        .prepare(
          `UPDATE login_requests SET status = 'DENIED'
           WHERE minecraft_username_lower = ? AND status = 'PENDING'`
        )
        .run(input.minecraftUsernameLower);

      const status = "COMPLETED" as const;

      this.db
        .prepare(
          `INSERT INTO recovery_requests (
             id, minecraft_username, minecraft_username_lower, old_discord_user_id, new_discord_user_id,
             reason, lock_old_account, created_by_admin_id, second_approver_admin_id,
             status, cooldown_hours, execute_after, completed_at, cancelled_at, created_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL, ?)`
        )
        .run(
          input.id,
          link.minecraft_username,
          input.minecraftUsernameLower,
          link.discord_user_id,
          input.newDiscordUserId,
          input.reason,
          input.lockOldAccount ? 1 : 0,
          input.createdByAdminId,
          input.createdByAdminId,
          status,
          input.nowIso,
          input.nowIso,
          input.nowIso
        );

      this.db
        .prepare(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES ('RECOVERY_COMPLETED', NULL, ?, ?, NULL, ?, ?)`
        )
        .run(
          input.minecraftUsernameLower,
          input.createdByAdminId,
          JSON.stringify({
            recoveryId: input.id,
            oldDiscordUserId: link.discord_user_id,
            newDiscordUserId: input.newDiscordUserId,
            instant: true
          }),
          input.nowIso
        );

      return {
        ok: true,
        recovery: {
          id: input.id,
          minecraftUsername: link.minecraft_username,
          minecraftUsernameLower: input.minecraftUsernameLower,
          oldDiscordUserId: link.discord_user_id,
          newDiscordUserId: input.newDiscordUserId,
          reason: input.reason,
          lockOldAccount: input.lockOldAccount,
          createdByAdminId: input.createdByAdminId,
          secondApproverAdminId: input.createdByAdminId,
          status,
          cooldownHours: 0,
          executeAfter: input.nowIso,
          completedAt: input.nowIso,
          cancelledAt: null,
          createdAt: input.nowIso
        }
      };
    });
  }

  async approveRecoveryRequest(input: {
    recoveryId: string;
    approverAdminId: string;
    singleAdminMode: boolean;
    nowIso: string;
  }): Promise<ApproveRecoveryResult> {
    return this.withTransaction(() => {
      const row = this.db
        .prepare(`SELECT * FROM recovery_requests WHERE id = ?`)
        .get(input.recoveryId) as Record<string, unknown> | undefined;
      if (!row) {
        return { ok: false, reason: "recovery_not_found" };
      }
      if (String(row.status) !== "AWAITING_SECOND_ADMIN") {
        return { ok: false, reason: "recovery_not_awaiting" };
      }
      if (!input.singleAdminMode && String(row.created_by_admin_id) === input.approverAdminId) {
        return { ok: false, reason: "same_admin_cannot_approve" };
      }

      const cooldownHours = Number(row.cooldown_hours);
      const executeAfter = new Date(Date.parse(input.nowIso) + cooldownHours * 3600_000).toISOString();

      this.db
        .prepare(
          `UPDATE recovery_requests
           SET status = 'COOLDOWN', second_approver_admin_id = ?, execute_after = ?
           WHERE id = ?`
        )
        .run(input.approverAdminId, executeAfter, input.recoveryId);

      this.db
        .prepare(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES ('RECOVERY_APPROVED', NULL, ?, ?, NULL, ?, ?)`
        )
        .run(
          String(row.minecraft_username_lower),
          input.approverAdminId,
          JSON.stringify({ recoveryId: input.recoveryId, executeAfter }),
          input.nowIso
        );

      const updated = this.db
        .prepare(`SELECT * FROM recovery_requests WHERE id = ?`)
        .get(input.recoveryId) as Record<string, unknown>;
      return { ok: true, recovery: mapRecovery(updated) };
    });
  }

  async cancelRecoveryRequest(input: {
    recoveryId: string;
    adminDiscordId: string;
    nowIso: string;
  }): Promise<CancelRecoveryResult> {
    return this.withTransaction(() => {
      const row = this.db
        .prepare(`SELECT * FROM recovery_requests WHERE id = ?`)
        .get(input.recoveryId) as Record<string, unknown> | undefined;
      if (!row) {
        return { ok: false, reason: "recovery_not_found" };
      }
      const status = String(row.status);
      if (status !== "AWAITING_SECOND_ADMIN" && status !== "COOLDOWN") {
        return { ok: false, reason: "recovery_not_cancellable" };
      }

      this.db
        .prepare(`UPDATE recovery_requests SET status = 'CANCELLED', cancelled_at = ? WHERE id = ?`)
        .run(input.nowIso, input.recoveryId);

      this.db
        .prepare(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES ('RECOVERY_CANCELLED', NULL, ?, ?, NULL, ?, ?)`
        )
        .run(
          String(row.minecraft_username_lower),
          input.adminDiscordId,
          JSON.stringify({ recoveryId: input.recoveryId }),
          input.nowIso
        );

      const updated = this.db
        .prepare(`SELECT * FROM recovery_requests WHERE id = ?`)
        .get(input.recoveryId) as Record<string, unknown>;
      return { ok: true, recovery: mapRecovery(updated) };
    });
  }

  async listRecoveryRequests(limit = 50): Promise<RecoveryRequestRecord[]> {
    const rows = this.db
      .prepare(`SELECT * FROM recovery_requests ORDER BY created_at DESC LIMIT ?`)
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map(mapRecovery);
  }

  async listRecoveryWarningsForDiscord(discordUserId: string, sinceIso: string): Promise<RecoveryRequestRecord[]> {
    const rows = this.db
      .prepare(
        `SELECT * FROM recovery_requests
         WHERE old_discord_user_id = ?
           AND (status IN ('AWAITING_SECOND_ADMIN', 'COOLDOWN') OR (status = 'COMPLETED' AND completed_at >= ?))
         ORDER BY created_at DESC`
      )
      .all(discordUserId, sinceIso) as Array<Record<string, unknown>>;
    return rows.map(mapRecovery);
  }

  async processDueRecoveries(nowIso: string): Promise<RecoveryRequestRecord[]> {
    return this.withTransaction(() => {
      const due = this.db
        .prepare(
          `SELECT * FROM recovery_requests
           WHERE status = 'COOLDOWN' AND execute_after IS NOT NULL AND execute_after <= ?`
        )
        .all(nowIso) as Array<Record<string, unknown>>;

      const completed: RecoveryRequestRecord[] = [];
      for (const row of due) {
        const rec = mapRecovery(row);
        const conflict = this.db
          .prepare(`SELECT id FROM player_links WHERE discord_user_id = ? AND minecraft_username_lower <> ?`)
          .get(rec.newDiscordUserId, rec.minecraftUsernameLower);

        if (conflict) {
          this.db
            .prepare(`UPDATE recovery_requests SET status = 'CANCELLED', cancelled_at = ? WHERE id = ?`)
            .run(nowIso, rec.id);
          this.db
            .prepare(
              `INSERT INTO audit_logs (
                 event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
               ) VALUES ('RECOVERY_CANCELLED', NULL, ?, ?, NULL, ?, ?)`
            )
            .run(
              rec.minecraftUsernameLower,
              rec.createdByAdminId,
              JSON.stringify({ recoveryId: rec.id, reason: "new_discord_already_linked" }),
              nowIso
            );
          continue;
        }

        this.db
          .prepare(
            `UPDATE player_links
             SET discord_user_id = ?, discord_username = ?, status = 'REGISTERED', updated_at = ?
             WHERE minecraft_username_lower = ?`
          )
          .run(rec.newDiscordUserId, `recovered:${rec.newDiscordUserId}`, nowIso, rec.minecraftUsernameLower);

        this.db
          .prepare(
            `UPDATE ip_resume_grants SET invalidated_at = ?
             WHERE minecraft_username_lower = ? AND invalidated_at IS NULL`
          )
          .run(nowIso, rec.minecraftUsernameLower);

        this.db
          .prepare(`UPDATE recovery_requests SET status = 'COMPLETED', completed_at = ? WHERE id = ?`)
          .run(nowIso, rec.id);

        this.db
          .prepare(
            `INSERT INTO audit_logs (
               event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
             ) VALUES ('RECOVERY_COMPLETED', NULL, ?, ?, NULL, ?, ?)`
          )
          .run(
            rec.minecraftUsernameLower,
            rec.newDiscordUserId,
            JSON.stringify({ recoveryId: rec.id, oldDiscordUserId: rec.oldDiscordUserId }),
            nowIso
          );

        const updated = this.db
          .prepare(`SELECT * FROM recovery_requests WHERE id = ?`)
          .get(rec.id) as Record<string, unknown>;
        completed.push(mapRecovery(updated));
      }

      return completed;
    });
  }

  async cleanupExpired(nowIso: string): Promise<ExpiredLoginNotification[]> {
    return this.withTransaction(() => {
      this.db.prepare(`DELETE FROM used_nonces WHERE expires_at <= ?`).run(nowIso);
      this.db.prepare(`DELETE FROM oauth_states WHERE expires_at <= ?`).run(nowIso);
      this.db.prepare(`DELETE FROM web_sessions WHERE expires_at <= ?`).run(nowIso);
      this.db
        .prepare(
          `UPDATE registration_codes
           SET invalidated_at = ?
           WHERE expires_at <= ? AND redeemed_at IS NULL AND invalidated_at IS NULL`
        )
        .run(nowIso, nowIso);

      const expiredReqs = this.db
        .prepare(
          `SELECT id, server_id, connection_session_id, minecraft_username, minecraft_username_lower, discord_user_id
           FROM login_requests
           WHERE status = 'PENDING' AND expires_at <= ?`
        )
        .all(nowIso) as Array<Record<string, string>>;

      for (const req of expiredReqs) {
        this.db.prepare(`UPDATE login_requests SET status = 'EXPIRED' WHERE id = ?`).run(req.id);
        this.db
          .prepare(
            `INSERT INTO audit_logs (
               event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
             ) VALUES (?, ?, ?, ?, NULL, ?, ?)`
          )
          .run(
            "LOGIN_EXPIRED",
            req.server_id,
            req.minecraft_username_lower,
            req.discord_user_id,
            JSON.stringify({ connectionSessionId: req.connection_session_id, requestId: req.id }),
            nowIso
          );
      }

      return expiredReqs.map((r) => ({
        serverId: r.server_id,
        connectionSessionId: r.connection_session_id,
        minecraftUsername: r.minecraft_username
      }));
    });
  }

  async writeAuditLog(entry: AuditLogInput, nowIso = new Date().toISOString()): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        entry.eventType,
        entry.serverId ?? null,
        entry.minecraftUsernameLower ?? null,
        entry.discordUserId ?? null,
        entry.ipAddress ?? null,
        JSON.stringify(entry.details),
        nowIso
      );
  }

  async getAuditLogs(filterOrLimit: AuditLogFilter | number = 50): Promise<AuditLogRow[]> {
    const filter: AuditLogFilter =
      typeof filterOrLimit === "number" ? { limit: filterOrLimit } : filterOrLimit;
    const clauses: string[] = [];
    const args: Array<string | number> = [];

    if (filter.eventType) {
      clauses.push("event_type = ?");
      args.push(filter.eventType);
    }
    if (filter.securityOnly) {
      clauses.push(
        "event_type IN ('HMAC_AUTH_FAILED', 'LOGIN_APPROVE_FAILED', 'LOGIN_REJECTED_LOCKED', 'OAUTH_ISSUER_MISMATCH', 'ADMIN_UNAUTHORIZED', 'RATE_LIMITED', 'INVALID_OFFLINE_UUID')"
      );
    }
    if (filter.actor) {
      clauses.push("(discord_user_id = ? OR minecraft_username_lower = ?)");
      args.push(filter.actor, filter.actor.toLowerCase());
    }
    if (filter.from) {
      clauses.push("created_at >= ?");
      args.push(filter.from);
    }
    if (filter.to) {
      clauses.push("created_at <= ?");
      args.push(filter.to);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    args.push(limit);

    const rows = this.db
      .prepare(
        `SELECT id, event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         FROM audit_logs ${where} ORDER BY id DESC LIMIT ?`
      )
      .all(...args) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: Number(r.id),
      eventType: String(r.event_type),
      serverId: r.server_id ? String(r.server_id) : null,
      minecraftUsernameLower: r.minecraft_username_lower ? String(r.minecraft_username_lower) : null,
      discordUserId: r.discord_user_id ? String(r.discord_user_id) : null,
      ipAddress: r.ip_address ? String(r.ip_address) : null,
      detailsJson: String(r.details_json),
      createdAt: String(r.created_at)
    }));
  }

  async getPublicStats(): Promise<PublicStats> {
    const linksRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM player_links`).get() as { cnt: number };
    const serversRow = this.db
      .prepare(`SELECT COUNT(*) AS cnt FROM servers WHERE revoked_at IS NULL`)
      .get() as { cnt: number };
    return {
      linkedAccountsCount: Number(linksRow.cnt),
      activeServersCount: Number(serversRow.cnt)
    };
  }
}

function mapServer(row: Record<string, unknown>): ServerRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    apiKeyId: String(row.api_key_id),
    hmacSecret: String(row.hmac_secret),
    returnEffectsEnabled: Boolean(Number(row.return_effects_enabled ?? 1)),
    createdAt: String(row.created_at),
    revokedAt: row.revoked_at ? String(row.revoked_at) : null
  };
}

function mapPlayerLink(row: Record<string, unknown>): PlayerLinkRecord {
  return {
    id: String(row.id),
    minecraftUsername: String(row.minecraft_username),
    minecraftUsernameLower: String(row.minecraft_username_lower),
    minecraftOfflineUuid: String(row.minecraft_offline_uuid),
    discordUserId: String(row.discord_user_id),
    discordUsername: String(row.discord_username),
    status: (row.status as AccountStatus) ?? "REGISTERED",
    ipResumeEnabled: Boolean(Number(row.ip_resume_enabled ?? 0)),
    linkedAt: String(row.linked_at),
    updatedAt: String(row.updated_at || row.linked_at),
    lastSeenAt: (row.last_seen_at as string | null) ?? null
  };
}

function mapCode(row: Record<string, string | null>): RegistrationCodeRecord {
  return {
    id: row.id!,
    codeHash: row.code_hash!,
    serverId: row.server_id!,
    connectionSessionId: row.connection_session_id!,
    minecraftUsername: row.minecraft_username!,
    minecraftUsernameLower: row.minecraft_username_lower!,
    minecraftOfflineUuid: row.minecraft_offline_uuid!,
    playerIpHash: row.player_ip_hash!,
    expiresAt: row.expires_at!,
    redeemedAt: row.redeemed_at,
    redeemedByDiscordId: row.redeemed_by_discord_id,
    invalidatedAt: row.invalidated_at,
    createdAt: row.created_at!
  };
}

function mapRecovery(row: Record<string, unknown>): RecoveryRequestRecord {
  return {
    id: String(row.id),
    minecraftUsername: String(row.minecraft_username),
    minecraftUsernameLower: String(row.minecraft_username_lower),
    oldDiscordUserId: String(row.old_discord_user_id),
    newDiscordUserId: String(row.new_discord_user_id),
    reason: String(row.reason),
    lockOldAccount: Boolean(Number(row.lock_old_account)),
    createdByAdminId: String(row.created_by_admin_id),
    secondApproverAdminId: row.second_approver_admin_id ? String(row.second_approver_admin_id) : null,
    status: String(row.status) as RecoveryRequestRecord["status"],
    cooldownHours: Number(row.cooldown_hours),
    executeAfter: row.execute_after ? String(row.execute_after) : null,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    cancelledAt: row.cancelled_at ? String(row.cancelled_at) : null,
    createdAt: String(row.created_at)
  };
}
