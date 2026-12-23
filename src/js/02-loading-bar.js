  const loader = {
    shown: 0,
    target: 0,
    active: false,
    finishing: false,
    lastTime: 0,
    estimateTimer: null,
    hideTimer: null,
    frame: null,
  };

  function urlbarElement() {
    return gURLBar.textbox || document.getElementById("urlbar");
  }

  function drawProgress() {
    urlbarElement()?.style.setProperty("--zia-load-progress", loader.shown.toFixed(4));
  }

  function animateLoader(now = performance.now()) {
    loader.frame = null;
    const dt = loader.lastTime ? Math.min(0.1, Math.max(0.001, (now - loader.lastTime) / 1000)) : 1 / 60;
    loader.lastTime = now;
    const diff = loader.target - loader.shown;
    const settled = Math.abs(diff) < 0.001;
    const rate = loader.finishing ? 21 : 7.5;
    const next = settled ? loader.target : loader.shown + diff * (1 - Math.exp(-rate * dt));
    loader.shown = Math.max(loader.shown, next);
    drawProgress();
    if (loader.finishing && loader.shown >= 0.999) {
      loader.finishing = false;
      loader.lastTime = 0;
      loader.hideTimer = setTimeout(() => setFlag("zia-loading", false), 150);
      return;
    }
    if (!settled && (loader.active || loader.finishing)) {
      loader.frame = requestAnimationFrame(animateLoader);
    } else {
      loader.lastTime = 0;
    }
  }

  function runLoader() {
    if (!loader.frame) {
      loader.frame = requestAnimationFrame(animateLoader);
    }
  }

  function stopLoaderTimers() {
    clearInterval(loader.estimateTimer);
    clearTimeout(loader.hideTimer);
    loader.estimateTimer = null;
    loader.hideTimer = null;
  }

  function startLoader(from = 0.02, fresh = false) {
    const stillShowing = loader.active || loader.finishing || root.hasAttribute("zia-loading");
    stopLoaderTimers();
    loader.active = true;
    loader.finishing = false;
    if (fresh || !stillShowing) {
      loader.shown = from;
      loader.target = Math.max(from, 0.25);
      drawProgress();
    } else {
      loader.target = Math.max(loader.target, loader.shown, from);
    }
    setFlag("zia-loading", true);
    loader.estimateTimer = setInterval(() => {
      if (loader.target < 0.9) {
        loader.target += (0.9 - loader.target) * 0.06;
        runLoader();
      }
    }, 250);
    runLoader();
  }

  function reportRealProgress(fraction) {
    if (loader.active && fraction > loader.target) {
      loader.target = Math.min(0.95, fraction);
      runLoader();
    }
  }

  function finishLoader() {
    if (!loader.active) {
      return;
    }
    stopLoaderTimers();
    loader.active = false;
    loader.finishing = true;
    loader.target = 1;
    runLoader();
  }

  function cancelLoader() {
    stopLoaderTimers();
    if (loader.frame) {
      cancelAnimationFrame(loader.frame);
      loader.frame = null;
    }
    loader.lastTime = 0;
    loader.active = false;
    loader.finishing = false;
    setFlag("zia-loading", false);
  }

