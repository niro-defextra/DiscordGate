import type {
  PlayerLinkRecord,
  PublicDashboardData,
  RecoveryRequestRecord,
  RegistrationPolicy,
  WebSessionRecord
} from "../db/types.js";
import { escapeHtml, renderLayout } from "./layout.js";

export function renderLandingPage(params: {
  session: WebSessionRecord | null;
  isAdmin: boolean;
  showVerifyNav?: boolean;
  dashboard: PublicDashboardData;
  policy: RegistrationPolicy;
  recoveryWarnings: RecoveryRequestRecord[];
}): string {
  const { session, isAdmin, showVerifyNav = true, dashboard, policy, recoveryWarnings } = params;

  const primaryCta = session
    ? showVerifyNav
      ? `<a class="btn btn-emerald" href="/verify">Open Verification &amp; Approvals</a>`
      : `<a class="btn btn-emerald" href="/account">View My Verified Account</a>`
    : `<a class="btn btn-emerald" href="/auth/discord/start">Login with Discord</a>`;

  const secondaryLink = session
    ? `<a class="hero-inline-link" href="/account">Inspect my account &rarr;</a>`
    : `<a class="hero-inline-link" href="/dashboard">Inspect live servers &rarr;</a>`;

  const realmCount = dashboard.servers.length;
  const serverLabel = realmCount === 1 ? "server" : "servers";
  const linkedLabel = dashboard.totalRegisteredPlayers === 1 ? "linked account" : "linked accounts";

  const bodyHtml = `
    <section class="band-void hero-band">
      <div class="container hero-stage">
        <div class="hero-copy">
          <h1>One Minecraft Name.<br />One Discord Seal.</h1>
          <p class="lead">
            Protect <code class="mono">online-mode=false</code> Minecraft realms with zero client mods or bots.
            Unverified joins wait inside an isolated Sky Sanctuary until Discord OAuth2 opens the Obsidian Gate.
          </p>
          <div class="hero-actions">
            ${primaryCta}
            ${secondaryLink}
          </div>
          <p class="hero-telemetry">
            <span class="num">${realmCount} ${serverLabel}</span>
            <span aria-hidden="true">·</span>
            <span class="num">${dashboard.totalOnlinePlayers} online</span>
            <span aria-hidden="true">·</span>
            <span class="num">${dashboard.totalRegisteredPlayers} ${linkedLabel}</span>
          </p>
        </div>

        <figure class="gate-specimen" aria-label="Interactive DiscordGate authentication specimen">
          <div id="gate-visual" class="gate-visual" data-gate-state="sealed">
            <img
              src="/assets/portal-arch.webp"
              width="760"
              height="567"
              alt="Minecraft deepslate portal archway sealed with emerald gate light"
              class="gate-image"
            />
            <div id="portal-doorway" class="portal-doorway" aria-hidden="true">
              <div id="portal-barrier" class="portal-barrier"></div>
            </div>
          </div>

          <figcaption class="mc-chat-panel">
            <div class="sim-switcher" role="group" aria-label="Gate connection state preview">
              <button id="sim-btn-frozen" class="sim-tab" type="button" aria-pressed="false">Unverified Join</button>
              <button id="sim-btn-sealed" class="sim-tab" type="button" aria-pressed="true">Discord Approved</button>
            </div>

            <div class="mc-chat-log" aria-live="polite">
              <p class="mc-chat-line">
                <span class="chat-tag">[DiscordGate]</span>
                <span id="sim-chat-line">Portal opened. Position &amp; gear restored.</span>
              </p>
              <div class="mc-hud-row">
                <span>Code <code id="sim-code" class="chat-code">K7P2-M9QX</code></span>
                <span id="sim-hud-state" class="hud-state is-sealed">SURVIVAL · 142, 68, -310</span>
              </div>
            </div>
          </figcaption>
        </figure>
      </div>
    </section>

    <section class="band-surface protocol-band" aria-labelledby="how-it-works">
      <div class="container">
        <div class="section-head">
          <h2 id="how-it-works">How the Gate Seals Your Account</h2>
          <p class="section-sub">Server-enforced sanctuary holding paired with instant web approvals over SSE.</p>
        </div>
        <ol class="protocol-ledger">
          <li class="protocol-step">
            <h3>Held in Sky Sanctuary</h3>
            <p>Unverified joins spawn in an isolated 20&times;20 sky sanctuary in Adventure mode, invisible in Tab, with zero <code class="mono">.dat</code> world data saved.</p>
          </li>
          <li class="protocol-step">
            <h3>Discord OAuth2 + OTP</h3>
            <p>Open the chat link or <code class="mono">/verify</code> with Discord (<code class="mono">identify</code> scope only) to confirm your registration code or 6-digit OTP.</p>
          </li>
          <li class="protocol-step">
            <h3>Step Through the Portal</h3>
            <p>Once verified, the Obsidian Portal opens to restore your exact coordinates, inventory, and 10 seconds of spawn protection.</p>
          </li>
        </ol>
      </div>
    </section>

    <section class="band-void guard-band" aria-labelledby="guard-heading">
      <div class="container">
        <div class="section-head">
          <h2 id="guard-heading">Built Against Offline-Mode Attacks</h2>
          <p class="section-sub">Fail-closed enforcement when authentication is down; verified players stay undisturbed.</p>
        </div>
        <div class="guard-ledger">
          <article class="guard-col guard-col-risk">
            <h3 class="guard-heading-risk">If an Impostor Uses Your Name</h3>
            <ul class="guard-list">
              <li>Blocked at handshake if your account is already online, preventing duplicate-name kicks.</li>
              <li>Contained in a sky sanctuary with zero access to chests, blocks, chat, commands, or coordinates.</li>
              <li>Your <code class="mono">world/playerdata/*.dat</code> save stays untouched on disk until approval completes.</li>
              <li>Requires your Discord OAuth2 session and active 6-digit OTP match code before the portal opens.</li>
            </ul>
          </article>
          <article class="guard-col guard-col-safe">
            <h3 class="guard-heading-safe">When You Connect</h3>
            <ul class="guard-list">
              <li>Click the verification link in chat to pre-fill your code or OTP on <code class="mono">/verify</code>, or opt into IP quick relogin in Account.</li>
              <li>The Fabric mod verifies the backend HMAC signature directly against your active connection session ID.</li>
              <li>Walk through the glowing Obsidian Portal to restore your dimension, coordinates, Survival mode, and inventory.</li>
              <li>Blocks new joins if the backend is unreachable while keeping already-authenticated players online.</li>
            </ul>
          </article>
        </div>
      </div>
    </section>`;

  return renderLayout({
    title: "Gate",
    activePath: "/",
    session,
    isAdmin,
    showVerifyNav,
    recoveryWarnings,
    bodyHtml
  });
}

