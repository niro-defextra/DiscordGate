export type AccountStatus = "REGISTERED" | "VERIFIED" | "LOCKED";
export type LoginRequestStatus = "PENDING" | "APPROVED" | "DENIED" | "EXPIRED" | "CANCELLED";
export type RegistrationPolicy = "open" | "invite_only";
export type RecoveryStatus = "AWAITING_SECOND_ADMIN" | "COOLDOWN" | "COMPLETED" | "CANCELLED";

export interface ServerRecord {
  id: string;
  name: string;
  apiKeyId: string;
  hmacSecret: string;
  returnEffectsEnabled: boolean;
  createdAt: string;
  revokedAt: string | null;
}

export type ServerSummaryRecord = Omit<ServerRecord, "hmacSecret">;

export interface PlayerLinkRecord {
  id: string;
  minecraftUsername: string;
  minecraftUsernameLower: string;
  minecraftOfflineUuid: string;
  discordUserId: string;
  discordUsername: string;
  status: AccountStatus;
  ipResumeEnabled: boolean;
  linkedAt: string;
  updatedAt: string;
  lastSeenAt: string | null;
}

export interface RegistrationCodeRecord {
  id: string;
  codeHash: string;
  serverId: string;
  connectionSessionId: string;
  minecraftUsername: string;
  minecraftUsernameLower: string;
  minecraftOfflineUuid: string;
  playerIpHash: string;
  expiresAt: string;
  redeemedAt: string | null;
  redeemedByDiscordId: string | null;
  invalidatedAt: string | null;
  createdAt: string;
}

export interface LoginRequestRecord {
  id: string;
  serverId: string;
  connectionSessionId: string;
  minecraftUsername: string;
  minecraftUsernameLower: string;
  minecraftOfflineUuid: string;
  discordUserId: string;
  playerIpHash: string;
  matchCodeHash: string;
  failedAttempts: number;
  status: LoginRequestStatus;
  approvalNonce: string | null;
  approvalSignature: string | null;
  approvedAt: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface PendingLoginRequestView {
  id: string;
  serverName: string;
  minecraftUsername: string;
  createdAt: string;
  expiresAt: string;
  failedAttempts: number;
}

export interface PlayerLoginAttemptView {
  id: string;
  serverName: string;
  status: LoginRequestStatus;
  createdAt: string;
  approvedAt: string | null;
}

export interface OAuthStateRecord {
  state: string;
  codeVerifier: string;
  ipHash: string;
  returnTo: string;
  expiresAt: string;
  consumedAt: string | null;
}

export interface WebSessionRecord {
  id: string;
  discordUserId: string;
  discordUsername: string;
  csrfToken: string;
  lastReauthAt: string;
  expiresAt: string;
  createdAt: string;
}

export interface RecoveryRequestRecord {
  id: string;
  minecraftUsername: string;
  minecraftUsernameLower: string;
  oldDiscordUserId: string;
  newDiscordUserId: string;
  reason: string;
  lockOldAccount: boolean;
  createdByAdminId: string;
  secondApproverAdminId: string | null;
  status: RecoveryStatus;
  cooldownHours: number;
  executeAfter: string | null;
  completedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
}

export interface AppSettings {
  registrationPolicy: RegistrationPolicy;
  loginRequestTtlSeconds: number;
  ipResumeEnabled: boolean;
}

export interface PublicServerStatus {
  id: string;
  name: string;
  status: "online" | "offline";
  onlineCount: number;
  onlinePlayers: string[];
  lastSeenAt: string | null;
}

export interface PublicDashboardData {
  totalRegisteredPlayers: number;
  totalOnlinePlayers: number;
  lastUpdatedAt: string;
  servers: PublicServerStatus[];
}

export type RedeemCodeResult =
  | {
      ok: true;
      link: PlayerLinkRecord;
      serverId: string;
      connectionSessionId: string;
      approvalNonce: string;
      approvalSignature: string;
    }
  | {
      ok: false;
      reason:
        | "code_not_found"
        | "code_expired"
        | "code_already_used"
        | "minecraft_already_linked"
        | "discord_already_linked";
    };

export type CreateLoginRequestResult =
  | { ok: true; request: LoginRequestRecord }
  | { ok: false; reason: "pending_request_exists" };

export type ApproveLoginRequestResult =
  | {
      ok: true;
      serverId: string;
      connectionSessionId: string;
      minecraftUsername: string;
      offlineUuid: string;
      approvedAt: string;
      approvalNonce: string;
      approvalSignature: string;
    }
  | {
      ok: false;
      reason:
        | "request_not_found"
        | "forbidden_wrong_user"
        | "request_not_pending"
        | "request_expired"
        | "account_locked"
        | "invalid_match_code"
        | "too_many_attempts";
      serverId?: string;
      connectionSessionId?: string;
      minecraftUsername?: string;
      remainingAttempts?: number;
    };

export type DenyLoginRequestResult =
  | {
      ok: true;
      serverId: string;
      connectionSessionId: string;
      minecraftUsername: string;
    }
  | {
      ok: false;
      reason: "request_not_found" | "forbidden_wrong_user" | "request_not_pending";
    };

export type CreateRecoveryResult =
  | { ok: true; recovery: RecoveryRequestRecord }
  | {
      ok: false;
      reason:
        | "account_not_found"
        | "same_discord_id"
        | "new_discord_already_linked"
        | "active_recovery_exists";
    };

export type ApproveRecoveryResult =
  | { ok: true; recovery: RecoveryRequestRecord }
  | {
      ok: false;
      reason: "recovery_not_found" | "recovery_not_awaiting" | "same_admin_cannot_approve";
    };

export type CancelRecoveryResult =
  | { ok: true; recovery: RecoveryRequestRecord }
  | { ok: false; reason: "recovery_not_found" | "recovery_not_cancellable" };

export interface ExpiredLoginNotification {
  serverId: string;
  connectionSessionId: string;
  minecraftUsername: string;
}

export interface AuditLogInput {
  eventType: string;
  serverId?: string | null;
  minecraftUsernameLower?: string | null;
  discordUserId?: string | null;
  ipAddress?: string | null;
  details: Record<string, unknown>;
}

export interface AuditLogRow {
  id: number;
  eventType: string;
  serverId: string | null;
  minecraftUsernameLower: string | null;
  discordUserId: string | null;
  ipAddress: string | null;
  detailsJson: string;
  createdAt: string;
}

export interface AuditLogFilter {
  eventType?: string;
  actor?: string;
  from?: string;
  to?: string;
  limit?: number;
  securityOnly?: boolean;
}

export interface PublicStats {
  linkedAccountsCount: number;
  activeServersCount: number;
}

export type SessionCheckResult =
  | { status: "PENDING" }
  | { status: "INVALID" }
  | { status: "DENIED" }
  | { status: "EXPIRED" }
  | {
      status: "APPROVED";
      username: string;
      offlineUuid: string;
      approvedAt: string;
      approvalNonce: string;
      approvalSignature: string;
    };

export interface Store {
  migrate(): Promise<void>;
  close(): Promise<void>;

