(() => {
  const csrfMeta = document.querySelector('meta[name="dg-csrf"]');
  const csrfToken = csrfMeta ? csrfMeta.getAttribute("content") : "";
  const errorBox = document.getElementById("error-box");
  const successPanel = document.getElementById("success-panel");

  function showError(msg) {
    if (!errorBox) return;
    errorBox.textContent = msg;
    errorBox.classList.remove("hidden");
  }
  function clearError() {
    if (errorBox) errorBox.classList.add("hidden");
  }

  // Auto-uppercase + automatic XXXX-YYYY hyphen formatting for 8-character codes
  function formatEightCharCode(raw) {
    const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
    if (clean.length > 4) {
      return clean.slice(0, 4) + "-" + clean.slice(4);
    }
    return clean;
  }

  function attachCodeMask(input) {
    if (!input) return;
    input.addEventListener("input", (e) => {
      const prev = input.value;
      const formatted = formatEightCharCode(prev);
      if (formatted !== prev) {
        const atEnd = input.selectionStart === prev.length;
        input.value = formatted;
        if (atEnd) {
          input.setSelectionRange(formatted.length, formatted.length);
        }
      }
    });
    if (input.value) {
      input.value = formatEightCharCode(input.value);
    }
  }

  const previewForm = document.getElementById("preview-form");
  if (previewForm) {
    const codeInput = document.getElementById("code-input");
    const submitBtn = document.getElementById("preview-submit-btn");
    const changeCodeBtn = document.getElementById("change-code-btn");
    const confirmPanel = document.getElementById("confirm-panel");
    const mcUsernameEl = document.getElementById("mc-username");
    const confirmCheckbox = document.getElementById("confirm-checkbox");
    const confirmBtn = document.getElementById("confirm-btn");
    let activeCode = "";

    attachCodeMask(codeInput);

    confirmCheckbox.addEventListener("change", () => {
      confirmBtn.disabled = !confirmCheckbox.checked;
    });

    if (changeCodeBtn) {
      changeCodeBtn.addEventListener("click", () => {
        clearError();
        confirmPanel.classList.add("hidden");
        confirmCheckbox.checked = false;
        confirmBtn.disabled = true;
        codeInput.readOnly = false;
        if (submitBtn) submitBtn.classList.remove("hidden");
        changeCodeBtn.classList.add("hidden");
        codeInput.focus();
      });
    }

    async function runPreview() {
      clearError();
      confirmPanel.classList.add("hidden");
      confirmCheckbox.checked = false;
      confirmBtn.disabled = true;

      const formatted = formatEightCharCode(codeInput.value);
      codeInput.value = formatted;

      const res = await fetch("/api/v1/web/code/preview", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-DG-CSRF-Token": csrfToken },
        body: JSON.stringify({ code: formatted })
      });
      const data = await res.json();
      if (!res.ok) {
        showError(data.message || "Invalid or expired registration code.");
        return;
      }
      activeCode = data.normalizedCode;
      mcUsernameEl.textContent = data.minecraftUsername;
      codeInput.readOnly = true;
      if (submitBtn) submitBtn.classList.add("hidden");
      if (changeCodeBtn) changeCodeBtn.classList.remove("hidden");
      confirmPanel.classList.remove("hidden");
    }

    previewForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      await runPreview();
    });

    // Auto-preview if opened via clickable /verify?code=XXXX-YYYY link
    const cleanLen = codeInput.value.replace(/[^A-Za-z0-9]/g, "").length;
    if (cleanLen === 8) {
      runPreview();
    }

    confirmBtn.addEventListener("click", async () => {
      clearError();
      confirmBtn.disabled = true;
      const res = await fetch("/api/v1/web/code/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-DG-CSRF-Token": csrfToken },
        body: JSON.stringify({
          code: activeCode,
          confirmPermanent: true
        })
      });
      const data = await res.json();
      if (!res.ok) {
        showError(data.message || "Could not confirm link.");
        confirmBtn.disabled = false;
        return;
      }
      previewForm.classList.add("hidden");
      confirmPanel.classList.add("hidden");

      successPanel.textContent = "";
      const msg = document.createElement("p");
      msg.style.margin = "0";
      msg.textContent =
        "Verified! " + data.minecraftUsername + " is permanently linked and unfrozen in Minecraft.";
      successPanel.appendChild(msg);

      const actionWrap = document.createElement("div");
      actionWrap.style.marginTop = "0.85rem";
      const acctLink = document.createElement("a");
      acctLink.className = "btn btn-emerald";
      acctLink.href = "/account";
      acctLink.textContent = "Go to My Account";
      actionWrap.appendChild(acctLink);
      successPanel.appendChild(actionWrap);
      successPanel.classList.remove("hidden");

      // Hide Verify nav item now that account is verified with nothing pending
      const navVerify = document.querySelector('.site-nav a[href="/verify"]');
      if (navVerify) navVerify.remove();
    });
  }

  const reqContainer = document.getElementById("requests-container");
  const linkedHeading = document.getElementById("verify-linked-heading");
  if (reqContainer) {
    const prefillOtp = reqContainer.getAttribute("data-prefill-otp") || "";
    async function loadRequests() {
      const res = await fetch("/api/v1/web/login-requests");
      const data = await res.json();
      if (!res.ok) {
        reqContainer.textContent = data.message || "Unable to load requests.";
        return;
      }
      reqContainer.textContent = "";
      if (!data.requests || data.requests.length === 0) {
        if (linkedHeading) linkedHeading.textContent = "Account Already Verified";
        const p = document.createElement("p");
        p.className = "page-sub";
        p.textContent = "You are already verified and no login approval is pending right now.";
        reqContainer.appendChild(p);

        const wrap = document.createElement("div");
        wrap.style.marginTop = "1rem";
        const acctLink = document.createElement("a");
        acctLink.className = "btn btn-emerald";
        acctLink.href = "/account";
        acctLink.textContent = "Go to My Account";
        wrap.appendChild(acctLink);
        reqContainer.appendChild(wrap);
        return;
      }

      if (linkedHeading) linkedHeading.textContent = "Pending Login Approvals";
      for (const reqItem of data.requests) {
        const box = document.createElement("div");
        box.className = "stone-panel";

        const title = document.createElement("h3");
        title.textContent = reqItem.minecraftUsername + " @ " + reqItem.serverName;
        box.appendChild(title);

        const meta = document.createElement("p");
        meta.className = "page-sub";
        meta.style.marginBlock = "0.35rem 0.75rem";
        const expSec = Math.max(0, Math.round((new Date(reqItem.expiresAt).getTime() - Date.now()) / 1000));
        meta.textContent =
          "Requested: " + new Date(reqItem.createdAt).toLocaleTimeString() + " (expires in ~" + expSec + "s)";
        box.appendChild(meta);

        const input = document.createElement("input");
        input.type = "text";
        input.className = "otp-entry-input";
        input.inputMode = "numeric";
        input.placeholder = "6-digit match code";
        input.maxLength = 6;
        if (prefillOtp) {
          input.value = prefillOtp.replace(/\D/g, "").slice(0, 6);
        }
        input.addEventListener("input", () => {
          const digits = input.value.replace(/\D/g, "").slice(0, 6);
          if (digits !== input.value) {
            input.value = digits;
          }
        });
        box.appendChild(input);

        const row = document.createElement("div");
        row.className = "btn-row";
        row.style.marginTop = "0.85rem";

        const approveBtn = document.createElement("button");
        approveBtn.className = "btn btn-emerald";
        approveBtn.type = "button";
        approveBtn.textContent = "Approve";

        const submitApproval = async () => {
          clearError();
          approveBtn.disabled = true;
          approveBtn.textContent = "Approving...";
          try {
            const r = await fetch("/api/v1/web/login-requests/" + encodeURIComponent(reqItem.id) + "/approve", {
              method: "POST",
              headers: { "Content-Type": "application/json", "X-DG-CSRF-Token": csrfToken },
              body: JSON.stringify({ matchCode: input.value.trim() })
            });
            const body = await r.json();
            if (!r.ok) {
              showError(body.message || "Approval failed.");
              loadRequests();
              return;
            }
            successPanel.textContent = "Approved! " + body.minecraftUsername + " is now verified. Walk through the Obsidian Portal to enter the world.";
            successPanel.classList.remove("hidden");
            loadRequests();
          } finally {
            approveBtn.disabled = false;
            approveBtn.textContent = "Approve";
          }
        };

        approveBtn.addEventListener("click", submitApproval);
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            submitApproval();
          }
        });

        row.appendChild(approveBtn);
        box.appendChild(row);
        reqContainer.appendChild(box);
      }
    }
    loadRequests();
  }
})();