export function renderDashboardPage(params: {
  session: WebSessionRecord | null;
  isAdmin: boolean;
  showVerifyNav?: boolean;
  dashboard: PublicDashboardData;
  recoveryWarnings: RecoveryRequestRecord[];
}): string {
  const bodyHtml = `
    <div class="container operate-page">
      <div class="page-head">
        <div>
          <h1>Realm Server List</h1>
          <p class="page-sub">Live server status and authenticated online players, refreshed every 5 seconds.</p>
        </div>
        <div class="meta-inline">
          <span>Online <strong id="dash-online-total" class="num">${params.dashboard.totalOnlinePlayers}</strong></span>
          <span>Linked <strong id="dash-registered-total" class="num">${params.dashboard.totalRegisteredPlayers}</strong></span>
          <span>Updated <time id="dash-updated-at" class="mono num" datetime="${escapeHtml(params.dashboard.lastUpdatedAt)}">${escapeHtml(params.dashboard.lastUpdatedAt)}</time></span>
        </div>
      </div>

      <div id="dash-servers-list" class="server-list" aria-live="polite">
        <div class="stone-panel">Loading live Minecraft servers...</div>
      </div>
    </div>`;

  return renderLayout({
    title: "Servers",
    activePath: "/dashboard",
    session: params.session,
    isAdmin: params.isAdmin,
    showVerifyNav: params.showVerifyNav ?? true,
    recoveryWarnings: params.recoveryWarnings,
    scripts: ["/assets/dashboard.js"],
    bodyHtml
  });
}

