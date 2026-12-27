/* « Diffuser » — navigation à la télécommande (flèches, OK, Retour, touches média)
 * et mise à l'échelle 1080p / 4K. L'interface du logiciel est faite pour la souris :
 * on lui ajoute un déplacement spatial du focus, sans rien changer à son code. */
(function () {
  "use strict";
  var doc = document;
  var root = doc.documentElement;
  var PLAYER = function () { return window.__DIFFUSER_PLAYER__; };

  /* --- Mise à l'échelle ---------------------------------------------------------------
   * Réglable : ?scale=1.25 dans l'adresse, ou touches + / − (ou rouge / vert), mémorisé. */
  var SCALE_KEY = "avm-diffuser-scale";
  var scale = 1;
  function storedScale() {
    var fromUrl = Number(new URLSearchParams(window.location.search).get("scale"));
    if (fromUrl > 0) return fromUrl;
    try { var s = Number(window.localStorage.getItem(SCALE_KEY)); if (s > 0) return s; } catch (e) { /* rien */ }
    return 0;
  }
  function autoScale() {
    if (root.getAttribute("data-diffuser-layout") === "phone") return 1;
    var w = window.innerWidth || 1280;
    var h = window.innerHeight || 780;
    // Sur smartphone/tablette étroite, on garde scale = 1 (pas de zoom TV) pour éviter le flou et préserver le tactile.
    if (w < 1700) return 1;
    return Math.max(1, Math.min(2, w / 1280, h / 780));
  }
  // Hauteur de la fenêtre exprimée dans l'unité zoomée : `--avm-vh` remplace `100vh`, que
  // Chrome / Edge / Brave multiplient par le zoom (la coquille dépasserait alors de l'écran).
  function syncViewportHeight() {
    root.style.setProperty("--avm-vh", Math.round((window.innerHeight || 780) / scale) + "px");
  }
  function applyScale(z) {
    scale = Math.round(Math.min(3, Math.max(0.75, z)) * 100) / 100;
    root.style.zoom = scale === 1 ? "" : String(scale);
    root.style.setProperty("--avm-zoom", String(scale));
    syncViewportHeight();
  }
  function changeScale(delta) {
    applyScale(scale + delta);
    try { window.localStorage.setItem(SCALE_KEY, String(scale)); } catch (e) { /* rien */ }
  }
  function initScale() { applyScale(storedScale() || autoScale()); }

  /* --- Style du focus ------------------------------------------------------------------- */
  var style = doc.createElement("style");
  style.textContent =
    "html[data-diffuser]:not([data-diffuser-layout=\"phone\"]) .avm-tvfocus{outline:3px solid #00c2ff!important;outline-offset:3px!important;" +
    "box-shadow:0 0 0 8px rgba(0,194,255,.25)!important}" +
    "html[data-diffuser] :focus{outline:none}" +
    // Règles de l'application écrites avec `100vh` : réécrites avec la hauteur zoomée.
    "html[data-diffuser] .avm-shell{height:var(--avm-vh)!important}" +
    "html[data-diffuser] .avm-reading-book,html[data-diffuser] .avm-detached-player-placeholder," +
    "html[data-diffuser] .avm-detached-player{height:var(--avm-vh)!important}" +
    "html[data-diffuser] .afy-shell{min-height:var(--avm-vh)!important}" +
    "html[data-diffuser] .afy-main{max-height:var(--avm-vh)!important}" +
    "html[data-diffuser] .avm-topbar__filters-panel{max-height:calc(var(--avm-vh) - 100px)!important}" +
    "html[data-diffuser] .avm-filtered-layout__filters{max-height:calc(var(--avm-vh) - 140px)!important}" +
    "html[data-diffuser] .avm-mh-rail{max-height:calc(var(--avm-vh) - 92px)!important}" +
    "html[data-diffuser] .afq__panel{max-height:calc(var(--avm-vh) - 64px)!important}" +
    "@media (max-width:820px){html[data-diffuser]:not([data-diffuser-layout=\"phone\"]) .avm-sidebar{width:68px!important;min-width:68px!important}" +
    "html[data-diffuser]:not([data-diffuser-layout=\"phone\"]) .avm-sidebar__brandwrap span,html[data-diffuser]:not([data-diffuser-layout=\"phone\"]) .avm-sidebar .avm-nav-label{display:none!important}}";
  (doc.head || root).appendChild(style);

  var focused = null;
  doc.addEventListener("focusin", function (e) {
    if (focused) focused.classList.remove("avm-tvfocus");
    var t = e.target;
    focused = t && t.classList && t !== doc.body && t !== root ? t : null;
    if (focused) focused.classList.add("avm-tvfocus");
  }, true);
  doc.addEventListener("focusout", function () {
    if (focused) focused.classList.remove("avm-tvfocus");
    focused = null;
  }, true);

  /* --- Éléments sur lesquels on peut se placer ---------------------------------------- */
  var SEL =
    'a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=true],' +
    '[tabindex]:not([tabindex="-1"]),[data-avm-nav],[role=button],[role=link],[role=tab],' +
    '[role=menuitem],[role=checkbox],[role=switch],[role=option],[onclick]';
  var CLICKABLE_TAGS = "div,li,article,section,img,label,span,figure,h2,h3";

  function isUsable(el) {
    if (el.disabled || el.getAttribute("aria-disabled") === "true" || el.hasAttribute("inert")) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 6 || r.height < 6) return false;
    var cs = window.getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none" && cs.pointerEvents !== "none" && cs.opacity !== "0";
  }

  function openDialog() {
    var dialogs = doc.querySelectorAll('[role=dialog],[aria-modal=true],dialog[open]');
    for (var i = dialogs.length - 1; i >= 0; i--) if (isUsable(dialogs[i])) return dialogs[i];
    return null;
  }

  function collect() {
    var scope = openDialog() || doc;
    var found = [];
    var set = new Set();
    scope.querySelectorAll(SEL).forEach(function (el) { if (isUsable(el)) { set.add(el); found.push(el); } });
    // Éléments « cliquables » sans balise adaptée (cartes React avec onClick) : curseur « main ».
    scope.querySelectorAll(CLICKABLE_TAGS).forEach(function (el) {
      if (set.has(el)) return;
      var p = el.parentElement;
      if (window.getComputedStyle(el).cursor !== "pointer") return;
      if (p && window.getComputedStyle(p).cursor === "pointer") return; // on garde l'élément le plus extérieur
      if (isUsable(el)) { el.setAttribute("data-avm-nav", "1"); set.add(el); found.push(el); }
    });
    // Un élément contenu dans un autre élément cible ne compte pas (on garde le conteneur).
    return found.filter(function (el) {
      for (var p = el.parentElement; p; p = p.parentElement) if (set.has(p)) return false;
      return true;
    });
  }

  /* --- Déplacement spatial --------------------------------------------------------------- */
  function overlap(a1, a2, b1, b2) { return Math.max(0, Math.min(a2, b2) - Math.max(a1, b1)); }

  function score(dir, a, b, loose) {
    var EDGE = loose ? 0.5 : 0; // 0 : strictement au-delà du bord ; sinon fraction de la taille tolérée
    var ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    var bx = b.left + b.width / 2, by = b.top + b.height / 2;
    var primary, orth, ov;
    if (dir === "right") { primary = bx - ax; orth = Math.abs(by - ay); ov = overlap(a.top, a.bottom, b.top, b.bottom); if (b.left < a.right - (loose ? a.width * EDGE : 4)) return Infinity; }
    else if (dir === "left") { primary = ax - bx; orth = Math.abs(by - ay); ov = overlap(a.top, a.bottom, b.top, b.bottom); if (b.right > a.left + (loose ? a.width * EDGE : 4)) return Infinity; }
    else if (dir === "down") { primary = by - ay; orth = Math.abs(bx - ax); ov = overlap(a.left, a.right, b.left, b.right); if (b.top < a.bottom - (loose ? a.height * EDGE : 4)) return Infinity; }
    else { primary = ay - by; orth = Math.abs(bx - ax); ov = overlap(a.left, a.right, b.left, b.right); if (b.bottom > a.top + (loose ? a.height * EDGE : 4)) return Infinity; }
    if (primary <= 1) return Infinity;
    return primary + orth * 2 - Math.min(ov, 400) * 0.5;
  }

  function focusElement(el) {
    if (!el.matches('a[href],button,input,select,textarea,summary,[tabindex]')) el.setAttribute("tabindex", "-1");
    try { el.focus({ preventScroll: true }); } catch (e) { el.focus(); }
    var r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight || r.left < 0 || r.right > window.innerWidth) {
      try { el.scrollIntoView({ block: "center", inline: "center" }); } catch (e) { el.scrollIntoView(); }
    }
  }

  function scrollTowards(dir) {
    var dy = dir === "down" ? 1 : dir === "up" ? -1 : 0;
    var dx = dir === "right" ? 1 : dir === "left" ? -1 : 0;
    var step = Math.round(window.innerHeight * 0.6);
    var node = doc.activeElement;
    for (var p = node && node !== doc.body ? node.parentElement : null; p; p = p.parentElement) {
      var cs = window.getComputedStyle(p);
      var canY = dy && /(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 2;
      var canX = dx && /(auto|scroll)/.test(cs.overflowX) && p.scrollWidth > p.clientWidth + 2;
      if (canY || canX) { p.scrollBy(dx * step, dy * step); return; }
    }
    window.scrollBy(dx * step, dy * step);
  }

  function move(dir) {
    var list = collect();
    if (!list.length) return scrollTowards(dir);
    var current = doc.activeElement;
    if (!current || current === doc.body || list.indexOf(current) < 0) {
      // Pas de focus sur un élément connu : on commence par l'entrée active de la barre
      // latérale, sinon par l'élément visible le plus proche du coin haut-gauche.
      var anchor = current && current !== doc.body && current.closest ? current.closest("[data-avm-nav]") : null;
      if (anchor && list.indexOf(anchor) >= 0) return focusElement(anchor);
      var active = doc.querySelector('.avm-sidebar [aria-current],.avm-sidebar a.active,.avm-sidebar [class*="--active"]');
      if (active && list.indexOf(active) >= 0) return focusElement(active);
      var best0 = null, bestD = Infinity;
      list.forEach(function (el) {
        var r = el.getBoundingClientRect();
        if (r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) return;
        var dist = r.left * r.left + r.top * r.top;
        if (dist < bestD) { bestD = dist; best0 = el; }
      });
      return focusElement(best0 || list[0]);
    }
    var from = current.getBoundingClientRect();
    var best = null;
    // Passe 1 : éléments entièrement situés dans la direction ; passe 2 (secours) : tolérance de chevauchement.
    for (var pass = 0; pass < 2 && !best; pass++) {
      var bestScore = Infinity;
      for (var i = 0; i < list.length; i++) {
        if (list[i] === current) continue;
        var s = score(dir, from, list[i].getBoundingClientRect(), pass === 1);
        if (s < bestScore) { bestScore = s; best = list[i]; }
      }
    }
    if (best) focusElement(best); else scrollTowards(dir);
  }

  /* --- Lecteur vidéo ----------------------------------------------------------------------- */
  function revealControls() {
    var target = doc.getElementById("avm-player-fullscreen-root") || doc.querySelector(".avm-player");
    if (!target) return;
    target.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 10, clientY: 10 }));
  }
  function playerActive() { var p = PLAYER(); return !!(p && p.isActive()); }
  function inControls(el) { return !!(el && el.closest && el.closest(".avm-player__controls-wrap")); }
  function closePlayer() {
    var stop = doc.querySelector('[aria-label="Fermer le lecteur"],[data-avm-action="stop"]');
    if (stop) { stop.click(); return true; }
    var back = doc.querySelector('button[title="Retour à la page précédente"]');
    if (back) { back.click(); return true; }
    return false;
  }

  /* --- Clavier ---------------------------------------------------------------------------------- */
  var TEXT_TYPES = /^(text|search|email|password|number|url|tel)$/;
  function isTextField(el) {
    if (!el || !el.tagName) return false;
    if (el.isContentEditable) return true;
    if (el.tagName === "TEXTAREA") return true;
    return el.tagName === "INPUT" && TEXT_TYPES.test(el.type || "text");
  }
  function direction(e) {
    switch (e.key) {
      case "ArrowRight": return "right";
      case "ArrowLeft": return "left";
      case "ArrowDown": return "down";
      case "ArrowUp": return "up";
    }
    return null;
  }
  function isBack(e) {
    var k = e.keyCode;
    return e.key === "BrowserBack" || e.key === "GoBack" || k === 461 || k === 10009 ||
      (e.key === "Backspace" && !isTextField(e.target));
  }

  doc.addEventListener("keydown", function (e) {
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    var t = e.target;
    var k = e.keyCode;
    var consume = function () { e.preventDefault(); e.stopPropagation(); };

    // Échelle : + / − ou touches de couleur (rouge 403 / vert 404).
    if (e.key === "+" || e.key === "=" || k === 404) { consume(); return changeScale(0.1); }
    if (e.key === "-" || k === 403) { consume(); return changeScale(-0.1); }

    var active = playerActive();
    if (active) revealControls();

    // Touches média.
    if (e.key === "MediaPlayPause" || k === 179 || k === 415 || k === 19) { if (active) { consume(); PLAYER().togglePlay(); } return; }
    if (e.key === "MediaStop" || k === 413) { if (active) { consume(); closePlayer(); } return; }
    if (e.key === "MediaRewind" || k === 412) { if (active) { consume(); PLAYER().seekBy(-30); } return; }
    if (e.key === "MediaFastForward" || k === 417) { if (active) { consume(); PLAYER().seekBy(30); } return; }

    // Retour.
    if (isBack(e)) {
      consume();
      if (doc.fullscreenElement) { try { doc.exitFullscreen(); } catch (err) { /* rien */ } return; }
      var dialog = openDialog();
      if (dialog) {
        var close = dialog.querySelector('[aria-label*="ermer" i],[title*="ermer" i],[data-avm-action="close"]');
        if (close) { close.click(); return; }
        doc.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", keyCode: 27, bubbles: true }));
        return;
      }
      if (active && closePlayer()) return;
      if (window.history.length > 1) window.history.back();
      return;
    }
    if (e.key === "Escape") return; // l'interface gère elle-même Échap (fermer un menu…)

    var dir = direction(e);
    if (dir) {
      // Champ de saisie : flèches gauche / droite déplacent le curseur, sauf en bout de texte.
      if (isTextField(t) && (dir === "left" || dir === "right")) {
        var atStart = t.selectionStart === 0 && t.selectionEnd === 0;
        var atEnd = t.selectionStart === (t.value || "").length && t.selectionEnd === t.selectionStart;
        if (!((dir === "left" && atStart) || (dir === "right" && atEnd))) return;
      }
      // Curseur de réglage (volume, progression) : gauche / droite le modifient.
      if (t && t.tagName === "INPUT" && t.type === "range" && (dir === "left" || dir === "right")) return;
      if (t && t.tagName === "SELECT") return;

      // Lecteur ouvert, focus hors de la barre de contrôle : gauche / droite = reculer / avancer.
      if (active && !inControls(t)) {
        consume();
        if (dir === "left") PLAYER().seekBy(-10);
        else if (dir === "right") PLAYER().seekBy(10);
        else { var first = doc.querySelector(".avm-player__controls-wrap button"); if (first) focusElement(first); }
        return;
      }
      consume();
      return move(dir);
    }

    if (e.key === "Enter" || e.key === " ") {
      if (active && !inControls(t) && (!t || t === doc.body || !t.matches || !t.matches("button,a[href],input,select,textarea"))) {
        consume();
        return PLAYER().togglePlay();
      }
      // OK sur un élément rendu « cliquable » par nos soins (pas de bouton natif) : on clique.
      if (e.key === "Enter" && t && t.matches && t.hasAttribute("data-avm-nav") && !t.matches("button,a[href],input,select,textarea,summary")) {
        consume();
        t.click();
      }
    }
  }, true);

  initScale();
  window.addEventListener("resize", function () {
    if (storedScale() && root.getAttribute("data-diffuser-layout") !== "phone") syncViewportHeight();
    else applyScale(autoScale());
  });
  window.addEventListener("avm-diffuser-layout-changed", function () {
    if (root.getAttribute("data-diffuser-layout") === "phone") applyScale(1);
    else initScale();
  });
})();
