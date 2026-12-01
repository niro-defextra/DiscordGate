import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import cookieParser from "cookie-parser";
import express, { type Express } from "express";
import helmet from "helmet";
import type { AppConfig } from "./config.js";
import type { Store } from "./db/types.js";
import type { AuthenticatedModRequest } from "./middleware/hmac-auth.js";
import { RateLimiter } from "./middleware/rate-limit.js";
import { createAdminRouter } from "./routes/admin.js";
import { createAuthRouter } from "./routes/auth.js";
import { createModRouter } from "./routes/mod.js";
import { createPublicRouter, PublicDashboardCache } from "./routes/public.js";
import { createWebRouter } from "./routes/web.js";
import type { DiscordOAuthClient } from "./services/discord-oauth.js";
import { ModEventBus } from "./services/event-bus.js";
import { RegistrationService } from "./services/registration-service.js";
import type { RecoveryWebhookNotifier } from "./services/webhook.js";
import { renderNotFoundPage } from "./views/pages.js";

export interface AppDependencies {
  config: AppConfig;
  store: Store;
  discordClient: DiscordOAuthClient;
  eventBus?: ModEventBus;
  rateLimiter?: RateLimiter;
  webhook?: RecoveryWebhookNotifier;
}

export interface CreatedApp {
  app: Express;
  registrationService: RegistrationService;
}

const PUBLIC_ASSETS_DIR = resolve(fileURLToPath(new URL("../public", import.meta.url)));
const NODE_MODULES_DIR = resolve(fileURLToPath(new URL("../node_modules", import.meta.url)));

/** Builds and configures the Express application with strict security headers and raw-body HMAC capture. */
export function createAppWithServices(deps: AppDependencies): CreatedApp {
  const app = express();
  const eventBus = deps.eventBus ?? new ModEventBus();
  const rateLimiter = deps.rateLimiter ?? new RateLimiter();
  const dashboardCache = new PublicDashboardCache(3_000);
  const registrationService = new RegistrationService(
    deps.store,
    eventBus,
    {
      publicBaseUrl: deps.config.PUBLIC_BASE_URL,
      loginRequestTtlSeconds: deps.config.LOGIN_REQUEST_TTL_SECONDS,
      ipResumeEnabled: deps.config.IP_RESUME_ENABLED,
      ipResumeTtlSeconds: deps.config.IP_RESUME_TTL_SECONDS
    },
    deps.webhook
  );

  if (deps.config.TRUST_PROXY) {
    app.set("trust proxy", 1);
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          fontSrc: ["'self'"],
          imgSrc: ["'self'", "data:"],
          connectSrc: ["'self'"],
          formAction: ["'self'"],
          frameAncestors: ["'none'"]
        }
      }
    })
  );

  app.use(
    express.json({
      limit: "64kb",
      verify: (req, _res, buf) => {
        (req as AuthenticatedModRequest).rawBody = buf;
      }
    })
  );
  app.use(express.urlencoded({ extended: false, limit: "16kb" }));
  app.use(cookieParser());

  app.use("/assets/vendor/gsap", express.static(resolve(NODE_MODULES_DIR, "gsap/dist"), { maxAge: "1d", fallthrough: false }));
  app.use("/assets/vendor/fonts/chakra-petch", express.static(resolve(NODE_MODULES_DIR, "@fontsource/chakra-petch"), { maxAge: "1d", fallthrough: false }));
  app.use("/assets/vendor/fonts/figtree", express.static(resolve(NODE_MODULES_DIR, "@fontsource/figtree"), { maxAge: "1d", fallthrough: false }));
  app.use("/assets/vendor/fonts/jetbrains-mono", express.static(resolve(NODE_MODULES_DIR, "@fontsource/jetbrains-mono"), { maxAge: "1d", fallthrough: false }));
  app.use("/assets", express.static(PUBLIC_ASSETS_DIR, { maxAge: "5m", fallthrough: false }));

  const secureCookies =
    deps.config.NODE_ENV === "production" || deps.config.PUBLIC_BASE_URL.startsWith("https://");

  app.use(
    "/api/v1/public",
    createPublicRouter({
      store: deps.store,
      rateLimiter,
      dashboardCache
    })
  );
  app.use(
    "/api/v1/mod",
    createModRouter({
      store: deps.store,
      registrationService,
      eventBus,
      rateLimiter,
      dashboardCache
    })
  );
  app.use(
    "/api/v1/admin",
    createAdminRouter({
      store: deps.store,
      config: deps.config,
      rateLimiter,
      registrationService,
      eventBus,
      webhook: deps.webhook
    })
  );
  app.use(
    "/auth",
    createAuthRouter({
      store: deps.store,
      discordClient: deps.discordClient,
      rateLimiter,
      secureCookies,
      webSessionTtlMinutes: deps.config.WEB_SESSION_TTL_MINUTES
    })
  );
  app.use(
    "/",
    createWebRouter({
      store: deps.store,
      config: deps.config,
      registrationService,
      rateLimiter,
      dashboardCache
    })
  );

  app.use((_req, res) => {
    res.status(404).setHeader("Content-Type", "text/html; charset=utf-8").send(
      renderNotFoundPage({ session: null, isAdmin: false })
    );
  });

  return { app, registrationService };
}

export function createApp(deps: AppDependencies): Express {
  return createAppWithServices(deps).app;
}
