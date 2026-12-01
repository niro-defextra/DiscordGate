(() => {
  const gsap = window.gsap;
  const ScrambleTextPlugin = window.ScrambleTextPlugin;

  const gateVisual = document.getElementById("gate-visual");
  const barrier = document.getElementById("portal-barrier");
  const btnFrozen = document.getElementById("sim-btn-frozen");
  const btnSealed = document.getElementById("sim-btn-sealed");
  const simChatLine = document.getElementById("sim-chat-line");
  const simCode = document.getElementById("sim-code");
  const simHudState = document.getElementById("sim-hud-state");

  if (!gateVisual || !barrier || !btnFrozen || !btnSealed || !simChatLine || !simCode || !simHudState) {
    return;
  }

  const reducedQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
  if (gsap && ScrambleTextPlugin) {
    gsap.registerPlugin(ScrambleTextPlugin);
  }

  let activeState = "sealed";

  function applyState(nextState, animate) {
    if (nextState === activeState && animate) return;
    activeState = nextState;

    const isFrozen = nextState === "frozen";
    gateVisual.setAttribute("data-gate-state", nextState);
    btnFrozen.setAttribute("aria-pressed", String(isFrozen));
    btnSealed.setAttribute("aria-pressed", String(!isFrozen));

    simChatLine.textContent = isFrozen
      ? "Held in Sky Sanctuary. Open /verify with your OTP."
      : "Portal opened. Position & gear restored.";
    simCode.className = "chat-code" + (isFrozen ? " is-frozen" : "");
    simHudState.textContent = isFrozen
      ? "ADVENTURE · Sky Sanctuary · .dat locked"
      : "SURVIVAL · 142, 68, -310";
    simHudState.className = "hud-state " + (isFrozen ? "is-frozen" : "is-sealed");

    const targetCode = isFrozen ? "482915" : "K7P2-M9QX";
    const scrambleChars = isFrozen ? "0123456789" : "ABCDEFGHJKMNPQRSTVWXYZ23456789";

    if (gsap && animate && !reducedQuery.matches) {
      gsap.killTweensOf([barrier, simCode, simHudState]);
      gsap.to(barrier, {
        opacity: isFrozen ? 1 : 0,
        scaleY: isFrozen ? 1 : 0,
        duration: 0.36,
        ease: "power3.out"
      });
      gsap.fromTo(
        simHudState,
        { opacity: 0.35 },
        { opacity: 1, duration: 0.25, ease: "power2.out" }
      );
      if (ScrambleTextPlugin) {
        gsap.to(simCode, {
          duration: 0.45,
          scrambleText: { text: targetCode, chars: scrambleChars, speed: 0.7 }
        });
      } else {
        simCode.textContent = targetCode;
      }
    } else {
      barrier.style.opacity = isFrozen ? "1" : "0";
      barrier.style.transform = isFrozen ? "scaleY(1)" : "scaleY(0)";
      simCode.textContent = targetCode;
    }
  }

  btnFrozen.addEventListener("click", () => applyState("frozen", true));
  btnSealed.addEventListener("click", () => applyState("sealed", true));

  // Initial subtle non-hiding GSAP entrance: everything starts visible at rest
  if (gsap && !reducedQuery.matches) {
    gsap.from(".gate-image", {
      scale: 0.985,
      duration: 0.55,
      ease: "power3.out"
    });
  }
})();
