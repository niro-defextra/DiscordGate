import { randomBytes, randomUUID } from "node:crypto";
import {
  generateMatchCode,
  generateRegistrationCode,
  hashRegistrationCode,
  normalizeMatchCode,
  normalizeRegistrationCode
} from "../crypto/codes.js";
import { sha256Hex, signApprovalEvent } from "../crypto/hmac.js";
import { computeOfflineUuid } from "../crypto/offline-uuid.js";
import type {
  AppSettings,
  ApproveLoginRequestResult,
  DenyLoginRequestResult,
  PendingLoginRequestView,
  RedeemCodeResult,
  ServerRecord,
  Store
} from "../db/types.js";
import type { ModEventBus } from "./event-bus.js";
import type { RecoveryWebhookNotifier } from "./webhook.js";

const REGISTRATION_CODE_TTL_MS = 5 * 60 * 1000;

export type ModJoinResponse =
  | {
      status: "UNREGISTERED";
      serverId: string;
      code: string;
      expiresAt: string;
      verifyUrl: string;
    }
  | {
      status: "PENDING_APPROVAL";
      serverId: string;
      requestId: string;
      matchCode: string;
      expiresAt: string;
      verifyUrl: string;
    }
  | {
      status: "RESUMED";
      serverId: string;
      username: string;
      offlineUuid: string;
      approvedAt: string;
      approvalNonce: string;
      approvalSignature: string;
    }
  | {
      status: "REJECTED";
      reason: "account_locked" | "pending_request_exists" | "invalid_offline_uuid";
    };

export interface RegistrationServiceOptions {
  publicBaseUrl: string;
  loginRequestTtlSeconds: number;
  ipResumeEnabled: boolean;
  ipResumeTtlSeconds: number;
}

export class RegistrationService {
  constructor(
    private readonly store: Store,
    private readonly eventBus: ModEventBus,
    private readonly options: RegistrationServiceOptions,
    private readonly webhook?: RecoveryWebhookNotifier
  ) {}

  defaultSettings(): AppSettings {
    return {
      registrationPolicy: "open",
      loginRequestTtlSeconds: this.options.loginRequestTtlSeconds,
      ipResumeEnabled: this.options.ipResumeEnabled
    };
  }

