# DiscordGate — Phase 1 Architecture, Schema & API Contract

## Verified Tooling & API Versions

Verified directly against official Fabric Meta/Maven APIs, FabricMC GitHub (`26.3`), Gradle docs, and Discord OAuth2 docs:

- **Java**: Java 25 (`options.release = 25`; Adoptium `jdk-25.0.5.1+2`).
- **Minecraft**: `26.x` (`26.1`, `26.1.1`, `26.1.2`, `26.2`, `26.3`) — unobfuscated codebase using Mojang official names natively.
- **Gradle**: `9.8.2` (supports Java 25 toolchain & daemon).
- **Fabric Loom**: `1.19.6`, plugin ID `net.fabricmc.fabric-loom` (no `mappings` dependency, uses standard `implementation` and `jar` tasks).
- **Fabric Loader**: `0.20.1`.
- **Fabric API (`net.fabricmc.fabric-api:fabric-api`)**:
  - `26.3` → `0.167.0+26.3`
  - `26.2` → `0.161.0+26.2`
  - `26.1.2` → `0.155.3+26.1.2`
- **Discord OAuth2**:
  - Authorize: `https://discord.com/oauth2/authorize` (PKCE `S256`, `state`, `scope=identify`)
  - Callback issuer validation (RFC 9207): verify `iss === "https://discord.com"`
  - Token: `https://discord.com/api/v10/oauth2/token` (`application/x-www-form-urlencoded`, `code_verifier`)
  - User info: `https://discord.com/api/v10/users/@me` (`id`, `username`, `global_name`)

## Web Stack Decision

- **Express + TypeScript**: Minimal, explicit HTTP/OAuth2/HMAC server with zero framework magic, fast Vitest/Supertest unit and integration tests, and clean deployment behind AWS HTTPS + PostgreSQL (with built-in `node:sqlite` for zero-dependency local dev).

## Repository File Tree

```text
DiscordGate/
├── LICENSE
├── README.md
├── .gitignore
├── settings.gradle
├── build.gradle
├── gradle.properties
├── gradle/
│   ├── gradle-daemon-jvm.properties
│   └── wrapper/
├── docs/
│   └── ARCHITECTURE.md
├── web/
│   ├── package.json
│   ├── tsconfig.json
│   ├── vitest.config.ts
│   ├── .env.example
│   ├── src/
│   │   ├── config.ts
│   │   ├── index.ts
│   │   ├── app.ts
│   │   ├── crypto/
│   │   │   ├── hmac.ts
│   │   │   ├── codes.ts
│   │   │   └── pkce.ts
│   │   ├── db/
│   │   │   ├── types.ts
│   │   │   ├── schema.ts
│   │   │   ├── sqlite-store.ts
│   │   │   └── postgres-store.ts
│   │   ├── middleware/
│   │   │   ├── hmac-auth.ts
│   │   │   └── rate-limit.ts
│   │   ├── services/
│   │   │   ├── discord-oauth.ts
│   │   │   ├── event-bus.ts
│   │   │   └── registration-service.ts
│   │   └── routes/
│   │       ├── auth.ts
│   │       ├── mod.ts
│   │       ├── web.ts
│   │       └── public.ts
│   └── tests/
│       ├── hmac.test.ts
│       ├── codes.test.ts
│       ├── oauth.test.ts
│       └── registration.test.ts
├── core/
│   ├── build.gradle
│   └── src/
│       ├── main/java/dev/discordgate/core/
│       │   ├── config/ModConfig.java
│       │   ├── crypto/HmacSigner.java
│       │   ├── model/JoinResult.java
│       │   ├── model/PlayerLinkedEvent.java
│       │   ├── model/SessionStatus.java
│       │   ├── net/BackendClient.java
│       │   ├── net/HttpBackendClient.java
│       │   ├── net/SseEventSubscriber.java
│       │   ├── session/PlayerSession.java
│       │   └── session/SessionManager.java
│       └── test/java/dev/discordgate/core/
│           ├── crypto/HmacSignerTest.java
│           └── session/SessionManagerTest.java
└── mod-fabric/
    ├── build.gradle
    ├── gradle.properties
    ├── versions/
    │   ├── 26.1.2.properties
    │   ├── 26.2.properties
    │   └── 26.3.properties
    └── src/main/
        ├── java/dev/discordgate/fabric/
        │   ├── DiscordGateFabricMod.java
        │   ├── FabricConfigLoader.java
        │   ├── FreezeController.java
        │   └── mixin/
        │       ├── PlayerListMixin.java
        │       ├── ServerGamePacketListenerImplMixin.java
        │       └── EntityMixin.java
        └── resources/
            ├── fabric.mod.json
            └── discordgate.mixins.json
```