  upsertServer(
    server: Omit<ServerRecord, "createdAt" | "revokedAt" | "returnEffectsEnabled"> & {
      returnEffectsEnabled?: boolean;
    }
  ): Promise<ServerRecord>;
  findServerByApiKeyId(apiKeyId: string): Promise<ServerRecord | null>;
  listServers(): Promise<ServerSummaryRecord[]>;
  setServerReturnEffects(
    serverId: string,
    enabled: boolean,
    adminDiscordId: string,
    nowIso: string
  ): Promise<ServerSummaryRecord | null>;
  revokeServer(serverId: string, adminDiscordId: string, nowIso: string): Promise<boolean>;
  consumeNonce(serverId: string, nonce: string, expiresAt: string, nowIso: string): Promise<boolean>;

  updateServerHeartbeat(serverId: string, onlineUsernames: string[], nowIso: string): Promise<void>;
  getPublicDashboard(nowIso: string, staleAfterSeconds?: number): Promise<PublicDashboardData>;

  findPlayerLinkByUsername(usernameLower: string): Promise<PlayerLinkRecord | null>;
  findPlayerLinkByDiscordId(discordUserId: string): Promise<PlayerLinkRecord | null>;
  searchPlayerLinks(query: string, limit?: number): Promise<PlayerLinkRecord[]>;
  updateLastSeen(usernameLower: string, nowIso: string): Promise<void>;
  setPlayerStatus(
    usernameLower: string,
    status: AccountStatus,
    nowIso: string,
    actorDetails?: Record<string, unknown>
  ): Promise<PlayerLinkRecord | null>;
  setPlayerIpResumePreference(
    discordUserId: string,
    enabled: boolean,
    nowIso: string
  ): Promise<PlayerLinkRecord | null>;
  unlinkPlayer(usernameLower: string, adminDiscordId: string, nowIso: string): Promise<PlayerLinkRecord | null>;