  async handleModJoin(input: {
    server: ServerRecord;
    connectionSessionId: string;
    username: string;
    offlineUuid: string;
    playerIp: string;
  }): Promise<ModJoinResponse> {
    const expectedUuid = computeOfflineUuid(input.username);
    if (input.offlineUuid.toLowerCase() !== expectedUuid) {
      await this.store.writeAuditLog({
        eventType: "INVALID_OFFLINE_UUID",
        serverId: input.server.id,
        minecraftUsernameLower: input.username.toLowerCase(),
        ipAddress: input.playerIp,
        details: { provided: input.offlineUuid, expected: expectedUuid }
      });
      return { status: "REJECTED", reason: "invalid_offline_uuid" };
    }

    const usernameLower = input.username.toLowerCase();
    const existing = await this.store.findPlayerLinkByUsername(usernameLower);
    const settings = await this.store.getAppSettings(this.defaultSettings());
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const playerIpHash = sha256Hex(input.playerIp);

    if (existing) {
      if (existing.status === "LOCKED") {
        await this.store.writeAuditLog(
          {
            eventType: "LOGIN_REJECTED_LOCKED",
            serverId: input.server.id,
            minecraftUsernameLower: usernameLower,
            discordUserId: existing.discordUserId,
            ipAddress: input.playerIp,
            details: { connectionSessionId: input.connectionSessionId }
          },
          nowIso
        );
        return { status: "REJECTED", reason: "account_locked" };
      }

      if (existing.ipResumeEnabled) {
        const canResume = await this.store.findValidIpResumeGrant(
          usernameLower,
          input.server.id,
          playerIpHash,
          nowIso
        );
        if (canResume) {
          const approvalNonce = randomBytes(16).toString("hex");
          const approvalSignature = signApprovalEvent(input.server.hmacSecret, {
            serverId: input.server.id,
            connectionSessionId: input.connectionSessionId,
            usernameLower,
            offlineUuid: expectedUuid,
            approvedAt: nowIso,
            approvalNonce
          });
          await this.store.updateLastSeen(usernameLower, nowIso);
          await this.store.writeAuditLog(
            {
              eventType: "LOGIN_RESUMED",
              serverId: input.server.id,
              minecraftUsernameLower: usernameLower,
              discordUserId: existing.discordUserId,
              ipAddress: input.playerIp,
              details: { connectionSessionId: input.connectionSessionId }
            },
            nowIso
          );
          return {
            status: "RESUMED",
            serverId: input.server.id,
            username: input.username,
            offlineUuid: expectedUuid,
            approvedAt: nowIso,
            approvalNonce,
            approvalSignature
          };
        }
      }

      const matchCode = generateMatchCode();
      const requestId = randomUUID();
      const expiresAt = new Date(nowMs + settings.loginRequestTtlSeconds * 1000).toISOString();
      const loginVerifyUrl = new URL("/verify", this.options.publicBaseUrl);
      loginVerifyUrl.searchParams.set("otp", matchCode);

      const created = await this.store.createLoginRequest({
        id: requestId,
        serverId: input.server.id,
        connectionSessionId: input.connectionSessionId,
        minecraftUsername: input.username,
        minecraftUsernameLower: usernameLower,
        minecraftOfflineUuid: expectedUuid,
        discordUserId: existing.discordUserId,
        playerIpHash,
        matchCodeHash: hashRegistrationCode(matchCode),
        expiresAt,
        nowIso
      });

      if (!created.ok) {
        await this.store.writeAuditLog(
          {
            eventType: "LOGIN_REQUEST_CONFLICT",
            serverId: input.server.id,
            minecraftUsernameLower: usernameLower,
            discordUserId: existing.discordUserId,
            ipAddress: input.playerIp,
            details: { connectionSessionId: input.connectionSessionId }
          },
          nowIso
        );
        return { status: "REJECTED", reason: "pending_request_exists" };
      }

      await this.store.writeAuditLog(
        {
          eventType: "LOGIN_REQUEST_CREATED",
          serverId: input.server.id,
          minecraftUsernameLower: usernameLower,
          discordUserId: existing.discordUserId,
          ipAddress: input.playerIp,
          details: { connectionSessionId: input.connectionSessionId, requestId, expiresAt }
        },
        nowIso
      );

      return {
        status: "PENDING_APPROVAL",
        serverId: input.server.id,
        requestId,
        matchCode,
        expiresAt,
        verifyUrl: loginVerifyUrl.toString()
      };
    }

    const rawCode = generateRegistrationCode();
    const codeHash = hashRegistrationCode(rawCode);
    const expiresAt = new Date(nowMs + REGISTRATION_CODE_TTL_MS).toISOString();

    await this.store.issueRegistrationCode({
      id: randomUUID(),
      codeHash,
      serverId: input.server.id,
      connectionSessionId: input.connectionSessionId,
      minecraftUsername: input.username,
      minecraftUsernameLower: usernameLower,
      minecraftOfflineUuid: expectedUuid,
      playerIpHash,
      expiresAt,
      nowIso
    });

    await this.store.writeAuditLog(
      {
        eventType: "CODE_ISSUED",
        serverId: input.server.id,
        minecraftUsernameLower: usernameLower,
        ipAddress: input.playerIp,
        details: { connectionSessionId: input.connectionSessionId, expiresAt }
      },
      nowIso
    );

    const regVerifyUrl = new URL("/verify", this.options.publicBaseUrl);
    regVerifyUrl.searchParams.set("code", rawCode);

    return {
      status: "UNREGISTERED",
      serverId: input.server.id,
      code: rawCode,
      expiresAt,
      verifyUrl: regVerifyUrl.toString()
    };
  }

  async handleModDisconnect(input: { serverId: string; connectionSessionId: string }): Promise<void> {
    const nowIso = new Date().toISOString();
    await this.store.invalidateSessionCodes(input.serverId, input.connectionSessionId, nowIso);
    await this.store.cancelSessionLoginRequests(input.serverId, input.connectionSessionId, nowIso);
  }

  async previewCode(input: {
    rawCode: string;
    discordUserId: string;
  }): Promise<
    | {
        ok: true;
        normalizedCode: string;
        minecraftUsername: string;
        expiresAt: string;
      }
    | {
        ok: false;
        reason:
          | "invalid_code_format"
          | "code_not_found"
          | "discord_already_linked"
          | "minecraft_already_linked";
      }
  > {
    const normalized = normalizeRegistrationCode(input.rawCode);
    if (!normalized) {
      return { ok: false, reason: "invalid_code_format" };
    }

    const existingDiscord = await this.store.findPlayerLinkByDiscordId(input.discordUserId);
    if (existingDiscord) {
      return { ok: false, reason: "discord_already_linked" };
    }

    const nowIso = new Date().toISOString();
    const record = await this.store.findActiveCodeByHash(hashRegistrationCode(normalized), nowIso);
    if (!record) {
      return { ok: false, reason: "code_not_found" };
    }

    const existingMc = await this.store.findPlayerLinkByUsername(record.minecraftUsernameLower);
    if (existingMc) {
      return { ok: false, reason: "minecraft_already_linked" };
    }

    return {
      ok: true,
      normalizedCode: normalized,
      minecraftUsername: record.minecraftUsername,
      expiresAt: record.expiresAt
    };
  }