## Database Schema (PostgreSQL & SQLite)

1. `servers`
   - `id TEXT PRIMARY KEY`
   - `name TEXT NOT NULL`
   - `api_key_id TEXT NOT NULL UNIQUE`
   - `hmac_secret TEXT NOT NULL`
   - `created_at TEXT NOT NULL`
   - `revoked_at TEXT NULL`
2. `player_links`
   - `id TEXT PRIMARY KEY`
   - `minecraft_username TEXT NOT NULL`
   - `minecraft_username_lower TEXT NOT NULL UNIQUE`
   - `minecraft_offline_uuid TEXT NOT NULL`
   - `discord_user_id TEXT NOT NULL UNIQUE`
   - `discord_username TEXT NOT NULL`
   - `linked_at TEXT NOT NULL`
3. `registration_codes`
   - `id TEXT PRIMARY KEY`
   - `code_hash TEXT NOT NULL UNIQUE`
   - `server_id TEXT NOT NULL REFERENCES servers(id)`
   - `connection_session_id TEXT NOT NULL`
   - `minecraft_username TEXT NOT NULL`
   - `minecraft_username_lower TEXT NOT NULL`
   - `minecraft_offline_uuid TEXT NOT NULL`
   - `player_ip_hash TEXT NOT NULL`
   - `expires_at TEXT NOT NULL`
   - `redeemed_at TEXT NULL`
   - `redeemed_by_discord_id TEXT NULL`
   - `invalidated_at TEXT NULL`
   - `created_at TEXT NOT NULL`
4. `oauth_states`
   - `state TEXT PRIMARY KEY`
   - `code_verifier TEXT NOT NULL`
   - `ip_hash TEXT NOT NULL`
   - `expires_at TEXT NOT NULL`
   - `consumed_at TEXT NULL`
5. `web_sessions`
   - `id TEXT PRIMARY KEY`
   - `discord_user_id TEXT NOT NULL`
   - `discord_username TEXT NOT NULL`
   - `expires_at TEXT NOT NULL`
   - `created_at TEXT NOT NULL`
6. `used_nonces`
   - `server_id TEXT NOT NULL`
   - `nonce TEXT NOT NULL`
   - `expires_at TEXT NOT NULL`
   - `PRIMARY KEY (server_id, nonce)`
7. `audit_logs`
   - `id INTEGER PRIMARY KEY AUTOINCREMENT` (SQLite) / `BIGSERIAL PRIMARY KEY` (PostgreSQL)
   - `event_type TEXT NOT NULL`
   - `server_id TEXT NULL`
   - `minecraft_username_lower TEXT NULL`
   - `discord_user_id TEXT NULL`
   - `ip_address TEXT NULL`
   - `details_json TEXT NOT NULL`
   - `created_at TEXT NOT NULL`

## API Contract

### Mod ↔ Backend HMAC Scheme

Every `/api/v1/mod/*` request carries:
- `X-DG-Key-Id`: `api_key_id`
- `X-DG-Timestamp`: Unix epoch seconds (accepted within ±60s)
- `X-DG-Nonce`: CSPRNG 128-bit hex string (single-use per server within replay window)
- `X-DG-Signature`: lowercase hex HMAC-SHA256 using `hmac_secret` over:
  ```text
  <HTTP_METHOD>\n<PATH_AND_QUERY>\n<TIMESTAMP>\n<NONCE>\n<LOWERCASE_SHA256_HEX_OF_RAW_BODY>
  ```

### Mod Endpoints (`/api/v1/mod/*`, HMAC-authenticated)

1. `GET /api/v1/mod/health` → `{ "ok": true, "serverId": "..." }`
2. `POST /api/v1/mod/session/join`
   - Body: `{ "connectionSessionId": "uuid", "username": "Steve", "offlineUuid": "uuid", "playerIp": "1.2.3.4" }`
   - Response (already linked): `{ "status": "LINKED", "username": "Steve", "offlineUuid": "...", "linkedAt": "..." }`
   - Response (unregistered): `{ "status": "UNREGISTERED", "code": "ABCD-EFGH", "expiresAt": "...", "verifyUrl": "https://.../verify" }`
3. `POST /api/v1/mod/session/disconnect`
   - Body: `{ "connectionSessionId": "uuid", "username": "Steve" }`
   - Response: `{ "ok": true }` (invalidates unredeemed codes for that connection session)
4. `GET /api/v1/mod/session/:connectionSessionId`
   - Response: `{ "status": "PENDING" | "LINKED" | "INVALID", "username": "...", "offlineUuid": "...", "linkedAt": "..." }`