export function renderVerifyPage(params: {
  session: WebSessionRecord | null;
  isAdmin: boolean;
  showVerifyNav?: boolean;
  link: PlayerLinkRecord | null;
  hasPendingRequests?: boolean;
  prefillCode?: string;
  prefillOtp?: string;
  policy: RegistrationPolicy;
  recoveryWarnings: RecoveryRequestRecord[];
}): string {
  const {
    session,
    isAdmin,
    showVerifyNav = true,
    link,
    hasPendingRequests = false,
    prefillCode = "",
    prefillOtp = "",
    policy,
    recoveryWarnings
  } = params;

  let bodyHtml: string;
  if (!session) {
    const returnTarget = prefillCode
      ? `/verify?code=${encodeURIComponent(prefillCode)}`
      : prefillOtp
        ? `/verify?otp=${encodeURIComponent(prefillOtp)}`
        : "/verify";
    bodyHtml = `
      <div class="container operate-page">
        <section class="stone-panel operate-narrow operate-center">
          <h1>Sign in to Verify</h1>
          <p class="page-sub">Authenticate with Discord OAuth2 to link a new Minecraft username or approve a pending login.</p>
          <div class="stack-action">
            <a class="btn btn-emerald" href="/auth/discord/start?returnTo=${encodeURIComponent(returnTarget)}">Login with Discord</a>
          </div>
        </section>
      </div>`;
  } else if (link && link.status === "LOCKED") {
    bodyHtml = `
      <div class="container operate-page">
        <section class="stone-panel operate-narrow operate-center">
          <h1>Account Locked</h1>
          <div class="notice notice-error">
            Minecraft account <strong>${escapeHtml(link.minecraftUsername)}</strong> is currently <strong>LOCKED</strong> and cannot approve logins.
          </div>
        </section>
      </div>`;
  } else if (link) {
    bodyHtml = `
      <div class="container operate-page">
        <section class="stone-panel operate-panel-wide">
          <h1 id="verify-linked-heading">${hasPendingRequests ? "Pending Login Approvals" : "Account Already Verified"}</h1>
          <p class="page-sub">
            Linked Minecraft account: <strong>${escapeHtml(link.minecraftUsername)}</strong>
            <span class="badge badge-verified badge-inline">${escapeHtml(link.status)}</span>
          </p>
          <div id="requests-container" data-prefill-otp="${escapeHtml(prefillOtp)}" class="stack-md">
            ${
              hasPendingRequests
                ? "Loading pending login requests..."
                : `<p class="page-sub">You are already verified and no login approval is pending right now.</p>
                   <div class="stack-action">
                     <a class="btn btn-emerald" href="/account">Go to My Account</a>
                   </div>`
            }
          </div>
          <div id="error-box" class="notice notice-error hidden" role="alert"></div>
          <div id="success-panel" class="notice notice-ok hidden" role="status"></div>
        </section>
      </div>`;
  } else {
    bodyHtml = `
      <div class="container operate-page">
        <section class="stone-panel operate-narrow operate-center">
          <h1>Link Minecraft Account</h1>
          <p class="page-sub">Enter the 8-character registration code shown in your Minecraft chat.</p>

          <form id="preview-form" class="form-stack stack-md">
            <div>
              <label for="code-input">Registration Code</label>
              <input id="code-input" class="code-entry-input" name="code" type="text" value="${escapeHtml(prefillCode)}" placeholder="ABCD-EFGH" autocomplete="off" required maxlength="16" />
            </div>
            <div id="preview-actions" class="btn-row">
              <button id="preview-submit-btn" class="btn btn-emerald" type="submit">Verify Code</button>
              <button id="change-code-btn" class="btn btn-subtle hidden" type="button">Use a different code</button>
            </div>
          </form>

          <div id="error-box" class="notice notice-error hidden" role="alert"></div>

          <div id="confirm-panel" class="hidden stack-md">
            <div class="notice notice-warn">
              <strong>Permanent Link Warning:</strong>
              You are about to permanently link Minecraft username <strong id="mc-username"></strong> to your Discord account
              <strong>@${escapeHtml(session.discordUsername)}</strong>. Players cannot undo this link.
            </div>
            <label class="checkbox-row">
              <input id="confirm-checkbox" type="checkbox" />
              <span>I understand that this link is permanent and I own this Minecraft username.</span>
            </label>
            <div class="stack-action">
              <button id="confirm-btn" class="btn btn-emerald" type="button" disabled>Confirm Permanent Link</button>
            </div>
          </div>

          <div id="success-panel" class="notice notice-ok hidden" role="status"></div>
        </section>
      </div>`;
  }

  return renderLayout({
    title: "Verify",
    activePath: "/verify",
    session,
    isAdmin,
    showVerifyNav,
    recoveryWarnings,
    scripts: session ? ["/assets/verify.js"] : [],
    bodyHtml
  });
}

