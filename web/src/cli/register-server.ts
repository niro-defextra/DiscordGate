import { randomBytes } from "node:crypto";
import { loadConfig, loadDotEnvIfPresent } from "../config.js";
import { PostgresStore } from "../db/postgres-store.js";
import { SqliteStore } from "../db/sqlite-store.js";

async function main(): Promise<void> {
  loadDotEnvIfPresent();
  const serverId = process.argv[2] ?? "survival-1";
  const serverName = process.argv[3] ?? "Main Minecraft Server";

  const config = loadConfig({
    ...process.env,
    DISCORD_CLIENT_ID: process.env.DISCORD_CLIENT_ID || "placeholder-for-cli"
  });

  const store =
    config.DB_DRIVER === "postgres"
      ? new PostgresStore(config.DATABASE_URL!)
      : new SqliteStore(config.SQLITE_PATH);

  await store.migrate();

  const apiKeyId = `srv_${randomBytes(10).toString("hex")}`;
  const hmacSecret = randomBytes(32).toString("hex");

  await store.upsertServer({
    id: serverId,
    name: serverName,
    apiKeyId,
    hmacSecret
  });

  console.log("Registered server:");
  console.log(JSON.stringify({ serverId, serverName, apiKeyId, hmacSecret }, null, 2));
  await store.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