5. `GET /api/v1/mod/events` (`text/event-stream`)
   - Emits `event: player_linked` with `data: {"connectionSessionId":"...","username":"...","offlineUuid":"...","linkedAt":"..."}` and periodic `: keepalive` comments.

### Web & OAuth2 Endpoints

1. `GET /` & `GET /verify` — HTML UI for Discord sign-in, code entry, and permanent link confirmation.
2. `GET /auth/discord/start` — issues PKCE `S256` + `state`, redirects to `https://discord.com/oauth2/authorize` (`scope=identify`).
3. `GET /auth/discord/callback` — validates `state` (single-use, unexpired), validates `iss === "https://discord.com"`, exchanges code with `code_verifier`, reads `/users/@me`, discards Discord tokens, sets `HttpOnly` session cookie.
4. `POST /auth/logout` — deletes web session and clears cookie.
5. `POST /api/v1/web/code/preview` — requires web session; validates code format + rate limits; returns `{ "minecraftUsername": "...", "expiresAt": "..." }`.
6. `POST /api/v1/web/code/confirm` — requires web session + `{ "code": "...", "confirmPermanent": true }`; atomically redeems code, creates `player_links` row, writes `audit_logs`, pushes `player_linked` SSE event to the mod.
7. `GET /api/v1/public/stats` — returns `{ "linkedAccountsCount": 0, "activeServersCount": 0 }` (never Discord IDs or IPs).

## Phase 2 Additions — Relogin Approval, IP Session Resume & Hardening

### New / Updated Tables

1. `player_links` (updated):
   - Added `status TEXT NOT NULL DEFAULT 'REGISTERED'` (`REGISTERED` | `VERIFIED` | `LOCKED`).
   - Added `updated_at TEXT NOT NULL`.
   - `minecraft_offline_uuid` is verified/derived from the exact-cased `minecraft_username` (`UUIDv3("OfflinePlayer:" + username)`).
2. `login_requests` (new):
   - `id TEXT PRIMARY KEY`
   - `server_id TEXT NOT NULL REFERENCES servers(id)`
   - `connection_session_id TEXT NOT NULL UNIQUE`
   - `minecraft_username TEXT NOT NULL`
   - `minecraft_username_lower TEXT NOT NULL`
   - `minecraft_offline_uuid TEXT NOT NULL`
   - `discord_user_id TEXT NOT NULL`
   - `player_ip_hash TEXT NOT NULL`
   - `match_code_hash TEXT NOT NULL` (SHA-256 of 6-digit numeric match code)
   - `failed_attempts INTEGER NOT NULL DEFAULT 0` (auto-denied/invalidated at 5 failed attempts)
   - `status TEXT NOT NULL` (`PENDING` | `APPROVED` | `DENIED` | `EXPIRED` | `CANCELLED`)
   - `approval_nonce TEXT NULL`
   - `approval_signature TEXT NULL`
   - `approved_at TEXT NULL`
   - `expires_at TEXT NOT NULL` (configurable 60–120s, default 90s)
   - `created_at TEXT NOT NULL`
3. `ip_resume_grants` (new):
   - `minecraft_username_lower TEXT NOT NULL`
   - `server_id TEXT NOT NULL REFERENCES servers(id)`
   - `ip_hash TEXT NOT NULL`
   - `expires_at TEXT NOT NULL`
   - `invalidated_at TEXT NULL`
   - `created_at TEXT NOT NULL`
   - `PRIMARY KEY (minecraft_username_lower, server_id)`
4. `web_sessions` (updated):
   - Added `csrf_token TEXT NOT NULL` for CSRF enforcement on state-changing routes.

### Phase 2 API Contract Changes

#### Mod ↔ Backend (`X-DG-*` HMAC-authenticated)

1. `POST /api/v1/mod/session/join`:
   - Backend validates `offlineUuid === computeOfflineUuid(username)`.
   - Possible responses:
     - `UNREGISTERED`: `{ status: "UNREGISTERED", code, expiresAt, verifyUrl }`
     - `PENDING_APPROVAL`: `{ status: "PENDING_APPROVAL", requestId, matchCode, expiresAt, verifyUrl }`
     - `RESUMED` (only when `IP_RESUME_ENABLED=true`, account not `LOCKED`, valid unexpired grant for same `serverId + usernameLower + ipHash`):
       `{ status: "RESUMED", username, offlineUuid, approvedAt, approvalNonce, approvalSignature }`
     - `REJECTED`: `{ status: "REJECTED", reason: "account_locked" | "pending_request_exists" | "invalid_offline_uuid" }`
