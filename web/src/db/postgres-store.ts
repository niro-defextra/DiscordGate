import { Pool, type PoolClient } from "pg";
import { signApprovalEvent, timingSafeHexEquals } from "../crypto/hmac.js";
import { POSTGRES_MIGRATIONS } from "./schema.js";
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

/** PostgreSQL Store for AWS production deployments. */
export class PostgresStore implements Store {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString });
  }

  async migrate(): Promise<void> {
    await this.pool.query(POSTGRES_MIGRATIONS);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  private async withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const res = await fn(client);
      await client.query("COMMIT");
      return res;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async upsertServer(
    server: Omit<ServerRecord, "createdAt" | "revokedAt" | "returnEffectsEnabled"> & {
      returnEffectsEnabled?: boolean;
    }
  ): Promise<ServerRecord> {
    const nowIso = new Date().toISOString();
    const effectsVal = server.returnEffectsEnabled !== false;
    const res = await this.pool.query(
      `INSERT INTO servers (id, name, api_key_id, hmac_secret, return_effects_enabled, created_at, revoked_at)
       VALUES ($1, $2, $3, $4, $5, $6, NULL)
       ON CONFLICT(id) DO UPDATE SET
         name = EXCLUDED.name,
         api_key_id = EXCLUDED.api_key_id,
         hmac_secret = EXCLUDED.hmac_secret,
         revoked_at = NULL
       RETURNING id, name, api_key_id, hmac_secret, return_effects_enabled, created_at, revoked_at`,
      [server.id, server.name, server.apiKeyId, server.hmacSecret, effectsVal, nowIso]
    );
    return mapServer(res.rows[0]);
  }

  async findServerByApiKeyId(apiKeyId: string): Promise<ServerRecord | null> {
    const res = await this.pool.query(
      `SELECT id, name, api_key_id, hmac_secret, return_effects_enabled, created_at, revoked_at
       FROM servers WHERE api_key_id = $1 AND revoked_at IS NULL`,
      [apiKeyId]
    );
    return res.rows[0] ? mapServer(res.rows[0]) : null;
  }

  async listServers(): Promise<ServerSummaryRecord[]> {
    const res = await this.pool.query(
      `SELECT id, name, api_key_id, return_effects_enabled, created_at, revoked_at
       FROM servers ORDER BY created_at DESC`
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      apiKeyId: String(row.api_key_id),
      returnEffectsEnabled: Boolean(row.return_effects_enabled ?? true),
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
    return this.withTransaction(async (client) => {
      const res = await client.query(
        `UPDATE servers SET return_effects_enabled = $1 WHERE id = $2
         RETURNING id, name, api_key_id, return_effects_enabled, created_at, revoked_at`,
        [enabled, serverId]
      );
      const row = res.rows[0];
      if (!row) {
        return null;
      }
      await client.query(
        `INSERT INTO audit_logs (
          event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
        ) VALUES ('SERVER_SETTINGS_UPDATED', $1, NULL, $2, NULL, $3, $4)`,
        [serverId, adminDiscordId, JSON.stringify({ returnEffectsEnabled: enabled }), nowIso]
      );
      return {
        id: String(row.id),
        name: String(row.name),
        apiKeyId: String(row.api_key_id),
        returnEffectsEnabled: Boolean(row.return_effects_enabled ?? true),
        createdAt: String(row.created_at),
        revokedAt: row.revoked_at ? String(row.revoked_at) : null
      };
    });
  }

  async revokeServer(serverId: string, adminDiscordId: string, nowIso: string): Promise<boolean> {
    return this.withTransaction(async (client) => {
      const res = await client.query(
        `UPDATE servers SET revoked_at = $1 WHERE id = $2 AND revoked_at IS NULL`,
        [nowIso, serverId]
      );
      if ((res.rowCount ?? 0) === 0) {
        return false;
      }
      await client.query(
        `INSERT INTO audit_logs (
          event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
        ) VALUES ($1, $2, NULL, $3, NULL, $4, $5)`,
        ["SERVER_REVOKED", serverId, adminDiscordId, JSON.stringify({ adminDiscordId }), nowIso]
      );
      return true;
    });
  }

  async consumeNonce(serverId: string, nonce: string, expiresAt: string, nowIso: string): Promise<boolean> {
    return this.withTransaction(async (client) => {
      await client.query(`DELETE FROM used_nonces WHERE expires_at <= $1`, [nowIso]);
      const res = await client.query(
        `INSERT INTO used_nonces (server_id, nonce, expires_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (server_id, nonce) DO NOTHING`,
        [serverId, nonce, expiresAt]
      );
      return (res.rowCount ?? 0) === 1;
    });
  }

  async updateServerHeartbeat(serverId: string, onlineUsernames: string[], nowIso: string): Promise<void> {
    await this.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO server_heartbeats (server_id, online_players_json, online_count, last_heartbeat_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT(server_id) DO UPDATE SET
           online_players_json = EXCLUDED.online_players_json,
           online_count = EXCLUDED.online_count,
           last_heartbeat_at = EXCLUDED.last_heartbeat_at`,
        [serverId, JSON.stringify(onlineUsernames), onlineUsernames.length, nowIso]
      );
      if (onlineUsernames.length > 0) {
        const lowerNames = onlineUsernames.map((n) => n.toLowerCase());
        await client.query(
          `UPDATE player_links SET last_seen_at = $1 WHERE minecraft_username_lower = ANY($2::text[])`,
          [nowIso, lowerNames]
        );
      }
    });
  }

  async getPublicDashboard(nowIso: string, staleAfterSeconds = 45): Promise<PublicDashboardData> {
    const totalRes = await this.pool.query(`SELECT COUNT(*)::int AS cnt FROM player_links`);
    const res = await this.pool.query(
      `SELECT s.id, s.name, hb.online_players_json, hb.online_count, hb.last_heartbeat_at
       FROM servers s
       LEFT JOIN server_heartbeats hb ON hb.server_id = s.id
       WHERE s.revoked_at IS NULL
       ORDER BY s.name ASC`
    );

    const cutoffIso = new Date(Date.parse(nowIso) - staleAfterSeconds * 1000).toISOString();
    let totalOnlinePlayers = 0;

    const servers: PublicServerStatus[] = res.rows.map((r) => {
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
      totalRegisteredPlayers: Number(totalRes.rows[0].cnt),
      totalOnlinePlayers,
      lastUpdatedAt: nowIso,
      servers
    };
  }

  async findPlayerLinkByUsername(usernameLower: string): Promise<PlayerLinkRecord | null> {
    const res = await this.pool.query(
      `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
              discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
       FROM player_links WHERE minecraft_username_lower = $1`,
      [usernameLower]
    );
    return res.rows[0] ? mapPlayerLink(res.rows[0]) : null;
  }

  async findPlayerLinkByDiscordId(discordUserId: string): Promise<PlayerLinkRecord | null> {
    const res = await this.pool.query(
      `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
              discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
       FROM player_links WHERE discord_user_id = $1`,
      [discordUserId]
    );
    return res.rows[0] ? mapPlayerLink(res.rows[0]) : null;
  }

  async searchPlayerLinks(query: string, limit = 25): Promise<PlayerLinkRecord[]> {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      const res = await this.pool.query(
        `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
         FROM player_links ORDER BY linked_at DESC LIMIT $1`,
        [limit]
      );
      return res.rows.map(mapPlayerLink);
    }
    const res = await this.pool.query(
      `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
              discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
       FROM player_links
       WHERE minecraft_username_lower LIKE $1 OR discord_user_id = $2
       ORDER BY linked_at DESC LIMIT $3`,
      [`%${trimmed.toLowerCase()}%`, trimmed, limit]
    );
    return res.rows.map(mapPlayerLink);
  }

  async updateLastSeen(usernameLower: string, nowIso: string): Promise<void> {
    await this.pool.query(`UPDATE player_links SET last_seen_at = $1 WHERE minecraft_username_lower = $2`, [
      nowIso,
      usernameLower
    ]);
  }

  async setPlayerStatus(
    usernameLower: string,
    status: AccountStatus,
    nowIso: string,
    actorDetails: Record<string, unknown> = {}
  ): Promise<PlayerLinkRecord | null> {
    return this.withTransaction(async (client) => {
      const res = await client.query(
        `UPDATE player_links SET status = $1, updated_at = $2
         WHERE minecraft_username_lower = $3
         RETURNING id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                   discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at`,
        [status, nowIso, usernameLower]
      );
      const row = res.rows[0];
      if (!row) {
        return null;
      }

      if (status === "LOCKED") {
        await client.query(
          `UPDATE ip_resume_grants SET invalidated_at = $1
           WHERE minecraft_username_lower = $2 AND invalidated_at IS NULL`,
          [nowIso, usernameLower]
        );
        await client.query(
          `UPDATE login_requests SET status = 'DENIED'
           WHERE minecraft_username_lower = $1 AND status = 'PENDING'`,
          [usernameLower]
        );
      }

      await client.query(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES ($1, NULL, $2, $3, NULL, $4, $5)`,
        [
          status === "LOCKED" ? "ACCOUNT_LOCKED" : status === "VERIFIED" ? "ACCOUNT_VERIFIED" : "ACCOUNT_UNLOCKED",
          usernameLower,
          String(actorDetails.adminDiscordId ?? row.discord_user_id ?? ""),
          JSON.stringify({ status, targetDiscordId: row.discord_user_id, ...actorDetails }),
          nowIso
        ]
      );

      return mapPlayerLink(row);
    });
  }

  async setPlayerIpResumePreference(
    discordUserId: string,
    enabled: boolean,
    nowIso: string
  ): Promise<PlayerLinkRecord | null> {
    return this.withTransaction(async (client) => {
      const existingRes = await client.query(
        `SELECT minecraft_username_lower FROM player_links WHERE discord_user_id = $1 FOR UPDATE`,
        [discordUserId]
      );
      const existing = existingRes.rows[0];
      if (!existing) {
        return null;
      }

      const usernameLower = String(existing.minecraft_username_lower);
      await client.query(
        `UPDATE player_links SET ip_resume_enabled = $1, updated_at = $2 WHERE discord_user_id = $3`,
        [enabled, nowIso, discordUserId]
      );

      if (!enabled) {
        await client.query(
          `UPDATE ip_resume_grants SET invalidated_at = $1
           WHERE minecraft_username_lower = $2 AND invalidated_at IS NULL`,
          [nowIso, usernameLower]
        );
      }

      const res = await client.query(
        `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
         FROM player_links WHERE discord_user_id = $1`,
        [discordUserId]
      );

      await client.query(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES ('PLAYER_IP_RESUME_UPDATED', NULL, $1, $2, NULL, $3, $4)`,
        [usernameLower, discordUserId, JSON.stringify({ ipResumeEnabled: enabled }), nowIso]
      );

      return mapPlayerLink(res.rows[0]);
    });
  }

  async unlinkPlayer(usernameLower: string, adminDiscordId: string, nowIso: string): Promise<PlayerLinkRecord | null> {
    return this.withTransaction(async (client) => {
      const res = await client.query(
        `SELECT id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
                discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
         FROM player_links WHERE minecraft_username_lower = $1 FOR UPDATE`,
        [usernameLower]
      );
      const row = res.rows[0];
      if (!row) {
        return null;
      }

      await client.query(
        `UPDATE ip_resume_grants SET invalidated_at = $1
         WHERE minecraft_username_lower = $2 AND invalidated_at IS NULL`,
        [nowIso, usernameLower]
      );
      await client.query(
        `UPDATE login_requests SET status = 'DENIED'
         WHERE minecraft_username_lower = $1 AND status = 'PENDING'`,
        [usernameLower]
      );
      await client.query(`DELETE FROM player_links WHERE minecraft_username_lower = $1`, [usernameLower]);

      await client.query(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES ('ACCOUNT_UNLINKED', NULL, $1, $2, NULL, $3, $4)`,
        [
          usernameLower,
          adminDiscordId,
          JSON.stringify({ previousDiscordId: row.discord_user_id, adminDiscordId }),
          nowIso
        ]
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
    return this.withTransaction(async (client) => {
      await client.query(
        `UPDATE registration_codes
         SET invalidated_at = $1
         WHERE server_id = $2
           AND (connection_session_id = $3 OR minecraft_username_lower = $4)
           AND redeemed_at IS NULL
           AND invalidated_at IS NULL`,
        [input.nowIso, input.serverId, input.connectionSessionId, input.minecraftUsernameLower]
      );

      await client.query(
        `INSERT INTO registration_codes (
           id, code_hash, server_id, connection_session_id,
           minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
           player_ip_hash, expires_at, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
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
        ]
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
    await this.pool.query(
      `UPDATE registration_codes
       SET invalidated_at = $1
       WHERE server_id = $2
         AND connection_session_id = $3
         AND redeemed_at IS NULL
         AND invalidated_at IS NULL`,
      [nowIso, serverId, connectionSessionId]
    );
  }

  async findActiveCodeByHash(codeHash: string, nowIso: string): Promise<RegistrationCodeRecord | null> {
    const res = await this.pool.query(
      `SELECT id, code_hash, server_id, connection_session_id,
              minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
              player_ip_hash, expires_at, redeemed_at, redeemed_by_discord_id,
              invalidated_at, created_at
       FROM registration_codes
       WHERE code_hash = $1
         AND redeemed_at IS NULL
         AND invalidated_at IS NULL
         AND expires_at > $2`,
      [codeHash, nowIso]
    );
    return res.rows[0] ? mapCode(res.rows[0]) : null;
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
    return this.withTransaction(async (client) => {
      const res = await client.query(
        `SELECT rc.id, rc.code_hash, rc.server_id, rc.connection_session_id,
                rc.minecraft_username, rc.minecraft_username_lower, rc.minecraft_offline_uuid,
                rc.expires_at, rc.redeemed_at, rc.invalidated_at, s.hmac_secret
         FROM registration_codes rc
         JOIN servers s ON s.id = rc.server_id
         WHERE rc.code_hash = $1
         FOR UPDATE OF rc`,
        [input.codeHash]
      );
      const row = res.rows[0];
      if (!row) {
        return { ok: false, reason: "code_not_found" };
      }
      if (row.redeemed_at || row.invalidated_at) {
        return { ok: false, reason: "code_already_used" };
      }
      if (row.expires_at <= input.nowIso) {
        return { ok: false, reason: "code_expired" };
      }

      const usernameLower = row.minecraft_username_lower;
      const existingMc = await client.query(
        `SELECT id FROM player_links WHERE minecraft_username_lower = $1`,
        [usernameLower]
      );
      if (existingMc.rows.length > 0) {
        return { ok: false, reason: "minecraft_already_linked" };
      }

      const existingDiscord = await client.query(
        `SELECT id FROM player_links WHERE discord_user_id = $1`,
        [input.discordUserId]
      );
      if (existingDiscord.rows.length > 0) {
        return { ok: false, reason: "discord_already_linked" };
      }

      const updateRes = await client.query(
        `UPDATE registration_codes
         SET redeemed_at = $1, redeemed_by_discord_id = $2
         WHERE id = $3 AND redeemed_at IS NULL AND invalidated_at IS NULL AND expires_at > $4`,
        [input.nowIso, input.discordUserId, row.id, input.nowIso]
      );
      if ((updateRes.rowCount ?? 0) !== 1) {
        return { ok: false, reason: "code_already_used" };
      }

      await client.query(
        `INSERT INTO player_links (
           id, minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
           discord_user_id, discord_username, status, ip_resume_enabled, linked_at, updated_at, last_seen_at
         ) VALUES ($1, $2, $3, $4, $5, $6, 'REGISTERED', FALSE, $7, $8, $9)`,
        [
          input.linkId,
          row.minecraft_username,
          usernameLower,
          row.minecraft_offline_uuid,
          input.discordUserId,
          input.discordUsername,
          input.nowIso,
          input.nowIso,
          input.nowIso
        ]
      );

      const approvalSignature = signApprovalEvent(row.hmac_secret, {
        serverId: row.server_id,
        connectionSessionId: row.connection_session_id,
        usernameLower,
        offlineUuid: row.minecraft_offline_uuid,
        approvedAt: input.nowIso,
        approvalNonce: input.approvalNonce
      });

      await client.query(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          "LINK_CREATED",
          row.server_id,
          usernameLower,
          input.discordUserId,
          input.ipAddress,
          JSON.stringify({
            connectionSessionId: row.connection_session_id,
            offlineUuid: row.minecraft_offline_uuid
          }),
          input.nowIso
        ]
      );

      return {
        ok: true,
        serverId: row.server_id,
        connectionSessionId: row.connection_session_id,
        approvalNonce: input.approvalNonce,
        approvalSignature,
        link: {
          id: input.linkId,
          minecraftUsername: row.minecraft_username,
          minecraftUsernameLower: usernameLower,
          minecraftOfflineUuid: row.minecraft_offline_uuid,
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
    return this.withTransaction(async (client) => {
      await client.query(
        `UPDATE login_requests SET status = 'EXPIRED'
         WHERE minecraft_username_lower = $1 AND status = 'PENDING' AND expires_at <= $2`,
        [input.minecraftUsernameLower, input.nowIso]
      );

      const existing = await client.query(
        `SELECT id FROM login_requests
         WHERE minecraft_username_lower = $1 AND status = 'PENDING' AND expires_at > $2`,
        [input.minecraftUsernameLower, input.nowIso]
      );
      if (existing.rows.length > 0) {
        return { ok: false, reason: "pending_request_exists" };
      }

      await client.query(
        `INSERT INTO login_requests (
           id, server_id, connection_session_id,
           minecraft_username, minecraft_username_lower, minecraft_offline_uuid,
           discord_user_id, player_ip_hash, match_code_hash,
           failed_attempts, status, expires_at, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 0, 'PENDING', $10, $11)`,
        [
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
        ]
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
    await this.pool.query(
      `UPDATE login_requests SET status = 'CANCELLED'
       WHERE server_id = $1 AND connection_session_id = $2 AND status = 'PENDING'`,
      [serverId, connectionSessionId]
    );
  }

  async listPendingLoginRequestsForDiscord(
    discordUserId: string,
    nowIso: string
  ): Promise<PendingLoginRequestView[]> {
    const res = await this.pool.query(
      `SELECT lr.id, s.name AS server_name, lr.minecraft_username, lr.created_at, lr.expires_at, lr.failed_attempts
       FROM login_requests lr
       JOIN servers s ON s.id = lr.server_id
       WHERE lr.discord_user_id = $1
         AND lr.status = 'PENDING'
         AND lr.expires_at > $2
       ORDER BY lr.created_at DESC`,
      [discordUserId, nowIso]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      serverName: String(r.server_name),
      minecraftUsername: String(r.minecraft_username),
      createdAt: String(r.created_at),
      expiresAt: String(r.expires_at),
      failedAttempts: Number(r.failed_attempts)
    }));
  }

  async listRecentLoginAttemptsForDiscord(discordUserId: string, limit = 15): Promise<PlayerLoginAttemptView[]> {
    const res = await this.pool.query(
      `SELECT lr.id, s.name AS server_name, lr.status, lr.created_at, lr.approved_at
       FROM login_requests lr
       JOIN servers s ON s.id = lr.server_id
       WHERE lr.discord_user_id = $1
       ORDER BY lr.created_at DESC
       LIMIT $2`,
      [discordUserId, limit]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      serverName: String(r.server_name),
      status: String(r.status) as PlayerLoginAttemptView["status"],
      createdAt: String(r.created_at),
      approvedAt: r.approved_at ? String(r.approved_at) : null
    }));
  }

  async listRecentLoginAttemptsForPlayer(usernameLower: string, limit = 15): Promise<PlayerLoginAttemptView[]> {
    const res = await this.pool.query(
      `SELECT lr.id, s.name AS server_name, lr.status, lr.created_at, lr.approved_at
       FROM login_requests lr
       JOIN servers s ON s.id = lr.server_id
       WHERE lr.minecraft_username_lower = $1
       ORDER BY lr.created_at DESC
       LIMIT $2`,
      [usernameLower, limit]
    );
    return res.rows.map((r) => ({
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
    return this.withTransaction(async (client) => {
      const res = await client.query(
        `SELECT lr.id, lr.server_id, lr.connection_session_id, lr.minecraft_username,
                lr.minecraft_username_lower, lr.minecraft_offline_uuid, lr.discord_user_id,
                lr.player_ip_hash, lr.match_code_hash, lr.failed_attempts, lr.status, lr.expires_at,
                s.hmac_secret, pl.status AS account_status
         FROM login_requests lr
         JOIN servers s ON s.id = lr.server_id
         JOIN player_links pl ON pl.minecraft_username_lower = lr.minecraft_username_lower
         WHERE lr.id = $1
         FOR UPDATE OF lr`,
        [input.requestId]
      );
      const row = res.rows[0];
      if (!row) {
        return { ok: false, reason: "request_not_found" };
      }

      const serverId = String(row.server_id);
      const connectionSessionId = String(row.connection_session_id);
      const minecraftUsername = String(row.minecraft_username);
      const usernameLower = String(row.minecraft_username_lower);
      const offlineUuid = String(row.minecraft_offline_uuid);

      if (String(row.discord_user_id) !== input.discordUserId) {
        await client.query(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            "LOGIN_APPROVE_FAILED",
            serverId,
            usernameLower,
            input.discordUserId,
            input.ipAddress,
            JSON.stringify({ reason: "forbidden_wrong_user", requestId: input.requestId }),
            input.nowIso
          ]
        );
        return { ok: false, reason: "forbidden_wrong_user" };
      }

      if (String(row.status) !== "PENDING") {
        return { ok: false, reason: "request_not_pending" };
      }

      if (String(row.expires_at) <= input.nowIso) {
        await client.query(`UPDATE login_requests SET status = 'EXPIRED' WHERE id = $1`, [input.requestId]);
        return {
          ok: false,
          reason: "request_expired",
          serverId,
          connectionSessionId,
          minecraftUsername
        };
      }

      if (String(row.account_status) === "LOCKED") {
        await client.query(`UPDATE login_requests SET status = 'DENIED' WHERE id = $1`, [input.requestId]);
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
        await client.query(`UPDATE login_requests SET status = 'DENIED' WHERE id = $1`, [input.requestId]);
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
        await client.query(
          `UPDATE login_requests SET failed_attempts = $1, status = $2 WHERE id = $3`,
          [nextAttempts, lockedOut ? "DENIED" : "PENDING", input.requestId]
        );
        await client.query(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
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
          ]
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

      const updateRes = await client.query(
        `UPDATE login_requests
         SET status = 'APPROVED', approved_at = $1, approval_nonce = $2, approval_signature = $3
         WHERE id = $4 AND status = 'PENDING'`,
        [input.nowIso, input.approvalNonce, approvalSignature, input.requestId]
      );
      if ((updateRes.rowCount ?? 0) !== 1) {
        return { ok: false, reason: "request_not_pending" };
      }

      await client.query(
        `UPDATE player_links
         SET status = CASE WHEN status = 'REGISTERED' THEN 'VERIFIED' ELSE status END,
             updated_at = $1,
             last_seen_at = $2
         WHERE minecraft_username_lower = $3`,
        [input.nowIso, input.nowIso, usernameLower]
      );

      if (input.ipResumeExpiresAt) {
        await client.query(
          `INSERT INTO ip_resume_grants (
             minecraft_username_lower, server_id, ip_hash, expires_at, invalidated_at, created_at
           ) VALUES ($1, $2, $3, $4, NULL, $5)
           ON CONFLICT(minecraft_username_lower, server_id) DO UPDATE SET
             ip_hash = EXCLUDED.ip_hash,
             expires_at = EXCLUDED.expires_at,
             invalidated_at = NULL,
             created_at = EXCLUDED.created_at`,
          [usernameLower, serverId, String(row.player_ip_hash), input.ipResumeExpiresAt, input.nowIso]
        );
      }

      await client.query(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          "LOGIN_APPROVED",
          serverId,
          usernameLower,
          input.discordUserId,
          input.ipAddress,
          JSON.stringify({ connectionSessionId, requestId: input.requestId }),
          input.nowIso
        ]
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
    return this.withTransaction(async (client) => {
      const res = await client.query(
        `SELECT id, server_id, connection_session_id, minecraft_username, minecraft_username_lower,
                discord_user_id, status
         FROM login_requests WHERE id = $1 FOR UPDATE`,
        [input.requestId]
      );
      const row = res.rows[0];
      if (!row) {
        return { ok: false, reason: "request_not_found" };
      }
      if (row.discord_user_id !== input.discordUserId) {
        return { ok: false, reason: "forbidden_wrong_user" };
      }
      if (row.status !== "PENDING") {
        return { ok: false, reason: "request_not_pending" };
      }

      await client.query(`UPDATE login_requests SET status = 'DENIED' WHERE id = $1`, [input.requestId]);
      await client.query(
        `UPDATE ip_resume_grants SET invalidated_at = $1
         WHERE minecraft_username_lower = $2 AND invalidated_at IS NULL`,
        [input.nowIso, row.minecraft_username_lower]
      );
      await client.query(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          "LOGIN_DENIED",
          row.server_id,
          row.minecraft_username_lower,
          input.discordUserId,
          input.ipAddress,
          JSON.stringify({ connectionSessionId: row.connection_session_id, requestId: input.requestId }),
          input.nowIso
        ]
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
    const res = await this.pool.query(
      `SELECT ip_hash, expires_at, invalidated_at
       FROM ip_resume_grants
       WHERE minecraft_username_lower = $1 AND server_id = $2`,
      [usernameLower, serverId]
    );
    const row = res.rows[0];
    if (!row || row.invalidated_at || !row.expires_at || row.expires_at <= nowIso) {
      return false;
    }

    if (!timingSafeHexEquals(row.ip_hash, ipHash)) {
      await this.pool.query(
        `UPDATE ip_resume_grants SET invalidated_at = $1
         WHERE minecraft_username_lower = $2 AND server_id = $3`,
        [nowIso, usernameLower, serverId]
      );
      return false;
    }
    return true;
  }

  async invalidateIpResumeGrants(usernameLower: string, nowIso: string): Promise<void> {
    await this.pool.query(
      `UPDATE ip_resume_grants SET invalidated_at = $1
       WHERE minecraft_username_lower = $2 AND invalidated_at IS NULL`,
      [nowIso, usernameLower]
    );
  }

  async checkSessionStatus(serverId: string, connectionSessionId: string, nowIso: string): Promise<SessionCheckResult> {
    const reqRes = await this.pool.query(
      `SELECT status, minecraft_username, minecraft_offline_uuid,
              approved_at, approval_nonce, approval_signature, expires_at
       FROM login_requests
       WHERE server_id = $1 AND connection_session_id = $2`,
      [serverId, connectionSessionId]
    );
    const loginReq = reqRes.rows[0];
    if (loginReq) {
      if (loginReq.status === "APPROVED" && loginReq.approval_nonce && loginReq.approval_signature) {
        return {
          status: "APPROVED",
          username: loginReq.minecraft_username,
          offlineUuid: loginReq.minecraft_offline_uuid,
          approvedAt: loginReq.approved_at,
          approvalNonce: loginReq.approval_nonce,
          approvalSignature: loginReq.approval_signature
        };
      }
      if (loginReq.status === "DENIED" || loginReq.status === "CANCELLED") {
        return { status: "DENIED" };
      }
      if (loginReq.status === "EXPIRED" || (loginReq.status === "PENDING" && loginReq.expires_at <= nowIso)) {
        return { status: "EXPIRED" };
      }
      return { status: "PENDING" };
    }

    const res = await this.pool.query(
      `SELECT rc.minecraft_username_lower, rc.expires_at, rc.redeemed_at, rc.invalidated_at, s.hmac_secret
       FROM registration_codes rc
       JOIN servers s ON s.id = rc.server_id
       WHERE rc.server_id = $1 AND rc.connection_session_id = $2
       ORDER BY rc.created_at DESC
       LIMIT 1`,
      [serverId, connectionSessionId]
    );
    const row = res.rows[0];
    if (!row) {
      return { status: "INVALID" };
    }
    if (row.redeemed_at) {
      const link = await this.findPlayerLinkByUsername(row.minecraft_username_lower);
      if (link) {
        const approvalNonce = `reg_${connectionSessionId.replaceAll("-", "")}`;
        const approvalSignature = signApprovalEvent(row.hmac_secret, {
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
    if (row.invalidated_at || row.expires_at <= nowIso) {
      return { status: "INVALID" };
    }
    return { status: "PENDING" };
  }

  async createOAuthState(record: Omit<OAuthStateRecord, "consumedAt">): Promise<void> {
    await this.pool.query(
      `INSERT INTO oauth_states (state, code_verifier, ip_hash, return_to, expires_at, consumed_at)
       VALUES ($1, $2, $3, $4, $5, NULL)`,
      [record.state, record.codeVerifier, record.ipHash, record.returnTo, record.expiresAt]
    );
  }

  async consumeOAuthState(state: string, nowIso: string): Promise<OAuthStateRecord | null> {
    return this.withTransaction(async (client) => {
      const res = await client.query(
        `UPDATE oauth_states
         SET consumed_at = $1
         WHERE state = $2 AND consumed_at IS NULL AND expires_at > $3
         RETURNING state, code_verifier, ip_hash, return_to, expires_at, consumed_at`,
        [nowIso, state, nowIso]
      );
      const row = res.rows[0];
      if (!row) {
        return null;
      }
      return {
        state: row.state,
        codeVerifier: row.code_verifier,
        ipHash: row.ip_hash,
        returnTo: row.return_to ?? "/verify",
        expiresAt: row.expires_at,
        consumedAt: row.consumed_at
      };
    });
  }

  async createWebSession(record: WebSessionRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO web_sessions (id, discord_user_id, discord_username, csrf_token, last_reauth_at, expires_at, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        record.id,
        record.discordUserId,
        record.discordUsername,
        record.csrfToken,
        record.lastReauthAt,
        record.expiresAt,
        record.createdAt
      ]
    );
  }

  async findWebSession(id: string, nowIso: string): Promise<WebSessionRecord | null> {
    const res = await this.pool.query(
      `SELECT id, discord_user_id, discord_username, csrf_token, last_reauth_at, expires_at, created_at
       FROM web_sessions WHERE id = $1 AND expires_at > $2`,
      [id, nowIso]
    );
    const row = res.rows[0];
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
    await this.pool.query(`DELETE FROM web_sessions WHERE id = $1`, [id]);
  }

  async getAppSettings(defaults: AppSettings): Promise<AppSettings> {
    const res = await this.pool.query(`SELECT key, value FROM app_settings`);
    const map = new Map(res.rows.map((r) => [String(r.key), String(r.value)]));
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
    return this.withTransaction(async (client) => {
      const upsertSql = `INSERT INTO app_settings (key, value, updated_by_admin_id, updated_at)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT(key) DO UPDATE SET
           value = EXCLUDED.value,
           updated_by_admin_id = EXCLUDED.updated_by_admin_id,
           updated_at = EXCLUDED.updated_at`;
      if (patch.registrationPolicy !== undefined) {
        await client.query(upsertSql, ["registration_policy", patch.registrationPolicy, adminDiscordId, nowIso]);
      }
      if (patch.loginRequestTtlSeconds !== undefined) {
        await client.query(upsertSql, [
          "login_request_ttl_seconds",
          String(patch.loginRequestTtlSeconds),
          adminDiscordId,
          nowIso
        ]);
      }
      if (patch.ipResumeEnabled !== undefined) {
        await client.query(upsertSql, ["ip_resume_enabled", String(patch.ipResumeEnabled), adminDiscordId, nowIso]);
      }

      await client.query(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES ('SETTINGS_UPDATED', NULL, NULL, $1, NULL, $2, $3)`,
        [adminDiscordId, JSON.stringify(patch), nowIso]
      );

      const res = await client.query(`SELECT key, value FROM app_settings`);
      const map = new Map(res.rows.map((r) => [String(r.key), String(r.value)]));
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
    return this.withTransaction(async (client) => {
      const linkRes = await client.query(
        `SELECT minecraft_username, discord_user_id FROM player_links WHERE minecraft_username_lower = $1 FOR UPDATE`,
        [input.minecraftUsernameLower]
      );
      const link = linkRes.rows[0];
      if (!link) {
        return { ok: false, reason: "account_not_found" };
      }
      if (link.discord_user_id === input.newDiscordUserId) {
        return { ok: false, reason: "same_discord_id" };
      }

      const existingNew = await client.query(
        `SELECT id FROM player_links WHERE discord_user_id = $1`,
        [input.newDiscordUserId]
      );
      if (existingNew.rows.length > 0) {
        return { ok: false, reason: "new_discord_already_linked" };
      }

      const active = await client.query(
        `SELECT id FROM recovery_requests
         WHERE minecraft_username_lower = $1 AND status IN ('AWAITING_SECOND_ADMIN', 'COOLDOWN')`,
        [input.minecraftUsernameLower]
      );
      if (active.rows.length > 0) {
        return { ok: false, reason: "active_recovery_exists" };
      }

      // Instant single-admin recovery: transfer link immediately and invalidate old grants/pending requests
      await client.query(
        `UPDATE player_links
         SET discord_user_id = $1, discord_username = $2, status = 'REGISTERED',
             ip_resume_enabled = FALSE, updated_at = $3
         WHERE minecraft_username_lower = $4`,
        [input.newDiscordUserId, `discord:${input.newDiscordUserId}`, input.nowIso, input.minecraftUsernameLower]
      );
      await client.query(
        `UPDATE ip_resume_grants SET invalidated_at = $1
         WHERE minecraft_username_lower = $2 AND invalidated_at IS NULL`,
        [input.nowIso, input.minecraftUsernameLower]
      );
      await client.query(
        `UPDATE login_requests SET status = 'DENIED'
         WHERE minecraft_username_lower = $1 AND status = 'PENDING'`,
        [input.minecraftUsernameLower]
      );

      const status = "COMPLETED" as const;

      await client.query(
        `INSERT INTO recovery_requests (
           id, minecraft_username, minecraft_username_lower, old_discord_user_id, new_discord_user_id,
           reason, lock_old_account, created_by_admin_id, second_approver_admin_id,
           status, cooldown_hours, execute_after, completed_at, cancelled_at, created_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $11, $12, NULL, $13)`,
        [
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
        ]
      );

      await client.query(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES ('RECOVERY_COMPLETED', NULL, $1, $2, NULL, $3, $4)`,
        [
          input.minecraftUsernameLower,
          input.createdByAdminId,
          JSON.stringify({
            recoveryId: input.id,
            oldDiscordUserId: link.discord_user_id,
            newDiscordUserId: input.newDiscordUserId,
            instant: true
          }),
          input.nowIso
        ]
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
    return this.withTransaction(async (client) => {
      const res = await client.query(`SELECT * FROM recovery_requests WHERE id = $1 FOR UPDATE`, [input.recoveryId]);
      const row = res.rows[0];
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

      const upd = await client.query(
        `UPDATE recovery_requests
         SET status = 'COOLDOWN', second_approver_admin_id = $1, execute_after = $2
         WHERE id = $3
         RETURNING *`,
        [input.approverAdminId, executeAfter, input.recoveryId]
      );

      await client.query(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES ('RECOVERY_APPROVED', NULL, $1, $2, NULL, $3, $4)`,
        [
          String(row.minecraft_username_lower),
          input.approverAdminId,
          JSON.stringify({ recoveryId: input.recoveryId, executeAfter }),
          input.nowIso
        ]
      );

      return { ok: true, recovery: mapRecovery(upd.rows[0]) };
    });
  }

  async cancelRecoveryRequest(input: {
    recoveryId: string;
    adminDiscordId: string;
    nowIso: string;
  }): Promise<CancelRecoveryResult> {
    return this.withTransaction(async (client) => {
      const res = await client.query(`SELECT * FROM recovery_requests WHERE id = $1 FOR UPDATE`, [input.recoveryId]);
      const row = res.rows[0];
      if (!row) {
        return { ok: false, reason: "recovery_not_found" };
      }
      const status = String(row.status);
      if (status !== "AWAITING_SECOND_ADMIN" && status !== "COOLDOWN") {
        return { ok: false, reason: "recovery_not_cancellable" };
      }

      const upd = await client.query(
        `UPDATE recovery_requests SET status = 'CANCELLED', cancelled_at = $1 WHERE id = $2 RETURNING *`,
        [input.nowIso, input.recoveryId]
      );

      await client.query(
        `INSERT INTO audit_logs (
           event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
         ) VALUES ('RECOVERY_CANCELLED', NULL, $1, $2, NULL, $3, $4)`,
        [
          String(row.minecraft_username_lower),
          input.adminDiscordId,
          JSON.stringify({ recoveryId: input.recoveryId }),
          input.nowIso
        ]
      );

      return { ok: true, recovery: mapRecovery(upd.rows[0]) };
    });
  }

  async listRecoveryRequests(limit = 50): Promise<RecoveryRequestRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM recovery_requests ORDER BY created_at DESC LIMIT $1`,
      [limit]
    );
    return res.rows.map(mapRecovery);
  }

  async listRecoveryWarningsForDiscord(discordUserId: string, sinceIso: string): Promise<RecoveryRequestRecord[]> {
    const res = await this.pool.query(
      `SELECT * FROM recovery_requests
       WHERE old_discord_user_id = $1
         AND (status IN ('AWAITING_SECOND_ADMIN', 'COOLDOWN') OR (status = 'COMPLETED' AND completed_at >= $2))
       ORDER BY created_at DESC`,
      [discordUserId, sinceIso]
    );
    return res.rows.map(mapRecovery);
  }

  async processDueRecoveries(nowIso: string): Promise<RecoveryRequestRecord[]> {
    return this.withTransaction(async (client) => {
      const res = await client.query(
        `SELECT * FROM recovery_requests
         WHERE status = 'COOLDOWN' AND execute_after IS NOT NULL AND execute_after <= $1
         FOR UPDATE`,
        [nowIso]
      );

      const completed: RecoveryRequestRecord[] = [];
      for (const row of res.rows) {
        const rec = mapRecovery(row);
        const conflict = await client.query(
          `SELECT id FROM player_links WHERE discord_user_id = $1 AND minecraft_username_lower <> $2`,
          [rec.newDiscordUserId, rec.minecraftUsernameLower]
        );
        if (conflict.rows.length > 0) {
          await client.query(
            `UPDATE recovery_requests SET status = 'CANCELLED', cancelled_at = $1 WHERE id = $2`,
            [nowIso, rec.id]
          );
          await client.query(
            `INSERT INTO audit_logs (
               event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
             ) VALUES ('RECOVERY_CANCELLED', NULL, $1, $2, NULL, $3, $4)`,
            [
              rec.minecraftUsernameLower,
              rec.createdByAdminId,
              JSON.stringify({ recoveryId: rec.id, reason: "new_discord_already_linked" }),
              nowIso
            ]
          );
          continue;
        }

        await client.query(
          `UPDATE player_links
           SET discord_user_id = $1, discord_username = $2, status = 'REGISTERED', updated_at = $3
           WHERE minecraft_username_lower = $4`,
          [rec.newDiscordUserId, `recovered:${rec.newDiscordUserId}`, nowIso, rec.minecraftUsernameLower]
        );
        await client.query(
          `UPDATE ip_resume_grants SET invalidated_at = $1
           WHERE minecraft_username_lower = $2 AND invalidated_at IS NULL`,
          [nowIso, rec.minecraftUsernameLower]
        );
        const upd = await client.query(
          `UPDATE recovery_requests SET status = 'COMPLETED', completed_at = $1 WHERE id = $2 RETURNING *`,
          [nowIso, rec.id]
        );
        await client.query(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES ('RECOVERY_COMPLETED', NULL, $1, $2, NULL, $3, $4)`,
          [
            rec.minecraftUsernameLower,
            rec.newDiscordUserId,
            JSON.stringify({ recoveryId: rec.id, oldDiscordUserId: rec.oldDiscordUserId }),
            nowIso
          ]
        );
        completed.push(mapRecovery(upd.rows[0]));
      }
      return completed;
    });
  }

  async cleanupExpired(nowIso: string): Promise<ExpiredLoginNotification[]> {
    return this.withTransaction(async (client) => {
      await client.query(`DELETE FROM used_nonces WHERE expires_at <= $1`, [nowIso]);
      await client.query(`DELETE FROM oauth_states WHERE expires_at <= $1`, [nowIso]);
      await client.query(`DELETE FROM web_sessions WHERE expires_at <= $1`, [nowIso]);
      await client.query(
        `UPDATE registration_codes
         SET invalidated_at = $1
         WHERE expires_at <= $2 AND redeemed_at IS NULL AND invalidated_at IS NULL`,
        [nowIso, nowIso]
      );

      const expiredRes = await client.query(
        `UPDATE login_requests
         SET status = 'EXPIRED'
         WHERE status = 'PENDING' AND expires_at <= $1
         RETURNING id, server_id, connection_session_id, minecraft_username, minecraft_username_lower, discord_user_id`,
        [nowIso]
      );

      for (const req of expiredRes.rows) {
        await client.query(
          `INSERT INTO audit_logs (
             event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
           ) VALUES ($1, $2, $3, $4, NULL, $5, $6)`,
          [
            "LOGIN_EXPIRED",
            req.server_id,
            req.minecraft_username_lower,
            req.discord_user_id,
            JSON.stringify({ connectionSessionId: req.connection_session_id, requestId: req.id }),
            nowIso
          ]
        );
      }

      return expiredRes.rows.map((r) => ({
        serverId: String(r.server_id),
        connectionSessionId: String(r.connection_session_id),
        minecraftUsername: String(r.minecraft_username)
      }));
    });
  }

  async writeAuditLog(entry: AuditLogInput, nowIso = new Date().toISOString()): Promise<void> {
    await this.pool.query(
      `INSERT INTO audit_logs (
         event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        entry.eventType,
        entry.serverId ?? null,
        entry.minecraftUsernameLower ?? null,
        entry.discordUserId ?? null,
        entry.ipAddress ?? null,
        JSON.stringify(entry.details),
        nowIso
      ]
    );
  }

  async getAuditLogs(filterOrLimit: AuditLogFilter | number = 50): Promise<AuditLogRow[]> {
    const filter: AuditLogFilter =
      typeof filterOrLimit === "number" ? { limit: filterOrLimit } : filterOrLimit;
    const clauses: string[] = [];
    const args: Array<string | number> = [];

    if (filter.eventType) {
      args.push(filter.eventType);
      clauses.push(`event_type = $${args.length}`);
    }
    if (filter.securityOnly) {
      clauses.push(
        "event_type IN ('HMAC_AUTH_FAILED', 'LOGIN_APPROVE_FAILED', 'LOGIN_REJECTED_LOCKED', 'OAUTH_ISSUER_MISMATCH', 'ADMIN_UNAUTHORIZED', 'RATE_LIMITED', 'INVALID_OFFLINE_UUID')"
      );
    }
    if (filter.actor) {
      args.push(filter.actor, filter.actor.toLowerCase());
      clauses.push(`(discord_user_id = $${args.length - 1} OR minecraft_username_lower = $${args.length})`);
    }
    if (filter.from) {
      args.push(filter.from);
      clauses.push(`created_at >= $${args.length}`);
    }
    if (filter.to) {
      args.push(filter.to);
      clauses.push(`created_at <= $${args.length}`);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    args.push(limit);

    const res = await this.pool.query(
      `SELECT id, event_type, server_id, minecraft_username_lower, discord_user_id, ip_address, details_json, created_at
       FROM audit_logs ${where} ORDER BY id DESC LIMIT $${args.length}`,
      args
    );
    return res.rows.map((r) => ({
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
    const linksRes = await this.pool.query(`SELECT COUNT(*)::int AS cnt FROM player_links`);
    const serversRes = await this.pool.query(`SELECT COUNT(*)::int AS cnt FROM servers WHERE revoked_at IS NULL`);
    return {
      linkedAccountsCount: Number(linksRes.rows[0].cnt),
      activeServersCount: Number(serversRes.rows[0].cnt)
    };
  }
}

function mapServer(row: Record<string, unknown>): ServerRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    apiKeyId: String(row.api_key_id),
    hmacSecret: String(row.hmac_secret),
    returnEffectsEnabled: Boolean(row.return_effects_enabled ?? true),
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
    ipResumeEnabled: Boolean(row.ip_resume_enabled),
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
