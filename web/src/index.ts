import { createAppWithServices } from "./app.js";
import { loadConfig, loadDotEnvIfPresent } from "./config.js";
import { PostgresStore } from "./db/postgres-store.js";
import { SqliteStore } from "./db/sqlite-store.js";
import type { Store } from "./db/types.js";
import { FetchDiscordOAuthClient } from "./services/discord-oauth.js";
import { FetchRecoveryWebhookNotifier } from "./services/webhook.js";

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const config = loadConfig();
  if (config.RECOVERY_SINGLE_ADMIN_MODE) {
    console.warn("WARNING: RECOVERY_SINGLE_ADMIN_MODE is enabled; recovery requests require only 1 admin approval.");
  }

  const store: Store =
    config.DB_DRIVER === "postgres"
      ? new PostgresStore(config.DATABASE_URL!)
      : new SqliteStore(config.SQLITE_PATH);

  await store.migrate();

  if (
    config.BOOTSTRAP_SERVER_ID &&
    config.BOOTSTRAP_SERVER_NAME &&
    config.BOOTSTRAP_API_KEY_ID &&
    config.BOOTSTRAP_HMAC_SECRET
  ) {
    await store.upsertServer({
      id: config.BOOTSTRAP_SERVER_ID,
      name: config.BOOTSTRAP_SERVER_NAME,
      apiKeyId: config.BOOTSTRAP_API_KEY_ID,
      hmacSecret: config.BOOTSTRAP_HMAC_SECRET
    });
  }

  const discordClient = new FetchDiscordOAuthClient(
    config.DISCORD_CLIENT_ID,
    config.DISCORD_REDIRECT_URI,
    config.DISCORD_CLIENT_SECRET
  );
  const webhook = new FetchRecoveryWebhookNotifier(config.DISCORD_WEBHOOK_URL);

  const { app, registrationService } = createAppWithServices({
    config,
    store,
    discordClient,
    webhook
  });

  const cleanupTimer = setInterval(() => {
    registrationService.runCleanup().catch((err) => {
      console.error("Cleanup job error:", err);
    });
  }, 15_000);
  cleanupTimer.unref();

  const server = app.listen(config.PORT, () => {
    console.log(`DiscordGate web backend listening on port ${config.PORT} (${config.DB_DRIVER})`);
  });

  const shutdown = async () => {
    clearInterval(cleanupTimer);
    server.close();
    await store.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("Fatal startup error:", err);
  process.exit(1);
});