2. `POST /api/v1/mod/session/disconnect`:
   - Invalidates unredeemed `registration_codes` AND cancels any `PENDING` `login_requests` for `connectionSessionId`.
3. `GET /api/v1/mod/session/:connectionSessionId`:
   - Returns `{ status: "PENDING" | "APPROVED" | "DENIED" | "EXPIRED" | "LINKED" | "INVALID", ... }`
   - When `APPROVED`, includes `{ username, offlineUuid, approvedAt, approvalNonce, approvalSignature }`.
4. `GET /api/v1/mod/events` (SSE):
   - `event: player_linked` (registration completion) — includes `{ connectionSessionId, username, offlineUuid, approvedAt, approvalNonce, approvalSignature }`.
   - `event: login_approved` — includes `{ connectionSessionId, username, offlineUuid, approvedAt, approvalNonce, approvalSignature }`.
   - `event: login_denied` — includes `{ connectionSessionId, username, reason }`.

#### Approval Signature Scheme

Every `login_approved` / `player_linked` / `RESUMED` event includes `approvalNonce` (32-hex CSPRNG), `approvedAt` (ISO-8601), and `approvalSignature` = lowercase hex HMAC-SHA256 using `hmac_secret` over:
```text
APPROVE\n<serverId>\n<connectionSessionId>\n<usernameLower>\n<offlineUuid>\n<approvedAt>\n<approvalNonce>
```
The mod verifies this signature locally with `HmacSigner`, checks that `connectionSessionId` matches the player's current frozen session, and rejects replayed `approvalNonce` values.

#### Web Endpoints (Session cookie + `X-DG-CSRF-Token`)

1. `GET /api/v1/web/me` → returns current Discord identity, linked account status, CSRF token.
2. `GET /api/v1/web/login-requests` → returns ONLY `PENDING` unexpired requests belonging to the authenticated Discord user's linked Minecraft account (`id`, `serverName`, `minecraftUsername`, `createdAt`, `expiresAt`). Never returns `matchCode`!
3. `POST /api/v1/web/login-requests/:id/approve` → body `{ matchCode }`; verifies ownership (`discordUserId`), expiry, attempt cap (`< 5`), constant-time match code hash comparison; atomically transitions `PENDING` → `APPROVED`, promotes `REGISTERED` → `VERIFIED`, optionally creates `ip_resume_grants` row, writes `LOGIN_APPROVED` audit log, emits signed SSE `login_approved`.
4. `POST /api/v1/web/login-requests/:id/deny` → verifies ownership (`discordUserId`); marks `DENIED`, invalidates any `ip_resume_grants`, writes `LOGIN_DENIED` audit log, emits SSE `login_denied`.

## Phase 3 Additions — Public Dashboard, Player Area, Admin, Reservations, Invites & Recovery

### New / Updated Tables

1. `player_links` (updated):
   - Added `last_seen_at TEXT NULL` (updated on authenticated join/resume and server heartbeats).
2. `oauth_states` (updated):
   - Added `return_to TEXT NOT NULL DEFAULT '/verify'` (validated allowlist: `/verify`, `/account`, `/admin`).
3. `web_sessions` (updated):
   - Added `last_reauth_at TEXT NOT NULL` (used to gate sensitive admin actions like lock, unlink, recovery).
4. `server_heartbeats` (new):
   - `server_id TEXT PRIMARY KEY REFERENCES servers(id)`
   - `online_players_json TEXT NOT NULL` (JSON array of authenticated online Minecraft usernames only)
   - `online_count INTEGER NOT NULL DEFAULT 0`
   - `last_heartbeat_at TEXT NOT NULL`
5. `name_reservations` (new):
   - `minecraft_username_lower TEXT PRIMARY KEY`
   - `minecraft_username TEXT NOT NULL`
   - `reserved_discord_id TEXT NULL` (when set, only this Discord ID may register this username)
   - `reserved_by_admin_id TEXT NOT NULL`
   - `reason TEXT NOT NULL DEFAULT ''`
   - `created_at TEXT NOT NULL`
6. `invites` (new):
   - `id TEXT PRIMARY KEY`
   - `code_hash TEXT NOT NULL UNIQUE`
   - `code_prefix TEXT NOT NULL` (non-secret display prefix for admin list)
   - `reserved_username_lower TEXT NULL` (optional binding to a specific username)
   - `created_by_admin_id TEXT NOT NULL`
   - `expires_at TEXT NOT NULL`
   - `redeemed_at TEXT NULL`
   - `redeemed_by_discord_id TEXT NULL`
   - `created_at TEXT NOT NULL`