  async confirmCode(input: {
    rawCode: string;
    discordUserId: string;
    discordUsername: string;
    ipAddress: string | null;
  }): Promise<RedeemCodeResult | { ok: false; reason: "invalid_code_format" }> {
    const normalized = normalizeRegistrationCode(input.rawCode);
    if (!normalized) {
      return { ok: false, reason: "invalid_code_format" };
    }

    const nowIso = new Date().toISOString();
    const approvalNonce = randomBytes(16).toString("hex");
    const result = await this.store.redeemCodeAndCreateLink({
      linkId: randomUUID(),
      codeHash: hashRegistrationCode(normalized),
      discordUserId: input.discordUserId,
      discordUsername: input.discordUsername,
      ipAddress: input.ipAddress,
      approvalNonce,
      nowIso
    });

    if (!result.ok) {
      await this.store.writeAuditLog(
        {
          eventType: "LINK_REJECTED",
          discordUserId: input.discordUserId,
          ipAddress: input.ipAddress,
          details: { reason: result.reason }
        },
        nowIso
      );
      return result;
    }

    this.eventBus.emitPlayerLinked(result.serverId, {
      connectionSessionId: result.connectionSessionId,
      username: result.link.minecraftUsername,
      offlineUuid: result.link.minecraftOfflineUuid,
      approvedAt: result.link.linkedAt,
      approvalNonce: result.approvalNonce,
      approvalSignature: result.approvalSignature
    });

    return result;
  }

  async listPendingLoginRequests(discordUserId: string): Promise<PendingLoginRequestView[]> {
    return this.store.listPendingLoginRequestsForDiscord(discordUserId, new Date().toISOString());
  }

  async approveLoginRequest(input: {
    requestId: string;
    discordUserId: string;
    rawMatchCode: string;
    ipAddress: string | null;
  }): Promise<ApproveLoginRequestResult | { ok: false; reason: "invalid_match_code_format" }> {
    const normalized = normalizeMatchCode(input.rawMatchCode);
    if (!normalized) {
      return { ok: false, reason: "invalid_match_code_format" };
    }

    const playerLink = await this.store.findPlayerLinkByDiscordId(input.discordUserId);
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const ipResumeExpiresAt = playerLink?.ipResumeEnabled
      ? new Date(nowMs + this.options.ipResumeTtlSeconds * 1000).toISOString()
      : null;

    const result = await this.store.approveLoginRequest({
      requestId: input.requestId,
      discordUserId: input.discordUserId,
      matchCodeHash: hashRegistrationCode(normalized),
      approvalNonce: randomBytes(16).toString("hex"),
      ipAddress: input.ipAddress,
      ipResumeExpiresAt,
      nowIso
    });

    if (result.ok) {
      this.eventBus.emitLoginApproved(result.serverId, {
        connectionSessionId: result.connectionSessionId,
        username: result.minecraftUsername,
        offlineUuid: result.offlineUuid,
        approvedAt: result.approvedAt,
        approvalNonce: result.approvalNonce,
        approvalSignature: result.approvalSignature
      });
    } else if (
      (result.reason === "too_many_attempts" || result.reason === "account_locked" || result.reason === "request_expired") &&
      result.serverId &&
      result.connectionSessionId &&
      result.minecraftUsername
    ) {
      const reason =
        result.reason === "too_many_attempts"
          ? "too_many_attempts"
          : result.reason === "account_locked"
            ? "locked"
            : "expired";
      this.eventBus.emitLoginDenied(result.serverId, {
        connectionSessionId: result.connectionSessionId,
        username: result.minecraftUsername,
        reason
      });
    }

    return result;
  }

  async denyLoginRequest(input: {
    requestId: string;
    discordUserId: string;
    ipAddress: string | null;
  }): Promise<DenyLoginRequestResult> {
    const nowIso = new Date().toISOString();
    const result = await this.store.denyLoginRequest({
      requestId: input.requestId,
      discordUserId: input.discordUserId,
      ipAddress: input.ipAddress,
      nowIso
    });

    if (result.ok) {
      this.eventBus.emitLoginDenied(result.serverId, {
        connectionSessionId: result.connectionSessionId,
        username: result.minecraftUsername,
        reason: "denied"
      });
    }

    return result;
  }

  async runCleanup(nowIso = new Date().toISOString()): Promise<number> {
    const expired = await this.store.cleanupExpired(nowIso);
    for (const item of expired) {
      this.eventBus.emitLoginDenied(item.serverId, {
        connectionSessionId: item.connectionSessionId,
        username: item.minecraftUsername,
        reason: "expired"
      });
    }

    const completedRecoveries = await this.store.processDueRecoveries(nowIso);
    for (const rec of completedRecoveries) {
      await this.webhook?.notifyRecoveryEvent({
        action: "COMPLETED",
        recoveryId: rec.id,
        minecraftUsername: rec.minecraftUsername,
        actorDiscordId: rec.newDiscordUserId,
        details: `Cooldown elapsed; link transferred from ${rec.oldDiscordUserId} to ${rec.newDiscordUserId}.`
      });
    }

    return expired.length + completedRecoveries.length;
  }
}
