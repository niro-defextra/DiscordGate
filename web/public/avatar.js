(() => {
  function hashString(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // Deterministic 8x8 pixel-art Minecraft-style face badge generated locally (no external requests)
  function createPixelHeadSvg(username, size = 18) {
    const svgNS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 8 8");
    svg.setAttribute("class", "pixel-head-svg");
    svg.setAttribute("aria-hidden", "true");

    const h = hashString(String(username || "player").toLowerCase());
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

  window.DGWidgets = { createPixelHeadSvg };
})();
