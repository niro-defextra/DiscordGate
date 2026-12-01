import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const boolFromEnv = z
  .enum(["true", "false", "1", "0"])
  .optional()
  .transform((v) => v === "true" || v === "1");

const csvIdsFromEnv = z
  .string()
  .optional()
  .default("")
  .transform((val) =>
    val
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
  );

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:3000"),
  TRUST_PROXY: boolFromEnv,
  DB_DRIVER: z.enum(["sqlite", "postgres"]).default("sqlite"),
  SQLITE_PATH: z.string().default("./data/discordgate.sqlite"),
  DATABASE_URL: z.string().optional(),
  DISCORD_CLIENT_ID: z.string().min(1, "DISCORD_CLIENT_ID is required"),
  DISCORD_CLIENT_SECRET: z.string().optional(),
  DISCORD_REDIRECT_URI: z.string().url().default("http://localhost:3000/auth/discord/callback"),
  LOGIN_REQUEST_TTL_SECONDS: z.coerce.number().int().min(60).max(120).default(90),
  WEB_SESSION_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
  IP_RESUME_ENABLED: boolFromEnv,
  IP_RESUME_TTL_SECONDS: z.coerce.number().int().min(30).max(86400).default(600),
  ADMIN_DISCORD_IDS: csvIdsFromEnv,
  ADMIN_SESSION_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
  ADMIN_REAUTH_MAX_AGE_SECONDS: z.coerce.number().int().min(30).max(1800).default(300),
  RECOVERY_COOLDOWN_HOURS: z.coerce.number().int().min(48).max(72).default(48),
  RECOVERY_SINGLE_ADMIN_MODE: boolFromEnv,
  DISCORD_WEBHOOK_URL: z
    .string()
    .optional()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined))
    .refine((v) => !v || /^https:\/\/discord\.com\/api\/webhooks\/|^https:\/\/discordapp\.com\/api\/webhooks\//.test(v) || v.startsWith("https://"), {
      message: "DISCORD_WEBHOOK_URL must be a valid HTTPS URL"
    }),
  BOOTSTRAP_SERVER_ID: z.string().optional(),
  BOOTSTRAP_SERVER_NAME: z.string().optional(),
  BOOTSTRAP_API_KEY_ID: z.string().optional(),
  BOOTSTRAP_HMAC_SECRET: z.string().optional()
});

export type AppConfig = z.infer<typeof envSchema>;

/** Loads web/.env into process.env when present without overwriting already-set env vars. */
export function loadDotEnvIfPresent(): void {
  const candidates = [
    resolve(process.cwd(), ".env"),
    resolve(fileURLToPath(new URL("../.env", import.meta.url)))
  ];
  for (const envPath of candidates) {
    if (existsSync(envPath)) {
      const loader = (process as NodeJS.Process & { loadEnvFile?: (path?: string) => void }).loadEnvFile;
      loader?.(envPath);
      return;
    }
  }
}

/** Parses and validates runtime configuration from environment variables. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = envSchema.parse(env);
  if (parsed.DB_DRIVER === "postgres" && !parsed.DATABASE_URL) {
    throw new Error("DATABASE_URL is required when DB_DRIVER=postgres");
  }
  return parsed;
}
