  // ---------- Thinking orbs: a small dotted 3D orb on a 2D canvas
  // A framework-free port of the canvas engine in thinking-orbs 0.3.2
  // (https://libraries.dev/orbs), for the tab's loading spinner. The
  // geometry, projection, presets and painter are the package's, line for
  // line (the one change: a one-device-pixel floor on dots, which only
  // matters under a device pixel ratio of 5/3; see ORB_MIN_DEVICE_R); the
  // React component around them is replaced by ziaOrb() and one shared
  // animation loop.
  //
  // thinking-orbs is MIT licensed:
  //
  //   MIT License
  //
  //   Copyright (c) 2026 Jakub Antalik
  //
  //   Permission is hereby granted, free of charge, to any person obtaining a
  //   copy of this software and associated documentation files (the
  //   "Software"), to deal in the Software without restriction, including
  //   without limitation the rights to use, copy, modify, merge, publish,
  //   distribute, sublicense, and/or sell copies of the Software, and to
  //   permit persons to whom the Software is furnished to do so, subject to
  //   the following conditions:
  //
  //   The above copyright notice and this permission notice shall be included
  //   in all copies or substantial portions of the Software.
  //
  //   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
  //   OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
  //   MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
  //   IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
  //   CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
  //   TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
  //   SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
  //
  // Use:
  //   const orb = ziaOrb(document.createElementNS(XHTML_NS, "canvas"), { state: "searching", size: 16 });
  //   box.append(orb.canvas);
  //   orb.setState("connecting"); orb.setDark(false); orb.destroy();
  //
  // Options: state (one of ORB_STATES, default "working"); size in CSS px
  // (default 64; 64, 32 and 20 are the package's tunings, sizes between
  // are interpolated the way the package made its 32, and anything under
  // 20 is the 20 tuning drawn at that size); dark (true: light dots for a
  // dark background, false: dark dots for a light one, left out: follow
  // prefers-color-scheme); and, as in the package, speed (a multiplier),
  // color (an ink tint, "#rgb", "#rrggbb" or "rgb()") and label (the
  // canvas's aria-label; it's left alone if the canvas is aria-hidden).
  //
  // A canvas that's out of the document when the loop next runs is dropped
  // (destroy() isn't needed for it); setState() or setDark() on a handle
  // whose canvas is back in the document picks it up again.

  // ----- geometry helpers (engine/core)
  function orbLerp(a, b, f) {
    return a + (b - a) * f;
  }

  function orbFrac(x) {
    return x - Math.floor(x);
  }

  // deterministic hash in [0, 1)
  function orbHash(a, b) {
    const h = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
    return h - Math.floor(h);
  }

  // value noise on a 2D lattice: smooth, deterministic, cheap
  function orbNoise(x, y) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    let fx = x - xi;
    let fy = y - yi;
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const a = orbHash(xi, yi);
    const b = orbHash(xi + 1, yi);
    const c = orbHash(xi, yi + 1);
    const d = orbHash(xi + 1, yi + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  }

  // stable directions on a unit sphere (Fibonacci lattice)
  function orbFibDir(i, n) {
    const golden = Math.PI * (3 - Math.sqrt(5));
    const y = 1 - (2 * (i + 0.5)) / n;
    const rad = Math.sqrt(1 - y * y);
    const a = i * golden;
    return [rad * Math.cos(a), y, rad * Math.sin(a)];
  }

  // shortest signed angular distance, wrapped to (-pi, pi]
  function orbAngleDelta(a, b) {
    return Math.atan2(Math.sin(a - b), Math.cos(a - b));
  }

  // shared spin (yaw) + tilt + orthographic projection
  function orbProjector(yaw, tilt, cx, cy, scale) {
    const st = Math.sin(tilt);
    const ct = Math.cos(tilt);
    const sy = Math.sin(yaw);
    const cyw = Math.cos(yaw);
    return (x, y, z) => {
      const x1 = x * cyw + z * sy;
      const z1 = -x * sy + z * cyw;
      const y1 = y * ct - z1 * st;
      const z2 = y * st + z1 * ct;
      return [cx + x1 * scale, cy - y1 * scale, z2];
    };
  }

  // dot radii were tuned for a 300px frame; sub-linear scaling keeps small
  // orbs legible
  function orbRadiusScale(size, pow) {
    return (size / 300) ** pow;
  }

  // drop invisible marks, clamp radii to the mode's floor, and z-sort
  // far to near into draw order
  function orbFinalize(dots, lines, rMin = 0.3) {
    const visible = [];
    for (const d of dots) {
      if ((d.a ?? 1) < 0.02) {
        continue;
      }
      d.r = Math.max(rMin, d.r);
      visible.push(d);
    }
    visible.sort((a, b) => a.z - b.z);
    return { dots: visible, lines: lines.filter((l) => (l.a ?? 1) >= 0.02) };
  }

  // ----- painter: matte grayscale dots; on a dark background the ink value
  // is mirrored (1 - white) so near dots read bright
  function orbInk(w, alpha, dark, tint) {
    if (!tint) {
      const g = Math.round((dark ? 1 - w : w) * 255);
      return `rgba(${g},${g},${g},${alpha})`;
    }
    const ramp = (c) => Math.round(dark ? c * (1 - w) : c + (255 - c) * w);
    return `rgba(${ramp(tint.r)},${ramp(tint.g)},${ramp(tint.b)},${alpha})`;
  }

  // lines first, so the nodes sit on top of their edges. (minR, in CSS px,
  // is this port's: see ORB_MIN_DEVICE_R.)
  function orbPaintFrame(ctx, frame, dark, tint, minR = 0) {
    for (const l of frame.lines) {
      const w = Math.min(1, Math.max(0, l.white));
      ctx.strokeStyle = orbInk(w, l.a ?? 1, dark, tint);
      ctx.lineWidth = l.w;
      ctx.beginPath();
      ctx.moveTo(l.x1, l.y1);
      ctx.lineTo(l.x2, l.y2);
      ctx.stroke();
    }
    for (const d of frame.dots) {
      const w = Math.min(1, Math.max(0, d.white));
      ctx.fillStyle = orbInk(w, d.a ?? 1, dark, tint);
      ctx.beginPath();
      ctx.arc(d.x, d.y, Math.max(d.r, minR), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // "#rgb", "#rrggbb" or "rgb()/rgba()" to {r, g, b}, else undefined
  function orbParseTint(color) {
    if (!color) {
      return undefined;
    }
    const hex = String(color).trim().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hex) {
      let h = hex[1];
      if (h.length === 3) {
        h = h.replace(/./g, (c) => c + c);
      }
      const n = parseInt(h, 16);
      return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
    }
    const fn = String(color).trim().match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
    if (fn) {
      return { r: Number(fn[1]), g: Number(fn[2]), b: Number(fn[3]) };
    }
    return undefined;
  }

  // ----- modes: pure geometry over (size, t, opts) for the two loading states Zia uses
  // (connecting -> web, searching -> globe; unused modes pruned from the upstream port)

  // searching: a scan meridian sweeps a dotted globe
  function orbFrameGlobe(size, t, o) {
    const spin = 0.5;
    const cx = size / 2;
    const cy = size / 2;
    const radius = (size / 2) * 0.82;
    const tilt = 0.4 + 0.06 * Math.sin(t * 0.35);
    const pt = orbProjector(t * spin, tilt, cx, cy, radius);
    const scan = t * (spin + (1.7 - spin) * (o.scanMul ?? 1));
    const rs = orbRadiusScale(size, o.rsPow ?? 0.6);
    const dimBase = o.dimBase ?? 1;
    const dots = [];
    const latRings = o.latRings ?? 17;
    const lonDensity = o.lonDensity ?? 44;
    for (let li = 0; li <= latRings; li++) {
      const lat = -Math.PI / 2 + (li / latRings) * Math.PI;
      const cosLat = Math.cos(lat);
      const sinLat = Math.sin(lat);
      const lonCount = Math.max(1, Math.round(Math.abs(cosLat) * lonDensity));
      for (let lj = 0; lj < lonCount; lj++) {
        const lon = (lj / lonCount) * 2 * Math.PI;
        const [px, py, z] = pt(cosLat * Math.cos(lon), sinLat, cosLat * Math.sin(lon));
        const depth = (z + 1) / 2;
        const d = orbAngleDelta(lon + t * spin, scan);
        const boost = Math.exp(-(d * d) / 0.18) * Math.max(0, z);
        dots.push({
          x: px,
          y: py,
          z,
          r: ((o.rBase ?? 0.6) + (o.rDepth ?? 1.7) * depth + (o.rBoost ?? 1) * boost) * rs,
          white: (o.inkFar ?? 0.62) - (o.inkSpan ?? 0.54) * depth,
          // (dimBase under 1 fades the un-scanned dots so the meridian reads)
          a: dimBase + (1 - dimBase) * Math.min(1, boost),
        });
      }
    }
    return orbFinalize(dots, [], o.rMin);
  }

  // connecting: a constellation wires itself, packets running the edges
  function orbFrameWeb(size, t, o) {
    const cx = size / 2;
    const cy = size / 2;
    const R = (size / 2) * 0.8 * (o.spread ?? 1);
    const pt = orbProjector(t * 0.12, 0.32, cx, cy, R);
    const rs = orbRadiusScale(size, o.rsPow ?? 0.6);
    const nodeN = o.nodeN ?? 30;
    const thr = o.thr ?? 0.72;
    const nodeR = o.nodeR ?? 1.4;
    const nodeRDepth = o.nodeRDepth ?? 1.8;
    const nodes = [];
    for (let i = 0; i < nodeN; i++) {
      const d = orbFibDir(i, nodeN);
      const x = d[0] + 0.3 * (orbNoise(i * 0.31 + 9, t * 0.24) - 0.5) * 2;
      const y = d[1] + 0.3 * (orbNoise(i * 0.53 + 27, t * 0.21) - 0.5) * 2;
      const z = d[2] + 0.3 * (orbNoise(i * 0.77 + 55, t * 0.27) - 0.5) * 2;
      const l = Math.sqrt(x * x + y * y + z * z);
      nodes.push([x / l, y / l, z / l]);
    }
    const lines = [];
    const dots = [];
    for (let i = 0; i < nodeN; i++) {
      for (let j = i + 1; j < nodeN; j++) {
        const dx = nodes[i][0] - nodes[j][0];
        const dy = nodes[i][1] - nodes[j][1];
        const dz = nodes[i][2] - nodes[j][2];
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist >= thr) {
          continue;
        }
        const [x1, y1, z1] = pt(nodes[i][0], nodes[i][1], nodes[i][2]);
        const [x2, y2, z2] = pt(nodes[j][0], nodes[j][1], nodes[j][2]);
        const depth = ((z1 + z2) / 2 + 1) / 2;
        lines.push({
          x1,
          y1,
          x2,
          y2,
          white: 0.42,
          a: (1 - dist / thr) * (0.3 + 0.55 * depth),
          w: Math.max(0.6, (o.lineW ?? 0.8) * rs),
        });
      }
    }
    for (let i = 0; i < nodeN; i++) {
      const [px, py, z] = pt(nodes[i][0], nodes[i][1], nodes[i][2]);
      const depth = (z + 1) / 2;
      const pulse = 1 + 0.25 * Math.sin(t * 1.4 + i * 2.7);
      dots.push({
        x: px,
        y: py,
        z,
        r: (nodeR + nodeRDepth * depth) * pulse * rs,
        white: 0.55 - 0.45 * depth,
      });
    }
    const signals = o.signals ?? 5;
    for (let s = 0; s < signals; s++) {
      const seg = Math.floor(t * 0.55 + s * 7.31);
      const a = Math.floor(orbHash(seg, s * 3.1 + 1.7) * nodeN);
      const b = Math.floor(orbHash(seg, s * 5.7 + 4.2) * nodeN);
      if (a === b) {
        continue;
      }
      const f = orbFrac(t * 0.55 + s * 7.31);
      const x = orbLerp(nodes[a][0], nodes[b][0], f);
      const y = orbLerp(nodes[a][1], nodes[b][1], f);
      const z = orbLerp(nodes[a][2], nodes[b][2], f);
      const l = Math.max(1e-6, Math.sqrt(x * x + y * y + z * z));
      const [px, py, zr] = pt(x / l, y / l, z / l);
      const depth = (zr + 1) / 2;
      dots.push({
        x: px,
        y: py,
        z: zr,
        r: (nodeR * 1.5 + nodeRDepth * depth) * rs,
        white: 0.05,
        a: 0.5 + 0.5 * depth,
      });
    }
    return orbFinalize(dots, lines, o.rMin);
  }

  const ORB_FRAMES = {
    globe: orbFrameGlobe,
    web: orbFrameWeb,
  };

  // ----- presets: state to mode, base profiles, and the 20px tuning used for tabs
  const ORB_STATE_MODE = {
    working: "web",
    searching: "globe",
    connecting: "web",
  };

  const ORB_LABELS = {
    working: "Working…",
    searching: "Searching…",
    connecting: "Connecting…",
  };

  const ORB_BASE_PROFILES = {
    globe: { latRings: 17, lonDensity: 44, rBase: 0.6, rDepth: 1.7, rBoost: 1, inkFar: 0.62, inkSpan: 0.54, rsPow: 0.6, rMin: 0.3 },
    web: { nodeN: 30, thr: 0.72, signals: 5, nodeR: 1.4, nodeRDepth: 1.8, lineW: 0.8, rsPow: 0.6, rMin: 0.3 },
  };

  const ORB_PRESETS = {
    globe: {
      20: { speed: 2.665, count: 0.105, size: 1.75, extra: { scanMul: 4.335, dimBase: 0.45 } },
    },
    web: {
      20: { speed: 6.63, count: 0.25, size: 1.52 },
    },
  };

  const ORB_COUNT_PAIRS = [["latRings", "lonDensity"]];
  const ORB_COUNT_KEYS = ["nodeN", "signals"];
  const ORB_RADIUS_KEYS = ["rBase", "rDepth", "nodeR", "nodeRDepth"];

  // grid pairs scale by the square root so their product tracks the scale
  function orbScaleCounts(opts, scale) {
    const out = { ...opts };
    const done = new Set();
    const rt = Math.sqrt(scale);
    for (const [a, b] of ORB_COUNT_PAIRS) {
      if (out[a] != null && out[b] != null && !done.has(a) && !done.has(b)) {
        out[a] = Math.max(2, Math.round(out[a] * rt));
        out[b] = Math.max(2, Math.round(out[b] * rt));
        done.add(a);
        done.add(b);
      }
    }
    for (const k of ORB_COUNT_KEYS) {
      const v = out[k];
      if (v != null && v !== 0 && !done.has(k)) {
        out[k] = Math.max(1, Math.round(v * scale));
      }
    }
    return out;
  }

  function orbScaleRadii(opts, scale) {
    const out = { ...opts };
    for (const k of ORB_RADIUS_KEYS) {
      if (out[k] != null) {
        out[k] *= scale;
      }
    }
    out.rSizeMul = (out.rSizeMul ?? 1) * scale;
    return out;
  }

  function orbPreset(mode) {
    return ORB_PRESETS[mode][20];
  }

  const orbResolvedCache = new Map();

  // a (state, size) pair to its mode, speed and fully scaled draw options
  function orbResolve(state, size) {
    const key = `${state}-${size}`;
    const hit = orbResolvedCache.get(key);
    if (hit) {
      return hit;
    }
    const mode = ORB_STATE_MODE[state];
    const preset = orbPreset(mode, size);
    let opts = { ...ORB_BASE_PROFILES[mode] };
    if (preset.count !== 1) {
      opts = orbScaleCounts(opts, preset.count);
    }
    if (preset.size !== 1) {
      opts = orbScaleRadii(opts, preset.size);
    }
    if (preset.extra) {
      opts = { ...opts, ...preset.extra };
    }
    const resolved = { mode, speed: preset.speed, opts };
    orbResolvedCache.set(key, resolved);
    return resolved;
  }

  // ----- the orbs on screen, and the one loop that draws them
  const ORB_XHTML = "http://www.w3.org/1999/xhtml";
  // (the frame the package shows under prefers-reduced-motion)
  const ORB_STILL_T = 0.6;
  // The one change to the package's look: no dot is drawn smaller than one
  // device pixel across. The package floors dots at 0.3 CSS px, which on a
  // 1x screen is a 0.6px smudge, so at 16 and 20 px the globe-like states
  // (searching, listening, weaving, composing) went faint. At a device
  // pixel ratio of 5/3 or more this floor is under the package's and changes
  // nothing. Set it to 0 for the package's dots everywhere.
  const ORB_MIN_DEVICE_R = 0.5;
  const orbLive = new Set();
  const orbByCanvas = new WeakMap();
  let orbTimer = 0;
  let orbRaf = 0;
  let orbHooked = false;
  let orbReduceQuery = null;
  let orbDarkQuery = null;
  let orbSeen = null;

  function orbStop() {
    if (orbTimer) {
      clearTimeout(orbTimer);
      orbTimer = 0;
    }
    if (orbRaf) {
      cancelAnimationFrame(orbRaf);
      orbRaf = 0;
    }
  }

  function orbStill() {
    return !!orbReduceQuery?.matches;
  }

  // (as in the package: dark when there's no media query to ask)
  function orbSystemDark() {
    return orbDarkQuery ? orbDarkQuery.matches : true;
  }

  // device pixel ratio, capped at 2 as in the package
  function orbDpr() {
    return Math.min(2, window.devicePixelRatio || 1);
  }

  // listeners shared by every orb, set up with the first
  function orbHook() {
    if (orbHooked) {
      return;
    }
    orbHooked = true;
    if (typeof matchMedia === "function") {
      orbReduceQuery = matchMedia("(prefers-reduced-motion: reduce)");
      orbDarkQuery = matchMedia("(prefers-color-scheme: dark)");
      orbReduceQuery.addEventListener("change", orbRedrawAll);
      orbDarkQuery.addEventListener("change", orbRedrawAll);
      orbWatchDpr();
    }
    document.addEventListener("visibilitychange", orbWake);
    window.addEventListener("focus", orbWake);
    window.addEventListener("blur", orbStop);
    window.addEventListener("unload", () => {
      orbStop();
      orbSeen?.disconnect();
      document.removeEventListener("visibilitychange", orbWake);
      window.removeEventListener("focus", orbWake);
      window.removeEventListener("blur", orbStop);
      orbReduceQuery?.removeEventListener("change", orbRedrawAll);
      orbDarkQuery?.removeEventListener("change", orbRedrawAll);
    }, { once: true });
    // (orbs scrolled or folded out of view rest, as in the package)
    if (typeof IntersectionObserver === "function") {
      orbSeen = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const orb = orbByCanvas.get(entry.target);
          if (orb) {
            orb.visible = entry.isIntersecting;
          }
        }
        orbWake();
      });
    }
  }

  // redraw at the new sharpness when the window moves to another screen or
  // is zoomed (the loop would catch it, but not for a still orb)
  function orbWatchDpr() {
    const query = matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    query.addEventListener(
      "change",
      () => {
        orbWatchDpr();
        orbRedrawAll();
      },
      { once: true },
    );
  }

  function orbRedrawAll() {
    const now = performance.now();
    for (const orb of orbLive) {
      if (orb.canvas.isConnected) {
        orbDraw(orb, now);
      } else {
        orbDrop(orb);
      }
    }
    orbWake();
  }

  // start the loop if something on screen needs it
  function orbWake() {
    if (document.hidden || !document.hasFocus() || orbStill()) {
      orbStop();
      return;
    }
    if (orbTimer || orbRaf) {
      return;
    }
    for (const orb of orbLive) {
      if (orb.visible || !orb.canvas.isConnected) {
        orbRaf = requestAnimationFrame(orbTick);
        return;
      }
    }
  }

  function orbTick(now) {
    orbRaf = 0;
    orbLast = now;
    if (document.hidden || !document.hasFocus() || orbStill()) {
      orbStop();
      return;
    }
    // (orbs in the same state and size share one frame, and with the same
    // ink a painted copy of it)
    const frames = new Map();
    const copies = new Map();
    let drawing = false;
    for (const orb of orbLive) {
      if (!orb.canvas.isConnected) {
        orbDrop(orb);
        continue;
      }
      if (!orb.visible) {
        continue;
      }
      drawing = true;
      orbDraw(orb, now, frames, copies);
    }
    if (drawing) {
      orbNext();
    } else if (!orbLive.size) {
      orbStop();
    }
  }

  // the next frame a 30th of a second on, from a timer that then waits for the screen's
  // refresh: a frame asked for on every refresh kept the whole window refreshing at the
  // screen's rate while any tab loaded (a 120 Hz Mac's parent process about 15% of a core
  // busy for three loading tabs, about 5% at 30 frames a second; #593)
  const ORB_FRAME_MS = 1000 / 30;
  let orbLast = 0;
  function orbNext() {
    orbTimer = setTimeout(() => {
      orbTimer = 0;
      orbRaf = requestAnimationFrame(orbTick);
    }, Math.max(0, ORB_FRAME_MS - (performance.now() - orbLast) - 4));
  }

  // one frame onto the orb's canvas: the package's shared clock (seconds
  // times the preset's speed), or its still frame under reduced motion
  function orbDraw(orb, now, frames, copies) {
    const { canvas, ctx } = orb;
    if (!ctx) {
      return;
    }
    const dpr = orbDpr();
    if (orb.dpr !== dpr) {
      orb.dpr = dpr;
      canvas.width = Math.round(orb.size * dpr);
      canvas.height = Math.round(orb.size * dpr);
    }
    const dark = orb.dark ?? orbSystemDark();
    const shape = `${orb.state}|${orb.size}|${orb.speed}`;
    const look = `${shape}|${dark}|${orb.tintKey}|${dpr}`;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const twin = copies?.get(look);
    if (twin) {
      ctx.drawImage(twin, 0, 0);
      return;
    }
    let frame = frames?.get(shape);
    if (!frame) {
      const t = orbStill() ? ORB_STILL_T : (now / 1000) * orb.speed;
      frame = ORB_FRAMES[orb.mode](orb.size, t, orb.opts);
      frames?.set(shape, frame);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    orbPaintFrame(ctx, frame, dark, orb.tint, ORB_MIN_DEVICE_R / dpr);
    copies?.set(look, canvas);
  }

  function orbDrop(orb) {
    orbLive.delete(orb);
    orbSeen?.unobserve(orb.canvas);
    orb.live = false;
    orb.dropped = true;
    if (!orbLive.size) {
      orbStop();
    }
  }

  // (re)join the loop and draw now, as the package does on every change
  function orbShow(orb) {
    if (orb.gone) {
      return;
    }
    if (!orb.live) {
      if (orb.dropped && !orb.canvas.isConnected) {
        // (dropped, and still out of the document)
        return;
      }
      orb.live = true;
      orb.visible = true;
      orbLive.add(orb);
      orbSeen?.observe(orb.canvas);
    }
    orbDraw(orb, performance.now());
    orbWake();
  }

  function orbApplyState(orb, state) {
    const resolved = orbResolve(state, orb.size);
    orb.state = state;
    orb.mode = resolved.mode;
    orb.opts = resolved.opts;
    orb.speed = resolved.speed * orb.pace;
    if (orb.canvas.getAttribute("aria-hidden") !== "true") {
      orb.canvas.setAttribute("role", "img");
      orb.canvas.setAttribute("aria-label", orb.label || ORB_LABELS[state]);
    }
  }

  // ziaOrb(canvas, { state, size, dark, speed, color, label })
  //   -> { canvas, setState(name), setDark(bool or null), destroy() }
  function ziaOrb(canvas, options = {}) {
    canvas ||= document.createElementNS(ORB_XHTML, "canvas");
    orbHook();
    orbByCanvas.get(canvas)?.handle.destroy();
    const size = Number(options.size) > 0 ? Number(options.size) : 64;
    const orb = {
      canvas,
      ctx: canvas.getContext("2d"),
      size,
      dark: typeof options.dark === "boolean" ? options.dark : null,
      pace: Number(options.speed) > 0 ? Number(options.speed) : 1,
      tint: orbParseTint(options.color),
      tintKey: options.color ? String(options.color) : "",
      label: options.label || "",
      dpr: 0,
      visible: true,
      live: false,
      dropped: false,
      gone: false,
    };
    orbApplyState(orb, ORB_STATE_MODE[options.state] ? options.state : "working");
    canvas.style.width = `${size}px`;
    canvas.style.height = `${size}px`;
    canvas.style.display = "block";
    orb.handle = {
      canvas,
      setState(name) {
        if (!ORB_STATE_MODE[name]) {
          return;
        }
        if (name !== orb.state) {
          orbApplyState(orb, name);
        }
        orbShow(orb);
      },
      // (true: light dots for a dark background, false: dark dots for a
      // light one, null: follow prefers-color-scheme)
      setDark(value) {
        orb.dark = typeof value === "boolean" ? value : null;
        orbShow(orb);
      },
      destroy() {
        orb.gone = true;
        orbDrop(orb);
        if (orbByCanvas.get(canvas) === orb) {
          orbByCanvas.delete(canvas);
        }
      },
    };
    orbByCanvas.set(canvas, orb);
    orbShow(orb);
    return orb.handle;
  }
