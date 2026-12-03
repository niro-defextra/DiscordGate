import type { RecoveryRequestRecord, WebSessionRecord } from "../db/types.js";

export function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface LayoutOptions {
  title: string;
  activePath: "/" | "/dashboard" | "/verify" | "/account" | "/admin" | "/404";
  session: WebSessionRecord | null;
  isAdmin: boolean;
  showVerifyNav?: boolean;
  recoveryWarnings?: RecoveryRequestRecord[];
  scripts?: string[];
  bodyHtml: string;
}

/** Renders the shared DiscordGate layout shell with self-hosted typography and strict CSP scripts. */
export function renderLayout(opts: LayoutOptions): string {
  const csrfMeta = opts.session
    ? `<meta name="dg-csrf" content="${escapeHtml(opts.session.csrfToken)}" />`
    : "";

  const isLanding = opts.activePath === "/";

  const navLink = (href: LayoutOptions["activePath"], label: string) =>
    `<a class="nav-link" href="${href}"${opts.activePath === href ? ' aria-current="page"' : ""}>${label}</a>`;

  const authNav = opts.session
    ? `<form method="post" action="/auth/logout" class="inline-form">
         <input type="hidden" name="_csrf" value="${escapeHtml(opts.session.csrfToken)}" />
         <button class="btn btn-subtle btn-compact" type="submit">Sign out (@${escapeHtml(opts.session.discordUsername)})</button>
       </form>`
    : isLanding
      ? `<a class="btn btn-subtle btn-compact" href="/auth/discord/start">Sign in</a>`
      : `<a class="btn btn-emerald btn-compact" href="/auth/discord/start">Login with Discord</a>`;

  const warningBanner =
    opts.recoveryWarnings && opts.recoveryWarnings.length > 0
      ? opts.recoveryWarnings
          .map(
            (w) => `<div class="notice notice-warn" role="alert">
              <strong>Account Recovery Notice:</strong> An administrator initiated a Discord link recovery for
              <strong>${escapeHtml(w.minecraftUsername)}</strong> (status: <span class="mono">${escapeHtml(w.status)}</span>${
                w.executeAfter ? `, scheduled after ${escapeHtml(w.executeAfter)}` : ""
              }). If you did not authorize this, contact server administrators immediately.
            </div>`
          )
          .join("")
      : "";

  const pageScripts = (opts.scripts ?? [])
    .map((src) => `<script src="${escapeHtml(src)}" defer></script>`)
    .join("\n  ");

  const avatarScript = isLanding ? "" : `<script src="/assets/avatar.js" defer></script>\n  `;

  const landingMotionScripts = isLanding
    ? `<script src="/assets/vendor/gsap/gsap.min.js" defer></script>
  <script src="/assets/vendor/gsap/ScrambleTextPlugin.min.js" defer></script>
  <script src="/assets/motion.js" defer></script>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  ${csrfMeta}
  <title>${escapeHtml(opts.title)} — DiscordGate</title>
  <meta name="description" content="Server-side Minecraft authentication gate permanently linking one Minecraft username to one Discord account via OAuth2." />
  <meta name="theme-color" content="#10b981" />
  <meta property="og:type" content="website" />
  <meta property="og:site_name" content="DiscordGate" />
  <meta property="og:title" content="${escapeHtml(opts.title)} — DiscordGate" />
  <meta property="og:description" content="One Minecraft Name. One Discord Seal. Protect online-mode=false servers with Sky Sanctuary quarantine and Discord OAuth2." />
  <meta property="og:image" content="/assets/banner.jpg" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:image" content="/assets/banner.jpg" />
  <link rel="stylesheet" href="/assets/vendor/fonts/chakra-petch/600.css" />
  <link rel="stylesheet" href="/assets/vendor/fonts/chakra-petch/700.css" />
  <link rel="stylesheet" href="/assets/vendor/fonts/figtree/400.css" />
  <link rel="stylesheet" href="/assets/vendor/fonts/figtree/500.css" />
  <link rel="stylesheet" href="/assets/vendor/fonts/figtree/600.css" />
  <link rel="stylesheet" href="/assets/vendor/fonts/figtree/700.css" />
  <link rel="stylesheet" href="/assets/vendor/fonts/jetbrains-mono/400.css" />
  <link rel="stylesheet" href="/assets/vendor/fonts/jetbrains-mono/600.css" />
  <link rel="stylesheet" href="/assets/app.css" />
  ${landingMotionScripts}
  ${avatarScript}${pageScripts}
</head>
<body class="${isLanding ? "surface-persuade" : "surface-operate"}">
  <div class="site-shell">
    <header class="site-header">
      <div class="header-inner">
        <a class="brand" href="/">
          <svg class="brand-crest" width="24" height="24" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="2" y="1" width="12" height="14" fill="#1e222b" stroke="#3b4252" stroke-width="1" />
            <rect x="4" y="3" width="8" height="10" fill="#064e3b" />
            <rect x="5" y="4" width="6" height="8" fill="#10b981" />
            <rect x="7" y="6" width="2" height="4" fill="#ecfdf5" />
          </svg>
          <span>DiscordGate</span>
        </a>
        <nav class="site-nav" aria-label="Primary">
          ${navLink("/", "Gate")}
          ${navLink("/dashboard", "Servers")}
          ${opts.showVerifyNav !== false ? navLink("/verify", "Verify") : ""}
          ${opts.session ? navLink("/account", "Account") : ""}
          ${opts.isAdmin ? navLink("/admin", "Admin") : ""}
          ${authNav}
        </nav>
      </div>
    </header>
    <main class="main-content">
      ${warningBanner ? `<div class="container">${warningBanner}</div>` : ""}
      ${opts.bodyHtml}
    </main>
    <footer class="site-footer">
      <div class="footer-inner">
        <span>DiscordGate — Minecraft Server Gate</span>
        <span>Discord OAuth2 (<code class="mono">identify</code> only) · Zero client mods</span>
      </div>
    </footer>
  </div>
</body>
</html>`;
}
