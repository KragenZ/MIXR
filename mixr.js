// NAME: MIXR
// DESCRIPTION: Spicetify extension for Spotify's native transition engine with a stacked-cover overlay and Camelot/BPM playlist ordering.
// VERSION: 1.0.0

(function () {
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // ---------------------------------------------------------------- BPM analysis (direct + half/double-time)

  function analyzeBpmPair(bpmA, bpmB, maxPct = 8) {
    if (!(bpmA > 20 && bpmB > 20)) return null;
    const candidates = [
      { relation: "direct", scale: 1, target: bpmA },
      { relation: "double", scale: 2, target: bpmA * 2 },
      { relation: "half", scale: 0.5, target: bpmA * 0.5 },
    ];
    let best = null;
    for (const c of candidates) {
      const pct = (bpmB / c.target - 1) * 100;
      const absPct = Math.abs(pct);
      const gap = c.relation === "half" ? Math.abs(bpmB * 2 - bpmA) : Math.abs(bpmB - c.target);
      if (!best || absPct < Math.abs(best.pct)) {
        best = { gap, pct, relation: c.relation, scale: c.scale, compatible: absPct <= maxPct };
      }
    }
    return best;
  }

  // ---------------------------------------------------------------- Camelot & harmonic sequence optimizer

  const Core = (() => {
    function camelot(key, mode) {
      if (key == null || key < 0 || key > 11 || mode == null) return null;
      const root = mode === 1 ? key : (key + 3) % 12;
      return { n: (((7 * root) % 12) + 7) % 12 + 1, l: mode === 1 ? "B" : "A" };
    }
    const parseCamelot = (s) => {
      const m = /^(\d{1,2})([AB])$/.exec(s || "");
      return m && +m[1] >= 1 && +m[1] <= 12 ? { n: +m[1], l: m[2] } : null;
    };
    const camStr = (c) => (c ? `${c.n}${c.l}` : "?");

    function keyCost(a, b) {
      if (!a && !b) return 1.0;
      if (!a || !b) return 0.5;
      const d = Math.min((a.n - b.n + 12) % 12, (b.n - a.n + 12) % 12);
      if (d === 0) return a.l === b.l ? 0 : 0.1;
      if (d === 1 && a.l === b.l) return 0.1;
      if (d === 1) return 0.4;
      if ((b.n - a.n + 12) % 12 === 2 && a.l === b.l) return 0.35;
      return 2.0;
    }
    const offWheel = (a, b) => !!a && !!b && keyCost(a, b) >= 2;

    const baseTitle = (t) => t.title.toLowerCase().replace(/\s*[-(\[].*$/, "").trim();
    const mainArtist = (t) => (t.artists[0] || "").toLowerCase();
    const target = (x) => 0.15 + 0.7 * x + 0.15 * Math.sin(x * 4 * Math.PI - Math.PI / 2);

    function energyRank(tracks) {
      const idx = tracks
        .map((t, i) => [t.energy, i])
        .filter(([v]) => v != null)
        .sort((p, q) => p[0] - q[0]);
      const r = new Array(tracks.length).fill(0.5);
      idx.forEach(([, i], k) => (r[i] = idx.length > 1 ? k / (idx.length - 1) : 0.5));
      return r;
    }

    async function order(tracks, { steps = 300000, yieldEvery = 20000 } = {}) {
      const n = tracks.length;
      if (n < 3) return tracks.map((_, i) => i);
      const E = energyRank(tracks);
      const o = tracks.map((_, i) => i).sort((p, q) => E[p] - E[q]);
      const local = (i) => {
        const t = tracks[o[i]];
        let c = 1.5 * Math.abs(E[o[i]] - target(i / (n - 1)));
        if (i) {
          const p = tracks[o[i - 1]];
          c += keyCost(p.cam, t.cam);
          if (p.bpm && t.bpm) {
            const m = analyzeBpmPair(p.bpm, t.bpm);
            if (m) {
              c += 0.15 * Math.max(0, m.gap - 2);
              if (m.relation !== "direct") c += 0.25;
            }
          }
          if (baseTitle(p) === baseTitle(t)) c += 1.5;
          else if (mainArtist(p) === mainArtist(t)) c += 0.5;
        }
        return c;
      };
      let seed = 1;
      const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
      for (let s = 0; s < steps; s++) {
        if (yieldEvery && s % yieldEvery === 0) await new Promise((r) => setTimeout(r, 0));
        const temp = Math.pow(0.003, s / steps);
        const i = Math.floor(rnd() * n);
        const j = Math.floor(rnd() * n);
        if (i === j) continue;
        const idx = [...new Set([i, i + 1, j, j + 1].filter((k) => k < n))];
        const before = idx.reduce((a, k) => a + local(k), 0);
        [o[i], o[j]] = [o[j], o[i]];
        const d = idx.reduce((a, k) => a + local(k), 0) - before;
        if (d > 0 && rnd() > Math.exp(-d / temp)) [o[i], o[j]] = [o[j], o[i]];
      }
      return o;
    }

    function check(tracks, o) {
      let off = 0;
      let twins = 0;
      let halfDoubleMatches = 0;
      for (let i = 1; i < o.length; i++) {
        const a = tracks[o[i - 1]];
        const b = tracks[o[i]];
        if (offWheel(a.cam, b.cam)) off++;
        if (baseTitle(a) === baseTitle(b)) twins++;
        if (a.bpm && b.bpm) {
          const m = analyzeBpmPair(a.bpm, b.bpm);
          if (m && m.relation !== "direct" && m.compatible) halfDoubleMatches++;
        }
      }
      const complete = o.length === tracks.length && new Set(o).size === tracks.length;
      return { off, twins, halfDoubleMatches, complete };
    }

    function scoreOrder(tracks, o) {
      const n = o.length;
      if (n < 2) return { score: 100, avgCost: 0 };
      const E = energyRank(tracks);
      let total = 0;
      for (let i = 0; i < n; i++) {
        const t = tracks[o[i]];
        let c = 1.5 * Math.abs(E[o[i]] - target(i / (n - 1)));
        if (i) {
          const p = tracks[o[i - 1]];
          c += keyCost(p.cam, t.cam);
          if (p.bpm && t.bpm) {
            const m = analyzeBpmPair(p.bpm, t.bpm);
            if (m) {
              c += 0.15 * Math.max(0, m.gap - 2);
              if (m.relation !== "direct") c += 0.25;
            }
          }
          if (baseTitle(p) === baseTitle(t)) c += 1.5;
          else if (mainArtist(p) === mainArtist(t)) c += 0.5;
        }
        total += c;
      }
      const avgCost = total / n;
      const score = Math.round(clamp(100 * Math.exp(-avgCost / 2.2), 0, 100));
      return { score, avgCost: Math.round(avgCost * 100) / 100 };
    }

    function estimateMixedDurationMs(tracks, o) {
      const DEFAULT_TRACK_MS = 210000;
      let rawMs = 0;
      let savedMs = 0;
      for (let i = 0; i < o.length; i++) {
        const cur = tracks[o[i]];
        const dur = cur.durationMs > 0 ? cur.durationMs : DEFAULT_TRACK_MS;
        rawMs += dur;
        if (i > 0) {
          const prev = tracks[o[i - 1]];
          const kCost = keyCost(prev.cam, cur.cam);
          const bpmInfo = prev.bpm && cur.bpm ? analyzeBpmPair(prev.bpm, cur.bpm) : null;
          let overlapEst = 4500;
          if (kCost <= 0.4 && (!bpmInfo || bpmInfo.gap <= 6)) overlapEst = 10000;
          else if (kCost <= 1.0 && (!bpmInfo || bpmInfo.gap <= 14)) overlapEst = 6500;
          savedMs += Math.min(overlapEst, Math.round(dur * 0.25));
        }
      }
      return { rawMs, mixedMs: Math.max(0, rawMs - savedMs), savedMs };
    }

    return {
      camelot,
      parseCamelot,
      camStr,
      keyCost,
      offWheel,
      energyRank,
      target,
      order,
      check,
      scoreOrder,
      estimateMixedDurationMs,
      analyzeBpmPair,
    };
  })();

  if (typeof module !== "undefined" && module.exports) {
    module.exports = { analyzeBpmPair, Core };
  }
  if (typeof window === "undefined") return;

  (function mixr() {
  if (window.MIXR || window.__mixr) return;

  const S = window.Spicetify;
  const P = S?.Platform;
  if (!S?.LocalStorage || !P?.PlayerAPI) {
    setTimeout(mixr, 300);
    return;
  }

  // Wait briefly for PlaylistMixingAPI & ContextMenu to finish registering.
  mixr.waited = (mixr.waited || 0) + 1;
  if ((!P.PlaylistMixingAPI || !S.ContextMenu || !P.PlaylistAPI) && mixr.waited < 30) {
    setTimeout(mixr, 300);
    return;
  }

  const VERSION = "1.0.0";
  const A = P.PlayerAPI;
  const M = P.PlaylistMixingAPI;
  const previewPlayer = M?._transitionAPI?._previewPlayer;
  const hasRecipes = typeof M?.getAutoTransitionForTrackPair === "function";
  const hasNative = hasRecipes && typeof M?.playTransitionPreview === "function" && !!previewPlayer;

  const log = (...args) => console.log("%c[MIXR]", "color:#ff4d79;font-weight:bold", ...args);

  // ---------------------------------------------------------------- frosted-glass floating toast

  let toastStyleEl = null;
  let toastEl = null;
  let toastTimer = null;

  function ensureToastStyles() {
    if (toastStyleEl) return;
    toastStyleEl = document.createElement("style");
    toastStyleEl.id = "mixr-toast-styles";
    toastStyleEl.textContent = `
      .mixr-toast {
        position: fixed;
        left: 50%;
        bottom: 104px;
        z-index: 99999;
        pointer-events: none;
        display: inline-flex;
        align-items: center;
        gap: 9px;
        max-width: min(460px, calc(100vw - 40px));
        padding: 10px 18px 11px;
        border-radius: 999px;
        background: rgba(24, 24, 30, 0.78);
        backdrop-filter: blur(28px) saturate(180%);
        -webkit-backdrop-filter: blur(28px) saturate(180%);
        border: 1px solid rgba(255, 255, 255, 0.16);
        box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.12);
        color: rgba(255, 255, 255, 0.95);
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", var(--font-family, sans-serif);
        font-size: 13px;
        font-weight: 500;
        line-height: 1.3;
        white-space: nowrap;
        overflow: hidden;
        opacity: 0;
        transform: translate(-50%, 10px) scale(0.97);
        transition: opacity 0.22s ease, transform 0.26s cubic-bezier(0.22, 1, 0.36, 1);
      }
      .mixr-toast.mixr-toast-show {
        opacity: 1;
        transform: translate(-50%, 0) scale(1);
      }
      .mixr-toast-dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        flex: 0 0 auto;
        background: #ffffff;
        box-shadow: 0 0 10px rgba(255, 255, 255, 0.75);
      }
      .mixr-toast.mixr-toast-muted .mixr-toast-dot {
        background: rgba(255, 255, 255, 0.42);
        box-shadow: none;
      }
      .mixr-toast.mixr-toast-err .mixr-toast-dot {
        background: #ff6961;
        box-shadow: 0 0 10px rgba(255, 105, 97, 0.8);
      }
      .mixr-toast-text {
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mixr-toast-action {
        pointer-events: auto;
        flex: 0 0 auto;
        margin-left: 4px;
        padding: 3px 11px;
        border-radius: 999px;
        border: 0;
        background: rgba(255, 255, 255, 0.92);
        color: #141418;
        font-size: 11.5px;
        font-weight: 600;
        cursor: pointer;
        transition: transform 0.14s ease, background 0.14s ease;
      }
      .mixr-toast-action:hover { background: #fff; transform: scale(1.03); }
      .mixr-toast-bar {
        position: absolute;
        left: 18px;
        right: 18px;
        bottom: 0;
        height: 1.5px;
        border-radius: 999px;
        background: linear-gradient(90deg, rgba(255, 255, 255, 0.75), rgba(255, 255, 255, 0.25));
        transform-origin: left center;
        transform: scaleX(0);
      }
      .mixr-toast.mixr-toast-err .mixr-toast-bar { background: rgba(255, 105, 97, 0.85); }
      .mixr-toast.mixr-toast-drain .mixr-toast-bar {
        animation: mixr-toast-drain var(--mixr-toast-ms, 2800ms) linear forwards;
      }
      @keyframes mixr-toast-drain {
        from { transform: scaleX(1); }
        to { transform: scaleX(0); }
      }
    `;
    document.head.appendChild(toastStyleEl);
  }

  function showToast(msg, tone = "live", opts = {}) {
    try {
      const raw = typeof msg === "string" ? msg.trim() : String(msg ?? "").trim();
      if (!raw || !document.body) return;
      const text = raw.replace(/^MIXR:\s*/i, "");
      const duration = opts.duration || (opts.action ? 4800 : 2800);
      ensureToastStyles();
      if (!toastEl || !toastEl.isConnected) {
        toastEl = document.createElement("div");
        toastEl.className = "mixr-toast";
        toastEl.setAttribute("role", "status");
        toastEl.innerHTML = `<span class="mixr-toast-dot"></span><span class="mixr-toast-text"></span><button class="mixr-toast-action" hidden></button><span class="mixr-toast-bar"></span>`;
        document.body.appendChild(toastEl);
      }
      toastEl.classList.toggle("mixr-toast-err", tone === "error");
      toastEl.classList.toggle("mixr-toast-muted", tone === "muted");
      toastEl.style.setProperty("--mixr-toast-ms", `${duration}ms`);
      toastEl.querySelector(".mixr-toast-text").textContent = text;
      const actBtn = toastEl.querySelector(".mixr-toast-action");
      if (opts.action?.label && typeof opts.action.onClick === "function") {
        actBtn.hidden = false;
        actBtn.textContent = opts.action.label;
        actBtn.onclick = () => {
          opts.action.onClick();
          toastEl?.classList.remove("mixr-toast-show", "mixr-toast-drain");
          clearTimeout(toastTimer);
        };
      } else {
        actBtn.hidden = true;
        actBtn.onclick = null;
      }
      toastEl.classList.remove("mixr-toast-show", "mixr-toast-drain");
      void toastEl.offsetWidth;
      toastEl.classList.add("mixr-toast-show", "mixr-toast-drain");
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => {
        toastEl?.classList.remove("mixr-toast-show", "mixr-toast-drain");
      }, duration);
    } catch (e) {
      log("toast failed", e);
    }
  }

  const notify = (msg, isError = false) => showToast(msg, isError ? "error" : "live");
  const say = (msg, isError = false) => notify(`MIXR: ${msg}`, isError);

  // ---------------------------------------------------------------- helpers

  const fmt = (ms) => {
    const s = Math.max(0, Math.round(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const signedPct = (p) => `${p > 0 ? "+" : ""}${p.toFixed(1)}%`;
  const isTrack = (uri) => typeof uri === "string" && uri.startsWith("spotify:track:");
  const state = () => A.getState();
  const posOf = (st) =>
    !st ? 0 : st.positionAsOfTimestamp + (st.isPaused ? 0 : (Date.now() - st.timestamp) * (st.speed || 1));
  const previewActive = () => {
    try {
      return !!M?.isTransitionPreviewActive();
    } catch {
      return false;
    }
  };
  const ref = (item) => item && { uri: item.uri, uid: item.uid, name: item.name, provider: item.provider };
  const mixable = (item) => item && isTrack(item.uri);

  function startClock(fn, ms) {
    try {
      const w = new Worker(
        URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${ms})`], { type: "text/javascript" }))
      );
      w.onmessage = fn;
      return;
    } catch (e) {
      log("worker clock unavailable, falling back to setInterval", e);
    }
    setInterval(fn, ms);
  }

  // ---------------------------------------------------------------- settings & persistence (mixr:*)

  const SETTINGS_KEY = "mixr:settings";
  const HISTORY_KEY = "mixr:history";
  const STATS_KEY = "mixr:stats";
  const NATIVE_KEY = "mixr:native";
  const HISTORY_MAX = 12;

  const DEFAULTS = {
    enabled: true,
    notify: true,
    marker: true,
    beatOnly: false,
  };

  const loadJSON = (key, fallback) => {
    try {
      const v = JSON.parse(S.LocalStorage.get(key) || "null");
      return v && typeof v === "object" ? v : fallback;
    } catch {
      return fallback;
    }
  };
  const saveJSON = (key, v) => {
    try {
      S.LocalStorage.set(key, JSON.stringify(v));
    } catch {}
  };

  const settings = { ...DEFAULTS, ...loadJSON(SETTINGS_KEY, {}) };
  const saveSettings = () => saveJSON(SETTINGS_KEY, settings);
  const history = Array.isArray(loadJSON(HISTORY_KEY, [])) ? loadJSON(HISTORY_KEY, []) : [];
  const stats = { mixes: 0, beatmatched: 0, overlapMs: 0, tempoSum: 0, ...loadJSON(STATS_KEY, {}) };

  // Cover URL cache for backfilling mixr:history rows.
  const coverCache = new Map();
  const coverByTitle = new Map();
  const backfillAttempted = new Set();

  function coverUrlOf(item) {
    const raw = item?.images?.[0]?.url || item?.metadata?.image_url || item?.metadata?.image_small_url || "";
    if (!raw) return "";
    if (raw.startsWith("spotify:image:")) return `https://i.scdn.co/image/${raw.slice("spotify:image:".length)}`;
    return raw;
  }

  function rememberCover(item) {
    if (!item) return "";
    const url = coverUrlOf(item);
    if (!url) return "";
    if (isTrack(item.uri)) {
      coverCache.set(item.uri, url);
      if (coverCache.size > 400) coverCache.delete(coverCache.keys().next().value);
    }
    if (item.name) {
      const k = item.name.toLowerCase().trim();
      coverByTitle.set(k, url);
      if (coverByTitle.size > 400) coverByTitle.delete(coverByTitle.keys().next().value);
    }
    return url;
  }

  function backfillHistoryCovers(onUpdated) {
    const st = state();
    if (st?.item) rememberCover(st.item);
    for (const it of st?.nextItems || []) rememberCover(it);

    let changed = false;
    const missingIds = [];
    const byId = new Map();
    for (const h of history) {
      if (h.toCover) continue;
      const fromCache =
        (h.toUri && coverCache.get(h.toUri)) ||
        (h.to && coverByTitle.get(h.to.toLowerCase().trim())) ||
        "";
      if (fromCache) {
        h.toCover = fromCache;
        changed = true;
      } else if (isTrack(h.toUri) && !backfillAttempted.has(h.toUri)) {
        backfillAttempted.add(h.toUri);
        const id = h.toUri.split(":")[2];
        if (id) {
          missingIds.push(id);
          if (!byId.has(id)) byId.set(id, []);
          byId.get(id).push(h);
        }
      }
    }
    if (changed) {
      saveJSON(HISTORY_KEY, history);
      onUpdated?.();
    }
    if (!missingIds.length || !S.CosmosAsync?.get) return;
    const ids = [...new Set(missingIds)].slice(0, 20);
    S.CosmosAsync.get(`https://api.spotify.com/v1/tracks?ids=${ids.join(",")}`)
      .then((res) => {
        let fetchedAny = false;
        for (const tr of res?.tracks || []) {
          if (!tr?.id) continue;
          const url = tr.album?.images?.[1]?.url || tr.album?.images?.[0]?.url || "";
          if (!url) continue;
          coverCache.set(`spotify:track:${tr.id}`, url);
          for (const row of byId.get(tr.id) || []) {
            row.toCover = url;
            fetchedAny = true;
          }
        }
        if (fetchedAny) {
          saveJSON(HISTORY_KEY, history);
          onUpdated?.();
        }
      })
      .catch(() => {});
  }

  // ---------------------------------------------------------------- audio features (for playlist optimizer)

  async function getAccessToken(refresh = false) {
    if (refresh && S.CosmosAsync) {
      P.Session.accessToken = (await S.CosmosAsync.get("sp://auth/v2/token")).accessToken;
    }
    return P.Session?.accessToken;
  }

  async function fetchAudioFeatures(ids) {
    const out = {};
    const one = async (id) => {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const tok = await getAccessToken(attempt > 0);
          if (!tok) return;
          const res = await fetch(`https://spclient.wg.spotify.com/audio-attributes/v1/audio-features/${id}`, {
            headers: { Authorization: `Bearer ${tok}` },
          });
          if (res.status === 401) continue;
          if (res.ok) {
            out[id] = await res.json();
            return;
          }
        } catch {}
        await new Promise((r) => setTimeout(r, 400));
      }
    };
    for (let i = 0; i < ids.length; i += 10) {
      await Promise.all(ids.slice(i, i + 10).map(one));
    }
    return out;
  }

  function fmtSetDuration(ms) {
    const mins = Math.max(1, Math.round(ms / 60000));
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
  }

  // ---------------------------------------------------------------- playlist optimizer (context menu)

  const AUDIO_ATTRIBUTES_V2 = 222;
  const optimizing = new Set();

  async function loadPlaylistTracks(uri) {
    const contents = await P.PlaylistAPI.getContents(uri, {
      offset: 0,
      limit: 10000,
      filter: "",
      trackExtensions: [AUDIO_ATTRIBUTES_V2],
    });
    const items = (contents.items || []).filter((it) => it.type === "track" && isTrack(it.uri));
    const ids = [...new Set(items.map((it) => it.uri.split(":")[2]))];
    const features = await fetchAudioFeatures(ids);
    return items.map((it) => {
      const id = it.uri.split(":")[2];
      const a = features[id] || {};
      const bpm = it.bpm || a.tempo || null;
      return {
        uri: it.uri,
        title: it.name || "",
        artists: (it.artists || []).map((x) => x.name),
        cam: Core.parseCamelot(it.key?.camelotKey) || Core.camelot(a.key, a.mode),
        bpm,
        energy: a.energy ?? null,
        durationMs: it.duration?.milliseconds ?? it.durationMs ?? (typeof it.duration === "number" ? it.duration : 0),
      };
    });
  }

  async function createOptimizedPlaylist(name, uris) {
    const uri = await P.RootlistAPI.createPlaylist(name, { before: "start" });
    await new Promise((r) => setTimeout(r, 800));
    for (let i = 0; i < uris.length; i += 500) {
      await P.PlaylistAPI.add(uri, uris.slice(i, i + 500), { after: "end" });
    }
    return uri;
  }

  async function optimizePlaylist(uri) {
    if (optimizing.has(uri)) return say("this playlist is already being optimized");
    optimizing.add(uri);
    try {
      const meta = await P.PlaylistAPI.getMetadata(uri);
      say(`optimizing "${meta.name}"…`);
      const tracks = await loadPlaylistTracks(uri);
      if (tracks.length < 3) return say("this playlist needs at least 3 tracks", true);
      const order = await Core.order(tracks);
      const report = Core.check(tracks, order);
      if (!report.complete) return say("could not order every track, nothing was created", true);
      const beforeFlow = Core.scoreOrder(
        tracks,
        tracks.map((_, i) => i)
      );
      const afterFlow = Core.scoreOrder(tracks, order);
      const duration = Core.estimateMixedDurationMs(tracks, order);
      const newName = `MIXR - ${meta.name}`;
      const newUri = await createOptimizedPlaylist(
        newName,
        order.map((i) => tracks[i].uri)
      );
      const noKey = tracks.filter((t) => !t.cam).length;
      log("playlist optimized", {
        name: newName,
        tracks: tracks.length,
        flowBefore: beforeFlow.score,
        flowAfter: afterFlow.score,
        estimatedMixedMs: duration.mixedMs,
        savedMs: duration.savedMs,
        offWheel: report.off,
        noKey,
        newUri,
      });
      say(
        `created "${newName}" · Flow ${beforeFlow.score} → ${afterFlow.score} · ~${fmtSetDuration(duration.mixedMs)} mixed`
      );
      if (P.History && S.URI) P.History.push(S.URI.fromString(newUri).toURLPath(true));
      return { newUri, name: newName, order, tracks, beforeFlow, afterFlow, duration, ...report };
    } catch (e) {
      console.error("[MIXR]", e);
      say(`error: ${e.message}`, true);
    } finally {
      optimizing.delete(uri);
    }
  }

  if (S.ContextMenu && S.URI && P.PlaylistAPI && P.RootlistAPI) {
    S.SVGIcons["mixr"] =
      '<circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2" fill="currentColor"/><path d="M8 1.5v3M14.5 8h-3M8 14.5v-3M1.5 8h3" stroke="currentColor" stroke-width="1.3"/>';
    new S.ContextMenu.Item(
      "MIXR - Optimize Order",
      ([uri]) => optimizePlaylist(uri),
      (uris) => uris.length === 1 && S.URI.isPlaylistV1OrV2(uris[0]),
      "mixr"
    ).register();
  }

  // ---------------------------------------------------------------- account / native engine selection

  const FREE_TYPES = ["free", "open", "shuffle", "free-tier"];
  let account = "unknown";
  const nativeState = { account: "", ...loadJSON(NATIVE_KEY, {}), broken: false };
  const isFree = () => FREE_TYPES.includes(account);

  (async function detectAccount() {
    try {
      const api = P.ProductStateAPI;
      let v = await api?.getValues?.();
      if (!v && api?.productStateApi?.getValues) v = await api.productStateApi.getValues();
      const t = String(v?.type ?? v?.get?.("type") ?? "").toLowerCase();
      if (t) account = t;
    } catch (e) {
      log("could not read account type", e);
    }
    if (account !== "unknown") {
      nativeState.account = account;
      nativeState.broken = false;
      saveJSON(NATIVE_KEY, nativeState);
    }
    log(`account: ${account} · engine: ${engineLabel()}`);
    replan();
  })();

  function useNative() {
    return hasNative && !isFree();
  }

  function engineLabel() {
    if (!hasNative) return "Natural handoff (native engine unavailable in this build)";
    if (isFree()) return "Natural handoff (native overlaps require Premium)";
    return "Native two-stream overlap";
  }

  // ---------------------------------------------------------------- transition signal start-position patch

  const TRANSITION_SIGNAL = "automix-preview"; // Spotify's internal player transition signal name

  function readVarint(bytes, i) {
    let v = 0;
    let mul = 1;
    let b;
    do {
      b = bytes[i++];
      v += (b & 0x7f) * mul;
      mul *= 128;
    } while (b & 0x80);
    return [v, i];
  }
  function writeVarint(v) {
    const out = [];
    v = Math.max(0, Math.floor(v));
    while (v >= 0x80) {
      out.push((v % 128) | 0x80);
      v = Math.floor(v / 128);
    }
    out.push(v);
    return out;
  }
  function patchStartPosition(b64, absMs) {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const out = [];
    let i = 0;
    let patched5 = false;
    let patched6 = false;
    while (i < bytes.length) {
      const start = i;
      const [key, afterKey] = readVarint(bytes, i);
      const field = Math.floor(key / 8);
      const wire = key & 7;
      i = afterKey;
      if (wire === 0) {
        const [, end] = readVarint(bytes, i);
        if (field === 5) {
          out.push(...bytes.slice(start, afterKey), ...writeVarint(absMs));
          patched5 = true;
        } else if (field === 6) {
          out.push(...bytes.slice(start, afterKey), 0);
          patched6 = true;
        } else {
          out.push(...bytes.slice(start, end));
        }
        i = end;
      } else if (wire === 2) {
        const [len, afterLen] = readVarint(bytes, i);
        i = afterLen + len;
        out.push(...bytes.slice(start, i));
      } else if (wire === 1) {
        i += 8;
        out.push(...bytes.slice(start, i));
      } else if (wire === 5) {
        i += 4;
        out.push(...bytes.slice(start, i));
      } else {
        return null;
      }
    }
    if (!patched5 || !patched6) return null;
    let s = "";
    for (const b of out) s += String.fromCharCode(b);
    return btoa(s);
  }

  async function fireNativeTransition(tr, ctxUri, aUri, bUri, startMs) {
    const realSend = A.sendSignal;
    const realPause = A.pause;
    const realActive = previewPlayer.isTransitionPreviewActive;
    A.pause = async () => {};
    previewPlayer.isTransitionPreviewActive = () => false;
    A.sendSignal = function (sig, payload, ...rest) {
      if (sig === TRANSITION_SIGNAL) {
        const patched = patchStartPosition(payload, startMs);
        if (patched) payload = patched;
        else log("could not patch start position; using default lead-in");
      }
      return realSend.call(this, sig, payload, ...rest);
    };
    try {
      await M.playTransitionPreview(tr, ctxUri, aUri, bUri);
    } finally {
      A.sendSignal = realSend;
      A.pause = realPause;
      previewPlayer.isTransitionPreviewActive = realActive;
    }
  }

  // ---------------------------------------------------------------- native transition planning & execution

  const MIN_NATIVE_OVERLAP_MS = 800;
  let session = null;
  let plan = null;
  let planKey = "";
  let planning = false;
  let busy = false;
  let lastReason = "";
  let skippedKey = "";

  const mixAt = (p) => p.ov.startAMs;
  const mixLen = (p) => p.ov.durationMs || 0;

  function evaluateOverlapBeatmatch(ov) {
    const bpmMatch = ov?.bpmA && ov?.bpmB ? analyzeBpmPair(ov.bpmA, ov.bpmB, 8) : null;
    const halfDouble = !!(bpmMatch && bpmMatch.relation !== "direct" && bpmMatch.compatible);
    const isBeatmatched = !!(ov?.isBeatmatched || halfDouble);
    let effectiveTempoPct = 0;
    if (halfDouble) {
      effectiveTempoPct = bpmMatch.pct;
    } else if (ov?.isBeatmatched && ov.speedB) {
      effectiveTempoPct = (ov.speedB - 1) * 100;
    }
    return { isBeatmatched, halfDouble, bpmMatch, effectiveTempoPct };
  }

  function curRef(st) {
    if (!session) return ref(st?.item);
    const q = session.queue;
    const byPending =
      session.pendingIdx != null && q[session.pendingIdx]?.uri === st?.item?.uri ? session.pendingIdx : null;
    return q[byPending ?? session.idx];
  }

  async function ensurePlan(from, to, toIdx, st, inSession) {
    const key = `${from?.uri}|${to?.uid ?? to?.uri}|${toIdx}`;
    if (key === planKey || planning) return;
    planKey = key;
    plan = null;
    if (!isTrack(from?.uri)) return void (lastReason = "Not a music track");
    if (!to) return void (lastReason = "Nothing up next");
    if (!isTrack(to.uri)) return void (lastReason = "Next item is not a song");
    if (to.uri === from.uri) return void (lastReason = "Next track is the same song");
    if (st.repeat === 2) return void (lastReason = "Repeat-one is enabled");
    if (key === skippedKey) return void (lastReason = `Skipping this mix; ${to.name ?? "next song"} plays normally`);
    if (!inSession && !useNative()) return void (lastReason = "Natural handoff");

    planning = true;
    try {
      let tr = null;
      if (hasRecipes) {
        try {
          tr = await M.getAutoTransitionForTrackPair(from.uri, to.uri);
        } catch (e) {
          log("transition lookup failed", e);
        }
      }
      if (planKey !== key) return;
      const ov = tr?.overlap;
      if (!(ov && ov.startAMs > 0)) {
        return void (lastReason = "Natural handoff");
      }

      const evalInfo = evaluateOverlapBeatmatch(ov);
      const ovDur = ov.durationMs || 0;
      const tailMs = st.duration > 0 ? st.duration - ov.startAMs : Infinity;
      if ((ovDur > 0 && ovDur < MIN_NATIVE_OVERLAP_MS) || tailMs < 600) {
        return void (lastReason = "Natural handoff");
      }
      if (settings.beatOnly && !evalInfo.isBeatmatched) {
        return void (lastReason = "Natural handoff (not beat-matched)");
      }

      plan = { key, mode: "native", from, to, toIdx, tr, ov, evalInfo, triggerAt: Math.max(0, ov.startAMs - 1500) };
      lastReason = "";
      log(`planned: "${from.name ?? from.uri}" → "${to.name}" at ${fmt(ov.startAMs)}`, evalInfo);
    } finally {
      planning = false;
    }
  }

  async function fire(st, p) {
    busy = true;
    plan = null;
    planKey = "";
    const ctxUri = session?.ctxUri ?? st.context?.uri ?? p.from.uri;
    if (!session) {
      let upNext = (st.nextItems || []).map(ref);
      try {
        const q = await A.getQueue();
        const fromQueue = [...(q?.queued || []), ...(q?.nextUp || [])].map(ref);
        if (fromQueue[0]?.uid === p.to.uid && fromQueue.length >= upNext.length) upNext = fromQueue;
      } catch {}
      if (upNext[0]?.uid !== p.to.uid) upNext = [p.to, ...upNext];
      session = { ctxUri, queue: [ref(st.item), ...upNext.slice(0, 150)], idx: 0 };
    }
    session.pendingIdx = p.toIdx;
    session.firedAt = Date.now();
    session.settleUntil = Date.now() + 1500;
    session.ov = p.ov;
    session.lastPlan = p;
    session.confirmed = false;
    log(`mixing into "${p.to.name}"`);
    if (settings.notify) notify(`MIXR: Mixing into ${p.to.name ?? "next track"}${tempoLabel(p.ov, p.evalInfo)}`);
    try {
      const startMs = Math.round(posOf(state()) + 120);
      await fireNativeTransition(p.tr, ctxUri, p.from.uri, p.to.uri, startMs);
    } catch (e) {
      log("native transition failed; letting Spotify handle natural handoff", e);
      if (!previewActive()) {
        session = null;
      } else {
        session.pendingIdx = null;
      }
    } finally {
      busy = false;
    }
  }

  function recordMix(p) {
    const ov = p.ov;
    const st = state();
    if (st?.item) rememberCover(st.item);
    for (const it of st?.nextItems || []) rememberCover(it);
    const toItem = st?.nextItems?.find((it) => it?.uri === p.to.uri) || (st?.item?.uri === p.to.uri ? st.item : null);
    const toCover =
      rememberCover(toItem) ||
      coverCache.get(p.to.uri) ||
      (p.to.name ? coverByTitle.get(p.to.name.toLowerCase().trim()) : "") ||
      "";
    const info = p.evalInfo || evaluateOverlapBeatmatch(ov);
    history.unshift({
      at: Date.now(),
      kind: "native",
      from: p.from.name ?? "",
      to: p.to.name ?? "",
      fromUri: p.from.uri ?? "",
      toUri: p.to.uri ?? "",
      toCover,
      beat: info.isBeatmatched,
      relation: info.bpmMatch?.relation || "direct",
      bpmA: ov.bpmA ? Math.round(ov.bpmA) : null,
      bpmB: ov.bpmB ? Math.round(ov.bpmB) : null,
      tempo: Math.round(info.effectiveTempoPct * 10) / 10,
      overlapMs: Math.round(ov.durationMs || 0),
    });
    stats.mixes++;
    if (info.isBeatmatched) stats.beatmatched++;
    stats.overlapMs += ov.durationMs || 0;
    stats.tempoSum += Math.abs(info.effectiveTempoPct);
    history.length = Math.min(history.length, HISTORY_MAX);
    saveJSON(HISTORY_KEY, history);
    saveJSON(STATS_KEY, stats);
  }

  // ---------------------------------------------------------------- Now Playing View sync

  const DEBUG_NPV_KEY = "mixr:debugNpv";
  let npvSyncTimer = null;
  let npvRetryTimer = null;
  let npvToggleTimer = null;
  let npvCheckTimer = null;
  let npvSyncedUri = "";

  function isNpvDebugEnabled() {
    try {
      const v = S.LocalStorage.get(DEBUG_NPV_KEY) ?? window.localStorage?.getItem?.(DEBUG_NPV_KEY);
      return v === "1" || v === "true";
    } catch {
      return false;
    }
  }

  function debugNpvLog(outcome) {
    if (isNpvDebugEnabled()) log("syncNowPlayingView", outcome);
  }

  function findNpvPanel() {
    return (
      document.querySelector('[data-testid="NPV_Panel_OpenDiv"]') ||
      document.querySelector('aside[aria-label*="Now Playing" i]') ||
      document.querySelector(".Root__right-sidebar aside")
    );
  }

  function findNpvButton() {
    const buttons = document.querySelectorAll("button");
    let coverFallback = null;
    for (const btn of buttons) {
      const label = (btn.getAttribute("aria-label") || "").trim();
      if (!/^(show |hide )?now playing view$/i.test(label)) continue;
      if (btn.getAttribute("data-testid") === "cover-art-button") {
        if (!coverFallback) coverFallback = btn;
        continue;
      }
      return btn;
    }
    return coverFallback;
  }

  function isNpvStuck(panel, st) {
    if (!panel || !st?.item?.name) return false;
    const text = (panel.textContent || "").toLowerCase();
    if (text.includes("find something to play")) return true;
    const title = st.item.name.toLowerCase().trim();
    if (title && text.includes(title)) return false;
    const hasCover = !!panel.querySelector('img[src*="scdn.co"], [data-testid="cover-art-image"]');
    const hasTrackTitle = !!panel.querySelector(
      '[data-testid="context-item-info-title"], [data-testid="npv-track-title"], a[href*="/track/"]'
    );
    return !hasCover && !hasTrackTitle;
  }

  function syncNowPlayingView() {
    const st = state();
    if (!st?.item || !isTrack(st.item.uri)) return;
    if (npvSyncedUri === st.item.uri) return;

    const panel = findNpvPanel();
    const stuck = !!(panel && isNpvStuck(panel, st));
    const outcome = {
      track: st.item.name ?? st.item.uri,
      stuck,
      btnFound: false,
      clickedClose: false,
      clickedReopen: false,
      stillStuckAfter: false,
    };
    if (!stuck) {
      debugNpvLog(outcome);
      return;
    }

    npvSyncedUri = st.item.uri;

    try {
      const ev = A.getEvents?.();
      if (typeof ev?.emit === "function") ev.emit("update", { data: st });
    } catch (e) {
      log("NPV synthetic update failed", e);
    }

    clearTimeout(npvRetryTimer);
    npvRetryTimer = setTimeout(() => {
      const curSt = state();
      const curPanel = findNpvPanel();
      if (!curSt?.item || !curPanel || !isNpvStuck(curPanel, curSt)) {
        outcome.stillStuckAfter = false;
        debugNpvLog(outcome);
        return;
      }
      const btn = findNpvButton();
      outcome.btnFound = !!btn;
      if (!btn) {
        outcome.stillStuckAfter = true;
        debugNpvLog(outcome);
        return;
      }
      btn.click();
      outcome.clickedClose = true;
      clearTimeout(npvToggleTimer);
      npvToggleTimer = setTimeout(() => {
        const reopen = () => {
          const reopenBtn = findNpvButton();
          if (reopenBtn) {
            const label = (reopenBtn.getAttribute("aria-label") || "").trim();
            if (!/^hide now playing view$/i.test(label)) {
              reopenBtn.click();
              outcome.clickedReopen = true;
            }
          }
          clearTimeout(npvCheckTimer);
          npvCheckTimer = setTimeout(() => {
            const afterSt = state();
            const afterPanel = findNpvPanel();
            outcome.stillStuckAfter = !!(afterSt?.item && afterPanel && isNpvStuck(afterPanel, afterSt));
            debugNpvLog(outcome);
          }, 350);
        };
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(reopen);
        else reopen();
      }, 450);
    }, 250);
  }

  function scheduleNpvSync(delayMs = 550) {
    clearTimeout(npvSyncTimer);
    clearTimeout(npvRetryTimer);
    clearTimeout(npvToggleTimer);
    clearTimeout(npvCheckTimer);
    npvSyncTimer = setTimeout(syncNowPlayingView, delayMs);
  }

  // ---------------------------------------------------------------- leaving live transition session safely

  async function handBack(target, seekMs) {
    if (busy || !session) return;
    busy = true;
    const st = state();
    const ctxUri = session.ctxUri;
    const wasPaused = st?.isPaused;
    try {
      await A.play(
        { uri: ctxUri },
        { featureIdentifier: "playlist", referrerIdentifier: "other" },
        { skipTo: { uri: target.uri, uid: target.uid }, seekTo: Math.max(0, Math.round(seekMs)) }
      );
      if (wasPaused) await A.pause().catch(() => {});
    } catch (e) {
      log("hand-back failed", e);
      try {
        await M.cleanupTransitionPreview();
      } catch {}
    } finally {
      session = null;
      plan = null;
      planKey = "";
      busy = false;
      scheduleNpvSync(600);
    }
  }

  const orig = { seekTo: A.seekTo, skipToNext: A.skipToNext, skipToPrevious: A.skipToPrevious };
  const inSession = () => session && previewActive();

  A.seekTo = function (ms, ...rest) {
    if (inSession()) return handBack(curRef(state()), ms);
    return orig.seekTo.call(this, ms, ...rest);
  };
  A.skipToNext = function (...args) {
    if (inSession()) {
      const st = state();
      const cur = curRef(st);
      const i = session.queue.indexOf(cur);
      const next = session.queue[i + 1];
      if (next && mixable(next)) return handBack(next, 0);
      return handBack(cur, posOf(st)).then(() => orig.skipToNext.apply(A, args));
    }
    return orig.skipToNext.apply(this, args);
  };
  A.skipToPrevious = function (...args) {
    if (inSession()) {
      const st = state();
      const cur = curRef(st);
      const i = session.queue.indexOf(cur);
      const prev = posOf(st) < 3000 && i > 0 ? session.queue[i - 1] : cur;
      return handBack(prev, 0);
    }
    return orig.skipToPrevious.apply(this, args);
  };

  try {
    const ev = A.getEvents?.();
    const origEmit = ev?.emit;
    if (origEmit) {
      ev.emit = function (type, data, ...rest) {
        const r = data?.data?.restrictions ?? data?.restrictions;
        if (session && r) {
          r.canSkipPrevious = true;
          r.canSeek = true;
          r.disallowSkippingPreviousReasons = [];
          r.disallowSeekingReasons = [];
        }
        return origEmit.call(this, type, data, ...rest);
      };
    }
  } catch (e) {
    log("could not patch player events", e);
  }

  // ---------------------------------------------------------------- main engine loop

  function tick() {
    if (busy) return;
    const st = state();
    if (!st?.item) return;
    const now = Date.now();

    if (session) {
      if (now < session.settleUntil) return;
      if (!previewActive()) {
        session = null;
        plan = null;
        planKey = "";
        return;
      }
      if (!session.confirmed) {
        session.confirmed = true;
        if (session.lastPlan) recordMix(session.lastPlan);
      }
      const q = session.queue;
      if (session.pendingIdx != null && st.item.uri === q[session.pendingIdx]?.uri) {
        session.idx = session.pendingIdx;
        session.pendingIdx = null;
        scheduleNpvSync(600);
      }
      const cur = q[session.idx];
      if (st.item.uri !== cur?.uri) {
        if (session.pendingIdx != null && now - session.firedAt > (session.ov?.durationMs || 0) + 20000) {
          session.pendingIdx = null;
        }
        return;
      }
      if (session.pendingIdx != null) return;

      const next = q[session.idx + 1];
      ensurePlan(cur, next, session.idx + 1, st, true);
      const pos = posOf(st);
      if (
        settings.enabled &&
        plan?.mode === "native" &&
        plan.from.uri === cur.uri &&
        !st.isPaused &&
        pos >= plan.triggerAt &&
        pos < Math.min(plan.ov.startAMs + 500, (st.duration || Infinity) - 800)
      ) {
        fire(st, plan);
        return;
      }
      if (pos >= (st.duration || Infinity) - 350) {
        if (next && mixable(next)) handBack(next, 0);
        else handBack(cur, pos);
      }
      return;
    }

    if (previewActive()) return;

    if (st?.item) rememberCover(st.item);
    if (st?.nextItems?.[0]) rememberCover(st.nextItems[0]);

    const cur = ref(st.item);
    ensurePlan(cur, ref(st.nextItems?.[0]), 1, st, false);
    if (!settings.enabled || !plan || st.isPaused || plan.from.uri !== cur.uri) return;
    if (st.nextItems?.[0]?.uid !== plan.to.uid) {
      planKey = "";
      return;
    }
    const pos = posOf(st);
    if (pos >= plan.triggerAt && pos < Math.min(plan.ov.startAMs + 500, (st.duration || Infinity) - 800)) {
      fire(st, plan);
    }
  }

  startClock(tick, 50);

  // ---------------------------------------------------------------- status & descriptions

  function relationTag(relation) {
    if (relation === "double") return " (2×)";
    if (relation === "half") return " (½×)";
    return "";
  }

  function tempoLabel(ov, evalInfo) {
    const info = evalInfo || evaluateOverlapBeatmatch(ov);
    if (!info.isBeatmatched) return "";
    const tag = relationTag(info.bpmMatch?.relation);
    const pct = Math.abs(info.effectiveTempoPct) > 0.1 ? ` (${signedPct(info.effectiveTempoPct)} tempo)` : "";
    return ` · beat-matched${tag}${pct}`;
  }

  function describe(ov, evalInfo) {
    if (!ov) return "";
    const info = evalInfo || evaluateOverlapBeatmatch(ov);
    const bits = [];
    if (ov.durationBars) bits.push(`${ov.durationBars} bars`);
    bits.push(`${(ov.durationMs / 1000).toFixed(1)}s overlap`);
    if (info.isBeatmatched) {
      const tag = relationTag(info.bpmMatch?.relation);
      if (ov.bpmA && ov.bpmB) bits.push(`beat-matched ${Math.round(ov.bpmA)}→${Math.round(ov.bpmB)} BPM${tag}`);
      else bits.push(`beat-matched${tag}`);
      if (Math.abs(info.effectiveTempoPct) > 0.1) bits.push(`${signedPct(info.effectiveTempoPct)} tempo`);
    } else {
      bits.push("native overlap");
    }
    if (ov.startBMs > 1000) bits.push(`enters at ${fmt(ov.startBMs)}`);
    return bits.join(" · ");
  }

  const mixing = () => session?.pendingIdx != null;
  const livePlan = (st = state()) => (plan && st?.item && plan.from.uri === st.item.uri ? plan : null);

  function statusLines() {
    if (!settings.enabled) return ["MIXR is paused", session ? "Finishing current track in mix mode" : "Press Ctrl+Alt+M to resume"];
    if (mixing()) {
      const to = session.queue[session.pendingIdx];
      return [`Mixing into ${to?.name}…`, describe(session.ov, session.lastPlan?.evalInfo)];
    }
    const p = livePlan();
    if (p) {
      const left = mixAt(p) - posOf(state());
      return [`Next mix → ${p.to.name} at ${fmt(mixAt(p))}${left > 0 ? ` (in ${fmt(left)})` : ""}`, describe(p.ov, p.evalInfo)];
    }
    return [lastReason || "Natural handoff", ""];
  }

  // ---------------------------------------------------------------- seek-bar marker & controls

  let markerStyleEl = null;
  let markerEl = null;
  const BAR_SELECTORS = [
    '[data-testid="playback-progressbar"] [data-testid="progress-bar"]',
    ".playback-bar [data-testid='progress-bar']",
    ".playback-bar .progress-bar",
    '[data-testid="playback-progressbar"]',
  ];
  const findBar = () => {
    for (const sel of BAR_SELECTORS) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  };

  function ensureMarkerStyles() {
    if (markerStyleEl) return;
    markerStyleEl = document.createElement("style");
    markerStyleEl.id = "mixr-marker-styles";
    markerStyleEl.textContent = `
      .mixr-marker { position:absolute; top:50%; height:10px; transform:translateY(-50%); pointer-events:none; z-index:2;
        border-radius:999px; min-width:4px;
        background:linear-gradient(90deg, rgba(255,255,255,.82), rgba(255,255,255,.22));
        box-shadow:0 0 10px rgba(255,255,255,.45); }
    `;
    document.head.appendChild(markerStyleEl);
  }

  function paintMarker() {
    if (!settings.marker) {
      if (markerEl) {
        markerEl.remove();
        markerEl = null;
      }
      return;
    }
    ensureMarkerStyles();
    const st = state();
    const p = livePlan(st);
    const dur = st?.duration;
    const bar = settings.enabled && p && dur > 0 && !mixing() ? findBar() : null;
    if (!bar) {
      markerEl?.remove();
      markerEl = null;
      return;
    }
    if (!markerEl || markerEl.parentElement !== bar) {
      markerEl?.remove();
      markerEl = document.createElement("div");
      markerEl.className = "mixr-marker";
      if (getComputedStyle(bar).position === "static") bar.style.position = "relative";
      bar.appendChild(markerEl);
    }
    const start = Math.min(mixAt(p), dur);
    const len = Math.min(mixLen(p), dur - start);
    markerEl.style.left = `${(start / dur) * 100}%`;
    markerEl.style.width = `${(len / dur) * 100}%`;
    markerEl.title = `MIXR mix → ${p.to.name} at ${fmt(start)}`;
  }
  setInterval(paintMarker, 500);

  let playbarBtn = null;

  function setEnabled(on) {
    settings.enabled = !!on;
    saveSettings();
    if (playbarBtn) playbarBtn.active = settings.enabled;
    paintMarker();
  }

  function setSetting(key, value) {
    if (!(key in DEFAULTS)) return false;
    if (key === "enabled") return setEnabled(!!value), true;
    if (typeof DEFAULTS[key] === "boolean") value = !!value;
    else if (typeof DEFAULTS[key] === "number") value = +value || 0;
    else value = String(value);
    settings[key] = value;
    saveSettings();
    if (!["notify", "marker"].includes(key)) replan();
    paintMarker();
    return true;
  }

  const canUnskip = () => !!skippedKey && skippedKey === planKey && !livePlan();

  function replan() {
    if (busy || mixing()) return;
    plan = null;
    planKey = "";
  }

  function mixNow() {
    const st = state();
    const p = livePlan(st);
    if (!settings.enabled || !p || mixing() || busy) return false;
    const target = Math.max(0, mixAt(p) - 4500);
    if (posOf(st) >= target) return false;
    A.seekTo(target);
    return true;
  }

  function skipMix() {
    const p = livePlan();
    if (!p || mixing()) return false;
    skippedKey = p.key;
    plan = null;
    lastReason = `Skipping this mix; ${p.to.name ?? "next song"} plays normally`;
    paintMarker();
    return true;
  }

  function unskipMix() {
    skippedKey = "";
    replan();
  }

  // ---------------------------------------------------------------- keyboard shortcut (Ctrl+Alt+M)

  const isEditableTarget = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
  };

  window.addEventListener(
    "keydown",
    (e) => {
      if (e.repeat) return;
      if (!e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey) return;
      if (e.key?.toLowerCase() !== "m" && e.code !== "KeyM") return;
      if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
      e.preventDefault();
      e.stopPropagation();
      setEnabled(!settings.enabled);
      showToast(settings.enabled ? "MIXR: Live mixing ON" : "MIXR: Live mixing OFF", settings.enabled ? "live" : "muted");
    },
    true
  );

  // ---------------------------------------------------------------- stacked-sleeve editorial modal

  const ICON = `<svg role="img" height="16" width="16" viewBox="0 0 16 16" fill="currentColor"><path d="M1 3.5a.75.75 0 0 1 .75-.75c3.2 0 5.03 2.27 6.25 4.6 1.22-2.33 3.05-4.6 6.25-4.6a.75.75 0 0 1 0 1.5c-2.53 0-3.97 1.9-5.4 4.75 1.43 2.85 2.87 4.75 5.4 4.75a.75.75 0 0 1 0 1.5c-3.2 0-5.03-2.27-6.25-4.6-1.22 2.33-3.05 4.6-6.25 4.6a.75.75 0 0 1 0-1.5c2.53 0 3.97-1.9 5.4-4.75C5.72 6.15 4.28 4.25 1.75 4.25A.75.75 0 0 1 1 3.5z"/></svg>`;

  if (S.Playbar?.Button && S.PopupModal) {
    playbarBtn = new S.Playbar.Button("MIXR", ICON, openPanel, false, settings.enabled);
  }

  const formatLocalTime = (ts) => {
    try {
      return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date(ts));
    } catch {
      return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    }
  };

  function heroModeBadge(p) {
    if (!settings.enabled) return { label: "Paused", cls: "mixr-mode-muted" };
    if (mixing()) {
      const info = session.lastPlan?.evalInfo || evaluateOverlapBeatmatch(session.ov);
      return info.isBeatmatched
        ? { label: "Beat-match", cls: "mixr-mode-beat" }
        : { label: "Native fade", cls: "mixr-mode-native" };
    }
    if (p) {
      const info = p.evalInfo || evaluateOverlapBeatmatch(p.ov);
      return info.isBeatmatched
        ? { label: "Beat-match", cls: "mixr-mode-beat" }
        : { label: "Native fade", cls: "mixr-mode-native" };
    }
    return { label: "Natural handoff", cls: "mixr-mode-muted" };
  }

  function friendlyHeroCopy(st, p) {
    const curName = st?.item?.name || "Nothing playing";
    if (!settings.enabled) {
      return {
        title: curName,
        sub: "Auto-mix is off · Press Ctrl+Alt+M to resume",
      };
    }
    if (mixing()) {
      const to = session.queue[session.pendingIdx];
      return {
        title: `${curName} → ${to?.name || "Up next"}`,
        sub: `Blending seamlessly into ${to?.name || "the next song"}…`,
      };
    }
    if (p) {
      const left = mixAt(p) - posOf(st);
      return {
        title: `${curName} → ${p.to.name}`,
        sub: left > 0 ? `Smooth blend in ${fmt(left)}` : "Smooth blend starting now",
      };
    }
    const nextName = st?.nextItems?.[0]?.name;
    return {
      title: nextName ? `${curName} → ${nextName}` : curName,
      sub: lastReason || "Natural handoff",
    };
  }

  function historyHTML() {
    if (!history.length) {
      return `<li class="mixr-empty">Your recent blends will appear here as songs transition.</li>`;
    }
    return history
      .map((h) => {
        const when = formatLocalTime(h.at);
        const detail = h.beat
          ? `${h.bpmA ?? "?"} → ${h.bpmB ?? "?"} BPM${relationTag(h.relation)}${h.tempo ? ` · ${signedPct(h.tempo)}` : ""}`
          : "Native overlap";
        const thumb = h.toCover
          ? `<img class="mixr-rec-art" src="${esc(h.toCover)}" alt="">`
          : `<div class="mixr-rec-art mixr-rec-ph"></div>`;
        return `<li class="mixr-rec-row">
          ${thumb}
          <div class="mixr-rec-body">
            <div class="mixr-rec-top">
              <span class="mixr-rec-songs"><span>${esc(h.from)}</span> <span class="mixr-rec-arrow">→</span> <b>${esc(h.to)}</b></span>
              <span class="mixr-rec-time">${esc(when)}</span>
            </div>
            <span class="mixr-rec-sub">${esc(detail)}</span>
          </div>
        </li>`;
      })
      .join("");
  }

  function statsLine() {
    if (!stats.mixes) return "";
    const mins = Math.round((stats.overlapMs || 0) / 60000);
    return `${stats.mixes} ${stats.mixes === 1 ? "blend" : "blends"} played${mins > 0 ? ` · ${mins} min of seamless music` : ""}`;
  }

  function openPanel() {
    if (!S.PopupModal) return;
    const root = document.createElement("div");

    const pillToggle = (key, label, hint = "") => `
      <div class="mixr-row">
        <div class="mixr-row-text">
          <label class="mixr-label" for="mixr-${key}">${label}</label>
          ${hint ? `<span class="mixr-hint">${hint}</span>` : ""}
        </div>
        <label class="mixr-switch">
          <input type="checkbox" id="mixr-${key}" data-key="${key}" ${settings[key] ? "checked" : ""}>
          <span class="mixr-slider"></span>
        </label>
      </div>`;

    root.innerHTML = `
      <style>
        .GenericModal:has(.mixr-card),
        .GenericModal__overlay .main-trackCreditsModal-container:has(.mixr-card),
        .main-trackCreditsModal-container:has(.mixr-card),
        .main-embedWidgetGenerator-container:has(.mixr-card),
        .ReactModal__Content:has(.mixr-card),
        [role="dialog"]:has(.mixr-card) {
          background: transparent !important;
          box-shadow: none !important;
          border: none !important;
          outline: none !important;
          width: auto !important;
          min-width: 0 !important;
          max-width: min(520px, 94vw) !important;
          padding: 0 !important;
          overflow: visible !important;
        }
        .GenericModal__overlay:has(.mixr-card) {
          background: rgba(8, 8, 12, 0.56) !important;
          backdrop-filter: blur(8px) !important;
        }
        [role="dialog"]:has(.mixr-card) .main-trackCreditsModal-header,
        .main-trackCreditsModal-container:has(.mixr-card) .main-trackCreditsModal-header {
          display: none !important;
        }
        [role="dialog"]:has(.mixr-card) .main-trackCreditsModal-mainSection,
        .main-trackCreditsModal-container:has(.mixr-card) .main-trackCreditsModal-mainSection {
          padding: 0 !important;
          margin: 0 !important;
          overflow: visible !important;
        }

        .mixr-modal.mixr-card {
          position: relative;
          width: min(444px, 92vw);
          max-height: min(630px, calc(100vh - 64px));
          display: flex;
          flex-direction: column;
          border-radius: 22px;
          background: rgba(16, 16, 22, 0.68);
          backdrop-filter: blur(40px) saturate(185%);
          -webkit-backdrop-filter: blur(40px) saturate(185%);
          border: 1px solid rgba(255, 255, 255, 0.09);
          box-shadow: 0 36px 96px rgba(0, 0, 0, 0.68), inset 0 1px 0 rgba(255, 255, 255, 0.14), inset 0 0 0 0.5px rgba(255, 255, 255, 0.05);
          color: rgba(255, 255, 255, 0.95);
          font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", var(--font-family, sans-serif);
          font-size: 13.5px;
          overflow: hidden;
        }

        /* Widened ambient cover-art bleed */
        .mixr-bg-layer {
          position: absolute;
          inset: -64px;
          z-index: 0;
          pointer-events: none;
          overflow: hidden;
        }
        .mixr-bg-blob {
          position: absolute;
          width: 96%;
          height: 96%;
          background-size: cover;
          background-position: center;
          filter: blur(68px) saturate(200%);
          opacity: 0;
          transition: opacity 0.85s ease;
          will-change: transform, opacity;
        }
        .mixr-bg-a {
          top: -18%;
          left: -18%;
          animation: mixr-drift-a 18s ease-in-out infinite alternate;
        }
        .mixr-bg-b {
          bottom: -20%;
          right: -18%;
          animation: mixr-drift-b 20s ease-in-out infinite alternate;
        }
        .mixr-bg-blob.mixr-bg-on { opacity: 0.56; }
        @keyframes mixr-drift-a {
          from { transform: translate3d(0, 0, 0) scale(1.04); }
          to { transform: translate3d(8%, 6%, 0) scale(1.14); }
        }
        @keyframes mixr-drift-b {
          from { transform: translate3d(0, 0, 0) scale(1.06); }
          to { transform: translate3d(-8%, -6%, 0) scale(1.16); }
        }
        @media (prefers-reduced-motion: reduce) {
          .mixr-bg-a, .mixr-bg-b { animation: none !important; }
        }
        .mixr-bg-scrim {
          position: absolute;
          inset: 0;
          z-index: 1;
          pointer-events: none;
          background: linear-gradient(
            180deg,
            rgba(16, 16, 22, 0.4) 0%,
            rgba(13, 13, 18, 0.72) 52%,
            rgba(10, 10, 14, 0.88) 100%
          );
        }
        .mixr-header, .mixr-tabs-wrap, .mixr-body {
          position: relative;
          z-index: 2;
        }

        /* Header */
        .mixr-header {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 18px 22px 10px;
        }
        .mixr-wordmark {
          font-size: 17px;
          font-weight: 700;
          letter-spacing: -0.01em;
          color: #fff;
        }
        .mixr-header-right {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .mixr-auto-pill {
          display: inline-flex;
          align-items: center;
          gap: 7px;
          padding: 6px 12px;
          border-radius: 999px;
          border: 1px solid rgba(255, 255, 255, 0.22);
          background: rgba(255, 255, 255, 0.16);
          color: #fff;
          font-size: 12px;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.18s ease, border-color 0.18s ease, opacity 0.18s ease;
        }
        .mixr-auto-pill:hover { background: rgba(255, 255, 255, 0.24); }
        .mixr-auto-dot {
          width: 7px;
          height: 7px;
          border-radius: 50%;
          background: #34c759;
          box-shadow: 0 0 8px rgba(52, 199, 89, 0.85);
          transition: background 0.2s ease, box-shadow 0.2s ease;
        }
        .mixr-auto-pill.mixr-auto-off {
          background: rgba(255, 255, 255, 0.08);
          border-color: rgba(255, 255, 255, 0.12);
          color: rgba(255, 255, 255, 0.65);
        }
        .mixr-auto-pill.mixr-auto-off .mixr-auto-dot {
          background: rgba(255, 255, 255, 0.35);
          box-shadow: none;
        }
        .mixr-close {
          width: 30px;
          height: 30px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border-radius: 50%;
          border: 0;
          background: rgba(255, 255, 255, 0.1);
          color: rgba(255, 255, 255, 0.78);
          font-size: 17px;
          line-height: 1;
          cursor: pointer;
          transition: background 0.15s ease, color 0.15s ease;
        }
        .mixr-close:hover { background: rgba(255, 255, 255, 0.2); color: #fff; }

        /* Quiet Apple Music-style underline tabs */
        .mixr-tabs-wrap { padding: 0 22px; }
        .mixr-tabs {
          display: flex;
          align-items: center;
          gap: 20px;
          border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        }
        .mixr-tab {
          position: relative;
          padding: 9px 2px 10px;
          border: 0;
          background: transparent;
          color: rgba(255, 255, 255, 0.48);
          font-size: 13px;
          font-weight: 600;
          letter-spacing: -0.005em;
          cursor: pointer;
          transition: color 0.18s ease;
        }
        .mixr-tab:hover { color: rgba(255, 255, 255, 0.82); }
        .mixr-tab.mixr-tab-active { color: #fff; }
        .mixr-tab::after {
          content: "";
          position: absolute;
          left: 0;
          right: 0;
          bottom: -1px;
          height: 2px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.92);
          opacity: 0;
          transform: scaleX(0.45);
          will-change: transform, opacity;
          transition: opacity 0.22s ease, transform 0.24s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .mixr-tab.mixr-tab-active::after {
          opacity: 1;
          transform: scaleX(1);
        }

        /* Body */
        .mixr-body {
          flex: 1;
          min-height: 0;
          overflow-y: auto;
          padding: 14px 22px 22px;
          scrollbar-width: thin;
          scrollbar-color: rgba(255, 255, 255, 0.16) transparent;
        }
        .mixr-body::-webkit-scrollbar { width: 4px; }
        .mixr-body::-webkit-scrollbar-track { background: transparent; }
        .mixr-body::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.16); border-radius: 999px; }
        .mixr-pane { display: flex; flex-direction: column; gap: 16px; }
        .mixr-pane[hidden] { display: none; }

        /* Stacked-sleeve editorial hero (strictly GPU-composited transform & opacity) */
        .mixr-hero {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 14px;
          padding: 4px 2px 2px;
        }
        .mixr-art-pair {
          position: relative;
          width: 100%;
          height: 170px;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .mixr-blend-ring {
          position: absolute;
          left: 50%;
          top: 50%;
          width: 210px;
          height: 176px;
          border-radius: 50%;
          pointer-events: none;
          z-index: 0;
          background: radial-gradient(
            circle,
            rgba(255, 255, 255, 0.2) 0%,
            rgba(255, 145, 185, 0.13) 40%,
            rgba(140, 195, 255, 0.07) 64%,
            transparent 76%
          );
          transform: translate3d(-50%, -50%, 0) scale(0.9);
          opacity: 0;
          will-change: transform, opacity;
          transition: opacity 0.55s cubic-bezier(0.22, 1, 0.36, 1), transform 0.55s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .mixr-art-pair.mixr-blending .mixr-blend-ring {
          opacity: 1;
          animation: mixr-ring-breathe 2.4s cubic-bezier(0.22, 1, 0.36, 1) infinite;
        }
        @keyframes mixr-ring-breathe {
          0%, 100% { transform: translate3d(-50%, -50%, 0) scale(0.96); opacity: 0.68; }
          50% { transform: translate3d(-50%, -50%, 0) scale(1.08); opacity: 1; }
        }
        .mixr-art-card {
          position: relative;
          border-radius: 18px;
          overflow: hidden;
          background: rgba(255, 255, 255, 0.07);
          will-change: transform, opacity;
          transition: transform 0.55s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.45s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .mixr-art-a {
          z-index: 3;
          width: 152px;
          height: 152px;
          box-shadow: 0 24px 52px rgba(0, 0, 0, 0.58), 0 0 0 1px rgba(255, 255, 255, 0.14);
        }
        .mixr-art-b {
          z-index: 2;
          width: 126px;
          height: 126px;
          border-radius: 15px;
          margin-left: -34px;
          transform: translate3d(0, 7px, 0) scale(0.96);
          opacity: 0.84;
          box-shadow: 0 16px 36px rgba(0, 0, 0, 0.48), 0 0 0 1px rgba(255, 255, 255, 0.1);
        }
        .mixr-art-card::after {
          content: "";
          position: absolute;
          inset: 0;
          border-radius: inherit;
          pointer-events: none;
          box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 0 0 1px rgba(255, 255, 255, 0.12);
          opacity: 0;
          will-change: opacity;
          transition: opacity 0.45s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .mixr-art-card.mixr-art-glow::after { opacity: 1; }
        .mixr-sleeve-sheen {
          position: absolute;
          inset: -20%;
          pointer-events: none;
          z-index: 4;
          background: linear-gradient(115deg, transparent 32%, rgba(255, 255, 255, 0.26) 50%, transparent 68%);
          transform: translate3d(-120%, 0, 0);
          opacity: 0;
          will-change: transform, opacity;
        }
        .mixr-art-pair.mixr-blending .mixr-art-a {
          transform: translate3d(-5px, -2px, 0) scale(0.99);
        }
        .mixr-art-pair.mixr-blending .mixr-art-b {
          transform: translate3d(-4px, 0, 0) scale(1.02);
          opacity: 1;
        }
        .mixr-art-pair.mixr-blending .mixr-sleeve-sheen {
          opacity: 1;
          animation: mixr-sheen-sweep 1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite;
        }
        @keyframes mixr-sheen-sweep {
          0% { transform: translate3d(-120%, 0, 0); opacity: 0; }
          25% { opacity: 0.9; }
          75% { opacity: 0.9; }
          100% { transform: translate3d(120%, 0, 0); opacity: 0; }
        }
        .mixr-art-img {
          width: 100%;
          height: 100%;
          object-fit: cover;
          display: block;
          background: radial-gradient(circle at 35% 30%, rgba(255, 255, 255, 0.16), rgba(255, 255, 255, 0.04));
        }
        @media (prefers-reduced-motion: reduce) {
          .mixr-art-pair.mixr-blending .mixr-blend-ring,
          .mixr-art-pair.mixr-blending .mixr-sleeve-sheen { animation: none !important; opacity: 0 !important; }
          .mixr-art-pair.mixr-blending .mixr-art-a,
          .mixr-art-pair.mixr-blending .mixr-art-b { transform: none !important; }
        }

        .mixr-hero-copy {
          text-align: center;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 3px;
          max-width: 100%;
          padding: 0 4px;
        }
        .mixr-mode-badge {
          display: inline-flex;
          align-items: center;
          gap: 5px;
          padding: 2px 9px;
          border-radius: 999px;
          font-size: 10.5px;
          font-weight: 600;
          letter-spacing: 0.015em;
          background: rgba(255, 255, 255, 0.06);
          border: 1px solid rgba(255, 255, 255, 0.09);
          color: rgba(255, 255, 255, 0.68);
          margin-bottom: 3px;
        }
        .mixr-mode-badge i {
          width: 5px;
          height: 5px;
          border-radius: 50%;
          background: rgba(255, 255, 255, 0.38);
        }
        .mixr-mode-badge.mixr-mode-beat {
          background: rgba(52, 199, 89, 0.11);
          border-color: rgba(52, 199, 89, 0.25);
          color: #86efac;
        }
        .mixr-mode-badge.mixr-mode-beat i {
          background: #34c759;
          box-shadow: 0 0 6px rgba(52, 199, 89, 0.8);
        }
        .mixr-mode-badge.mixr-mode-native {
          background: rgba(125, 211, 252, 0.11);
          border-color: rgba(125, 211, 252, 0.25);
          color: #bae6fd;
        }
        .mixr-mode-badge.mixr-mode-native i {
          background: #7dd3fc;
          box-shadow: 0 0 6px rgba(125, 211, 252, 0.75);
        }
        .mixr-hero-title {
          font-size: 16px;
          font-weight: 700;
          letter-spacing: -0.02em;
          color: #fff;
          line-height: 1.26;
          word-break: break-word;
        }
        .mixr-hero-sub {
          font-size: 12.5px;
          color: rgba(255, 255, 255, 0.62);
          line-height: 1.3;
        }

        .mixr-prog-wrap {
          width: 100%;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .mixr-prog-track {
          position: relative;
          height: 4px;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.14);
          overflow: hidden;
        }
        .mixr-prog-fill {
          position: absolute;
          inset: 0;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.88);
          transform-origin: left center;
          transform: scaleX(0);
          will-change: transform;
          transition: transform 0.25s linear;
        }
        .mixr-prog-zone {
          position: absolute;
          top: 0;
          bottom: 0;
          left: 0;
          width: 0;
          border-radius: 999px;
          background: linear-gradient(90deg, rgba(255, 110, 145, 0.95), rgba(145, 195, 255, 0.95));
          opacity: 0;
          transition: left 0.25s ease, width 0.25s ease, opacity 0.25s ease;
        }
        .mixr-prog-zone.mixr-zone-on { opacity: 1; }
        .mixr-prog-times {
          display: flex;
          justify-content: space-between;
          font-size: 11px;
          color: rgba(255, 255, 255, 0.5);
          font-variant-numeric: tabular-nums;
        }

        .mixr-hero-actions {
          width: 100%;
          display: grid;
          grid-template-columns: 1.25fr 0.75fr;
          gap: 10px;
          margin-top: 2px;
        }
        .mixr-pill-btn {
          padding: 11px 18px;
          border-radius: 999px;
          border: 0;
          font-size: 13.5px;
          font-weight: 600;
          cursor: pointer;
          transition: transform 0.14s ease, background 0.16s ease, opacity 0.16s ease;
        }
        .mixr-pill-btn:active:not(:disabled) { transform: scale(0.97); }
        .mixr-pill-btn:disabled { opacity: 0.36; cursor: not-allowed; }
        .mixr-pill-primary {
          background: rgba(255, 255, 255, 0.94);
          color: #121216;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
        }
        .mixr-pill-primary:hover:not(:disabled) { background: #fff; }
        .mixr-pill-glass {
          background: rgba(255, 255, 255, 0.12);
          color: #fff;
          border: 1px solid rgba(255, 255, 255, 0.14);
        }
        .mixr-pill-glass:hover:not(:disabled) { background: rgba(255, 255, 255, 0.2); }

        /* Settings Tab */
        .mixr-card-group {
          display: flex;
          flex-direction: column;
          padding: 4px 14px;
          border-radius: 16px;
          background: rgba(255, 255, 255, 0.06);
          border: 1px solid rgba(255, 255, 255, 0.09);
        }
        .mixr-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 14px;
          padding: 11px 0;
          border-bottom: 1px solid rgba(255, 255, 255, 0.07);
        }
        .mixr-row:last-child { border-bottom: 0; }
        .mixr-row-text { display: flex; flex-direction: column; gap: 2px; }
        .mixr-label { font-size: 13px; font-weight: 500; color: rgba(255, 255, 255, 0.92); cursor: pointer; }
        .mixr-hint { font-size: 11.5px; color: rgba(255, 255, 255, 0.5); }

        .mixr-switch {
          position: relative;
          display: inline-flex;
          align-items: center;
          width: 42px;
          height: 24px;
          flex: 0 0 auto;
          cursor: pointer;
        }
        .mixr-switch input { position: absolute; opacity: 0; width: 0; height: 0; }
        .mixr-slider {
          position: absolute;
          inset: 0;
          border-radius: 999px;
          background: rgba(255, 255, 255, 0.18);
          transition: background 0.22s ease;
        }
        .mixr-slider::before {
          content: "";
          position: absolute;
          left: 2px;
          top: 2px;
          width: 20px;
          height: 20px;
          border-radius: 50%;
          background: #fff;
          box-shadow: 0 2px 6px rgba(0, 0, 0, 0.32);
          transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1);
        }
        .mixr-switch input:checked + .mixr-slider { background: #34c759; }
        .mixr-switch input:checked + .mixr-slider::before { transform: translateX(18px); }

        .mixr-tip {
          padding: 12px 14px;
          border-radius: 14px;
          background: rgba(255, 255, 255, 0.04);
          color: rgba(255, 255, 255, 0.6);
          font-size: 12px;
          line-height: 1.45;
        }
        .mixr-tip b { color: rgba(255, 255, 255, 0.9); font-weight: 600; }

        /* Recent Tab */
        .mixr-rec-head {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 0 2px;
        }
        .mixr-rec-heading {
          font-size: 13px;
          font-weight: 600;
          color: rgba(255, 255, 255, 0.75);
        }
        .mixr-clear-btn {
          padding: 4px 11px;
          border-radius: 999px;
          border: 0;
          background: rgba(255, 255, 255, 0.1);
          color: rgba(255, 255, 255, 0.78);
          font-size: 11.5px;
          font-weight: 600;
          cursor: pointer;
          transition: background 0.15s ease, color 0.15s ease;
        }
        .mixr-clear-btn:hover:not(:disabled) { background: rgba(255, 105, 97, 0.24); color: #ffb4b0; }
        .mixr-clear-btn:disabled { opacity: 0.3; cursor: default; }

        .mixr-rec-list {
          list-style: none;
          margin: 0;
          padding: 4px 14px;
          border-radius: 16px;
          background: rgba(255, 255, 255, 0.06);
          border: 1px solid rgba(255, 255, 255, 0.09);
          display: flex;
          flex-direction: column;
        }
        .mixr-rec-row {
          display: flex;
          align-items: center;
          gap: 11px;
          padding: 10px 0;
          border-bottom: 1px solid rgba(255, 255, 255, 0.07);
        }
        .mixr-rec-row:last-child { border-bottom: 0; }
        .mixr-rec-art {
          width: 38px;
          height: 38px;
          flex: 0 0 38px;
          border-radius: 8px;
          object-fit: cover;
          background: radial-gradient(circle at 35% 30%, rgba(255, 255, 255, 0.18), rgba(255, 255, 255, 0.05));
          box-shadow: 0 4px 12px rgba(0, 0, 0, 0.28);
        }
        .mixr-rec-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
        .mixr-rec-top { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
        .mixr-rec-songs {
          font-size: 13px;
          color: rgba(255, 255, 255, 0.72);
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .mixr-rec-arrow { color: rgba(255, 255, 255, 0.35); margin: 0 2px; }
        .mixr-rec-songs b { color: #fff; font-weight: 600; }
        .mixr-rec-time {
          flex: 0 0 auto;
          font-size: 11px;
          color: rgba(255, 255, 255, 0.45);
          font-variant-numeric: tabular-nums;
        }
        .mixr-rec-sub {
          font-size: 11.5px;
          color: rgba(255, 255, 255, 0.48);
          font-variant-numeric: tabular-nums;
        }
        .mixr-empty {
          padding: 24px 8px;
          text-align: center;
          color: rgba(255, 255, 255, 0.5);
          font-size: 12.5px;
        }
        .mixr-stats-foot {
          text-align: center;
          font-size: 12px;
          color: rgba(255, 255, 255, 0.48);
        }
      </style>

      <div class="mixr-modal mixr-card">
        <div class="mixr-bg-layer">
          <div class="mixr-bg-blob mixr-bg-a" data-bg-a></div>
          <div class="mixr-bg-blob mixr-bg-b" data-bg-b></div>
        </div>
        <div class="mixr-bg-scrim"></div>

        <div class="mixr-header">
          <span class="mixr-wordmark">MIXR</span>
          <div class="mixr-header-right">
            <button type="button" class="mixr-auto-pill" data-act="auto-toggle" title="Toggle Auto-mix (Ctrl+Alt+M)">
              <i class="mixr-auto-dot"></i><span data-auto-text>Auto-mix</span>
            </button>
            <button type="button" class="mixr-close" data-act="close" aria-label="Close MIXR">×</button>
          </div>
        </div>

        <div class="mixr-tabs-wrap">
          <div class="mixr-tabs" role="tablist">
            <button type="button" class="mixr-tab mixr-tab-active" data-tab="now" role="tab" aria-selected="true">Now</button>
            <button type="button" class="mixr-tab" data-tab="settings" role="tab" aria-selected="false">Settings</button>
            <button type="button" class="mixr-tab" data-tab="recent" role="tab" aria-selected="false">Recent</button>
          </div>
        </div>

        <div class="mixr-body">
          <div class="mixr-pane" data-pane="now">
            <div class="mixr-hero">
              <div class="mixr-art-pair" data-art-pair>
                <div class="mixr-blend-ring" aria-hidden="true"></div>
                <div class="mixr-art-card mixr-art-a" data-art-a-wrap>
                  <img class="mixr-art-img" data-cover-a alt="" hidden>
                  <div class="mixr-art-img" data-ph-a></div>
                  <div class="mixr-sleeve-sheen" aria-hidden="true"></div>
                </div>
                <div class="mixr-art-card mixr-art-b" data-art-b-wrap>
                  <img class="mixr-art-img" data-cover-b alt="" hidden>
                  <div class="mixr-art-img" data-ph-b></div>
                </div>
              </div>

              <div class="mixr-hero-copy">
                <span class="mixr-mode-badge" data-mode-badge><i></i><span data-mode-text>Natural handoff</span></span>
                <div class="mixr-hero-title" data-hero-title>Nothing playing</div>
                <div class="mixr-hero-sub" data-hero-sub>Play a song to start blending</div>
              </div>

              <div class="mixr-prog-wrap">
                <div class="mixr-prog-track">
                  <div class="mixr-prog-fill" data-prog-fill></div>
                  <div class="mixr-prog-zone" data-prog-zone></div>
                </div>
                <div class="mixr-prog-times">
                  <span data-time-cur>0:00</span>
                  <span data-time-dur>0:00</span>
                </div>
              </div>

              <div class="mixr-hero-actions">
                <button type="button" class="mixr-pill-btn mixr-pill-primary" data-act="now">Mix now</button>
                <button type="button" class="mixr-pill-btn mixr-pill-glass" data-act="skip">Skip</button>
              </div>
            </div>
          </div>

          <div class="mixr-pane" data-pane="settings" hidden>
            <div class="mixr-card-group">
              ${pillToggle("beatOnly", "Beat-match only", "Only blend when tempos lock (includes ½× / 2×)")}
              ${pillToggle("notify", "Mix alerts", "Show a brief pill when songs blend")}
              ${pillToggle("marker", "Seek-bar preview", "Highlight the upcoming blend on the progress bar")}
            </div>

            <div class="mixr-tip">Right-click any playlist and choose <b>MIXR - Optimize Order</b> to create a flow-ordered copy tailored for seamless native transitions.</div>
          </div>

          <div class="mixr-pane" data-pane="recent" hidden>
            <div class="mixr-rec-head">
              <span class="mixr-rec-heading">Recent blends</span>
              <button type="button" class="mixr-clear-btn" data-act="clear-history">Clear</button>
            </div>
            <ul class="mixr-rec-list" data-hist></ul>
            <div class="mixr-stats-foot" data-stats></div>
          </div>
        </div>
      </div>`;

    const syncAllInputs = () => {
      root.querySelectorAll("[data-key]").forEach((el) => (el.checked = !!settings[el.dataset.key]));
    };

    root.querySelectorAll("[data-key]").forEach((input) =>
      input.addEventListener("change", () => {
        setSetting(input.dataset.key, input.checked);
        syncAllInputs();
      })
    );

    const tabs = root.querySelectorAll("[data-tab]");
    const panes = root.querySelectorAll("[data-pane]");
    tabs.forEach((btn) =>
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        tabs.forEach((t) => {
          const active = t.dataset.tab === target;
          t.classList.toggle("mixr-tab-active", active);
          t.setAttribute("aria-selected", String(active));
        });
        panes.forEach((p) => {
          p.hidden = p.dataset.pane !== target;
        });
      })
    );

    const btnAuto = root.querySelector('[data-act="auto-toggle"]');
    const autoText = root.querySelector("[data-auto-text]");
    const btnNow = root.querySelector('[data-act="now"]');
    const btnSkip = root.querySelector('[data-act="skip"]');
    const btnClear = root.querySelector('[data-act="clear-history"]');
    root.querySelector('[data-act="close"]')?.addEventListener("click", () => S.PopupModal.hide?.());

    btnAuto.addEventListener("click", () => {
      setEnabled(!settings.enabled);
      showToast(settings.enabled ? "Auto-mix on" : "Auto-mix off", settings.enabled ? "live" : "muted");
    });
    btnNow.addEventListener("click", () => mixNow());
    btnSkip.addEventListener("click", () => (canUnskip() ? unskipMix() : skipMix()));

    const bgA = root.querySelector("[data-bg-a]");
    const bgB = root.querySelector("[data-bg-b]");
    const artPair = root.querySelector("[data-art-pair]");
    const artAWrap = root.querySelector("[data-art-a-wrap]");
    const artBWrap = root.querySelector("[data-art-b-wrap]");
    const coverA = root.querySelector("[data-cover-a]");
    const phA = root.querySelector("[data-ph-a]");
    const coverB = root.querySelector("[data-cover-b]");
    const phB = root.querySelector("[data-ph-b]");
    const heroTitle = root.querySelector("[data-hero-title]");
    const heroSub = root.querySelector("[data-hero-sub]");
    const modeBadgeEl = root.querySelector("[data-mode-badge]");
    const modeTextEl = root.querySelector("[data-mode-text]");
    const progFill = root.querySelector("[data-prog-fill]");
    const progZone = root.querySelector("[data-prog-zone]");
    const timeCur = root.querySelector("[data-time-cur]");
    const timeDur = root.querySelector("[data-time-dur]");
    const histEl = root.querySelector("[data-hist]");
    const statsEl = root.querySelector("[data-stats]");

    let shownHistory = "";
    let shownCoverA = "";
    let shownCoverB = "";
    let shownTitle = "";
    let shownSub = "";
    let shownModeKey = "";
    let shownCurTime = "";
    let shownDurTime = "";
    let shownBlending = null;

    const renderHistory = () => {
      histEl.innerHTML = historyHTML();
      statsEl.textContent = statsLine();
      btnClear.disabled = history.length === 0;
    };

    backfillHistoryCovers(() => renderHistory());

    btnClear.addEventListener("click", () => {
      if (!history.length) return;
      const snapshot = history.slice();
      history.length = 0;
      saveJSON(HISTORY_KEY, history);
      shownHistory = "";
      renderHistory();
      showToast(`Cleared ${snapshot.length} recent ${snapshot.length === 1 ? "blend" : "blends"}`, "muted", {
        action: {
          label: "Undo",
          onClick: () => {
            history.splice(0, history.length, ...snapshot);
            saveJSON(HISTORY_KEY, history);
            shownHistory = "";
            renderHistory();
            showToast("Recent blends restored", "live");
          },
        },
      });
    });

    syncAllInputs();

    const refresh = () => {
      if (!root.isConnected && root.dataset.shown) return clearInterval(timer);
      if (root.isConnected) root.dataset.shown = "1";
      const st = state();
      const p = livePlan(st);
      const dur = st?.duration || 0;
      const pos = posOf(st);

      btnAuto.classList.toggle("mixr-auto-off", !settings.enabled);
      autoText.textContent = settings.enabled ? "Auto-mix" : "Paused";

      const nextItem =
        (p && st?.nextItems?.find((it) => it?.uri === p.to.uri)) ||
        st?.nextItems?.[0] ||
        null;

      const urlA = coverUrlOf(st?.item);
      if (urlA !== shownCoverA) {
        shownCoverA = urlA;
        if (urlA) {
          coverA.src = urlA;
          coverA.hidden = false;
          phA.hidden = true;
          bgA.style.backgroundImage = `url("${urlA.replace(/"/g, '\\"')}")`;
          bgA.classList.add("mixr-bg-on");
        } else {
          coverA.hidden = true;
          phA.hidden = false;
          bgA.style.backgroundImage = "";
          bgA.classList.remove("mixr-bg-on");
        }
      }

      const urlB = coverUrlOf(nextItem);
      if (urlB !== shownCoverB) {
        shownCoverB = urlB;
        if (urlB) {
          coverB.src = urlB;
          coverB.hidden = false;
          phB.hidden = true;
          bgB.style.backgroundImage = `url("${urlB.replace(/"/g, '\\"')}")`;
          bgB.classList.add("mixr-bg-on");
        } else {
          coverB.hidden = true;
          phB.hidden = false;
          bgB.style.backgroundImage = "";
          bgB.classList.remove("mixr-bg-on");
        }
      }

      const activeCue = settings.enabled && (!!p || mixing());
      const isBlendingNow = settings.enabled && mixing();
      artAWrap.classList.toggle("mixr-art-glow", settings.enabled && !!st?.item);
      artBWrap.classList.toggle("mixr-art-glow", activeCue);
      if (isBlendingNow !== shownBlending) {
        shownBlending = isBlendingNow;
        artPair.classList.toggle("mixr-blending", isBlendingNow);
      }

      const mode = heroModeBadge(p);
      const modeKey = `${mode.cls}:${mode.label}`;
      if (modeKey !== shownModeKey) {
        shownModeKey = modeKey;
        modeBadgeEl.className = `mixr-mode-badge ${mode.cls}`;
        modeTextEl.textContent = mode.label;
      }

      const copy = friendlyHeroCopy(st, p);
      if (copy.title !== shownTitle) {
        shownTitle = copy.title;
        heroTitle.textContent = copy.title;
      }
      if (copy.sub !== shownSub) {
        shownSub = copy.sub;
        heroSub.textContent = copy.sub;
      }

      const playRatio = dur > 0 ? clamp(pos / dur, 0, 1) : 0;
      progFill.style.transform = `scaleX(${playRatio.toFixed(4)})`;
      if (p && dur > 0) {
        const startPct = clamp((mixAt(p) / dur) * 100, 0, 100);
        const widthPct = clamp((mixLen(p) / dur) * 100, 2, 100 - startPct);
        progZone.style.left = `${startPct}%`;
        progZone.style.width = `${widthPct}%`;
        progZone.classList.add("mixr-zone-on");
      } else {
        progZone.classList.remove("mixr-zone-on");
      }

      const curTxt = dur > 0 ? fmt(pos) : "0:00";
      const durTxt = dur > 0 ? fmt(dur) : "0:00";
      if (curTxt !== shownCurTime) {
        shownCurTime = curTxt;
        timeCur.textContent = curTxt;
      }
      if (durTxt !== shownDurTime) {
        shownDurTime = durTxt;
        timeDur.textContent = durTxt;
      }

      btnNow.disabled = !settings.enabled || !p || mixing() || pos >= mixAt(p) - 4500;
      const unskip = canUnskip();
      btnSkip.textContent = unskip ? "Undo skip" : "Skip";
      btnSkip.disabled = !(p || unskip) || mixing();

      const stamp = `${history.length}:${history[0]?.at || 0}`;
      if (stamp !== shownHistory) {
        shownHistory = stamp;
        renderHistory();
      }
    };
    const timer = setInterval(refresh, 250);
    refresh();
    S.PopupModal.display({ title: "MIXR", content: root, isLarge: false });
  }

  // ---------------------------------------------------------------- public API

  function status() {
    const st = state();
    const [line1, line2] = statusLines();
    const p = livePlan(st);
    return {
      version: VERSION,
      enabled: settings.enabled,
      line1,
      line2,
      engine: engineLabel(),
      account,
      hasNative,
      hasRecipes,
      item: st?.item ? { uri: st.item.uri, name: st.item.name } : null,
      position: posOf(st),
      duration: st?.duration || 0,
      paused: !!st?.isPaused,
      plan: p
        ? { mode: p.mode, to: p.to, at: mixAt(p), length: mixLen(p), overlap: p.ov || null, description: describe(p.ov, p.evalInfo) }
        : null,
      mixing: mixing(),
      inSession: !!session,
      canUnskip: canUnskip(),
    };
  }

  window.MIXR = {
    version: VERSION,
    defaults: { ...DEFAULTS },
    get settings() {
      return { ...settings };
    },
    set: setSetting,
    setEnabled,
    status,
    mixNow,
    skipMix,
    unskipMix,
    optimizePlaylist,
    analyzeBpmPair,
    core: Core,
    history,
    stats,
    clearHistory() {
      history.length = 0;
      saveJSON(HISTORY_KEY, history);
    },
    resetStats() {
      Object.assign(stats, { mixes: 0, beatmatched: 0, overlapMs: 0, tempoSum: 0 });
      saveJSON(STATS_KEY, stats);
    },
    openPanel,
  };

  window.__mixr = {
    get plan() {
      return plan;
    },
    get session() {
      return session;
    },
    get account() {
      return account;
    },
    get engine() {
      return engineLabel();
    },
    nativeState,
    settings,
    history,
    stats,
    mixNow,
    skipMix,
    optimizePlaylist,
  };

  log(`ready v${VERSION} · engine: ${engineLabel()} · Ctrl+Alt+M to toggle`);
  })();
})();