export function renderAccountPage(params: {
  session: WebSessionRecord | null;
  isAdmin: boolean;
  showVerifyNav?: boolean;
  recoveryWarnings: RecoveryRequestRecord[];
}): string {
  const { session, isAdmin, showVerifyNav = true, recoveryWarnings } = params;

  const bodyHtml = !session
    ? `<div class="container operate-page">
         <section class="stone-panel operate-narrow operate-center">
           <h1>Player Account</h1>
           <p class="page-sub">Sign in with Discord to view your linked Minecraft username, account status, and recent login activity.</p>
           <div class="stack-action">
             <a class="btn btn-emerald" href="/auth/discord/start?returnTo=/account">Login with Discord</a>
           </div>
         </section>
       </div>`
    : `<div class="container operate-page">
         <div class="page-head">
           <div>
             <h1>My Account</h1>
             <p class="page-sub">Signed in as <strong>@${escapeHtml(session.discordUsername)}</strong>.</p>
           </div>
           <a class="btn btn-subtle" href="/verify">Pending Approvals</a>
         </div>

         <div id="account-summary" class="stone-panel">Loading account details...</div>

         <section id="account-auth-prefs" class="stone-panel hidden stack-md" aria-labelledby="auth-prefs-heading">
           <h2 id="auth-prefs-heading" class="section-heading-operate">Login Verification Mode</h2>
           <p class="page-sub section-lead-tight">
             Choose whether joining the server always asks for a fresh Discord OTP match code or skips it briefly from your verified IP address.
           </p>
           <form id="auth-prefs-form" class="form-stack">
             <label class="choice-card">
               <input type="radio" name="loginMode" id="mode-otp" value="otp" checked />
               <div>
                 <strong>Always require Discord OTP (Recommended)</strong>
                 <p class="choice-desc">Every connection spawns in the Sky Sanctuary until you approve the 6-digit match code.</p>
               </div>
             </label>
             <label class="choice-card">
               <input type="radio" name="loginMode" id="mode-ip" value="ip" />
               <div>
                 <strong>Quick relogin via matching IP address</strong>
                 <p id="mode-ip-desc" class="choice-desc">Skips the OTP step if you reconnect from the same IP within the session window. Unsafe on shared Wi-Fi, dorms, or VPNs.</p>
               </div>
             </label>
             <div class="btn-row">
               <button id="save-prefs-btn" class="btn btn-emerald" type="submit">Save Verification Mode</button>
             </div>
             <div id="prefs-status" class="notice notice-ok hidden" role="status"></div>
           </form>
         </section>

         <section class="section-spaced">
           <h2 class="section-heading-operate">Recent Login Attempts</h2>
           <p class="page-sub section-lead-tight">Timestamp, outcome, and server only; raw IP addresses are never exposed.</p>
           <div class="ledger-table-wrap">
             <table class="ledger-table">
               <thead>
                 <tr>
                   <th>Time</th>
                   <th>Server</th>
                   <th>Outcome</th>
                 </tr>
               </thead>
               <tbody id="account-attempts-body">
                 <tr><td colspan="3">Loading...</td></tr>
               </tbody>
             </table>
           </div>
         </section>
       </div>`;

  return renderLayout({
    title: "Account",
    activePath: "/account",
    session,
    isAdmin,
    showVerifyNav,
    recoveryWarnings,
    scripts: session ? ["/assets/account.js"] : [],
    bodyHtml
  });
}

