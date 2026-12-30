/* « Diffuser » — lecteur web : reproduit côté navigateur les commandes `player_*`
 * du moteur libmpv (et ses événements `player-state`) avec <video> / hls.js.
 *
 * Prend en charge :
 *   - Fichiers locaux (lecture directe, remux HLS, transcodage H.264/SDR) ;
 *   - Sous-titres texte extraits à la volée en WebVTT (synchronisés avec HLS offset) ;
 *   - Chaînes TV en direct & flux AetherFy Vidéo / Musique via /_diffuser/online_play ;
 *   - Égaliseur 10 bandes Web Audio API et filtres d'image (shaders). */
(function () {
  "use strict";
  var D = window.__DIFFUSER__;
  if (!D) return;

  var video = document.createElement("video");
  video.setAttribute("playsinline", "");
  video.setAttribute("webkit-playsinline", "");
  video.crossOrigin = "anonymous";
  video.preload = "auto";
  video.controls = false;
  video.style.cssText = "width:100%;height:100%;display:block;background:#000;object-fit:contain";

  var audioEl = null; // Élément <audio> secondaire (flux en ligne split 1080p)

  var FIT = { contain: "contain", cover: "cover", stretch: "fill", original: "none" };
  var SHADER_CSS = {
    off: "none",
    sharp: "contrast(1.1) saturate(1.06)",
    vivid: "saturate(1.28) contrast(1.08) brightness(1.02)",
    anime: "contrast(1.14) saturate(1.32)"
  };
  var VIDEO_EXT = /\.(mp4|m4v|mkv|webm|mov|avi|ts|m2ts|mts|wmv|flv|mpg|mpeg|ogv)$/i;
  var ONLINE_RE = /^https?:\/\//i;
  var UNSUPPORTED = "Cette fonction n'est pas disponible sur la télé pour l'instant.";
  var OK = function () { return Promise.resolve(null); };

  /* --- État de la lecture en cours ------------------------------------------------------ */
  var token = 0;            // change à chaque (re)chargement : ignore les réponses périmées
  var hasSource = false;
  var wantPlay = false;
  var isVideoFile = false;
  var isOnline = false;
  var onlineAudioOnly = false;
  var onlinePreferredHeight = null;
  var path = "";
  var mode = "direct";      // "direct" | "hls"
  var session = null;       // identifiant de la séance ffmpeg côté PC
  var offset = 0;           // instant du film où commence le flux (HLS)
  var duration = 0;         // durée totale du film (annoncée par le PC)
  var audioTracks = [];     // pistes audio annoncées par le PC
  var audioRank = null;     // piste audio choisie
  var subtitleTracks = [];  // pistes de sous-titres texte annoncées par le PC
  var subtitleId = null;    // piste de sous-titres sélectionnée
  var hls = null;
  var startAt = 0;          // position de départ demandée (reprise de lecture)
  var coalescing = false;   // attente brève : la reprise de lecture suit `player_load`
  var coalesceTimer = 0;
  var pendingSeek = null;   // saut à faire dès que le flux est prêt (temps local à l'élément)
  var restartTimer = 0;
  var lastTick = 0;
  var lastBuffered = 0;
  var warnedAudio = false;
  var warnedVideo = false;
  var degradedReason = null;
  var forceOverride = null;
  var hlsRetries = { network: 0, media: 0 };
  var currentShader = "off";

  /* --- Égaliseur Web Audio API ----------------------------------------------------------- */
  var EQ_FREQS = [62, 115, 250, 450, 630, 1250, 2700, 5300, 7500, 13000];
  var eqState = null;
  var eqNodes = null;
  var eqLoaded = false;

  function ensureEqGraph() {
    if (eqNodes) return eqNodes;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      var ctx = new AC();
      var src = ctx.createMediaElementSource(video);
      var bass = ctx.createBiquadFilter();
      bass.type = "lowshelf";
      bass.frequency.value = 85;
      var clarity = ctx.createBiquadFilter();
      clarity.type = "highshelf";
      clarity.frequency.value = 4200;
      var bands = EQ_FREQS.map(function (f) {
        var b = ctx.createBiquadFilter();
        b.type = "peaking";
        b.frequency.value = f;
        b.Q.value = 1.4;
        return b;
      });
      var prev = src;
      prev.connect(bass);
      prev = bass;
      bands.forEach(function (b) { prev.connect(b); prev = b; });
      prev.connect(clarity);
      clarity.connect(ctx.destination);
      eqNodes = { ctx: ctx, bass: bass, clarity: clarity, bands: bands };
      return eqNodes;
    } catch (e) {
      return null;
    }
  }

  function applyEqConfig(cfg) {
    if (!cfg) return;
    var active = !!cfg.enabled && (
      (cfg.bands && cfg.bands.some(function (g) { return Math.abs(g) > 0.05; })) ||
      Number(cfg.bass_boost) > 0 || Number(cfg.clarity) > 0
    );
    if (!eqNodes && !active) return;
    var g = ensureEqGraph();
    if (!g) return;
    if (g.ctx.state === "suspended") {
      try { g.ctx.resume(); } catch (e) {}
    }
    var on = !!cfg.enabled;
    g.bass.gain.value = on ? (Number(cfg.bass_boost) || 0) * 0.9 : 0;
    g.clarity.gain.value = on ? (Number(cfg.clarity) || 0) * 0.8 : 0;
    g.bands.forEach(function (node, idx) {
      node.gain.value = on && cfg.bands ? (Number(cfg.bands[idx]) || 0) : 0;
    });
  }

  function initEqAndShader() {
    if (eqLoaded) return;
    eqLoaded = true;
    if (window.__TAURI_INTERNALS__ && window.__TAURI_INTERNALS__.invoke) {
      window.__TAURI_INTERNALS__.invoke("get_audio_equalizer_state", {})
        .then(function (st) { eqState = st; if (st && st.config) applyEqConfig(st.config); })
        .catch(function () {});
      window.__TAURI_INTERNALS__.invoke("get_post_shader", {})
        .then(function (sh) {
          if (typeof sh === "string" && SHADER_CSS[sh]) {
            currentShader = sh;
            video.style.filter = SHADER_CSS[sh];
          }
        })
        .catch(function () {});
    }
  }

  function emit(partial) {
    partial.ended = !!partial.ended;
    D.emit("player-state", partial);
  }

  function position() { return offset + (video.currentTime || 0); }

  /* --- Sous-titres WebVTT --------------------------------------------------------------- */
  function clearSubtitles() {
    var existing = video.querySelectorAll("track");
    for (var i = 0; i < existing.length; i++) existing[i].remove();
  }

  function applySubtitle(id) {
    clearSubtitles();
    subtitleId = id;
    if (id === null || id === undefined || isOnline) return;
    var track = null;
    for (var i = 0; i < subtitleTracks.length; i++) {
      if (subtitleTracks[i].id === id) { track = subtitleTracks[i]; break; }
    }
    if (!track || !track.text) return;
    var el = document.createElement("track");
    el.kind = "subtitles";
    el.label = track.title || track.lang || ("Sous-titres " + (track.id + 1));
    if (track.lang) el.srclang = track.lang;
    el.src = "/_diffuser/subtitle?p=" + encodeURIComponent(path) +
      "&stream=" + encodeURIComponent(track.stream_index) +
      "&offset=" + encodeURIComponent(offset || 0);
    el.default = true;
    video.appendChild(el);
    window.requestAnimationFrame(function () {
      for (var j = 0; j < video.textTracks.length; j++) {
        video.textTracks[j].mode = "showing";
      }
    });
  }

  /* --- Synchronisation audio secondaire (flux split 1080p) ------------------------------ */
  function stopSplitAudio() {
    if (!audioEl) return;
    try { audioEl.pause(); } catch (e) {}
    audioEl.removeAttribute("src");
    try { audioEl.load(); } catch (e) {}
  }

  function ensureSplitAudio(src) {
    if (!audioEl) {
      audioEl = document.createElement("audio");
      audioEl.preload = "auto";
    }
    audioEl.volume = video.volume;
    audioEl.muted = video.muted;
    audioEl.playbackRate = video.playbackRate;
    audioEl.src = src;
    try { audioEl.load(); } catch (e) {}
  }

  function syncSplitPlay() {
    if (!audioEl || !audioEl.src) return;
    if (Math.abs((audioEl.currentTime || 0) - (video.currentTime || 0)) > 0.25) {
      try { audioEl.currentTime = video.currentTime || 0; } catch (e) {}
    }
    try {
      var p = audioEl.play();
      if (p && p.catch) p.catch(function () {});
    } catch (e) {}
  }

  function syncSplitPause() {
    if (audioEl && !audioEl.paused) {
      try { audioEl.pause(); } catch (e) {}
    }
  }

  /* --- Ce que ce navigateur sait décoder (envoyé au PC avec chaque demande) ------------- */
  var caps = null;
  function supported(mime) {
    try { if (window.MediaSource && window.MediaSource.isTypeSupported) return window.MediaSource.isTypeSupported(mime); } catch (e) { /* rien */ }
    var r = video.canPlayType(mime);
    return r === "probably" || r === "maybe";
  }
  function detectCaps() {
    if (caps) return caps;
    var hdr = false;
    try { hdr = !!(window.matchMedia && window.matchMedia("(dynamic-range: high)").matches); } catch (e) { /* rien */ }
    var dpr = window.devicePixelRatio || 1;
    var h = Math.round(Math.min(window.screen.width || 1920, window.screen.height || 1080) * dpr);
    // Sur TV connectées (Samsung Tizen, LG webOS), MSE rejette souvent AC-3 / E-AC-3 / FLAC
    // dans les segments fMP4 (bufferAppendError) bien que isTypeSupported réponde true.
    var isSmartTv = /\b(tizen|smart-tv|web0s|webos)\b/i.test(navigator.userAgent || "");
    caps = {
      h264: supported('video/mp4; codecs="avc1.640028"'),
      hevc: supported('video/mp4; codecs="hvc1.1.6.L120.B0"') || supported('video/mp4; codecs="hev1.1.6.L120.B0"'),
      hevc10: supported('video/mp4; codecs="hvc1.2.4.L150.B0"') || supported('video/mp4; codecs="hev1.2.4.L150.B0"'),
      av1: supported('video/mp4; codecs="av01.0.08M.08"'),
      vp9: supported('video/mp4; codecs="vp09.00.10.08"'),
      aac: supported('audio/mp4; codecs="mp4a.40.2"'),
      ac3: !isSmartTv && supported('audio/mp4; codecs="ac-3"'),
      eac3: !isSmartTv && supported('audio/mp4; codecs="ec-3"'),
      opus: supported('audio/mp4; codecs="opus"'),
      mp3: supported('audio/mp4; codecs="mp4a.6B"') || supported('audio/mp4; codecs="mp4a.69"') || supported('audio/mp4; codecs="mp3"'),
      flac: !isSmartTv && (supported('audio/mp4; codecs="fLaC"') || supported('audio/mp4; codecs="flac"')),
      alac: supported('audio/mp4; codecs="alac"'),
      hdr: hdr,
      max_height: Math.max(480, Math.min(2160, h))
    };
    return caps;
  }
  function safeBaselineCaps() {
    var c = detectCaps();
    return {
      h264: true,
      hevc: false,
      hevc10: false,
      av1: false,
      vp9: false,
      aac: true,
      ac3: false,
      eac3: false,
      opus: false,
      mp3: c.mp3,
      flac: false,
      alac: false,
      hdr: false,
      max_height: c.max_height
    };
  }

  /* --- hls.js : chargé à la demande ------------------------------------------------------ */
  var hlsLoading = null;
  function ensureHlsJs() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (hlsLoading) return hlsLoading;
    hlsLoading = new Promise(function (resolve, reject) {
      var s = document.createElement("script");
      s.src = "/_diffuser/hls.min.js";
      s.onload = function () { window.Hls ? resolve(window.Hls) : reject(new Error("hls.js absent")); };
      s.onerror = function () { hlsLoading = null; reject(new Error("hls.js n'a pas pu être chargé")); };
      (document.head || document.documentElement).appendChild(s);
    });
    return hlsLoading;
  }

  /* --- Messages d'erreur ----------------------------------------------------------------- */
  function mediaErrorMessage() {
    var code = video.error && video.error.code;
    if (code === 4) {
      return mode === "direct"
        ? "Ce navigateur ne sait pas lire ce fichier (format ou codec non pris en charge) et la conversion n'est pas disponible. " +
          "Installez ffmpeg : Paramètres → Diffuser → Conversion vidéo."
        : "Ce navigateur ne sait pas lire le flux converti.";
    }
    if (code === 3) return "Le fichier est endommagé ou illisible par ce navigateur.";
    if (code === 2) return "Connexion au PC perdue pendant la lecture.";
    return "Lecture interrompue.";
  }

  /* --- Événements de l'élément <video> → `player-state` ------------------------------- */
  function reportDuration() {
    if (duration > 0) { emit({ duration_seconds: duration }); return; }
    if (isFinite(video.duration)) emit({ duration_seconds: video.duration });
  }
  video.addEventListener("loadedmetadata", function () {
    reportDuration();
    if (pendingSeek !== null) {
      try { video.currentTime = pendingSeek; } catch (e) { /* trop tôt */ }
      pendingSeek = null;
    }
  });
  video.addEventListener("durationchange", function () { if (mode === "direct") reportDuration(); });
  function bufferedEnd() {
    try {
      var t = video.currentTime, b = video.buffered;
      for (var i = 0; i < b.length; i++) if (t >= b.start(i) - 0.25 && t <= b.end(i) + 0.25) return offset + b.end(i);
    } catch (e) { /* aucune plage */ }
    return 0;
  }
  video.addEventListener("timeupdate", function () {
    if (audioEl && audioEl.src && !video.paused) {
      var diff = Math.abs((audioEl.currentTime || 0) - (video.currentTime || 0));
      if (diff > 0.35) {
        try { audioEl.currentTime = video.currentTime || 0; } catch (e) {}
      }
    }
    var now = Date.now();
    if (now - lastTick < 250) return;
    lastTick = now;
    var payload = { position_seconds: position() };
    var buffered = bufferedEnd();
    if (buffered !== lastBuffered) { payload.buffered_seconds = buffered; lastBuffered = buffered; }
    emit(payload);
  });
  video.addEventListener("progress", function () {
    var buffered = bufferedEnd();
    if (buffered !== lastBuffered) { lastBuffered = buffered; emit({ buffered_seconds: buffered }); }
  });
  video.addEventListener("play", function () {
    if (eqNodes && eqNodes.ctx.state === "suspended") {
      try { eqNodes.ctx.resume(); } catch (e) {}
    }
    syncSplitPlay();
    emit({ playing: true });
  });
  video.addEventListener("pause", function () {
    syncSplitPause();
    if (!video.ended && hasSource) emit({ playing: false });
  });
  video.addEventListener("waiting", function () {
    syncSplitPause();
    emit({ buffering: true });
  });
  video.addEventListener("playing", function () {
    syncSplitPlay();
    emit({ buffering: false, playing: true });
  });
  video.addEventListener("canplay", function () { emit({ buffering: false }); });
  video.addEventListener("seeked", function () {
    if (audioEl && audioEl.src) {
      try { audioEl.currentTime = video.currentTime || 0; } catch (e) {}
    }
    emit({ position_seconds: position() });
  });
  video.addEventListener("ended", function () {
    syncSplitPause();
    emit({ ended: true, playing: false, position_seconds: duration > 0 ? duration : position() });
  });
  video.addEventListener("error", function () {
    if (!hasSource || hls) return;
    var code = video.error && video.error.code;
    if (!isOnline && mode === "direct" && (code === 3 || code === 4) && !degradedReason && !forceOverride) {
      forceOverride = "transcode";
      begin(position());
      return;
    }
    emit({ error: mediaErrorMessage(), playing: false, buffering: false });
  });

  /* --- Séance de lecture ---------------------------------------------------------------- */
  function tryPlay() {
    var p;
    try { p = video.play(); } catch (e) { return; }
    if (p && p.catch) {
      p.catch(function (err) {
        if (err && err.name === "NotAllowedError") emit({ playing: false });
      });
    }
  }

  function destroyHls() {
    if (hls) { try { hls.destroy(); } catch (e) { /* rien */ } hls = null; }
  }

  function stopSession(id) {
    if (!id) return;
    try {
      fetch("/_diffuser/play/stop", {
        method: "POST", credentials: "same-origin", keepalive: true,
        headers: { "content-type": "application/json" }, body: JSON.stringify({ session: id })
      }).catch(function () { /* rien */ });
    } catch (e) { /* rien */ }
  }

  function resetVideo() {
    destroyHls();
    stopSplitAudio();
    clearSubtitles();
    try { video.pause(); } catch (e) { /* rien */ }
    video.removeAttribute("src");
    try { video.load(); } catch (e) { /* rien */ }
  }

  function unload() {
    token++;
    window.clearTimeout(coalesceTimer);
    window.clearTimeout(restartTimer);
    coalescing = false;
    stopSession(session);
    session = null;
    wantPlay = false;
    hasSource = false;
    isVideoFile = false;
    isOnline = false;
    onlineAudioOnly = false;
    warnedAudio = false;
    warnedVideo = false;
    degradedReason = null;
    forceOverride = null;
    pendingSeek = null;
    lastBuffered = 0;
    offset = 0;
    duration = 0;
    audioTracks = [];
    audioRank = null;
    subtitleTracks = [];
    subtitleId = null;
    hlsRetries = { network: 0, media: 0 };
    resetVideo();
  }

  function fail(message) {
    emit({ error: message, playing: false, buffering: false });
  }

  function onHlsError(Hls, myToken) {
    return function (evt, data) {
      if (myToken !== token || !data || !data.fatal) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR && hlsRetries.network < 3) {
        hlsRetries.network++;
        window.setTimeout(function () { if (hls && myToken === token) hls.startLoad(); }, 800);
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && hlsRetries.media < 1) {
        hlsRetries.media++;
        if (hls) hls.recoverMediaError();
      } else if (
        data.type === Hls.ErrorTypes.MEDIA_ERROR &&
        !isOnline &&
        !degradedReason &&
        forceOverride !== "transcode"
      ) {
        forceOverride = "transcode";
        if (D.notice) {
          D.notice("Flux incompatible avec le décodeur TV : conversion automatique en cours…", 5000);
        }
        begin(position());
      } else {
        var detail = data.details ? " (" + data.details + ")" : "";
        destroyHls();
        fail("Le flux n'a pas pu être lu" + detail + ".");
      }
    };
  }

  function attachHls(url, myToken, startLocal) {
    ensureHlsJs().then(function (Hls) {
      if (myToken !== token) return;
      if (Hls.isSupported()) {
        var hlsCfg = {
          maxBufferLength: 24,
          maxMaxBufferLength: 48,
          backBufferLength: 20,
          maxBufferHole: 0.5,
          startFragPrefetch: true,
          enableWorker: true,
          manifestLoadingMaxRetry: 3,
          manifestLoadingTimeOut: 40000,
          levelLoadingTimeOut: 25000,
          fragLoadingMaxRetry: 4,
          fragLoadingTimeOut: 25000
        };
        if (typeof startLocal === "number" && startLocal > 0.3) {
          hlsCfg.startPosition = startLocal;
        }
        hls = new Hls(hlsCfg);
        hls.on(Hls.Events.ERROR, onHlsError(Hls, myToken));
        hls.on(Hls.Events.MANIFEST_PARSED, function () {
          if (myToken === token && wantPlay) tryPlay();
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        pendingSeek = (typeof startLocal === "number" && startLocal > 0.3) ? startLocal : null;
        video.src = url;
      } else {
        fail("Ce navigateur ne sait pas lire le flux HLS.");
        return;
      }
      tryPlay();
    }, function (err) { if (myToken === token) fail(String(err && err.message || err)); });
  }

  function describe(resp) {
    if (resp.degraded === "ffmpeg-missing") {
      D.notice("ffmpeg n'est pas installé : lecture directe uniquement (certains films n'auront ni son ni image). " +
        "Installez-le dans Paramètres → Diffuser → Conversion vidéo.", 12000);
    } else if (resp.mode === "hls" && resp.reasons && resp.reasons.length) {
      var hasAudioReason = resp.reasons.some(function (r) { return r.indexOf("audio ") === 0; });
      var prefix = resp.transcode ? "Conversion vidéo automatique : " : hasAudioReason ? "Conversion audio automatique : " : "Adaptation du flux : ";
      D.notice(prefix + resp.reasons.join(" ; ") + ".", 6000);
    }
  }

  function beginOnline(start) {
    var myToken = ++token;
    emit({ buffering: true });
    destroyHls();
    stopSplitAudio();
    fetch("/_diffuser/online_play", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        url: path,
        audio_only: onlineAudioOnly,
        height: onlinePreferredHeight
      })
    }).then(function (res) {
      return res.json().then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
    }).then(function (r) {
      if (myToken !== token) return;
      if (!r.ok) {
        fail((r.data && r.data.message) || "Impossible de lire ce flux en ligne.");
        return;
      }
      var d = r.data || {};
      mode = d.is_hls ? "hls" : "direct";
      offset = 0;
      pendingSeek = (mediaMode !== "tv" && start > 0.3) ? start : null;
      if (d.is_hls || d.kind === "hls") {
        attachHls(d.url, myToken);
      } else if (d.kind === "split" && d.audio_url) {
        ensureSplitAudio(d.audio_url);
        video.src = d.url;
        try { video.load(); } catch (e) {}
        tryPlay();
      } else {
        video.src = d.url;
        try { video.load(); } catch (e) {}
        tryPlay();
      }
    }, function () {
      if (myToken === token) fail("Connexion au PC perdue.");
    });
  }

  function begin(start, opts) {
    initEqAndShader();
    if (isOnline) {
      beginOnline(start || 0);
      return;
    }
    opts = opts || {};
    var myToken = ++token;
    emit({ buffering: true });
    var previous = session;
    session = null;
    pendingSeek = null;
    lastBuffered = 0;
    try { if (!video.paused) video.pause(); } catch (e) {}
    destroyHls();
    var reqCaps = forceOverride === "transcode" ? safeBaselineCaps() : detectCaps();
    var body = { path: path, caps: reqCaps, start: start > 0.5 ? start : 0, session: previous || undefined };
    var wanted = opts.audio !== undefined ? opts.audio : audioRank;
    if (wanted !== null && wanted !== undefined) body.audio = wanted;
    var force = forceOverride || new URLSearchParams(window.location.search).get("force");
    if (force) body.force = force;
    fetch("/_diffuser/play", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" }, body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
    }).then(function (r) {
      if (myToken !== token) { if (r.ok && r.data.session) stopSession(r.data.session); return; }
      if (!r.ok) {
        var msg = r.data && r.data.message;
        if (r.status === 401) { fail("Session expirée : rechargez la page."); return; }
        fail(msg || "Impossible de préparer la lecture de ce fichier.");
        return;
      }
      apply(r.data, start, myToken);
    }, function () { if (myToken === token) fail("Connexion au PC perdue."); });
  }

  function apply(resp, requestedStart, myToken) {
    mode = resp.mode;
    degradedReason = resp.degraded || null;
    session = resp.session || null;
    offset = resp.offset || 0;
    if (resp.duration > 0) duration = resp.duration;
    audioTracks = resp.audio || [];
    audioRank = null;
    for (var i = 0; i < audioTracks.length; i++) if (audioTracks[i].selected) audioRank = audioTracks[i].id;
    subtitleTracks = resp.subtitles || [];
    if (subtitleId !== null) applySubtitle(subtitleId);
    describe(resp);
    reportDuration();
    var local = requestedStart - offset;
    pendingSeek = null;
    if (mode === "direct") {
      pendingSeek = local > 0.3 ? local : null;
      video.src = resp.url;
      try { video.load(); } catch (e) { /* rien */ }
      tryPlay();
    } else {
      attachHls(resp.url, myToken, local);
    }
  }

  function load(p, mediaMode) {
    unload();
    hasSource = true;
    wantPlay = true;
    path = p;
    isOnline = ONLINE_RE.test(p);
    onlineAudioOnly = mediaMode === "audio";
    isVideoFile = !onlineAudioOnly && (isOnline || VIDEO_EXT.test(p));
    startAt = 0;
    coalescing = true;
    var myToken = token;
    coalesceTimer = window.setTimeout(function () {
      if (myToken !== token) return;
      coalescing = false;
      begin(startAt);
    }, 240);
    window.setTimeout(function () {
      if (myToken === token && hasSource && isVideoFile && !video.parentNode && D.stale) D.stale();
    }, 4500);
  }

  function seekableEnd() {
    try { var s = video.seekable; return s.length ? s.end(s.length - 1) : 0; } catch (e) { return 0; }
  }

  function seekTo(seconds) {
    var target = Math.max(0, Number(seconds) || 0);
    if (duration > 0) target = Math.min(target, duration);
    if (coalescing) { startAt = target; return; }
    if (isOnline || mode === "direct") {
      if (video.readyState === 0) { pendingSeek = target; return; }
      try { video.currentTime = target; } catch (e) { pendingSeek = target; }
      if (audioEl && audioEl.src) { try { audioEl.currentTime = target; } catch (e) {} }
      emit({ position_seconds: target });
      return;
    }
    var local = target - offset;
    if (local >= 0 && local <= seekableEnd() - 0.6) {
      try { video.currentTime = local; } catch (e) { /* rien */ }
      emit({ position_seconds: target });
      return;
    }
    emit({ position_seconds: target, buffering: true });
    window.clearTimeout(restartTimer);
    var myToken = token;
    restartTimer = window.setTimeout(function () { if (myToken === token) begin(target); }, 250);
  }

  /* --- Contrôle ---------------------------------------------------------------------------- */
  function trackList() {
    return audioTracks.map(function (a) {
      var parts = [];
      if (a.codec) parts.push(String(a.codec).toUpperCase());
      if (a.channels) parts.push(a.channels > 2 ? (a.channels - 1) + ".1" : a.channels === 1 ? "mono" : "stéréo");
      return { id: a.id, lang: a.lang || null, title: a.title || parts.join(" "), selected: a.id === audioRank };
    });
  }

  function subtitleTrackList() {
    return subtitleTracks.map(function (s) {
      var label = s.title || (s.lang ? s.lang.toUpperCase() : ("Piste " + (s.id + 1)));
      if (s.forced) label += " (Forcé)";
      return { id: s.id, lang: s.lang || null, title: label, selected: s.id === subtitleId };
    });
  }

  function command(cmd, a) {
    switch (cmd) {
      case "player_load": load(String(a.path || ""), null); return OK();
      case "player_load_mode": load(String(a.path || ""), String(a.mode || "")); return OK();
      case "player_load_url": load(String(a.url || ""), null); return OK();
      case "player_load_url_audio": load(String(a.url || ""), "audio"); return OK();
      case "player_load_url_quality":
        onlinePreferredHeight = (a && a.height !== undefined && a.height !== null) ? Number(a.height) : null;
        if (a && a.url) path = String(a.url);
        if (hasSource && isOnline) {
          wantPlay = !video.paused || wantPlay;
          begin(position());
        }
        return OK();
      case "player_set_preferred_quality":
        onlinePreferredHeight = (a && a.height !== undefined && a.height !== null) ? Number(a.height) : null;
        return undefined; // aussi mémorisé sur le PC
      case "player_stop":
      case "player_unload": unload(); emit({ playing: false, buffering: false }); return OK();
      case "player_set_paused":
        wantPlay = !a.paused;
        if (a.paused) {
          try { video.pause(); } catch (e) {}
          syncSplitPause();
        } else {
          tryPlay();
        }
        return OK();
      case "player_seek": seekTo(a.seconds); return OK();
      case "player_set_volume": {
        var v = Number(a.volume);
        if (v > 1) v = v / 100;
        var clamped = Math.min(1, Math.max(0, isNaN(v) ? 1 : v));
        video.volume = clamped;
        if (audioEl) audioEl.volume = clamped;
        return OK();
      }
      case "player_set_muted":
        video.muted = !!a.muted;
        if (audioEl) audioEl.muted = !!a.muted;
        return OK();
      case "player_set_rate": {
        var rt = Math.min(4, Math.max(0.25, Number(a.rate) || 1));
        video.playbackRate = rt;
        if (audioEl) audioEl.playbackRate = rt;
        return OK();
      }
      case "player_set_display_mode": video.style.objectFit = FIT[a.mode] || "contain"; return OK();
      case "player_list_tracks": return Promise.resolve({ audio: trackList(), subtitles: subtitleTrackList() });
      case "player_set_audio_track": {
        var rank = Number(a.trackId);
        if (!isOnline && hasSource && rank !== audioRank && audioTracks.some(function (t) { return t.id === rank; })) {
          var switchPos = position();
          wantPlay = !video.paused || wantPlay;
          begin(switchPos, { audio: rank });
        }
        return OK();
      }
      case "player_set_subtitle_track":
        applySubtitle(a.trackId === undefined || a.trackId === null ? null : Number(a.trackId));
        return OK();
      case "player_attach_surface":
      case "player_resize_surface":
      case "player_ack_frame":
      case "player_redraw":
      case "player_set_render_scale":
      case "player_preview_audio_effects":
      case "player_prefetch": return OK();
      case "player_list_qualities":
      case "player_find_trailer":
      case "player_search_trailers": return undefined; // transmis au PC
      case "player_capture_screenshot":
      case "player_pull_frame":
      case "player_extract_media": return Promise.reject(UNSUPPORTED);
      default: return undefined;
    }
  }

  var NO_OP = { close_player_window: 1, update_activity: 1, clear_activity: 1, player_set_paused: 0 };

  D.register(function (cmd, args) {
    if (NO_OP[cmd] === 1) return OK();
    if (cmd === "get_post_shader") return Promise.resolve(currentShader);
    if (cmd === "set_post_shader") {
      var preset = String((args && args.preset) || "off");
      currentShader = SHADER_CSS[preset] ? preset : "off";
      video.style.filter = SHADER_CSS[currentShader];
      D.emit("post-shader-changed", currentShader);
      return OK();
    }
    if (cmd === "apply_audio_equalizer" && args && args.config) {
      applyEqConfig(args.config);
      if (eqState) {
        eqState = Object.assign({}, eqState, {
          active_profile_id: args.activeProfileId || eqState.active_profile_id,
          config: args.config
        });
        D.emit("audio-equalizer-changed", eqState);
        return Promise.resolve(eqState);
      }
      return OK();
    }
    if (cmd === "select_audio_equalizer_profile" && eqState && args && args.profileId) {
      var allProfiles = (eqState.builtin_presets || []).concat(eqState.custom_profiles || []);
      var found = allProfiles.find(function (p) { return p.id === args.profileId; });
      if (found) {
        applyEqConfig(found.config);
        eqState = Object.assign({}, eqState, { active_profile_id: found.id, config: found.config });
        D.emit("audio-equalizer-changed", eqState);
      }
      return Promise.resolve(eqState);
    }
    return cmd.indexOf("player_") === 0 ? command(cmd, args) : undefined;
  });

  // Diagnostic : piste audio muette (direct ou HLS avec codec copié refusé) ou vidéo illisible.
  window.setInterval(function () {
    if (!hasSource || video.paused || video.currentTime < 2.5 || isOnline) return;
    if (!warnedAudio && !video.muted && video.volume > 0 && audioTracks.length > 0 &&
        typeof video.webkitAudioDecodedByteCount === "number" && video.webkitAudioDecodedByteCount === 0) {
      warnedAudio = true;
      if (mode === "hls" && !degradedReason && forceOverride !== "transcode") {
        forceOverride = "transcode";
        begin(position());
        return;
      }
      D.notice("Pas de son : ce navigateur ne sait pas décoder la piste audio de ce fichier. " +
        "Installez ffmpeg (Paramètres → Diffuser → Conversion vidéo) pour la convertir automatiquement.", 12000);
    }
    if (mode === "direct" && !warnedVideo && isVideoFile && video.readyState >= 2 && video.videoWidth === 0) {
      warnedVideo = true;
      if (!degradedReason && !forceOverride) {
        forceOverride = "transcode";
        begin(position());
        return;
      }
      emit({ error: "Ce navigateur ne sait pas décoder la vidéo de ce fichier (H.265 ?). " +
        "Installez ffmpeg (Paramètres → Diffuser → Conversion vidéo) pour la convertir automatiquement.", playing: false });
    }
  }, 1500);

  /* --- Pont avec l'interface (PlayerSurface) et la navigation ---------------------------- */
  window.__DIFFUSER_PLAYER__ = {
    element: video,
    attach: function (host) {
      host.appendChild(video);
      if (hasSource && wantPlay && video.src) tryPlay();
      return function () { if (video.parentNode === host) host.removeChild(video); };
    },
    setFit: function (m) { video.style.objectFit = FIT[m] || "contain"; },
    isActive: function () { return hasSource && !!video.parentNode; },
    isPaused: function () { return video.paused; },
    togglePlay: function () {
      if (video.paused) { wantPlay = true; tryPlay(); } else { wantPlay = false; video.pause(); }
    },
    seekBy: function (delta) { seekTo(position() + delta); }
  };
  window.addEventListener("pagehide", function () { stopSession(session); });
})();
