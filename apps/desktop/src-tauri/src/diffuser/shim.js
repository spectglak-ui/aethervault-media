/* « Diffuser » — pont Tauri → HTTP, chargé avant l'application dans le navigateur
 * de la télé. L'interface est exactement celle du logiciel : ses appels
 * `invoke`, `listen`, `convertFileSrc` (API @tauri-apps/api) arrivent ici et
 * sont envoyés au PC. Les commandes réservées au PC répondent « indisponible ». */
(function () {
  "use strict";
  if (window.__TAURI_INTERNALS__) return;

  var UNAVAILABLE = "Indisponible sur la télé.";
  var callbacks = {};
  var nextCallbackId = 1;
  var listeners = {}; // nom d'événement -> { eventId: callbackId }
  var nextEventId = 1;

  /* --- Préférences d'interface du PC + Disposition & Mode d'apparence Diffuser --- */
  var LAYOUT_KEY = "avm-diffuser-device-layout";
  var MODE_KEY = "avm-diffuser-display-mode";
  var VALID_LAYOUTS = { tv: true, phone: true };
  var VALID_MODES = { clone: true, moderate: true, eco: true };
  var pcPrefs = window.__DIFFUSER_PREFS__ || {};
  var DEFAULT_THEME_VARS = {
    "--color-bg": "rgba(20, 22, 26, 0.75)",
    "--color-surface": "rgba(29, 32, 38, 0.65)",
    "--color-surface-hover": "rgba(36, 40, 48, 0.75)",
    "--color-border": "rgba(42, 46, 55, 0.5)",
    "--color-accent": "#7c5cff",
    "--color-accent-hover": "#6a4de0",
    "--color-text": "#eef0f3",
    "--color-text-muted": "#9aa0ab",
    "--color-sidebar": "rgba(16, 18, 22, 0.60)",
    "--color-card": "rgba(29, 32, 38, 0.55)",
    "--color-danger": "#f28b82",
    "--color-success": "#6ee7a8",
    "--color-warning": "#f5c04e",
    "--sidebar-width": "260px",
    "--radius-sm": "6px",
    "--radius-md": "10px",
    "--radius-lg": "16px"
  };

  function isLikelyMobile() {
    var w = window.innerWidth || 1280;
    var ua = (typeof navigator !== "undefined" && navigator.userAgent) || "";
    return w <= 900 || /android|iphone|ipad|ipod|mobile/i.test(ua);
  }

  function migrateLegacyPhoneMode() {
    try {
      if (window.localStorage.getItem(MODE_KEY) === "phone") {
        window.localStorage.setItem(LAYOUT_KEY, "phone");
        window.localStorage.setItem(MODE_KEY, "clone");
      }
    } catch (e) {}
  }

  function getActiveDeviceLayout() {
    migrateLegacyPhoneMode();
    try {
      var l = window.localStorage.getItem(LAYOUT_KEY);
      if (l && VALID_LAYOUTS[l]) return l;
    } catch (e) {}
    return isLikelyMobile() ? "phone" : "tv";
  }

  function applyDeviceLayout(layout) {
    var l = VALID_LAYOUTS[layout] ? layout : getActiveDeviceLayout();
    try {
      window.localStorage.setItem(LAYOUT_KEY, l);
    } catch (e) {}
    try {
      document.documentElement.setAttribute("data-diffuser-layout", l);
    } catch (e) {}
  }

  function getActiveDisplayMode() {
    migrateLegacyPhoneMode();
    try {
      var m = window.localStorage.getItem(MODE_KEY);
      if (m && VALID_MODES[m]) return m;
    } catch (e) {}
    return "clone";
  }

  function applyModeAttribute(mode) {
    try {
      document.documentElement.setAttribute("data-diffuser-mode", mode);
    } catch (e) {}
  }

  function parseCssRgb(val, fallback) {
    if (!val || typeof val !== "string") return fallback;
    var v = val.trim();
    if (v.charAt(0) === "#") {
      var h = v.slice(1);
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      var n = parseInt(h.slice(0, 6), 16);
      if (!isNaN(n)) return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
      return fallback;
    }
    var m = v.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
    if (m) return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])];
    return fallback;
  }

  function setRgbaAlpha(val, alpha, fallbackRgb) {
    var rgb = parseCssRgb(val, fallbackRgb);
    return "rgba(" + rgb[0] + ", " + rgb[1] + ", " + rgb[2] + ", " + alpha + ")";
  }

  function applyThemeOpacity100() {
    try {
      var raw = window.localStorage.getItem("aethervault:settings:theme");
      var parsed = raw ? JSON.parse(raw) : null;
      var vars = {};
      var key;
      for (key in DEFAULT_THEME_VARS) {
        if (Object.prototype.hasOwnProperty.call(DEFAULT_THEME_VARS, key)) {
          vars[key] = DEFAULT_THEME_VARS[key];
        }
      }
      if (parsed && typeof parsed === "object" && parsed.vars && typeof parsed.vars === "object") {
        for (key in parsed.vars) {
          if (Object.prototype.hasOwnProperty.call(parsed.vars, key)) {
            vars[key] = parsed.vars[key];
          }
        }
      }
      var panelRgb = parseCssRgb(vars["--color-surface"], [29, 32, 38]);
      vars["--color-surface"] = setRgbaAlpha(vars["--color-surface"], 1, panelRgb);
      vars["--color-surface-hover"] = setRgbaAlpha(vars["--color-surface-hover"] || vars["--color-surface"], 1, panelRgb);
      vars["--color-card"] = setRgbaAlpha(vars["--color-surface"], 0.9, panelRgb);
      var nextTheme = { preset: "transparent", vars: vars };
      window.localStorage.setItem("aethervault:settings:theme", JSON.stringify(nextTheme));
      var root = document.documentElement;
      if (root && root.style) {
        for (key in vars) {
          if (Object.prototype.hasOwnProperty.call(vars, key)) {
            root.style.setProperty(key, vars[key]);
          }
        }
      }
    } catch (e) {}
  }

  function restoreAppearanceFromPc() {
    var keys = [
      "avm-builtin-backdrop-image",
      "avm-builtin-backdrop-video",
      "avm-animated-backdrop-selected",
      "aethervault:settings:theme"
    ];
    try {
      keys.forEach(function (k) {
        if (typeof pcPrefs[k] === "string") {
          window.localStorage.setItem(k, pcPrefs[k]);
        } else {
          window.localStorage.removeItem(k);
        }
      });
    } catch (e) {}
  }

  function applyDisplayMode(mode) {
    var m = VALID_MODES[mode] ? mode : "clone";
    try {
      window.localStorage.setItem(MODE_KEY, m);
    } catch (e) {}
    applyModeAttribute(m);
    restoreAppearanceFromPc();
    try {
      if (m === "moderate") {
        window.localStorage.removeItem("avm-animated-backdrop-selected");
        window.localStorage.setItem("avm-builtin-backdrop-video", "ciel-carres");
      } else if (m === "eco") {
        window.localStorage.setItem("avm-builtin-backdrop-image", "voie-lactee");
        applyThemeOpacity100();
      }
    } catch (e) {}
  }

  try {
    Object.keys(pcPrefs).forEach(function (key) {
      if (key !== MODE_KEY && key !== LAYOUT_KEY && typeof pcPrefs[key] === "string") {
        window.localStorage.setItem(key, pcPrefs[key]);
      }
    });
    applyDeviceLayout(getActiveDeviceLayout());
    applyDisplayMode(getActiveDisplayMode());
  } catch (e) { /* stockage indisponible : l'interface garde ses valeurs par défaut */ }

  document.documentElement.setAttribute("data-diffuser", "1");
  var style = document.createElement("style");
  // Pas de boutons réduire / agrandir / fermer : il n'y a pas de fenêtre à piloter.
  style.textContent = ".avm-window-controls{display:none!important}";
  (document.head || document.documentElement).appendChild(style);

  /* --- Rappels (callbacks) et événements ------------------------------------- */
  function transformCallback(callback, once) {
    var id = nextCallbackId++;
    callbacks[id] = function (data) {
      if (once) delete callbacks[id];
      return callback && callback(data);
    };
    return id;
  }
  function unregisterCallback(id) { delete callbacks[id]; }
  function runCallback(id, data) {
    var cb = callbacks[id];
    if (cb) cb(data);
  }
  function dispatchEvent(name, payload) {
    var byName = listeners[name];
    if (!byName) return;
    Object.keys(byName).forEach(function (eventId) {
      runCallback(byName[eventId], { event: name, id: Number(eventId), payload: payload });
    });
  }

  /* --- Session expirée / profil changé sur le PC : retour à l'appairage ------- */
  var reloading = false;
  function backToPairing() {
    if (reloading) return;
    var last = Number(window.sessionStorage.getItem("avm-diffuser-reload") || 0);
    if (Date.now() - last < 5000) return; // évite une boucle de rechargements
    reloading = true;
    window.sessionStorage.setItem("avm-diffuser-reload", String(Date.now()));
    window.location.reload();
  }

  /* --- Interface périmée : une build antérieure à Diffuser demande l'écran de
   *     connexion (get_login_state), jamais appelé par l'interface à jour. ------- */
  function showStaleNotice() {
    if (document.getElementById("avm-diffuser-stale")) return;
    var box = document.createElement("div");
    box.id = "avm-diffuser-stale";
    box.setAttribute("role", "alert");
    box.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;" +
      "background:#07080d;color:#eef0f7;font:16px/1.5 system-ui,sans-serif;text-align:center;padding:24px";
    box.textContent = "L'interface installée sur le PC est plus ancienne que la fonction Diffuser. " +
      "Sur le PC : reconstruisez l'interface (pnpm build), puis relancez AetherVault Media.";
    (document.body || document.documentElement).appendChild(box);
  }

  /* Message court, en bas à gauche, qui disparaît seul (ex. « pas de son dans ce fichier »). */
  var noticeTimer = 0;
  function showNotice(text, ms) {
    var box = document.getElementById("avm-diffuser-notice");
    if (!box) {
      box = document.createElement("div");
      box.id = "avm-diffuser-notice";
      box.setAttribute("role", "status");
      box.style.cssText = "position:fixed;left:24px;bottom:96px;max-width:min(560px,80vw);z-index:2147483646;" +
        "background:rgba(18,20,29,.96);color:#eef0f7;border:1px solid #7c5cff;border-radius:12px;" +
        "padding:12px 16px;font:15px/1.45 system-ui,sans-serif;box-shadow:0 8px 28px rgba(0,0,0,.5)";
      (document.body || document.documentElement).appendChild(box);
    }
    box.textContent = text;
    box.style.display = "block";
    window.clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(function () { box.style.display = "none"; }, ms || 9000);
  }

  /* --- Commandes du logiciel (liste blanche côté PC) -------------------------- */
  function post(cmd, args) {
    return fetch("/_diffuser/invoke/" + encodeURIComponent(cmd), {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(args || {})
    }).then(
      function (res) {
        if (res.status === 401) {
          backToPairing();
          return new Promise(function () {}); // la page se recharge
        }
        if (res.status === 200) {
          if (res.headers.get("x-diffuser-raw")) return res.arrayBuffer();
          return res.text().then(function (text) { return text ? JSON.parse(text) : null; });
        }
        return res.json().then(
          function (body) {
            if (res.status === 403) {
              if (cmd === "get_login_state") showStaleNotice();
              throw (body && body.message) || UNAVAILABLE;
            }
            throw body && body.error !== undefined ? body.error : "Erreur " + res.status;
          },
          function () { throw "Erreur " + res.status; }
        );
      },
      function () { throw "Connexion au PC perdue."; }
    );
  }

  /* --- Fenêtre, application, dialogues : valeurs neutres ---------------------- */
  function windowCommand(name, args) {
    switch (name) {
      case "is_visible":
      case "is_focused":
      case "is_enabled":
      case "is_resizable":
        return true;
      case "inner_size":
      case "outer_size": {
        var ratio = window.devicePixelRatio || 1;
        return { width: Math.round(window.innerWidth * ratio), height: Math.round(window.innerHeight * ratio) };
      }
      case "inner_position":
      case "outer_position":
        return { x: 0, y: 0 };
      case "scale_factor":
        return window.devicePixelRatio || 1;
      case "set_fullscreen": {
        try {
          if (args && args.value) document.documentElement.requestFullscreen();
          else if (document.fullscreenElement) document.exitFullscreen();
        } catch (e) { /* refusé par le navigateur */ }
        return null;
      }
      default:
        return name.indexOf("is_") === 0 ? false : null;
    }
  }

  function pluginInvoke(cmd, args) {
    var parts = cmd.slice("plugin:".length).split("|");
    var plugin = parts[0];
    var name = parts[1] || "";
    if (plugin === "event") {
      if (name === "listen") {
        var eventId = nextEventId++;
        (listeners[args.event] = listeners[args.event] || {})[eventId] = args.handler;
        return Promise.resolve(eventId);
      }
      if (name === "unlisten") {
        if (listeners[args.event]) delete listeners[args.event][args.eventId];
        return Promise.resolve(null);
      }
      if (name === "emit" || name === "emit_to") {
        dispatchEvent(args.event, args.payload); // messages internes à la page
        if (args.event === "remote-state") {
          lastRemoteState = JSON.stringify({ type: "remote-state", payload: args.payload });
          if (eventsSocket && eventsSocket.readyState === 1) {
            try { eventsSocket.send(lastRemoteState); } catch (e) { /* rien */ }
          }
        }
        return Promise.resolve(null);
      }
      return Promise.resolve(null);
    }
    if (plugin === "window" || plugin === "webview") return Promise.resolve(windowCommand(name, args));
    if (plugin === "app") {
      if (name === "version") return Promise.resolve("web");
      if (name === "name") return Promise.resolve("AetherVault Media");
      return Promise.resolve(null);
    }
    return Promise.reject(UNAVAILABLE + " (" + cmd + ")");
  }

  /* --- Modules du pont (lecteur web, navigation télécommande…) ---------------- */
  var handlers = [];
  handlers.push(function (cmd) {
    var mode = getActiveDisplayMode();
    if (mode === "moderate") {
      if (cmd === "get_backdrop_video_enabled") return Promise.resolve(true);
      if (cmd === "get_home_backdrop_video") return Promise.resolve(null);
    } else if (mode === "eco") {
      if (cmd === "get_backdrop_video_enabled") return Promise.resolve(false);
      if (cmd === "get_home_backdrop") return Promise.resolve(null);
    }
    return undefined;
  });

  window.__DIFFUSER__ = {
    emit: dispatchEvent,
    notice: showNotice,
    stale: showStaleNotice,
    mediaUrl: function (path) { return "/_diffuser/media?p=" + encodeURIComponent(path); },
    getDeviceLayout: getActiveDeviceLayout,
    setDeviceLayout: function (layout) {
      applyDeviceLayout(layout);
      window.dispatchEvent(new Event("avm-diffuser-layout-changed"));
    },
    getDisplayMode: getActiveDisplayMode,
    setDisplayMode: function (mode) {
      applyDisplayMode(mode);
      window.dispatchEvent(new Event("avm-home-backdrop-changed"));
      window.dispatchEvent(new Event("avm-theme-changed"));
      window.dispatchEvent(new Event("avm-diffuser-mode-changed"));
    },
    // Un module enregistre une fonction (cmd, args) → Promise | undefined : si elle
    // renvoie une Promise, la commande est traitée localement (sans passer par le PC).
    register: function (handler) { handlers.push(handler); }
  };

  function invoke(cmd, args) {
    if (cmd.indexOf("plugin:") === 0) return pluginInvoke(cmd, args || {});
    for (var i = 0; i < handlers.length; i++) {
      var local = handlers[i](cmd, args || {});
      if (local !== undefined) return local;
    }
    return post(cmd, args);
  }

  window.isTauri = true;
  window.__TAURI_INTERNALS__ = {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { windowLabel: "main", label: "main" }
    },
    plugins: { path: { sep: "/", delimiter: ":" } },
    invoke: invoke,
    transformCallback: transformCallback,
    unregisterCallback: unregisterCallback,
    runCallback: runCallback,
    callbacks: callbacks,
    convertFileSrc: function (filePath) {
      return "/_diffuser/file?p=" + encodeURIComponent(filePath);
    }
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener: function (event, eventId) {
      if (listeners[event]) delete listeners[event][eventId];
    }
  };

  /* --- Événements du logiciel (bibliothèque mise à jour, scan terminé…) ------- */
  var retryDelay = 1000;
  var eventsSocket = null;
  var lastRemoteState = null;
  function connectEvents() {
    var proto = window.location.protocol === "https:" ? "wss://" : "ws://";
    var socket;
    try { socket = new WebSocket(proto + window.location.host + "/_diffuser/events"); }
    catch (e) { return; }
    socket.onopen = function () {
      retryDelay = 1000;
      eventsSocket = socket;
      if (lastRemoteState) {
        try { socket.send(lastRemoteState); } catch (e) { /* rien */ }
      }
    };
    socket.onmessage = function (message) {
      try {
        var data = JSON.parse(message.data);
        if (data && data.event) dispatchEvent(data.event, data.payload);
      } catch (e) { /* message ignoré */ }
    };
    socket.onclose = function () {
      if (eventsSocket === socket) eventsSocket = null;
      window.setTimeout(connectEvents, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 15000);
    };
  }
  connectEvents();
})();
