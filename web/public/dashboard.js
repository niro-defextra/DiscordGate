(() => {
  const onlineTotal = document.getElementById("dash-online-total");
  const regTotal = document.getElementById("dash-registered-total");
  const updatedAt = document.getElementById("dash-updated-at");
  const listWrap = document.getElementById("dash-servers-list");
  if (!listWrap) return;

  const pixelHead = (name, size = 18) =>
    window.DGWidgets ? window.DGWidgets.createPixelHeadSvg(name, size) : document.createTextNode("");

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
            pill.appendChild(pixelHead(playerName, 18));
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
