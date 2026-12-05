/* « Diffuser » — lecteur web : reproduit côté navigateur les commandes `player_*`
 * du moteur libmpv (et ses événements `player-state`) avec un élément <video>.
 * L'interface du lecteur (barre de contrôle, file de lecture, reprise, « Vu »,
 * choix de la piste audio…) est donc EXACTEMENT celle du logiciel : elle ne sait pas
 * qu'elle parle à un navigateur.
 *
 * Pour chaque fichier, le PC décide (d'après ce que CE navigateur sait décoder) :
 *   - lecture directe : le fichier tel quel (MP4 / WebM compatibles) ;
 *   - remux HLS : vidéo recopiée, audio converti en AAC si besoin (MKV, AC3, DTS…) ;
 *   - transcodage HLS : vidéo ré-encodée en H.264 (H.265 sans décodeur, HDR → SDR…). */
(function () {
  "use strict";
  var D = window.__DIFFUSER__;
  if (!D) return;

  var video = document.createElement("video");
  video.setAttribute("playsinline", "");
  video.setAttribute("webkit-playsinline", "");
  video.preload = "auto";
  video.controls = false;
  video.style.cssText = "width:100%;height:100%;display:block;background:#000;object-fit:contain";

  var FIT = { contain: "contain", cover: "cover", stretch: "fill", original: "none" };
  var VIDEO_EXT = /\.(mp4|m4v|mkv|webm|mov|avi|ts|m2ts|mts|mpg|mpeg|ogv)$/i;
  var UNSUPPORTED = "Cette fonction n'est pas disponible sur la télé pour l'instant.";
  var OK = function () { return Promise.resolve(null); };

  /* --- État de la lecture en cours ------------------------------------------------------ */
  var token = 0;            // change à chaque (re)chargement : ignore les réponses périmées
  var hasSource = false;
  var wantPlay = false;
  var isVideoFile = false;
  var path = "";
  var mode = "direct";      // "direct" | "hls"
  var session = null;       // identifiant de la séance ffmpeg côté PC
  var offset = 0;           // instant du film où commence le flux (HLS)
  var duration = 0;         // durée totale du film (annoncée par le PC)
  var audioTracks = [];     // pistes audio annoncées par le PC
  var audioRank = null;     // piste audio choisie
  var hls = null;
  var startAt = 0;          // position de départ demandée (reprise de lecture)
  var coalescing = false;   // petite attente : la reprise de lecture arrive juste après `player_load`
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

  function emit(partial) {
    partial.ended = !!partial.ended;
    D.emit("player-state", partial);
  }

  function position() { return offset + (video.currentTime || 0); }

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
    caps = {
      h264: supported('video/mp4; codecs="avc1.640028"'),
      hevc: supported('video/mp4; codecs="hvc1.1.6.L120.B0"') || supported('video/mp4; codecs="hev1.1.6.L120.B0"'),
      hevc10: supported('video/mp4; codecs="hvc1.2.4.L150.B0"') || supported('video/mp4; codecs="hev1.2.4.L150.B0"'),
      av1: supported('video/mp4; codecs="av01.0.08M.08"'),
      vp9: supported('video/mp4; codecs="vp09.00.10.08"'),
      aac: supported('audio/mp4; codecs="mp4a.40.2"'),
      ac3: supported('audio/mp4; codecs="ac-3"'),
      eac3: supported('audio/mp4; codecs="ec-3"'),
      opus: supported('audio/mp4; codecs="opus"'),
      mp3: supported('audio/mp4; codecs="mp4a.6B"') || supported('audio/mp4; codecs="mp4a.69"') || supported('audio/mp4; codecs="mp3"'),
      flac: supported('audio/mp4; codecs="fLaC"') || supported('audio/mp4; codecs="flac"'),
      hdr: hdr,
      max_height: Math.max(480, Math.min(2160, h))
    };
    return caps;
  }

  /* --- hls.js : chargé à la demande (navigateurs sans HLS natif) ------------------------ */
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
  video.addEventListener("play", function () { emit({ playing: true }); });
  video.addEventListener("pause", function () { if (!video.ended && hasSource) emit({ playing: false }); });
  video.addEventListener("waiting", function () { emit({ buffering: true }); });
  video.addEventListener("playing", function () { emit({ buffering: false, playing: true }); });
  video.addEventListener("canplay", function () { emit({ buffering: false }); });
  video.addEventListener("seeked", function () { emit({ position_seconds: position() }); });
  video.addEventListener("ended", function () {
    emit({ ended: true, playing: false, position_seconds: duration > 0 ? duration : position() });
  });
  video.addEventListener("error", function () {
    if (!hasSource || hls) return; // avec hls.js, les erreurs passent par son gestionnaire
    var code = video.error && video.error.code;
    if (mode === "direct" && (code === 3 || code === 4) && !degradedReason && !forceOverride) {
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
        // Lecture automatique refusée (aucune touche pressée sur cette page) : l'interface
        // affiche « pause », un appui sur OK relance la lecture.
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
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && hlsRetries.media < 2) {
        hlsRetries.media++;
        if (hls) hls.recoverMediaError();
      } else {
        var detail = data.details ? " (" + data.details + ")" : "";
        destroyHls();
        fail("Lecture impossible : le flux converti n'a pas pu être lu" + detail + ".");
      }
    };
  }

  function attachHls(url, myToken) {
    ensureHlsJs().then(function (Hls) {
      if (myToken !== token) return;
      if (Hls.isSupported()) {
        hls = new Hls({
          maxBufferLength: 40,
          backBufferLength: 30,
          enableWorker: true,
          manifestLoadingMaxRetry: 2,
          manifestLoadingTimeOut: 45000,
          fragLoadingMaxRetry: 3,
          fragLoadingTimeOut: 35000
        });
        hls.on(Hls.Events.ERROR, onHlsError(Hls, myToken));
        hls.on(Hls.Events.MANIFEST_PARSED, function () {
          if (myToken === token && wantPlay) tryPlay();
        });
        hls.loadSource(url);
        hls.attachMedia(video);
      } else if (video.canPlayType("application/vnd.apple.mpegurl")) {
        video.src = url; // HLS natif (Safari, certaines télés)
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

  // Demande au PC comment lire le fichier, puis démarre le flux.
  function begin(start, opts) {
    opts = opts || {};
    var myToken = ++token;
    emit({ buffering: true });
    var previous = session;
    session = null;
    destroyHls();
    var body = { path: path, caps: detectCaps(), start: start > 0.5 ? start : 0, session: previous || undefined };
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
    describe(resp);
    reportDuration();
    var local = requestedStart - offset;
    pendingSeek = local > 0.3 ? local : null;
    if (mode === "direct") {
      video.src = resp.url;
      try { video.load(); } catch (e) { /* rien */ }
      tryPlay();
    } else {
      attachHls(resp.url, myToken);
    }
  }

  function load(p) {
    unload();
    hasSource = true;
    wantPlay = true;
    path = p;
    isVideoFile = VIDEO_EXT.test(p);
    startAt = 0;
    // La reprise de lecture (`player_seek`) suit `player_load` de quelques ms : on attend un
    // instant pour démarrer directement à la bonne position (une seule séance ffmpeg).
    coalescing = true;
    var myToken = token;
    coalesceTimer = window.setTimeout(function () {
      if (myToken !== token) return;
      coalescing = false;
      begin(startAt);
    }, 180);
    // Une vidéo démarrée sans surface d'affichage = interface du PC antérieure à ce lecteur
    // (build non reconstruit) : on le dit au lieu de laisser un écran noir.
    window.setTimeout(function () {
      if (myToken === token && hasSource && isVideoFile && !video.parentNode && D.stale) D.stale();
    }, 4000);
  }

  function seekableEnd() {
    try { var s = video.seekable; return s.length ? s.end(s.length - 1) : 0; } catch (e) { return 0; }
  }

  function seekTo(seconds) {
    var target = Math.max(0, Number(seconds) || 0);
    if (duration > 0) target = Math.min(target, duration);
    if (coalescing) { startAt = target; return; }
    if (mode === "direct") {
      if (video.readyState === 0) { pendingSeek = target; return; }
      try { video.currentTime = target; } catch (e) { pendingSeek = target; }
      emit({ position_seconds: target });
      return;
    }
    var local = target - offset;
    if (local >= 0 && local <= seekableEnd() - 0.6) {
      try { video.currentTime = local; } catch (e) { /* rien */ }
      emit({ position_seconds: target });
      return;
    }
    // Hors de ce qui est déjà produit (ou avant le début de ce flux) : nouvelle séance à cet instant.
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

  function command(cmd, a) {
    switch (cmd) {
      case "player_load":
      case "player_load_mode": load(String(a.path || "")); return OK();
      case "player_stop":
      case "player_unload": unload(); emit({ playing: false, buffering: false }); return OK();
      case "player_set_paused":
        wantPlay = !a.paused;
        if (a.paused) { try { video.pause(); } catch (e) { /* rien */ } } else tryPlay();
        return OK();
      case "player_seek": seekTo(a.seconds); return OK();
      case "player_set_volume": {
        var v = Number(a.volume);
        if (v > 1) v = v / 100;
        video.volume = Math.min(1, Math.max(0, isNaN(v) ? 1 : v));
        return OK();
      }
      case "player_set_muted": video.muted = !!a.muted; return OK();
      case "player_set_rate": video.playbackRate = Math.min(4, Math.max(0.25, Number(a.rate) || 1)); return OK();
      case "player_set_display_mode": video.style.objectFit = FIT[a.mode] || "contain"; return OK();
      case "player_list_tracks": return Promise.resolve({ audio: trackList(), subtitles: [] });
      case "player_set_audio_track": {
        var rank = Number(a.trackId);
        if (mode === "hls" && hasSource && rank !== audioRank && audioTracks.some(function (t) { return t.id === rank; })) {
          wantPlay = !video.paused || wantPlay;
          begin(position(), { audio: rank });
        }
        return OK();
      }
      case "player_set_subtitle_track":
      case "player_attach_surface":
      case "player_resize_surface":
      case "player_ack_frame":
      case "player_redraw":
      case "player_set_render_scale":
      case "player_preview_audio_effects":
      case "player_prefetch":
      case "player_set_preferred_quality": return OK();
      case "player_list_qualities": return Promise.resolve([]);
      case "player_find_trailer": return Promise.resolve(null);
      case "player_capture_screenshot":
      case "player_pull_frame":
      case "player_extract_media":
      case "player_load_url":
      case "player_load_url_quality": return Promise.reject(UNSUPPORTED);
      default: return undefined;
    }
  }

  // Sans objet sur une télé : fenêtre flottante du lecteur, « activité » partagée avec les amis.
  var NO_OP = { close_player_window: 1, update_activity: 1, clear_activity: 1 };

  D.register(function (cmd, args) {
    if (NO_OP[cmd]) return OK();
    return cmd.indexOf("player_") === 0 ? command(cmd, args) : undefined;
  });

  // Diagnostic (lecture directe) : le navigateur ouvre le fichier mais n'en décode qu'une partie.
  window.setInterval(function () {
    if (!hasSource || video.paused || video.currentTime < 2 || mode !== "direct") return;
    if (!warnedAudio && !video.muted && video.volume > 0 &&
        typeof video.webkitAudioDecodedByteCount === "number" && video.webkitAudioDecodedByteCount === 0) {
      warnedAudio = true;
      D.notice("Pas de son : ce navigateur ne sait pas décoder la piste audio de ce fichier. " +
        "Installez ffmpeg (Paramètres → Diffuser → Conversion vidéo) pour la convertir automatiquement.", 12000);
    }
    if (!warnedVideo && isVideoFile && video.readyState >= 2 && video.videoWidth === 0) {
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
    // Insère la vidéo dans le conteneur fourni ; renvoie la fonction de retrait.
    attach: function (host) {
      host.appendChild(video);
      // Retirer un <video> du document le met en pause : on reprend si la lecture était voulue.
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
