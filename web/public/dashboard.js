(() => {
  const onlineTotal = document.getElementById("dash-online-total");
  const regTotal = document.getElementById("dash-registered-total");
  const updatedAt = document.getElementById("dash-updated-at");
  const listWrap = document.getElementById("dash-servers-list");
  if (!listWrap) return;

  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // Deterministic 8x8 pixel-art Minecraft-style face badge generated locally (no external requests)
  function createPixelHeadSvg(username) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", "18");
    svg.setAttribute("height", "18");
    svg.setAttribute("viewBox", "0 0 8 8");
    svg.setAttribute("aria-hidden", "true");

    const h = hashString(username.toLowerCase());
    const skins = ["#d4a373", "#c68b59", "#8d5524", "#e0ac69", "#f1c27d"];
    const hairs = ["#1f2937", "#4a2c2a", "#0f766e", "#7c2d12", "#312e81", "#b45309"];
    const eyes = ["#10b981", "#38bdf8", "#f59e0b", "#6366f1"];
    const skin = skins[h % skins.length];
    const hair = hairs[(h >> 4) % hairs.length];
    const eye = eyes[(h >> 8) % eyes.length];

    const addRect = (x, y, w, ht, fill) => {
      const r = document.createElementNS(svgNS, "rect");
      r.setAttribute("x", String(x));
      r.setAttribute("y", String(y));
      r.setAttribute("width", String(w));
      r.setAttribute("height", String(ht));
      r.setAttribute("fill", fill);
      svg.appendChild(r);
    };

    addRect(0, 0, 8, 8, skin);
    addRect(0, 0, 8, 2, hair);
    addRect(0, 2, 1, 2, hair);
    addRect(7, 2, 1, 2, hair);
    addRect(1, 4, 1, 1, "#ffffff");
    addRect(2, 4, 1, 1, eye);
    addRect(5, 4, 1, 1, eye);
    addRect(6, 4, 1, 1, "#ffffff");
    addRect(3, 6, 2, 1, "#7f4f24");
    return svg;
  }

  function createSignalSvg(isOnline) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", "22");
    svg.setAttribute("height", "16");
    svg.setAttribute("viewBox", "0 0 22 16");
    svg.setAttribute("aria-hidden", "true");
    const heights = [4, 7, 10, 13, 16];
    heights.forEach((ht, i) => {
      const r = document.createElementNS(svgNS, "rect");
      r.setAttribute("x", String(i * 4 + 1));
      r.setAttribute("y", String(16 - ht));
      r.setAttribute("width", "3");
      r.setAttribute("height", String(ht));
      r.setAttribute("fill", isOnline ? "#34d399" : "#ef4444");
      r.setAttribute("opacity", isOnline ? "1" : "0.35");
      svg.appendChild(r);
    });
    return svg;
  }

  function formatUtcTime(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toISOString().slice(11, 19) + " UTC";
  }

  async function refresh() {
    try {
      const res = await fetch("/api/v1/public/dashboard");
      if (!res.ok) return;
      const data = await res.json();
      onlineTotal.textContent = String(data.totalOnlinePlayers);
      regTotal.textContent = String(data.totalRegisteredPlayers);
      updatedAt.textContent = formatUtcTime(data.lastUpdatedAt);
      updatedAt.setAttribute("datetime", String(data.lastUpdatedAt));

      listWrap.textContent = "";
      if (!data.servers || data.servers.length === 0) {
        const empty = document.createElement("div");
        empty.className = "empty-state";
        const heading = document.createElement("h2");
        heading.textContent = "No Minecraft servers connected yet";
        const desc = document.createElement("p");
        desc.textContent =
          "Servers appear here automatically once the DiscordGate Fabric mod sends an authenticated heartbeat.";
        empty.appendChild(heading);
        empty.appendChild(desc);
        listWrap.appendChild(empty);
        return;
      }

      for (const srv of data.servers) {
        const isOnline = srv.status === "online";
        const card = document.createElement("article");
        card.className = "server-motd-card";

        const iconBox = document.createElement("div");
        iconBox.className = "server-icon-box";
        const crest = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        crest.setAttribute("width", "28");
        crest.setAttribute("height", "28");
        crest.setAttribute("viewBox", "0 0 16 16");
        crest.setAttribute("aria-hidden", "true");
        const r1 = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        r1.setAttribute("x", "2");
        r1.setAttribute("y", "2");
        r1.setAttribute("width", "12");
        r1.setAttribute("height", "12");
        r1.setAttribute("fill", isOnline ? "#065f46" : "#450a0a");
        r1.setAttribute("stroke", isOnline ? "#34d399" : "#ef4444");
        r1.setAttribute("stroke-width", "2");
        crest.appendChild(r1);
        const r2 = document.createElementNS("http://www.w3.org/2000/svg", "rect");
        r2.setAttribute("x", "6");
        r2.setAttribute("y", "6");
        r2.setAttribute("width", "4");
        r2.setAttribute("height", "4");
        r2.setAttribute("fill", isOnline ? "#a7f3d0" : "#fca5a5");
        crest.appendChild(r2);
        iconBox.appendChild(crest);
        card.appendChild(iconBox);

        const body = document.createElement("div");
        const title = document.createElement("h3");
        title.textContent = srv.name;
        body.appendChild(title);

        const sub = document.createElement("div");
        sub.className = "server-status-sub";
        sub.textContent = isOnline
          ? "Gate active · Authenticated players online"
          : "Server offline or awaiting heartbeat";
        body.appendChild(sub);

        if (srv.onlinePlayers && srv.onlinePlayers.length > 0) {
          const pills = document.createElement("div");
          pills.className = "player-pills";
          for (const playerName of srv.onlinePlayers) {
            const pill = document.createElement("span");
            pill.className = "player-pill";
            pill.appendChild(createPixelHeadSvg(playerName));
            const label = document.createElement("span");
            label.textContent = playerName;
            pill.appendChild(label);
            pills.appendChild(pill);
          }
          body.appendChild(pills);
        }
        card.appendChild(body);

        const right = document.createElement("div");
        right.className = "server-ping";
        const statePill = document.createElement("span");
        statePill.className = "badge " + (isOnline ? "badge-online" : "badge-offline");
        statePill.textContent = isOnline ? "Online" : "Offline";
        right.appendChild(statePill);
        const count = document.createElement("span");
        count.textContent = srv.onlineCount + " players";
        right.appendChild(count);
        right.appendChild(createSignalSvg(isOnline));
        card.appendChild(right);

        listWrap.appendChild(card);
      }
    } catch {
      // Transient polling errors are retried on the next 5s tick
    }
  }

  refresh();
  setInterval(refresh, 5000);
})();