export function renderAdminPage(params: {
  session: WebSessionRecord;
  showVerifyNav?: boolean;
  recoveryWarnings: RecoveryRequestRecord[];
}): string {
  const bodyHtml = `
    <div class="container operate-page">
      <div class="page-head">
        <div>
          <h1>Admin Console</h1>
          <p class="page-sub">
            Allowlisted Discord ID: <code class="mono">${escapeHtml(params.session.discordUserId)}</code>. Sensitive actions require recent Discord re-authentication.
          </p>
        </div>
        <a class="btn" href="/auth/discord/start?returnTo=/admin">Re-authenticate with Discord</a>
      </div>

      <div id="admin-alert" class="notice hidden" role="alert"></div>

      <div class="admin-tabs" role="tablist" aria-label="Admin sections">
        <button class="tab-btn" type="button" role="tab" aria-selected="true" data-tab="players">Players &amp; Online</button>
        <button class="tab-btn" type="button" role="tab" aria-selected="false" data-tab="servers">Servers &amp; Keys</button>
        <button class="tab-btn" type="button" role="tab" aria-selected="false" data-tab="recoveries">Recovery</button>
        <button class="tab-btn" type="button" role="tab" aria-selected="false" data-tab="audit">Audit &amp; Security</button>
      </div>

      <div id="tab-players" class="admin-tab-panel">
        <div class="stone-panel">
          <h2 class="section-heading-operate">Online Players</h2>
          <div id="admin-online-list" style="margin-top: 0.75rem;">Loading...</div>
        </div>
        <div class="stone-panel">
          <h2 class="section-heading-operate">Search Players</h2>
          <form id="player-search-form" class="form-grid" style="margin-top: 0.75rem;">
            <div>
              <label for="player-search-input">Minecraft username or Discord ID</label>
              <input id="player-search-input" type="text" placeholder="Steve or 123456789012345678" />
            </div>
            <div>
              <button class="btn btn-emerald" type="submit">Search</button>
            </div>
          </form>
          <div class="ledger-table-wrap" style="margin-top: 1rem;">
            <table class="ledger-table">
              <thead>
                <tr>
                  <th>Minecraft</th>
                  <th>Discord ID</th>
                  <th>Status</th>
                  <th>Last Seen</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody id="admin-players-body"><tr><td colspan="5" class="empty-cell">Loading players...</td></tr></tbody>
            </table>
          </div>
        </div>
      </div>

      <div id="tab-servers" class="admin-tab-panel hidden">
        <div class="stone-panel">
          <h2 class="section-heading-operate">Register Minecraft Server</h2>
          <p class="page-sub">Generate an <code class="mono">apiKeyId</code> and <code class="mono">hmacSecret</code> for <code class="mono">config/discordgate.properties</code>. Secrets are shown once.</p>
          <form id="server-register-form" class="form-grid stack-sm">
            <div>
              <label for="srv-id">Server ID (slug)</label>
              <input id="srv-id" class="mono" type="text" required pattern="[A-Za-z0-9_-]{2,48}" placeholder="survival-1" />
            </div>
            <div>
              <label for="srv-name">Display Name</label>
              <input id="srv-name" type="text" required maxlength="80" placeholder="Test Server" />
            </div>
            <div><button class="btn btn-emerald" type="submit">Register &amp; Generate Keys</button></div>
          </form>

          <div id="server-created-box" class="notice notice-ok hidden stack-md">
            <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 0.5rem;">
              <strong>Copy into <code class="mono">config/discordgate.properties</code> (shown once):</strong>
              <button id="copy-server-config-btn" class="btn btn-subtle btn-compact" type="button">Copy Config</button>
            </div>
            <pre id="server-config-snippet" class="config-snippet"></pre>
          </div>
        </div>

        <div class="stone-panel">
          <h2 class="section-heading-operate">Registered Servers</h2>
          <div class="ledger-table-wrap stack-sm">
            <table class="ledger-table">
              <thead><tr><th>Server ID</th><th>Name</th><th>API Key ID</th><th>Status</th><th>Portal Return Effects (10s)</th><th>Actions</th></tr></thead>
              <tbody id="admin-servers-body"><tr><td colspan="6" class="empty-cell">Loading servers...</td></tr></tbody>
            </table>
          </div>
        </div>
      </div>

      <div id="tab-recoveries" class="admin-tab-panel hidden">
        <div class="stone-panel">
          <h2 class="section-heading-operate">Account Recovery</h2>
          <p class="page-sub">Single-admin instant transfer: executing a recovery immediately transfers ownership to the new Discord user and invalidates prior sessions.</p>
          <form id="recovery-form" class="form-grid stack-sm">
            <div>
              <label for="rec-mc">Minecraft Username</label>
              <input id="rec-mc" type="text" required placeholder="Steve" />
            </div>
            <div>
              <label for="rec-new-discord">New Discord User ID</label>
              <input id="rec-new-discord" class="mono" type="text" required placeholder="999999999999999999" />
            </div>
            <div>
              <label for="rec-reason">Reason</label>
              <input id="rec-reason" type="text" required placeholder="Verified ticket #1042" />
            </div>
            <div>
              <label class="checkbox-row">
                <input id="rec-lock" type="checkbox" />
                <span>Require fresh verification notice</span>
              </label>
            </div>
            <div><button class="btn btn-emerald" type="submit">Transfer Account Immediately</button></div>
          </form>
        </div>
        <div class="stone-panel">
          <h2 class="section-heading-operate">Recovery History</h2>
          <div class="ledger-table-wrap" style="margin-top: 0.75rem;">
            <table class="ledger-table">
              <thead><tr><th>Minecraft</th><th>Old -&gt; New Discord</th><th>Status</th><th>Executed At</th></tr></thead>
              <tbody id="admin-recoveries-body"></tbody>
            </table>
          </div>
        </div>
      </div>

      <div id="tab-audit" class="admin-tab-panel hidden">
        <div class="stone-panel">
          <h2 class="section-heading-operate">Audit Log &amp; Security Events</h2>
          <form id="audit-filter-form" class="form-grid" style="margin-top: 0.75rem;">
            <div>
              <label for="audit-event">Event Type</label>
              <input id="audit-event" type="text" placeholder="e.g. RECOVERY_CREATED" />
            </div>
            <div>
              <label for="audit-actor">Actor / Username</label>
              <input id="audit-actor" type="text" placeholder="Discord ID or MC name" />
            </div>
            <div>
              <label class="checkbox-row">
                <input id="audit-security-only" type="checkbox" />
                <span>Failed / Unauthorized only</span>
              </label>
            </div>
            <div><button class="btn btn-emerald" type="submit">Filter Logs</button></div>
          </form>
          <div class="ledger-table-wrap" style="margin-top: 1rem;">
            <table class="ledger-table">
              <thead><tr><th>Time</th><th>Event</th><th>MC User</th><th>Discord / Actor</th><th>Details</th></tr></thead>
              <tbody id="admin-audit-body"></tbody>
            </table>
          </div>
        </div>
      </div>
    </div>`;

  return renderLayout({
    title: "Admin",
    activePath: "/admin",
    session: params.session,
    isAdmin: true,
    showVerifyNav: params.showVerifyNav ?? true,
    recoveryWarnings: params.recoveryWarnings,
    scripts: ["/assets/admin.js"],
    bodyHtml
  });
}

export function renderNotFoundPage(params: {
  session: WebSessionRecord | null;
  isAdmin: boolean;
}): string {
  const bodyHtml = `
    <div class="container operate-page">
      <section class="stone-panel operate-narrow operate-center">
        <h1>404 — Page Not Found</h1>
        <p class="page-sub">That route does not exist on this DiscordGate server.</p>
        <div class="btn-row stack-action">
          <a class="btn btn-emerald" href="/">Back to Gate</a>
          <a class="btn btn-subtle" href="/dashboard">View Servers</a>
        </div>
      </section>
    </div>`;

  return renderLayout({
    title: "Not Found",
    activePath: "/404",
    session: params.session,
    isAdmin: params.isAdmin,
    showVerifyNav: true,
    bodyHtml
  });
}
