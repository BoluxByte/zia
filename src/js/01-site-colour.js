  // One band, 24px deep, for every reading: the checker once read deeper, and on
  // a page with a thin strip of another colour at its top the toolbar flicked.
  const TOP_BAND = 24;
  const STRIP_SCALE = 0.5;
  const FULL_VIEW_SCALE = 0.125;
  const TOP_BAND_ROWS = TOP_BAND * FULL_VIEW_SCALE;
  const SCROLL_SAMPLE_INTERVAL = 120;
  const scrollPositions = new WeakMap();
  const darkSchemeQuery = matchMedia("(prefers-color-scheme: dark)");
  let currentSiteBgCss = "";

  // Scope site-color custom properties to #zen-appcontent-wrapper (plus #nav-bar /
  // #zen-appcontent-navbar-container when outside it, e.g. single-toolbar or Little Zen)
  // so changing toolbar color on tab switch or scroll doesn't re-cascade the whole window.
  function siteColorTargets() {
    const out = [];
    const wrapper = document.getElementById("zen-appcontent-wrapper");
    if (wrapper) {
      out.push(wrapper);
    }
    const navBar = document.getElementById("nav-bar");
    if (navBar && (!wrapper || !wrapper.contains(navBar))) {
      out.push(navBar);
    }
    const navContainer = document.getElementById("zen-appcontent-navbar-container");
    if (navContainer && (!wrapper || !wrapper.contains(navContainer))) {
      out.push(navContainer);
    }
    return out.length ? out : [root];
  }

  function setSiteStyle(name, value) {
    for (const target of siteColorTargets()) {
      setStyle(target, name, value);
    }
  }
  const LIGHT_THRESHOLD = 150;
  const INK_MAX = 90;
  const BLACKISH = 12;
  const ERROR_PAGE_COLOR = [0, 0, 0];
  const ERROR_PAGES = /^about:(neterror|certerror|httpsonlyerror|blocked|tabcrashed)/;
  const errorBrowsers = new WeakSet();
  const colorCache = new WeakMap();
  let colorRequestId = 0;

  const MIN_COLOR_SHARE = 0.6;
  const SAME_COLOR_DISTANCE = 10;
  let pendingColor = null;

  let appliedColorKey = null;

  // a reading unlike the site's remembered colour, waiting on a second
  const UNSURE_RECHECK = 200;
  let unsureColor = null;

  const siteColorOn = () => Services.prefs.getBoolPref("zia.toolbar.site-color", true);

  function applyColor(rgb) {
    // off: clear over Zen's own window colour (01-page-card-and-toolbar.css), not Zia's near-black
    setFlag("zia-theme-toolbar", !siteColorOn());
    if (!siteColorOn()) {
      rgb = null;
    }
    // (the fallback is light in light mode, so it takes dark ink then)
    const fallback = rgb ? null : fallbackColor();
    const key = rgb ? rgb.join(",") : `fallback:${fallback.join(",")}`;
    if (key === appliedColorKey) {
      return;
    }
    appliedColorKey = key;
    if (!rgb) {
      currentSiteBgCss = "";
      setSiteStyle("--zia-site-bg", null);
      updateLightInk(null);
      const lightFallback = wantsDarkInk(fallback);
      setFlag("zia-site-light", lightFallback);
      setFlag("zia-site-dark", !lightFallback);
      setFlag("zia-site-mid", false);
      updateDarkSiteInk(lightFallback ? null : fallback, lightFallback ? 0 : brightnessOf(fallback), true);
      return;
    }
    currentSiteBgCss = cssColor(rgb);
    setSiteStyle("--zia-site-bg", currentSiteBgCss);
    const brightness = brightnessOf(rgb);
    const light = wantsDarkInk(rgb);
    // a vivid colour (a strong red) counts as mid even a little darker, white text
    // and nothing faint: the dark sites' grey ink all but vanished on it
    const vivid = !light && brightness >= 40 && Math.max(...rgb.slice(0, 3)) - Math.min(...rgb.slice(0, 3)) >= 110;
    const mid = !light && (brightness >= INK_MAX || vivid);
    updateLightInk(light ? rgb : null);
    setFlag("zia-site-light", light);
    setFlag("zia-site-dark", brightness < INK_MAX && !vivid);
    setFlag("zia-site-mid", mid);
    updateDarkSiteInk(rgb, mid ? INK_MAX : brightness);
  }

  const INK_SATURATION = 0.34;

  function hueAndSaturationOf(rgb) {
    const [r, g, b] = rgb.slice(0, 3).map((c) => c / 255);
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    const d = max - min;
    let h = 0;
    let s = 0;
    if (d > 0.0001) {
      s = d / (1 - Math.abs(2 * l - 1));
      if (max === r) {
        h = 60 * (((g - b) / d) % 6);
      } else if (max === g) {
        h = 60 * ((b - r) / d + 2);
      } else {
        h = 60 * ((r - g) / d + 4);
      }
    }
    return [(h + 360) % 360, Math.min(s, 1)];
  }

  // The dark ink is a soft one (the site's hue at 40%), made for cream and white.
  // On a bright colour that isn't light (a vivid green, say, which takes dark ink as
  // white can't be read on it) it all but vanished: there it's darkened, as far as
  // it takes to stand out as well as it does on a light grey.
  const LIGHT_INK_LIGHTNESS = 40;
  const MIN_INK_CONTRAST = 4.5;

  function updateLightInk(rgb) {
    if (!rgb) {
      setSiteStyle("--zia-light-ink", null);
      return;
    }
    const [h, s] = hueAndSaturationOf(rgb);
    const behind = luminanceOf(rgb) + 0.05;
    let lightness = LIGHT_INK_LIGHTNESS;
    while (lightness > 0 && behind / (luminanceOf(rgbOfHsl(h, s * INK_SATURATION, lightness / 100)) + 0.05) < MIN_INK_CONTRAST) {
      lightness -= 1;
    }
    setSiteStyle("--zia-light-ink", `hsl(${Math.round(h)} ${Math.round(s * INK_SATURATION * 100)}% ${lightness}%)`);
  }

  function rgbOfHsl(h, s, l) {
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
      const k = (n + h / 30) % 12;
      return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return [f(0), f(8), f(4)];
  }

  function updateDarkSiteInk(rgb, brightness, inkOnly = false) {
    if (!rgb || brightness >= INK_MAX) {
      setSiteStyle("--zia-dark-ink", null);
      setSiteStyle("--zia-urlbar-hover-bg", null);
      return;
    }
    const base = rgb.slice(0, 3);
    const [h, s] = hueAndSaturationOf(rgb);
    // white on black and near-black pages, as in Dia (GitHub's #0d1117 read 3 and
    // got the dim grey meant for greyer darks)
    const t = brightness <= BLACKISH ? 0 : Math.min(1, (brightness - BLACKISH) / (INK_MAX - 44 - BLACKISH));
    const level = brightness <= BLACKISH ? 251 : Math.round(150 + t * 26);
    setSiteStyle(
      "--zia-dark-ink",
      `hsl(${Math.round(h)} ${Math.round(s * INK_SATURATION * 100)}% ${((level / 255) * 100).toFixed(1)}%)`
    );
    if (inkOnly) {
      setSiteStyle("--zia-urlbar-hover-bg", null);
      return;
    }
    const hover =
      brightness >= 10 ? base.map((c) => Math.round(c * 0.45)) : base.map((c) => Math.round(c + (255 - c) * 0.1));
    setSiteStyle("--zia-urlbar-hover-bg", `rgb(${hover.join(", ")})`);
  }

  let cachedFallbackLight = null;
  let cachedFallbackRgb = null;

  function fallbackColor() {
    const isLight = root.hasAttribute("zia-light");
    if (cachedFallbackRgb && cachedFallbackLight === isLight) {
      return cachedFallbackRgb;
    }
    const text = getComputedStyle(root).getPropertyValue("--zia-fallback-bg").trim();
    const hex = rgbOfHex(text);
    let rgb;
    if (hex) {
      rgb = hex;
    } else {
      const parsed = parseColor(text);
      rgb = parsed[3] ? parsed.slice(0, 3) : [18, 18, 18];
    }
    cachedFallbackLight = isLight;
    cachedFallbackRgb = rgb;
    return rgb;
  }

  // a colour shown outright, any reading under way dropped
  function showColor(rgb) {
    colorRequestId++;
    applyColor(rgb);
  }

  function isErrorPage(browser) {
    if (!browser) {
      return false;
    }
    if (errorBrowsers.has(browser)) {
      return true;
    }
    const uris = [
      browser.browsingContext?.currentWindowGlobal?.documentURI?.spec,
      browser.documentURI?.spec,
    ];
    return uris.some((uri) => ERROR_PAGES.test(uri || ""));
  }

  function isLoading(browser) {
    if (!browser) {
      return false;
    }
    if (gBrowser.getTabForBrowser(browser)?.hasAttribute("busy")) {
      return true;
    }
    try {
      return !!browser.webProgress?.isLoadingDocument;
    } catch (err) {
      return false;
    }
  }

  // When the scroll position isn't known the whole view is drawn small (one
  // row is 8px of page) and its top rows read
  // Pages drawn by the browser itself (Settings and the other about: pages) and
  // the empty tab can be see-through, showing the space's colour or gradient
  // behind them, which the page's own picture doesn't have: the toolbar took the
  // space's colour over a dark Settings page. These are read off the window,
  // just as they show, along the top of the page. Websites aren't: the window's
  // picture doesn't have them, so with Zen's see-through pages on (every page is
  // then marked transparent) the toolbar took black, or the space behind (#542).
  function showsThrough(browser) {
    return (
      !browser.isRemoteBrowser ||
      (browser.getAttribute("transparent") === "true" && !!browser.currentURI?.schemeIs("about")) ||
      !!gBrowser.getTabForBrowser(browser)?.hasAttribute("zen-empty-tab")
    );
  }

  // Read off the window, the page's top shows whatever's over it: with the address
  // pop-up open (or Zen's floating bar) the toolbar took the pop-up's colour, as a
  // scroll of Settings read it again (#444). Not read while something's over it.
  function chromeOverPage() {
    const urlbar = gURLBar?.textbox || document.getElementById("urlbar");
    return !!(urlbar?.hasAttribute("breakout-extend") || urlbar?.getAttribute("zen-floating-urlbar") === "true" || gURLBar?.view?.isOpen);
  }

  function sampleShownTop(browser) {
    const box = browser.getBoundingClientRect();
    if (!box.width || !box.height) {
      return null;
    }
    sampleShownTop.canvas ||= document.createElementNS(XHTML_NS, "canvas");
    const canvas = sampleShownTop.canvas;
    const w = Math.max(1, Math.round(box.width * STRIP_SCALE));
    const h = Math.max(1, Math.round(TOP_BAND * STRIP_SCALE));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.setTransform(STRIP_SCALE, 0, 0, STRIP_SCALE, 0, 0);
    ctx.drawWindow(window, box.left, box.top, box.width, TOP_BAND, "rgb(0, 0, 0)", ctx.DRAWWINDOW_DRAW_VIEW);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    return commonColor(ctx.getImageData(0, 0, w, h).data, browser);
  }

  async function sampleTopColor(browser) {
    const windowGlobal = browser?.browsingContext?.currentWindowGlobal;
    const width = browser?.clientWidth;
    if (!windowGlobal || !width) {
      return null;
    }
    if (showsThrough(browser)) {
      return sampleShownTop(browser);
    }
    const backing = browser.getAttribute("transparent") === "true" ? "transparent" : "rgb(255, 255, 255)";

    const pos = scrollPositions.get(browser);
    const bitmap = pos
      ? await windowGlobal.drawSnapshot(new DOMRect(pos.x, pos.y, width, TOP_BAND), STRIP_SCALE, backing)
      : await windowGlobal.drawSnapshot(null, FULL_VIEW_SCALE, backing);

    sampleTopColor.canvas ||= document.createElementNS(XHTML_NS, "canvas");
    const canvas = sampleTopColor.canvas;
    const w = bitmap.width;
    const h = pos ? bitmap.height : Math.min(TOP_BAND_ROWS, bitmap.height);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();

    return commonColor(ctx.getImageData(0, 0, w, h).data, browser);
  }

  // the colour most of a reading is, and how much of it
  function commonColor(data, browser) {
    const buckets = new Map();
    for (let i = 0; i < data.length; i += 4) {
      const key = ((data[i] >> 3) << 13) | ((data[i + 1] >> 3) << 8) | ((data[i + 2] >> 3) << 3) | (data[i + 3] >> 5);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { count: 0, r: 0, g: 0, b: 0, a: 0 };
        buckets.set(key, bucket);
      }
      bucket.count++;
      bucket.r += data[i];
      bucket.g += data[i + 1];
      bucket.b += data[i + 2];
      bucket.a += data[i + 3];
    }
    let best = null;
    for (const bucket of buckets.values()) {
      if (!best || bucket.count > best.count) {
        best = bucket;
      }
    }
    if (!best) {
      return null;
    }
    let rgb = [best.r, best.g, best.b, best.a].map((v) => Math.round(v / best.count));
    if (rgb[3] < 255) {
      rgb = colorOver(rgb, chromeBackdrop(browser));
    }
    return {
      rgb: rgb[3] === 255 ? rgb.slice(0, 3) : rgb,
      share: best.count / (data.length / 4),
    };
  }
  function parseAlpha(token, fallback = 1) {
    if (token === undefined || token === "") {
      return fallback;
    }
    const raw = String(token).trim();
    const num = parseFloat(raw);
    if (!Number.isFinite(num)) {
      return fallback;
    }
    return Math.min(1, Math.max(0, raw.endsWith("%") ? num / 100 : num));
  }

  function parseColor(text) {
    const raw = String(text || "").trim();
    // (colour mixes compute to color(srgb r g b / a) or color(display-p3 r g b / a),
    // each channel 0 to 1: read as 0 to 255, and skip the "3" in "display-p3")
    const space = raw.match(/^color\((?:srgb|display-p3|srgb-linear|a98-rgb|prophoto-rgb|rec2020)\s+([\d.eE+-]+%?)\s+([\d.eE+-]+%?)\s+([\d.eE+-]+%?)(?:\s*\/\s*([\d.eE+-]+%?))?\s*\)$/i);
    if (space) {
      const ch = (v) => {
        const n = parseFloat(v);
        const unit = v.endsWith("%") ? n / 100 : n;
        return Math.round(Math.min(1, Math.max(0, Number.isFinite(unit) ? unit : 0)) * 255);
      };
      return [ch(space[1]), ch(space[2]), ch(space[3]), Math.round(parseAlpha(space[4], 1) * 255)];
    }
    const rgb = raw.match(/^rgba?\(\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)(?:\s*[,/]\s*([\d.eE+-]+%?))?\s*\)$/i);
    if (rgb) {
      const ch = (v) => {
        const n = parseFloat(v);
        return Math.round(Math.min(255, Math.max(0, v.endsWith("%") ? (n / 100) * 255 : n)));
      };
      return [ch(rgb[1]), ch(rgb[2]), ch(rgb[3]), Math.round(parseAlpha(rgb[4], 1) * 255)];
    }
    const hex = rgbOfHex(raw);
    if (hex) {
      return [...hex, 255];
    }
    return [0, 0, 0, 0];
  }

  function colorOver(top, bottom) {
    const ta = top[3] / 255;
    const ba = (bottom[3] / 255) * (1 - ta);
    const a = ta + ba;
    if (!a) {
      return [0, 0, 0, 0];
    }
    return [0, 1, 2].map((i) => Math.round((top[i] * ta + bottom[i] * ba) / a)).concat(Math.round(a * 255));
  }

  let cachedBackdropKey = "";
  let cachedBackdropColor = null;

  function chromeBackdrop(browser) {
    const key = `${root.hasAttribute("zia-light")}|${darkSchemeQuery.matches}|${window.gZenWorkspaces?.activeWorkspace || ""}`;
    if (cachedBackdropColor && cachedBackdropKey === key) {
      return cachedBackdropColor;
    }
    const shared = document.getElementById("zen-appcontent-navbar-wrapper")?.parentElement;
    const layers = [];
    for (let el = browser; el && el !== shared; el = el.parentElement) {
      layers.push(el);
    }
    let color = [0, 0, 0, 0];
    for (const el of layers.reverse()) {
      color = colorOver(parseColor(getComputedStyle(el).backgroundColor), color);
    }
    cachedBackdropKey = key;
    cachedBackdropColor = color;
    return color;
  }

  function cssColor([r, g, b, a = 255]) {
    return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${a / 255})`;
  }

  function brightnessOf([r, g, b, a = 255]) {
    const behind = darkSchemeQuery.matches ? 0 : 255;
    return ((r * 299 + g * 587 + b * 114) / 1000) * (a / 255) + behind * (1 - a / 255);
  }

  // A colour's relative luminance (WCAG), over the window's own if see-through
  function luminanceOf([r, g, b, a = 255]) {
    const behind = darkSchemeQuery.matches ? 0 : 255;
    const channel = (c) => {
      const v = (c * (a / 255) + behind * (1 - a / 255)) / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  }

  // How far white text stands out on a colour (WCAG contrast, 1 to 21).
  function whiteContrastOn(rgb) {
    return 1.05 / (luminanceOf(rgb) + 0.05);
  }

  // Dark text on light colours, and on bright mid colours (a vivid green,
  // say) that white text can't be read on, though they're not light.
  const MIN_WHITE_CONTRAST = 3;
  function wantsDarkInk(rgb) {
    return brightnessOf(rgb) > LIGHT_THRESHOLD || whiteContrastOn(rgb) < MIN_WHITE_CONTRAST;
  }

  function colorDistance(a, b) {
    if (!a || !b) {
      return Infinity;
    }
    return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]) + Math.abs((a[3] ?? 255) - (b[3] ?? 255));
  }

  async function updateColor(fromScroll = false, duringLoad = false) {
    const browser = gBrowser.selectedBrowser;
    if (!siteColorOn()) {
      applyColor(null);
      return;
    }

    // (while a colour's being picked by hand, the toolbar shows that)
    if (colorPick) {
      return;
    }
    if (isErrorPage(browser)) {
      showColor(ERROR_PAGE_COLOR);
      return;
    }
    // a site with a toolbar colour of its own (01b) keeps it, unread
    const manual = manualSiteColor(browser);
    if (manual) {
      pendingColor = null;
      showColor(manual);
      colorCache.set(browser, manual);
      return;
    }
    if (isLoading(browser) && !duringLoad) {
      return;
    }

    if (showsThrough(browser) && chromeOverPage()) {
      return;
    }
    const id = ++colorRequestId;
    let reading = null;
    try {
      reading = await sampleTopColor(browser);
    } catch (err) {
      noteError("site colour: updateColor", err);
    }
    if (id !== colorRequestId || browser !== gBrowser.selectedBrowser || (isLoading(browser) && !duringLoad)) {
      return;
    }

    const known = colorCache.has(browser);
    const current = colorCache.get(browser) ?? null;
    let rgb = reading?.rgb ?? null;

    // A reading unlike the site's remembered colour is often a passing splash
    // (Discord is white a moment before going dark), which made the toolbar flash:
    // it's believed only when a second reading a moment later agrees.
    if (!fromScroll && rgb) {
      const remembered = rememberedSiteColor(browser);
      if (remembered && colorDistance(rgb, remembered) > CHECK_DISTANCE) {
        if (unsureColor?.browser !== browser || colorDistance(rgb, unsureColor.rgb) > CHECK_DISTANCE) {
          unsureColor = { browser, rgb };
          setTimeout(() => updateColor(false, isLoading(browser)), UNSURE_RECHECK);
          return;
        }
      }
    }
    unsureColor = null;

    if (known && fromScroll) {
      if (reading && reading.share < MIN_COLOR_SHARE) {
        pendingColor = null;
        return;
      }
      if (colorDistance(rgb, current) <= SAME_COLOR_DISTANCE) {
        pendingColor = null;
        return;
      }
      if (rgb && colorDistance(rgb, pendingColor) > SAME_COLOR_DISTANCE) {
        pendingColor = rgb;
        requestScrollSample();
        return;
      }
    }
    pendingColor = null;
    applyColor(rgb);
    colorCache.set(browser, rgb);
    if (!fromScroll && rgb) {
      rememberSiteColor(browser, rgb);
    }
  }

  // The checker: the colour is read on load, for a few seconds after, and on
  // scroll, so a page that changes later (or has a thin strip at its top) could
  // leave it wrong. Every few seconds, and on focus or resize, the settled tab is
  // read again; two readings agreeing with each other, not the toolbar, correct it.
  const CHECK_EVERY = 8000;
  const CHECK_DISTANCE = 24;
  let checkSuspect = null;
  let checking = false;

  async function checkColor() {
    const browser = gBrowser.selectedBrowser;
    if (checking || document.hidden || !document.hasFocus() || !siteColorOn() || !browser || isErrorPage(browser) || isLoading(browser) ||
        scrollTimer || scrollSampling || !colorCache.has(browser) || colorPick || manualSiteColor(browser) ||
        showsThrough(browser)) {
      return;
    }
    checking = true;
    const id = colorRequestId;
    let reading = null;
    try {
      reading = await sampleTopColor(browser);
    } catch (err) {
      noteError("site colour: checkColor", err);
    } finally {
      checking = false;
    }
    // Something else read or changed the colour meanwhile, or the tab changed
    if (id !== colorRequestId || browser !== gBrowser.selectedBrowser || isLoading(browser) || !reading?.rgb) {
      checkSuspect = null;
      return;
    }
    const shown = colorCache.get(browser);
    if (reading.share < MIN_COLOR_SHARE || colorDistance(reading.rgb, shown) <= CHECK_DISTANCE) {
      checkSuspect = null;
      return;
    }
    if (!checkSuspect || checkSuspect.browser !== browser || colorDistance(reading.rgb, checkSuspect.rgb) > SAME_COLOR_DISTANCE) {
      checkSuspect = { browser, rgb: reading.rgb };
      return;
    }
    checkSuspect = null;
    applyColor(reading.rgb);
    colorCache.set(browser, reading.rgb);
    if (!(scrollPositions.get(browser)?.y > 0)) {
      rememberSiteColor(browser, reading.rgb);
    }
  }

  function watchColorDrift() {
    let timer = 0;
    const stopTimer = () => {
      if (timer) {
        clearInterval(timer);
        timer = 0;
      }
    };
    const startTimer = () => {
      if (!timer && !document.hidden) {
        timer = setInterval(checkColor, CHECK_EVERY);
      }
    };
    const soon = () => {
      if (document.hidden) {
        stopTimer();
        return;
      }
      startTimer();
      setTimeout(checkColor, 400);
    };
    const onResize = () => {
      clearTimeout(watchColorDrift.resizeTimer);
      watchColorDrift.resizeTimer = setTimeout(checkColor, 500);
    };
    const schemeQuery = matchMedia("(prefers-color-scheme: dark)");
    const onScheme = () => {
      appliedColorKey = null;
      updateColor();
    };
    document.addEventListener("visibilitychange", soon);
    window.addEventListener("focus", soon);
    window.addEventListener("blur", stopTimer);
    window.addEventListener("resize", onResize);
    schemeQuery.addEventListener("change", onScheme);
    gBrowser.tabContainer.addEventListener("TabSelect", () => {
      checkSuspect = null;
    });
    window.addEventListener("unload", () => {
      stopTimer();
      clearTimeout(watchColorDrift.resizeTimer);
      clearScheduledColors();
      document.removeEventListener("visibilitychange", soon);
      window.removeEventListener("focus", soon);
      window.removeEventListener("blur", stopTimer);
      window.removeEventListener("resize", onResize);
      schemeQuery.removeEventListener("change", onScheme);
    }, { once: true });
    startTimer();
  }

  // optional: the address pop-up takes the toolbar's colour as it opens, frozen
  // until it closes so scrolling the page can't change it
  const POP_UP_SITE_COLOR_PREF = "zia.urlbar.site-color";

  function freezePopUpColor(urlbar) {
    const text = currentSiteBgCss;
    if (
      !text ||
      !siteColorOn() ||
      !Services.prefs.getBoolPref(POP_UP_SITE_COLOR_PREF, false) ||
      urlbar.hasAttribute("zia-classic") ||
      urlbar.getAttribute("zen-floating-urlbar") === "true"
    ) {
      return;
    }
    // a see-through colour laid over what's behind the page, so the pop-up is solid
    const behind = darkSchemeQuery.matches ? [0, 0, 0, 255] : [255, 255, 255, 255];
    const rgb = colorOver(parseColor(text), behind);
    urlbar.style.setProperty("--zia-pop-site-bg", cssColor(rgb.slice(0, 3)));
    urlbar.setAttribute("zia-pop-site", wantsDarkInk(rgb) ? "light" : "dark");
  }

  function watchPopUpColor() {
    const urlbar = gURLBar?.textbox || document.getElementById("urlbar");
    if (!urlbar) {
      return;
    }
    let open = urlbar.hasAttribute("breakout-extend");
    new MutationObserver(() => {
      const nowOpen = urlbar.hasAttribute("breakout-extend");
      if (nowOpen === open) {
        return;
      }
      open = nowOpen;
      if (nowOpen) {
        freezePopUpColor(urlbar);
      } else {
        urlbar.removeAttribute("zia-pop-site");
        urlbar.style.removeProperty("--zia-pop-site-bg");
      }
    }).observe(urlbar, { attributes: true, attributeFilter: ["breakout-extend"] });
  }

  const SITE_COLORS_PREF = "zia.siteColors";
  const SITE_COLORS_MAX = 200;
  let siteColors = null;
  let siteColorsSaveTimer = null;

  function flushSiteColors() {
    if (!siteColorsSaveTimer) {
      return;
    }
    clearTimeout(siteColorsSaveTimer);
    siteColorsSaveTimer = null;
    if (siteColors) {
      try {
        Services.prefs.setStringPref(SITE_COLORS_PREF, JSON.stringify(Object.fromEntries(siteColors)));
      } catch (err) {
        noteError("site colour: flushSiteColors", err);
      }
    }
  }

  function siteKey(browser) {
    try {
      const uri = browser.currentURI;
      return /^https?$/.test(uri.scheme) ? uri.host : "";
    } catch (err) {
      return "";
    }
  }

  function loadSiteColors() {
    if (siteColors) {
      return siteColors;
    }
    siteColors = new Map();
    try {
      siteColors = new Map(Object.entries(JSON.parse(Services.prefs.getStringPref(SITE_COLORS_PREF, "{}"))));
    } catch (err) {
      noteError("site colour: loadSiteColors", err);
    }
    return siteColors;
  }

  function rememberSiteColor(browser, rgb) {
    if (window.PrivateBrowsingUtils?.isBrowserPrivate?.(browser) || window.PrivateBrowsingUtils?.isWindowPrivate?.(window)) {
      return;
    }
    const host = siteKey(browser);
    if (!host) {
      return;
    }
    const colors = loadSiteColors();
    const value = rgb.join(",");
    if (colors.get(host) === value) {
      return;
    }
    colors.delete(host);
    colors.set(host, value);
    while (colors.size > SITE_COLORS_MAX) {
      colors.delete(colors.keys().next().value);
    }
    if (!siteColorsSaveTimer) {
      siteColorsSaveTimer = setTimeout(flushSiteColors, 20000);
    }
  }
  watchPrefs(SITE_COLORS_PREF, () => {
    if (!siteColorsSaveTimer) {
      siteColors = null;
    }
  });
  window.addEventListener("unload", flushSiteColors, { once: true });

  function rememberedSiteColor(browser) {
    const host = siteKey(browser);
    const value = host && loadSiteColors().get(host);
    return value ? value.split(",").map(Number) : null;
  }

  function snapColorForTab(browser) {
    pendingColor = null;
    const on = siteColorOn();
    const errPage = isErrorPage(browser);
    const manual = on && !errPage ? manualSiteColor(browser) : null;
    let target = null;
    if (errPage) {
      target = ERROR_PAGE_COLOR;
    } else if (manual) {
      target = manual;
      colorCache.set(browser, manual);
    } else if (!isLoading(browser) && colorCache.has(browser)) {
      target = colorCache.get(browser);
    }
    const effective = on ? target : null;
    const nextKey = effective ? effective.join(",") : `fallback:${fallbackColor().join(",")}`;
    if (nextKey === appliedColorKey) {
      colorRequestId++;
      setFlag("zia-theme-toolbar", !on);
      return;
    }
    setFlag("zia-color-snap", true);
    showColor(target);
    requestAnimationFrame(() => requestAnimationFrame(() => setFlag("zia-color-snap", false)));
  }

  let scheduledColorTimers = [];

  function clearScheduledColors() {
    for (const id of scheduledColorTimers) {
      clearTimeout(id);
    }
    scheduledColorTimers = [];
  }

  function scheduleColor(delay, browser = gBrowser.selectedBrowser) {
    const id = setTimeout(() => {
      scheduledColorTimers = scheduledColorTimers.filter((t) => t !== id);
      if (browser === gBrowser.selectedBrowser) {
        updateColor();
      }
    }, delay);
    scheduledColorTimers.push(id);
  }

  let pageHelperWorks = false;
  let scrollTimer = null;
  let scrollSampling = false;
  let lastScrollSample = 0;

  function requestScrollSample() {
    if (scrollTimer) {
      return;
    }
    const wait = Math.max(0, SCROLL_SAMPLE_INTERVAL - (Date.now() - lastScrollSample));
    scrollTimer = setTimeout(async () => {
      scrollTimer = null;
      if (scrollSampling) {
        requestScrollSample();
        return;
      }
      scrollSampling = true;
      lastScrollSample = Date.now();
      try {
        await updateColor(true);
      } finally {
        scrollSampling = false;
      }
    }, wait);
  }

  window.ziaOnPagePainted = (browser) => {
    if (browser !== gBrowser.selectedBrowser || isErrorPage(browser)) {
      return;
    }
    clearScheduledColors();
    updateColor(false, true);
    // (the last for pages that recolour their header once their scripts run: GitHub)
    for (const ms of [200, 1200, 3200]) {
      const id = setTimeout(() => {
        scheduledColorTimers = scheduledColorTimers.filter((t) => t !== id);
        if (browser === gBrowser.selectedBrowser) {
          updateColor(false, isLoading(browser));
        }
      }, ms);
      scheduledColorTimers.push(id);
    }
  };

  window.ziaOnPageScroll = (browser, position) => {
    if (position) {
      if (!pageHelperWorks) {
        pageHelperWorks = true;
        detachScrollFallback?.();
      }
      scrollPositions.set(browser, { x: position.x || 0, y: position.y || 0 });
    }
    if (browser !== gBrowser.selectedBrowser || isLoading(browser) || isErrorPage(browser)) {
      return;
    }
    requestScrollSample();
  };

  let detachScrollFallback = null;

  function watchScrollInput() {
    const panels = document.getElementById("tabbrowser-tabpanels");
    if (!panels) {
      return;
    }
    const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
    let followUps = [];
    const onInput = () => {
      if (pageHelperWorks) {
        detachScrollFallback?.();
        return;
      }
      window.ziaOnPageScroll(gBrowser.selectedBrowser);
      followUps.forEach(clearTimeout);
      followUps = [250, 600, 1200].map((ms) =>
        setTimeout(() => window.ziaOnPageScroll(gBrowser.selectedBrowser), ms)
      );
    };
    const onKeyUp = (event) => {
      if (SCROLL_KEYS.has(event.key)) {
        onInput();
      }
    };
    const detach = () => {
      followUps.forEach(clearTimeout);
      followUps = [];
      panels.removeEventListener("wheel", onInput, true);
      panels.removeEventListener("mouseup", onInput, true);
      window.removeEventListener("keyup", onKeyUp);
      detachScrollFallback = null;
    };
    detachScrollFallback = detach;
    panels.addEventListener("wheel", onInput, { passive: true, capture: true });
    panels.addEventListener("mouseup", onInput, { capture: true });
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("unload", detach, { once: true });
  }

  // PDFs in Dia's look (actors/ZiaPdfChild.sys.mjs). The query string
  // changes every session: Firefox caches these modules by address, and
  // would otherwise keep running an older copy after Zia updates.
  function registerPdfActor() {
    const sharePdfPref = () => {
      Services.ppmm.sharedData.set("zia:pdf-dia-style", Services.prefs.getBoolPref("zia.pdf.dia-style", true));
      Services.ppmm.sharedData.flush();
    };
    watchPrefs("zia.pdf.dia-style", sharePdfPref);
    sharePdfPref();
    registerActor("ZiaPdf", { DOMContentLoaded: {} }, "the PDF view", { version: `?v=${Date.now()}` });
  }

  // Which tabs show a video on screen, in any of their frames, for Zia's see-through
  // surfaces to go solid over them (actors/ZiaVideoChild.sys.mjs, watchVideoInView).
  // macOS-only CoreAnimation backdrop-blur workaround (#564).
  function registerVideoActor() {
    if (AppConstants.platform !== "macosx") {
      return;
    }
    const media = { capture: true, mozSystemGroup: true };
    registerActor(
      "ZiaVideo",
      { loadeddata: media, playing: media, pause: media, emptied: media, pagehide: {}, pageshow: {} },
      "the video helper",
      { version: `?v=${Date.now()}`, allFrames: true }
    );
  }

  // The window marked zia-video while a tab in view (the open one, or a split's) shows a
  // video: Zia's see-through surfaces go solid then, as to blur
  // the page Zen draws it itself, and a video drawn that way comes out duller than macOS
  // shows it (#564, #569, #573). Never marked with "Blur over video" on, which keeps it.
  function watchVideoInView() {
    const panels = document.getElementById("tabbrowser-tabpanels");
    if (!panels) {
      return;
    }
    const update = () =>
      setFlag(
        "zia-video",
        AppConstants.platform === "macosx" &&
          !Services.prefs.getBoolPref("zia.glass.blur-over-video", false) &&
          !!panels.querySelector(':scope > .browserSidebarContainer:is(.deck-selected, [zen-split="true"]) browser[zia-video]')
      );
    window.ziaUpdateVideoInView = update;
    if (AppConstants.platform === "macosx") {
      new MutationObserver(update).observe(panels, { attributes: true, attributeFilter: ["zen-split-view"] });
      gBrowser.tabContainer.addEventListener("TabSelect", update);
    }
    watchPrefs("zia.glass.blur-over-video", update);
    update();
  }

  function registerScrollActor() {
    // (versioned, as the ZiaVideo one: the start-up cache otherwise kept an older helper after an
    // update, even across a restart, so fixes to it didn't reach the page)
    registerActor("Zia", { scroll: { capture: true, mozSystemGroup: true }, DOMContentLoaded: {}, pageshow: {}, mousedown: { capture: true }, click: { capture: true } }, "scroll helper", { version: `?v=${Date.now()}` });
  }

  function registerActor(name, events, label, { version = "", allFrames = false } = {}) {
    try {
      ChromeUtils.registerWindowActor(name, {
        parent: { esModuleURI: `chrome://sine/content/zia/actors/${name}Parent.sys.mjs${version}` },
        child: { esModuleURI: `chrome://sine/content/zia/actors/${name}Child.sys.mjs${version}`, events },
        allFrames,
        messageManagerGroups: ["browsers"],
        // Firefox only starts a helper inside a website's process when told it's
        // safe there; these only report back (the PDF one's browser side does nothing,
        // and a link the Zia one hands over is checked again before it opens)
        safeForUntrustedWebProcess: true,
      });
    } catch (err) {
      if (err?.name !== "NotSupportedError") {
        console.error(`[Zia] Could not register ${label}:`, err);
      }
    }
  }

