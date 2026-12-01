# DiscordGate — Complete Setup, Architecture & Testing Guide

This guide explains how every piece of **DiscordGate** fits together and walks you step-by-step through setting up, running, and testing the project locally on Windows (or Linux/AWS).

---

## 1. How DiscordGate Works (Big Picture)

DiscordGate protects an **`online-mode=false`** Minecraft `26.x` server without client mods and without a Discord bot. Instead, **Discord OAuth2 on a website** proves who owns each Minecraft username.

There are three parts in this repository:

1. **`web/` (TypeScript + Express Backend & Website)**
   - Handles Discord OAuth2 login (`PKCE S256`, `state`, `iss === "https://discord.com"`, `identify` scope only).
   - Stores permanent links (`minecraft_username_lower` ↔ `discord_user_id`, plus exact-case offline UUID), short-lived registration codes, relogin approval requests, reservations, invites, recovery requests, and audit logs.
   - Exposes:
     - **Public pages:** `/` (overview) and `/dashboard` (live online player names, server status, total registered players — zero Discord IDs or IPs).
     - **Player pages:** `/verify` (link new account or approve/deny relogin requests) and `/account` (status, last seen, recent login attempts, recovery warnings).
     - **Admin console:** `/admin` (allowlisted by `ADMIN_DISCORD_IDS`, short admin session, CSRF + Discord re-auth for sensitive actions).
     - **Mod API (`/api/v1/mod/*`):** Authenticated per-server with `X-DG-Key-Id`, `X-DG-Timestamp`, single-use `X-DG-Nonce`, and `X-DG-Signature` (HMAC-SHA256). Pushes instant `player_linked`, `login_approved`, and `login_denied` events over an outbound SSE stream (`/api/v1/mod/events`).

2. **`core/` (Loader-Independent Java 25 Library)**
   - Contains no Fabric or NeoForge imports.
   - Manages `SessionManager`, `PlayerSession` freeze state, fail-closed backend error handling, duplicate-name impersonation blocking, canonical HMAC-SHA256 signing & approval signature verification (`HmacSigner`), HTTP calls (`HttpBackendClient`), and SSE event listening (`SseEventSubscriber`).

3. **`mod-fabric/` (Thin Fabric Dedicated-Server Mod for Minecraft `26.x`)**
   - Hooks server login, configuration disconnect, join, tick, damage, chat/command, and interaction events via Fabric API + Mixins (`PlayerListMixin`, `ServerConfigurationPacketListenerImplMixin`, `ServerGamePacketListenerImplMixin`, `EntityMixin`).
   - Holds unauthenticated/pending-approval players frozen in `GameType.ADVENTURE` at spawn, hidden from Tab and other players, **without loading or saving `.dat` files** until a valid signed approval arrives.
   - Sends periodic authenticated heartbeats (`POST /api/v1/mod/heartbeat`) with currently authenticated online usernames for the public dashboard.

---

## 2. Prerequisites

- **Node.js 24+** (`v24.18.0` verified — uses built-in `node:sqlite` for local dev).
- **Java 25 JDK** (required by Minecraft `26.x` and Fabric Loom `1.19.6`).
  - On this machine, Temurin JDK 25 was downloaded to:
    `C:\Users\CursedChip\.gradle\jdks\temurin-25\jdk-25.0.5.1+2`
