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

  /* --- Préférences d'interface du PC (thème, sons, barre latérale…) ---------- */
  try {
    var prefs = window.__DIFFUSER_PREFS__ || {};
    Object.keys(prefs).forEach(function (key) {
      if (typeof prefs[key] === "string") window.localStorage.setItem(key, prefs[key]);
    });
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
  window.__DIFFUSER__ = {
    emit: dispatchEvent,
    notice: showNotice,
    stale: showStaleNotice,
    mediaUrl: function (path) { return "/_diffuser/media?p=" + encodeURIComponent(path); },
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