  issueRegistrationCode(input: {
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
  }): Promise<RegistrationCodeRecord>;

  invalidateSessionCodes(serverId: string, connectionSessionId: string, nowIso: string): Promise<void>;
  findActiveCodeByHash(codeHash: string, nowIso: string): Promise<RegistrationCodeRecord | null>;

  redeemCodeAndCreateLink(input: {
    linkId: string;
    codeHash: string;
    discordUserId: string;
    discordUsername: string;
    ipAddress: string | null;
    approvalNonce: string;
    nowIso: string;
  }): Promise<RedeemCodeResult>;

  createLoginRequest(input: {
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
  }): Promise<CreateLoginRequestResult>;

  cancelSessionLoginRequests(serverId: string, connectionSessionId: string, nowIso: string): Promise<void>;
  listPendingLoginRequestsForDiscord(discordUserId: string, nowIso: string): Promise<PendingLoginRequestView[]>;
  listRecentLoginAttemptsForDiscord(discordUserId: string, limit?: number): Promise<PlayerLoginAttemptView[]>;
  listRecentLoginAttemptsForPlayer(usernameLower: string, limit?: number): Promise<PlayerLoginAttemptView[]>;

  approveLoginRequest(input: {
    requestId: string;
    discordUserId: string;
    matchCodeHash: string;
    approvalNonce: string;
    ipAddress: string | null;
    ipResumeExpiresAt: string | null;
    nowIso: string;
  }): Promise<ApproveLoginRequestResult>;

  denyLoginRequest(input: {
    requestId: string;
    discordUserId: string;
    ipAddress: string | null;
    nowIso: string;
  }): Promise<DenyLoginRequestResult>;

  findValidIpResumeGrant(
    usernameLower: string,
    serverId: string,
    ipHash: string,
    nowIso: string
  ): Promise<boolean>;
  invalidateIpResumeGrants(usernameLower: string, nowIso: string): Promise<void>;

  checkSessionStatus(serverId: string, connectionSessionId: string, nowIso: string): Promise<SessionCheckResult>;

  createOAuthState(record: Omit<OAuthStateRecord, "consumedAt">): Promise<void>;
  consumeOAuthState(state: string, nowIso: string): Promise<OAuthStateRecord | null>;

  createWebSession(record: WebSessionRecord): Promise<void>;
  findWebSession(id: string, nowIso: string): Promise<WebSessionRecord | null>;
  deleteWebSession(id: string): Promise<void>;

  // Settings
  getAppSettings(defaults: AppSettings): Promise<AppSettings>;
  updateAppSettings(
    patch: Partial<AppSettings>,
    adminDiscordId: string,
    nowIso: string,
    defaults: AppSettings
  ): Promise<AppSettings>;

  // Recovery
  createRecoveryRequest(input: {
    id: string;
    minecraftUsernameLower: string;
    newDiscordUserId: string;
    reason: string;
    lockOldAccount: boolean;
    createdByAdminId: string;
    cooldownHours: number;
    singleAdminMode: boolean;
    nowIso: string;
  }): Promise<CreateRecoveryResult>;
  approveRecoveryRequest(input: {
    recoveryId: string;
    approverAdminId: string;
    singleAdminMode: boolean;
    nowIso: string;
  }): Promise<ApproveRecoveryResult>;
  cancelRecoveryRequest(input: {
    recoveryId: string;
    adminDiscordId: string;
    nowIso: string;
  }): Promise<CancelRecoveryResult>;
  listRecoveryRequests(limit?: number): Promise<RecoveryRequestRecord[]>;
  listRecoveryWarningsForDiscord(discordUserId: string, sinceIso: string): Promise<RecoveryRequestRecord[]>;
  processDueRecoveries(nowIso: string): Promise<RecoveryRequestRecord[]>;

  cleanupExpired(nowIso: string): Promise<ExpiredLoginNotification[]>;
  writeAuditLog(entry: AuditLogInput, nowIso?: string): Promise<void>;
  getAuditLogs(filter?: AuditLogFilter | number): Promise<AuditLogRow[]>;
  getPublicStats(): Promise<PublicStats>;
}