7. `recovery_requests` (new):
   - `id TEXT PRIMARY KEY`
   - `minecraft_username TEXT NOT NULL`
   - `minecraft_username_lower TEXT NOT NULL`
   - `old_discord_user_id TEXT NOT NULL`
   - `new_discord_user_id TEXT NOT NULL`
   - `reason TEXT NOT NULL`
   - `lock_old_account INTEGER NOT NULL DEFAULT 1` (`BOOLEAN` in PostgreSQL)
   - `created_by_admin_id TEXT NOT NULL`
   - `second_approver_admin_id TEXT NULL`
   - `status TEXT NOT NULL` (`AWAITING_SECOND_ADMIN` | `COOLDOWN` | `COMPLETED` | `CANCELLED`)
   - `cooldown_hours INTEGER NOT NULL`
   - `execute_after TEXT NULL`
   - `completed_at TEXT NULL`
   - `cancelled_at TEXT NULL`
   - `created_at TEXT NOT NULL`
8. `app_settings` (new):
   - `key TEXT PRIMARY KEY`
   - `value TEXT NOT NULL`
   - `updated_by_admin_id TEXT NULL`
   - `updated_at TEXT NOT NULL`
   - Keys: `registration_policy` (`open` | `invite_only`), `login_request_ttl_seconds` (`60`–`120`), `ip_resume_enabled` (`true` | `false`).

### Phase 3 Endpoints

#### Public (No Login Required; Cached & Rate-Limited; Zero PII)
1. `GET /` — Landing page (what DiscordGate is, 3-step registration guide, Login with Discord CTA).
2. `GET /dashboard` — Live public status & online names page.
3. `GET /api/v1/public/dashboard` — Cached (3s TTL) + rate-limited response:
   `{ totalRegisteredPlayers, totalOnlinePlayers, lastUpdatedAt, servers: [{ id, name, status, onlineCount, onlinePlayers, lastSeenAt }] }`
   (Never exposes Discord IDs, Discord usernames, IPs, UUIDs, or login history.)

#### Mod Heartbeat (`X-DG-*` HMAC-Authenticated)
1. `POST /api/v1/mod/heartbeat` — Body `{ onlineUsernames: string[] }` (authenticated players only); updates `server_heartbeats` and `player_links.last_seen_at`.

#### Player Area (Discord Session Required)
1. `GET /account` — Linked account status, last seen, recovery warning banner (if `old_discord_user_id` has active/recent recovery), recent login attempts (time, outcome, server name — no raw IP).
2. `GET /api/v1/web/account` — JSON payload for player account view.
3. `GET /api/v1/web/registration-policy` — Returns current registration policy (`open` | `invite_only`) so `/verify` shows invite code input when required.

#### Admin Area (Discord Allowlist `ADMIN_DISCORD_IDS` + Short Session + CSRF + Re-auth on Sensitive Actions)
1. `GET /admin` — Admin console HTML.
2. `GET /api/v1/admin/overview` — Online players, settings, active reservations/invites/recoveries summary.
3. `GET /api/v1/admin/players?q=...` & `GET /api/v1/admin/players/:usernameLower` — Search/inspect by MC name or Discord ID.
4. `POST /api/v1/admin/players/:usernameLower/lock` *(re-auth required)* — Locks account, invalidates sessions & IP resume, pushes SSE disconnect.
5. `POST /api/v1/admin/players/:usernameLower/unlock` *(re-auth required)* — Unlocks account.
6. `POST /api/v1/admin/players/:usernameLower/unlink` *(re-auth required)* — Removes permanent link cleanly with audit log.
7. `GET /api/v1/admin/audit-logs?eventType=&actor=&from=&to=&limit=` — Filtered audit log viewer.
8. `GET /api/v1/admin/security-events` — Failed/unauthorized attempts view.
9. `GET /api/v1/admin/settings` & `PATCH /api/v1/admin/settings` — Update `registrationPolicy`, `loginRequestTtlSeconds`, `ipResumeEnabled`.
10. `GET /api/v1/admin/reservations`, `POST /api/v1/admin/reservations`, `POST /api/v1/admin/reservations/import`, `DELETE /api/v1/admin/reservations/:usernameLower`.
11. `GET /api/v1/admin/invites`, `POST /api/v1/admin/invites`.
12. `GET /api/v1/admin/recoveries`, `POST /api/v1/admin/recoveries` *(re-auth)*, `POST /api/v1/admin/recoveries/:id/approve` *(re-auth, must be second admin unless `RECOVERY_SINGLE_ADMIN_MODE=true`)*, `POST /api/v1/admin/recoveries/:id/cancel` *(re-auth)*.