- **Discord Application** (free at https://discord.com/developers/applications) for live OAuth2 testing.
- **Docker Desktop** (optional locally; required only if you want to test against live PostgreSQL instead of SQLite).

---

## 3. Step-by-Step Setup

### Step A — Create a Discord OAuth2 Application

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application** (e.g. `DiscordGate Dev`).
2. Open **OAuth2** in the left sidebar:
   - Copy your **Client ID**.
   - Copy your **Client Secret** (optional when using PKCE public flow, or set `DISCORD_CLIENT_SECRET` in `web/.env` if your Discord app requires it — never commit it).
   - Under **Redirects**, add:
     `http://localhost:3000/auth/discord/callback`
   - Click **Save Changes**.
3. Note your own **Discord User ID** (enable *Developer Mode* in Discord Settings → Advanced → right-click your profile → **Copy User ID**). You will put this in `ADMIN_DISCORD_IDS` to access `/admin`.

---

### Step B — Configure and Start the Web Backend (`web/`)

1. Open PowerShell in the `web/` folder:
   ```powershell
   cd c:\Users\CursedChip\Desktop\DiscordGate\web
   npm install
   Copy-Item .env.example .env
   ```

2. Edit `web/.env` with your values (SQLite is used by default for fast local testing):
   ```dotenv
   PORT=3000
   NODE_ENV=development
   PUBLIC_BASE_URL=http://localhost:3000
   TRUST_PROXY=false

   DB_DRIVER=sqlite
   SQLITE_PATH=./data/discordgate.sqlite

   DISCORD_CLIENT_ID=YOUR_DISCORD_CLIENT_ID
   DISCORD_CLIENT_SECRET=YOUR_DISCORD_CLIENT_SECRET_OR_LEAVE_EMPTY
   DISCORD_REDIRECT_URI=http://localhost:3000/auth/discord/callback

   # Phase 2 Relogin & Session settings
   LOGIN_REQUEST_TTL_SECONDS=90
   WEB_SESSION_TTL_MINUTES=15
   IP_RESUME_ENABLED=false
   IP_RESUME_TTL_SECONDS=600

   # Phase 3 Admin & Recovery settings
   ADMIN_DISCORD_IDS=YOUR_DISCORD_USER_ID
   ADMIN_SESSION_TTL_MINUTES=10
   ADMIN_REAUTH_MAX_AGE_SECONDS=300
   RECOVERY_COOLDOWN_HOURS=48
   # Set to true only for single-admin local testing (requires 2 different admins when false!)
   RECOVERY_SINGLE_ADMIN_MODE=true
   DISCORD_WEBHOOK_URL=
   ```
   > **Note on `RECOVERY_SINGLE_ADMIN_MODE`:** Keeping it `false` in production enforces two-person approval for account recovery. Setting it to `true` locally lets you test the full recovery flow using a single Discord account (just note that cooldown is 48–72 hours).

3. Register your Minecraft server in the database to generate its `apiKeyId` and `hmacSecret`:
   ```powershell
   npx tsx src/cli/register-server.ts survival-1 "Main Survival"
   ```
   Save the printed JSON output:
   ```json
   {
     "serverId": "survival-1",
     "serverName": "Main Survival",
     "apiKeyId": "srv_...",
     "hmacSecret": "..."
   }
   ```

4. Build and start the web backend:
   ```powershell
   npm run build
   npm start
   ```
   (Or `npm run dev` for hot-reload during development.)

   Verify it is up by visiting:
   - `http://localhost:3000/` (Landing page)
   - `http://localhost:3000/dashboard` (Public dashboard)

---

### Step C — Build the Fabric Mod (`core/` + `mod-fabric/`)

Open PowerShell in the repo root (`c:\Users\CursedChip\Desktop\DiscordGate`) and point `JAVA_HOME` to JDK 25:

```powershell
$env:JAVA_HOME = "$env:USERPROFILE\.gradle\jdks\temurin-25\jdk-25.0.5.1+2"

# Run loader-independent core tests
.\gradlew.bat :core:test

# Build Fabric mod for Minecraft 26.3 (default)
.\gradlew.bat :mod-fabric:build
```

To build for `26.2` or `26.1.2` in PowerShell, quote the `-P` argument so PowerShell does not split on `.`:

```powershell
.\gradlew.bat :mod-fabric:build "-PmcVersion=26.2"
.\gradlew.bat :mod-fabric:build "-PmcVersion=26.1.2"
```

The built mod jar will be at:
- `mod-fabric\build\libs\discordgate-fabric-26.3-0.1.0.jar` (skip `-sources.jar`).

---

### Step D — Set Up a Local Minecraft `26.3` Fabric Server

1. Download and install a **Fabric Server for Minecraft `26.3`** (using the [Fabric Server Installer](https://fabricmc.net/use/server/) with Loader **`0.20.1`**, running on **Java 25**).
2. Download **Fabric API `0.167.0+26.3`** from Modrinth / CurseForge / Fabric Maven and place it in `<mc-server>/mods/`.
3. Copy `mod-fabric\build\libs\discordgate-fabric-26.3-0.1.0.jar` into `<mc-server>/mods/`.
4. In `<mc-server>/server.properties`, set:
   ```properties
   online-mode=false
   ```
   Accept `eula.txt` (`eula=true`).
5. Start the server once using Java 25 so it generates `<mc-server>/config/discordgate.properties`, then stop it:
   ```powershell
   & "$env:USERPROFILE\.gradle\jdks\temurin-25\jdk-25.0.5.1+2\bin\java.exe" -Xmx2G -jar fabric-server-launch.jar nogui
   ```
6. Edit `<mc-server>/config/discordgate.properties` with the credentials printed in **Step B.3**:
   ```properties
   backendBaseUrl=http://localhost:3000
   apiKeyId=srv_YOUR_KEY_ID
   hmacSecret=YOUR_64_HEX_HMAC_SECRET
   requestTimeoutSeconds=5
   failClosedOnBackendError=true
   ```
   *(Alternatively, set env vars `DISCORDGATE_BACKEND_URL`, `DISCORDGATE_API_KEY_ID`, and `DISCORDGATE_HMAC_SECRET`.)*
7. Start the Minecraft server again. In the server console you should see:
   `DiscordGate enabled (backend: http://localhost:3000).`

---

## 4. Running Automated Tests

### A. Web Unit, OAuth2, Security, Admin & Recovery Tests (SQLite in-memory)

```powershell
cd c:\Users\CursedChip\Desktop\DiscordGate\web
npm run typecheck
npm test
```

What this runs (`21` tests across `6` files, with mocked Discord OAuth2 + SQLite):
- `tests/hmac.test.ts` — HMAC canonical request & approval signature verification, tamper/skew checks.
- `tests/codes.test.ts` — Registration codes, 6-digit match codes, exact-case offline UUIDv3 derivation.
- `tests/oauth.test.ts` — PKCE `S256`, `iss` validation, single-use `state`, `HttpOnly` cookie, CSRF on logout.
- `tests/registration.test.ts` — Offline UUID mismatch rejection, registration flow, signed `player_linked` SSE, transition to `PENDING_APPROVAL` on relogin.
- `tests/relogin-security.test.ts` — Match-code relogin approval, duplicate pending request conflict, wrong-Discord-user 403, 5-attempt brute-force lockout, expiry cleanup, `LOCKED` account rejection, optional IP resume.
- `tests/admin-recovery-public.test.ts` — Public dashboard PII filtering & caching, admin allowlist (`403` for non-admins), CSRF & lock/unlink, reservations + bulk import + invite-only policy, 2-admin recovery + cooldown + old-Discord warning banner + webhook.

### B. Live PostgreSQL Integration Test (via Docker Compose)

1. Start **Docker Desktop** and wait until the Docker engine is running.
2. From the repo root:
   ```powershell
   docker compose up -d postgres
   cd web
   $env:POSTGRES_TEST_URL="postgres://discordgate:discordgate_dev_password@localhost:5432/discordgate"
   npm test
   ```
   This enables `tests/postgres.test.ts` and runs the full `PostgresStore` suite (migrations, heartbeats, registration, relogin, IP resume, settings, and recovery) against PostgreSQL 17.
3. Stop Postgres when done:
   ```powershell
   cd ..
   docker compose down -v
   ```

### C. Java Core Unit Tests

```powershell
cd c:\Users\CursedChip\Desktop\DiscordGate
$env:JAVA_HOME = "$env:USERPROFILE\.gradle\jdks\temurin-25\jdk-25.0.5.1+2"
.\gradlew.bat :core:test --rerun-tasks
```

---

## 5. Manual End-to-End Test Checklist (Live Server + Browser)

With both `web/` (`npm start`) and the Minecraft `26.3` Fabric server running:

1. **Public Dashboard (Logged Out)**
   - Visit `http://localhost:3000/` and `http://localhost:3000/dashboard`.
   - Confirm `Main Survival` shows `online`, `0` online players, and no Discord IDs/IPs appear in page HTML or `/api/v1/public/dashboard` JSON.

2. **First-Time Registration & Immediate Freeze**
   - Connect with an offline-mode Minecraft client (e.g., username `TestPlayer`).
   - Confirm:
     - You cannot move, break/place blocks, open containers, hit entities, chat, or run commands.
     - Another online player cannot see `TestPlayer` in world or in Tab (`<Tab>`), and no join broadcast appeared yet.
     - Chat displays an 8-character registration code (`XXXX-XXXX`) and clickable `http://localhost:3000/verify`.
   - Click the link → **Login with Discord** → enter the 8-character code → verify `TestPlayer` is shown with the permanent link warning → check the box and click **Confirm Permanent Link**.
   - Confirm Minecraft unfreezes you immediately and `/dashboard` now shows `TestPlayer` online.

3. **Real Player Data Isolation**
   - While frozen before confirming, check `<mc-server>/world/playerdata/` — no `.dat` file is created/overwritten for the unauthenticated session.
   - After unfreezing, obtain an item, move away from spawn, and disconnect (`world/playerdata/<uuid>.dat` is now saved).

4. **Relogin Approval & Match Code**
   - Rejoin the server as `TestPlayer`.
   - Confirm you are frozen back at spawn without your inventory/saved location loaded, and chat shows a **6-digit numeric match code**.
   - Open `/verify` → test entering a wrong 6-digit code (verify rejection) → optionally test **Deny** (confirm Minecraft kicks you immediately).
   - Rejoin and enter the correct 6-digit match code → click **Approve**.
   - Confirm you unfreeze AND your saved inventory + coordinates are restored, and `/account` shows the `APPROVED` attempt without any raw IP.

5. **Impersonation Kick Protection**
   - While `TestPlayer` is online and authenticated, try connecting with a second Minecraft client using `TestPlayer` or `testplayer`.
   - Confirm the second connection is rejected immediately and the online `TestPlayer` is NOT kicked.

6. **Fail-Closed Backend Check**
   - While `TestPlayer` is online and authenticated, stop the `web/` Node server (`Ctrl+C`).
   - Confirm `TestPlayer` stays online and playable, while a new client trying to join is rejected with `"DiscordGate authentication service is unreachable"`.
   - Restart `web/`.

7. **Admin Console (`/admin`)**
   - Log in with a Discord account NOT in `ADMIN_DISCORD_IDS` and visit `/admin` → confirm `403 Forbidden` (and `ADMIN_UNAUTHORIZED` logged).
   - Log in with your allowlisted admin Discord account and visit `/admin`:
     - Search `TestPlayer`, click **Lock** → confirm `TestPlayer` cannot log in. Click **Unlock**.
     - Test **Reservations & Invites**: reserve a name, bulk import a migration list, switch policy to `invite_only`, generate a one-time invite, and test registration enforcement.
     - Test **Audit & Security** filters.
     - Test **Recovery**: create a recovery request with `Lock old account` checked → check `/account` as the old Discord user to verify the **Account Recovery Notice** warning banner appears.

---

## 6. Troubleshooting

- **`Dependency requires at least JVM runtime version 25. This build uses a Java 21 JVM.`**
  - Always set `$env:JAVA_HOME = "$env:USERPROFILE\.gradle\jdks\temurin-25\jdk-25.0.5.1+2"` in the PowerShell session before running `.\gradlew.bat`.
- **`Unsupported mcVersion '26'`**
  - In PowerShell, wrap `-PmcVersion=...` in quotes: `.\gradlew.bat :mod-fabric:build "-PmcVersion=26.2"`.
- **`DiscordGate is NOT configured` in Minecraft server logs**
  - Edit `<mc-server>/config/discordgate.properties` with `apiKeyId` and `hmacSecret` from `npx tsx src/cli/register-server.ts`, then restart the Minecraft server.
- **`docker: failed to connect to the docker API`**
  - Start Docker Desktop before running `docker compose up -d postgres`.
