(() => {
  const csrfMeta = document.querySelector('meta[name="dg-csrf"]');
  const csrfToken = csrfMeta ? csrfMeta.getAttribute("content") : "";
  const summaryEl = document.getElementById("account-summary");
  const attemptsBody = document.getElementById("account-attempts-body");
  const prefsSection = document.getElementById("account-auth-prefs");
  const prefsForm = document.getElementById("auth-prefs-form");
  const modeOtp = document.getElementById("mode-otp");
  const modeIp = document.getElementById("mode-ip");
  const modeIpDesc = document.getElementById("mode-ip-desc");
  const prefsStatus = document.getElementById("prefs-status");
  const savePrefsBtn = document.getElementById("save-prefs-btn");
  if (!summaryEl || !attemptsBody) return;

  if (prefsForm && modeOtp && modeIp) {
    prefsForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (prefsStatus) prefsStatus.classList.add("hidden");
      if (savePrefsBtn) savePrefsBtn.disabled = true;

      const wantIp = Boolean(modeIp.checked);
      try {
        const res = await fetch("/api/v1/web/account/preferences", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-DG-CSRF-Token": csrfToken },
          body: JSON.stringify({ ipResumeEnabled: wantIp })
        });
        const body = await res.json();
        if (!res.ok) {
          if (prefsStatus) {
            prefsStatus.className = "notice notice-error";
            prefsStatus.textContent = body.message || body.error || "Could not update verification mode.";
            prefsStatus.classList.remove("hidden");
          }
          return;
        }
        if (prefsStatus) {
          prefsStatus.className = "notice notice-ok";
          prefsStatus.textContent = wantIp
            ? "Saved: Quick relogin via matching IP enabled."
            : "Saved: Discord OTP required on every login (any active IP grant revoked).";
          prefsStatus.classList.remove("hidden");
        }
      } finally {
        if (savePrefsBtn) savePrefsBtn.disabled = false;
      }
    });
  }

  async function loadAccount() {
    const res = await fetch("/api/v1/web/account");
    if (!res.ok) {
      summaryEl.textContent = "Unable to load account details.";
      return;
    }
    const data = await res.json();
    summaryEl.textContent = "";

    if (!data.linkedAccount) {
      if (prefsSection) prefsSection.classList.add("hidden");
      const p = document.createElement("p");
      p.textContent = "No Minecraft username linked yet.";
      summaryEl.appendChild(p);
      const a = document.createElement("a");
      a.className = "btn btn-emerald";
      a.href = "/verify";
      a.textContent = "Link Minecraft Account";
      summaryEl.appendChild(a);
    } else {
      const grid = document.createElement("div");
      grid.className = "account-summary-grid";

      const addField = (label, value, isMono, isBadge) => {
        const item = document.createElement("div");
        const lbl = document.createElement("span");
        lbl.className = "account-field-label";
        lbl.textContent = label;
        item.appendChild(lbl);

        if (isBadge) {
          const badge = document.createElement("span");
          badge.className = "badge " + (value === "LOCKED" ? "badge-locked" : "badge-verified");
          badge.textContent = value;
          item.appendChild(badge);
        } else {
          const val = document.createElement("span");
          val.className = "account-field-val" + (isMono ? " mono" : "");
          if (label === "Minecraft Username" && window.DGWidgets) {
            val.classList.add("player-inline");
            val.appendChild(window.DGWidgets.createPixelHeadSvg(value, 22));
            const txt = document.createElement("span");
            txt.textContent = value;
            val.appendChild(txt);
          } else {
            val.textContent = value;
          }
          item.appendChild(val);
        }
        grid.appendChild(item);
      };

      const seen = data.linkedAccount.lastSeenAt
        ? new Date(data.linkedAccount.lastSeenAt).toLocaleString()
        : "Never";

      addField("Minecraft Username", data.linkedAccount.minecraftUsername, false, false);
      addField("Status", data.linkedAccount.status, false, true);
      addField("Last Seen", seen, true, false);
      summaryEl.appendChild(grid);

      if (prefsSection && modeOtp && modeIp) {
        const ipOn = Boolean(data.linkedAccount.ipResumeEnabled);
        modeIp.checked = ipOn;
        modeOtp.checked = !ipOn;
        if (modeIpDesc && typeof data.ipResumeTtlSeconds === "number") {
          const mins = Math.max(1, Math.round(data.ipResumeTtlSeconds / 60));
          modeIpDesc.textContent =
            "Skips the OTP step if you reconnect from the same IP within " +
            mins +
            " minutes. Unsafe on shared Wi-Fi, dorms, or VPNs.";
        }
        prefsSection.classList.remove("hidden");
      }
    }

    attemptsBody.textContent = "";
    if (!data.recentLoginAttempts || data.recentLoginAttempts.length === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 3;
      td.textContent = "No recent login attempts.";
      tr.appendChild(td);
      attemptsBody.appendChild(tr);
      return;
    }

    for (const attempt of data.recentLoginAttempts) {
      const tr = document.createElement("tr");
      const tdTime = document.createElement("td");
      tdTime.className = "mono";
      const parsed = new Date(attempt.createdAt);
      tdTime.textContent = Number.isNaN(parsed.getTime()) ? attempt.createdAt : parsed.toLocaleString();
      tr.appendChild(tdTime);

      const tdSrv = document.createElement("td");
      tdSrv.textContent = attempt.serverName;
      tr.appendChild(tdSrv);

      const tdStatus = document.createElement("td");
      const badge = document.createElement("span");
      badge.className =
        "badge " +
        (attempt.status === "APPROVED"
          ? "badge-verified"
          : attempt.status === "DENIED"
            ? "badge-denied"
            : "badge-warn");
      badge.textContent = attempt.status;
      tdStatus.appendChild(badge);
      tr.appendChild(tdStatus);
      attemptsBody.appendChild(tr);
    }
  }

  loadAccount();
})();
