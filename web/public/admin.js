(() => {
  const csrfMeta = document.querySelector('meta[name="dg-csrf"]');
  const csrfToken = csrfMeta ? csrfMeta.getAttribute("content") : "";
  const alertBox = document.getElementById("admin-alert");

  function notify(msg, kind = "ok") {
    alertBox.textContent = msg;
    alertBox.className = "notice " + (kind === "error" ? "notice-error" : kind === "warn" ? "notice-warn" : "notice-ok");
    alertBox.classList.remove("hidden");
  }

  function formatTimeCell(iso) {
    if (!iso) return { text: "—", title: "" };
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return { text: String(iso), title: "" };
    return { text: d.toLocaleString(), title: String(iso) };
  }

  function formatDetails(raw) {
    if (!raw || raw === "{}") return "—";
    try {
      const obj = JSON.parse(raw);
      return Object.entries(obj)
        .map(([k, v]) => k + ": " + (typeof v === "string" ? v : JSON.stringify(v)))
        .join(" · ");
    } catch {
      return String(raw);
    }
  }

  function attachInlineConfirm(btn, confirmLabel, onConfirm) {
    let armed = false;
    let timer = null;
    const origText = btn.textContent;
    btn.addEventListener("click", async () => {
      if (!armed) {
        armed = true;
        btn.textContent = confirmLabel;
        timer = setTimeout(() => {
          armed = false;
          btn.textContent = origText;
        }, 4000);
        return;
      }
      if (timer) clearTimeout(timer);
      armed = false;
      btn.disabled = true;
      btn.textContent = "Working...";
      try {
        await onConfirm();
      } finally {
        btn.disabled = false;
        btn.textContent = origText;
      }
    });
  }

  async function api(url, opts = {}) {
    const headers = Object.assign({}, opts.headers || {}, { "X-DG-CSRF-Token": csrfToken });
    if (opts.body && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    const res = await fetch(url, Object.assign({}, opts, { headers }));
    const data = await res.json();
    if (!res.ok) {
      if (data.error === "reauth_required" && data.reauthUrl) {
        notify("Sensitive action requires fresh Discord sign-in. Click Re-authenticate with Discord above.", "warn");
      } else {
        notify(data.message || data.error || "Request failed", "error");
      }
      throw new Error(data.error || "Request failed");
    }
    return data;
  }

  // Tab switching
  const tabBtns = document.querySelectorAll(".tab-btn");
  const tabPanels = document.querySelectorAll(".admin-tab-panel");
  for (const btn of tabBtns) {
    btn.addEventListener("click", () => {
      const target = btn.getAttribute("data-tab");
      for (const b of tabBtns) b.setAttribute("aria-selected", b === btn ? "true" : "false");
      for (const p of tabPanels) p.classList.toggle("hidden", p.id !== "tab-" + target);
    });
  }

  async function refreshOverview() {
    const data = await api("/api/v1/admin/overview");

    // Online servers & players
    const onlineEl = document.getElementById("admin-online-list");
    onlineEl.textContent = "";
    if (!data.onlineServers || data.onlineServers.length === 0) {
      onlineEl.textContent = "No servers registered.";
    } else {
      for (const s of data.onlineServers) {
        const p = document.createElement("p");
        p.textContent = s.name + " (" + s.status + "): " + (s.onlinePlayers.join(", ") || "0 players");
        onlineEl.appendChild(p);
      }
    }

    window.__dgPublicBaseUrl = data.publicBaseUrl || window.location.origin;
    const onlineStatusById = new Map((data.onlineServers || []).map((s) => [s.id, s]));
    renderServers(data.servers || [], onlineStatusById);
    renderRecoveries(data.recoveries || []);
  }

  function showGeneratedServerConfig(srv) {
    const box = document.getElementById("server-created-box");
    const pre = document.getElementById("server-config-snippet");
    const baseUrl = window.__dgPublicBaseUrl || window.location.origin;
    pre.textContent = [
      "backendBaseUrl=" + baseUrl,
      "apiKeyId=" + srv.apiKeyId,
      "hmacSecret=" + srv.hmacSecret,
      "requestTimeoutSeconds=5",
      "failClosedOnBackendError=true"
    ].join("\n");
    box.classList.remove("hidden");
  }

  function renderServers(servers, onlineStatusById = new Map()) {
    const tbody = document.getElementById("admin-servers-body");
    if (!tbody) return;
    tbody.textContent = "";
    if (servers.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 6;
      td.textContent = "No servers registered yet. Add one above to generate API credentials.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const srv of servers) {
      const tr = document.createElement("tr");
      const addTd = (text, cls) => {
        const td = document.createElement("td");
        if (cls) td.className = cls;
        td.textContent = text;
        tr.appendChild(td);
      };
      addTd(srv.id, "mono");
      addTd(srv.name);
      addTd(srv.apiKeyId, "mono");

      const tdStatus = document.createElement("td");
      tdStatus.className = "btn-row";
      const badge = document.createElement("span");
      badge.className = "badge " + (srv.revokedAt ? "badge-denied" : "badge-verified");
      badge.textContent = srv.revokedAt ? "Revoked" : "Active";
      tdStatus.appendChild(badge);
      const liveInfo = onlineStatusById.get(srv.id);
      if (liveInfo && !srv.revokedAt) {
        const liveBadge = document.createElement("span");
        const isOnline = liveInfo.status === "online";
        liveBadge.className = "badge " + (isOnline ? "badge-online" : "badge-offline");
        liveBadge.textContent = isOnline ? "Online (" + liveInfo.onlineCount + ")" : "Offline";
        tdStatus.appendChild(liveBadge);
      }
      tr.appendChild(tdStatus);

      const tdEffects = document.createElement("td");
      const effectsEnabled = srv.returnEffectsEnabled !== false;
      const fxWrap = document.createElement("div");
      fxWrap.className = "btn-row";
      const fxBadge = document.createElement("span");
      fxBadge.className = "badge " + (effectsEnabled ? "badge-verified" : "badge-denied");
      fxBadge.textContent = effectsEnabled ? "Enabled (10s)" : "Disabled";
      const fxBtn = document.createElement("button");
      fxBtn.className = "btn btn-subtle btn-compact";
      fxBtn.type = "button";
      fxBtn.textContent = effectsEnabled ? "Disable" : "Enable";
      fxBtn.addEventListener("click", async () => {
        const nextVal = !effectsEnabled;
        await api("/api/v1/admin/servers/" + encodeURIComponent(srv.id) + "/settings", {
          method: "POST",
          body: JSON.stringify({ returnEffectsEnabled: nextVal })
        });
        notify("Portal return effects " + (nextVal ? "enabled" : "disabled") + " for " + srv.id + ".");
        refreshOverview();
      });
      fxWrap.appendChild(fxBadge);
      fxWrap.appendChild(fxBtn);
      tdEffects.appendChild(fxWrap);
      tr.appendChild(tdEffects);

      const tdAct = document.createElement("td");
      tdAct.className = "btn-row";
      const rotateBtn = document.createElement("button");
      rotateBtn.className = "btn btn-subtle btn-compact";
      rotateBtn.type = "button";
      rotateBtn.textContent = srv.revokedAt ? "Reactivate & Rotate" : "Rotate Keys";
      rotateBtn.addEventListener("click", async () => {
        const res = await api("/api/v1/admin/servers/" + encodeURIComponent(srv.id) + "/rotate", {
          method: "POST",
          body: "{}"
        });
        showGeneratedServerConfig(res.server);
        notify("Rotated keys for " + srv.id + ".");
        refreshOverview();
      });
      tdAct.appendChild(rotateBtn);

      if (!srv.revokedAt) {
        const revBtn = document.createElement("button");
        revBtn.className = "btn btn-danger btn-compact";
        revBtn.type = "button";
        revBtn.textContent = "Revoke";
        attachInlineConfirm(revBtn, "Confirm Revoke", async () => {
          await api("/api/v1/admin/servers/" + encodeURIComponent(srv.id) + "/revoke", {
            method: "POST",
            body: "{}"
          });
          notify("Revoked server " + srv.id + ".");
          refreshOverview();
        });
        tdAct.appendChild(revBtn);
      }

      tr.appendChild(tdAct);
      tbody.appendChild(tr);
    }
  }

  function renderPlayers(players) {
    const tbody = document.getElementById("admin-players-body");
    tbody.textContent = "";
    if (!players || players.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.className = "empty-cell";
      td.textContent = "No linked players matched that query.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const p of players) {
      const tr = document.createElement("tr");
      const addTd = (text, cls, title) => {
        const td = document.createElement("td");
        if (cls) td.className = cls;
        if (title) td.title = title;
        td.textContent = text;
        tr.appendChild(td);
      };
      const tdUser = document.createElement("td");
      const userWrap = document.createElement("span");
      userWrap.className = "player-inline";
      if (window.DGWidgets) {
        userWrap.appendChild(window.DGWidgets.createPixelHeadSvg(p.minecraftUsername, 18));
      }
      const userName = document.createElement("span");
      userName.textContent = p.minecraftUsername;
      userWrap.appendChild(userName);
      tdUser.appendChild(userWrap);
      tr.appendChild(tdUser);
      addTd(p.discordUserId, "mono");

      const tdStatus = document.createElement("td");
      const stBadge = document.createElement("span");
      stBadge.className = "badge " + (p.status === "LOCKED" ? "badge-locked" : "badge-verified");
      stBadge.textContent = p.status;
      tdStatus.appendChild(stBadge);
      tr.appendChild(tdStatus);

      const seen = formatTimeCell(p.lastSeenAt);
      addTd(seen.text, "mono", seen.title);

      const tdAct = document.createElement("td");
      tdAct.className = "btn-row";
      const lockBtn = document.createElement("button");
      lockBtn.className = "btn btn-subtle btn-compact";
      lockBtn.type = "button";
      lockBtn.textContent = p.status === "LOCKED" ? "Unlock" : "Lock";
      lockBtn.addEventListener("click", async () => {
        lockBtn.disabled = true;
        const action = p.status === "LOCKED" ? "unlock" : "lock";
        try {
          await api("/api/v1/admin/players/" + encodeURIComponent(p.minecraftUsernameLower) + "/" + action, {
            method: "POST",
            body: "{}"
          });
          notify("Updated " + p.minecraftUsername + " status.");
          loadPlayers();
        } finally {
          lockBtn.disabled = false;
        }
      });

      const unlinkBtn = document.createElement("button");
      unlinkBtn.className = "btn btn-danger btn-compact";
      unlinkBtn.type = "button";
      unlinkBtn.textContent = "Unlink";
      attachInlineConfirm(unlinkBtn, "Confirm Unlink", async () => {
        await api("/api/v1/admin/players/" + encodeURIComponent(p.minecraftUsernameLower) + "/unlink", {
          method: "POST",
          body: "{}"
        });
        notify("Unlinked " + p.minecraftUsername + ".");
        loadPlayers();
      });

      tdAct.appendChild(lockBtn);
      tdAct.appendChild(unlinkBtn);
      tr.appendChild(tdAct);
      tbody.appendChild(tr);
    }
  }

  async function loadPlayers() {
    const q = document.getElementById("player-search-input").value.trim();
    const data = await api("/api/v1/admin/players?q=" + encodeURIComponent(q));
    renderPlayers(data.players || []);
  }

  function renderRecoveries(list) {
    const tbody = document.getElementById("admin-recoveries-body");
    tbody.textContent = "";
    if (!list || list.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.className = "empty-cell";
      td.textContent = "No account recovery transfers recorded yet.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const rec of list) {
      const tr = document.createElement("tr");
      const add = (t, c, title) => {
        const td = document.createElement("td");
        if (c) td.className = c;
        if (title) td.title = title;
        td.textContent = t;
        tr.appendChild(td);
      };
      add(rec.minecraftUsername);
      add(rec.oldDiscordUserId + " -> " + rec.newDiscordUserId, "mono");
      const tdSt = document.createElement("td");
      const b = document.createElement("span");
      b.className = "badge " + (rec.status === "COMPLETED" ? "badge-verified" : "badge-warn");
      b.textContent = rec.status;
      tdSt.appendChild(b);
      tr.appendChild(tdSt);
      const t = formatTimeCell(rec.executeAfter || rec.createdAt);
      add(t.text, "mono", t.title);
      tbody.appendChild(tr);
    }
  }

  async function loadAuditLogs() {
    const ev = document.getElementById("audit-event").value.trim();
    const actor = document.getElementById("audit-actor").value.trim();
    const secOnly = document.getElementById("audit-security-only").checked;
    const params = new URLSearchParams();
    if (ev) params.set("eventType", ev);
    if (actor) params.set("actor", actor);
    if (secOnly) params.set("securityOnly", "true");
    const data = await api("/api/v1/admin/audit-logs?" + params.toString());
    const tbody = document.getElementById("admin-audit-body");
    tbody.textContent = "";
    const logs = data.logs || [];
    if (logs.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 5;
      td.className = "empty-cell";
      td.textContent = "No audit events match the active filter.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }
    for (const row of logs) {
      const tr = document.createElement("tr");
      const add = (t, c, title) => {
        const td = document.createElement("td");
        if (c) td.className = c;
        if (title) td.title = title;
        td.textContent = t;
        tr.appendChild(td);
      };
      const t = formatTimeCell(row.createdAt);
      add(t.text, "mono", t.title);
      const tdEvt = document.createElement("td");
      const evBadge = document.createElement("span");
      const evName = String(row.eventType || "");
      const evClass =
        evName.includes("UNAUTHORIZED") || evName.includes("DENIED") || evName.includes("REJECTED") || evName.includes("LOCKED")
          ? "badge-denied"
          : evName.includes("RESUMED") || evName.includes("ISSUED")
            ? "badge-accent"
            : evName.includes("RECOVERY")
              ? "badge-warn"
              : "badge-verified";
      evBadge.className = "badge mono " + evClass;
      evBadge.textContent = evName;
      tdEvt.appendChild(evBadge);
      tr.appendChild(tdEvt);
      add(row.minecraftUsernameLower || "—");
      add(row.discordUserId || "—", "mono");
      add(formatDetails(row.detailsJson), "mono audit-details-cell", row.detailsJson);
      tbody.appendChild(tr);
    }
  }

  document.getElementById("player-search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    loadPlayers();
  });

  document.getElementById("server-register-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const res = await api("/api/v1/admin/servers", {
      method: "POST",
      body: JSON.stringify({
        id: document.getElementById("srv-id").value.trim(),
        name: document.getElementById("srv-name").value.trim()
      })
    });
    showGeneratedServerConfig(res.server);
    notify("Registered server " + res.server.id + ".");
    refreshOverview();
  });

  document.getElementById("copy-server-config-btn").addEventListener("click", async () => {
    const snippet = document.getElementById("server-config-snippet").textContent || "";
    try {
      await navigator.clipboard.writeText(snippet);
      notify("Copied discordgate.properties config to clipboard.");
    } catch {
      notify("Select and copy the snippet manually.", "warn");
    }
  });

  document.getElementById("recovery-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    await api("/api/v1/admin/recoveries", {
      method: "POST",
      body: JSON.stringify({
        minecraftUsername: document.getElementById("rec-mc").value.trim(),
        newDiscordUserId: document.getElementById("rec-new-discord").value.trim(),
        reason: document.getElementById("rec-reason").value.trim(),
        lockOldAccount: document.getElementById("rec-lock").checked
      })
    });
    notify("Account recovery completed immediately.");
    refreshOverview();
  });

  document.getElementById("audit-filter-form").addEventListener("submit", (e) => {
    e.preventDefault();
    loadAuditLogs();
  });

  refreshOverview();
  loadPlayers();
  loadAuditLogs();
})();
