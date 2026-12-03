<p align="center">
  <img src="docs/assets/banner.jpg" alt="DiscordGate — One Minecraft Name. One Discord Seal." width="100%" />
</p>

# DiscordGate

Server-side Minecraft authentication gate for `online-mode=false` **Fabric**, **NeoForge**, and **Forge** servers. Permanently binds one Minecraft username to one Discord account via **Discord OAuth2 (PKCE S256)**—with zero client mods and zero Discord bots required.

## Screenshots

| Nocturnal Quarantine Sanctuary | In-Hand QR Verification Map |
| :---: | :---: |
| <img src="docs/assets/sanctuary-night.jpg" alt="Nocturnal Quarantine Sanctuary" width="100%" /> | <img src="docs/assets/qr-map-in-hand.jpg" alt="In-Hand QR Verification Map" width="100%" /> |

| Portal Ignition & Path Lighting | Web Verification (`/verify`) |
| :---: | :---: |
| <img src="docs/assets/portal-open.jpg" alt="Obsidian Portal Open" width="100%" /> | <img src="docs/assets/web-verify.png" alt="Web OTP Approval Page" width="100%" /> |

<p align="center">
  <img src="docs/assets/web-home.png" alt="DiscordGate Web Landing Page" width="85%" />
</p>

## How It Works

1. **Sky Sanctuary Quarantine:** Unverified joins spawn in an isolated 20×20 deepslate-and-obsidian sky chamber under a locked starry night sky, hidden from Tab and other players, without loading or saving `world/players/data/*.dat`.
2. **In-Hand QR Map & Web Verification:** Players receive a vanilla **QR Verification Map** in their hand plus a clickable chat link (`/verify?code=XXXX-YYYY` or `/verify?otp=123456`). Sign in with Discord (`identify` scope only) to approve.
3. **Obsidian Portal Entry:** Once approved, the glowing Obsidian Portal in the sanctuary opens. Stepping through restores your exact world coordinates, inventory, and Survival mode, with optional 10-second spawn protection (`Slow Falling`, `Resistance`, `Fire Resistance`).

## Key Features

- **Per-Player Verification Mode (`/account`):** Players choose between **Always require Discord OTP** (default) or **Quick relogin via matching IP** within a configurable window.
- **Public Server Status (`/dashboard`):** Live online player list, server status, and linked account totals without exposing Discord IDs, usernames, UUIDs, or IPs.
- **Admin Console (`/admin`):** Restricted to `ADMIN_DISCORD_IDS` with CSRF and Discord re-authentication checks:
  - Generate/rotate/revoke server API keys (`Servers & Keys`) and toggle **10s Portal Return Effects** per server.
  - Search, lock, unlock, or unlink players.
  - Execute single-admin instant account recovery transfers between Discord accounts.
  - Filter audit and security logs.
- **Impersonation & Fail-Closed Protection:** Blocks duplicate username logins while online or pending, and denies new unverified joins if the backend is unreachable while keeping active players undisturbed.

## Repository Layout

- [`core/`](core) — Loader-independent Java 25 library (session state machine, HMAC-SHA256 signer, HTTP client, SSE subscriber).
- [`mod-fabric/`](mod-fabric) — Fabric dedicated-server adapter (`26.1.2`, `26.2`, `26.3`) with Mixins, Sky Sanctuary builder, and Fabric API guards.
- [`mod-neoforge/`](mod-neoforge) — NeoForge dedicated-server adapter (`26.3`) with Mixins and NeoForge event guards.
- [`mod-forge/`](mod-forge) — MinecraftForge dedicated-server adapter (`26.3`) with Mixins and EventBus 7 guards.
- [`web/`](web) — TypeScript + Express web backend and frontend (`node:sqlite` for local dev, PostgreSQL for production).
- [`docs/`](docs) — [Architecture](docs/ARCHITECTURE.md) and [Setup & Testing](docs/SETUP_AND_TESTING.md).

## Quick Start

### 1. Start the Web Backend

Requires **Node.js 24+**.

```bash
cd web
cp .env.example .env
# Fill in DISCORD_CLIENT_ID, DISCORD_REDIRECT_URI, PUBLIC_BASE_URL, ADMIN_DISCORD_IDS
npm install
npm test
npm run build
npm start
```

> Uses `node:sqlite` out of the box (`web/data/`). For PostgreSQL, set `DB_DRIVER=postgres` and `DATABASE_URL` (see `docker-compose.yml`).

### 2. Build the Server Mods (Fabric / NeoForge / Forge)

Requires **JDK 25**.

```bash
./gradlew :core:test :mod-fabric:build :mod-neoforge:build :mod-forge:build
```

Built jars:
- `mod-fabric/build/libs/discordgate-fabric-26.3-0.2.0.jar` *(or `"-PmcVersion=26.2"` / `"-PmcVersion=26.1.2"`)*
- `mod-neoforge/build/libs/discordgate-neoforge-26.3-0.2.0.jar`
- `mod-forge/build/libs/discordgate-forge-26.3-0.2.0.jar`

### 3. Configure Your Minecraft Server

1. Place the matching `discordgate-*.jar` for your loader in your server's `mods/` directory (`online-mode=false` in `server.properties`; Fabric also requires Fabric API).
2. Start the server once to generate `config/discordgate.properties`.
3. Open **Admin Console → Servers & Keys** on your web instance, register the server, and copy the generated snippet into `config/discordgate.properties`:

```properties
backendBaseUrl=http://localhost:3000
apiKeyId=srv_...
hmacSecret=...
requestTimeoutSeconds=5
failClosedOnBackendError=true
```

4. Restart the Minecraft server.

## License

MIT — see [LICENSE](LICENSE).
