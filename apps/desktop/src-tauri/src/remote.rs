//! 0.8.x — Télécommande mobile : serveur HTTP + WebSocket embarqué,
//! limité au réseau local, protégé par un token d'appairage.
//! Le téléphone scanne le QR (Paramètres → Télécommande mobile), ouvre la
//! page servie ici, et envoie des actions JSON relaies au frontend via
//! l'événement Tauri `remote-action`. L'état du lecteur revient par
//! l'événement `remote-state` (émis par le pont frontend) → broadcast WS.
//! `/auth` permet à la page de distinguer « token invalide » d'une simple
//! coupure réseau ; le ping/pong mesure la latence ; un receiver WS en
//! retard (Lagged) ne casse plus la connexion.
//! Patch 53 : sous Windows, un Wi-Fi classé « Public » fait bloquer par le
//! pare-feu les connexions entrantes du téléphone (la page ne charge pas).
//! `remote_network_check` détecte ce cas, `remote_fix_network` passe le réseau
//! en « Privé » (et crée la règle pare-feu de l'exe) après une élévation UAC.
use std::collections::HashMap;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::sync::{Arc, Mutex as StdMutex};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Query, State};
use axum::http::{header, StatusCode};
use axum::response::{Html, IntoResponse, Json};
use axum::routing::get;
use axum::Router;
use rand::Rng;
use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Listener, Manager};
use tokio::sync::{broadcast, broadcast::error::RecvError, mpsc, Mutex};

const PORT_RANGE: std::ops::RangeInclusive<u16> = 8765..=8775;
pub const TARGET_PC: &str = "pc";
const KEY_REMOTE_CUSTOM_URL: &str = "remote_custom_url";

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct RemoteTarget {
    /// `"pc"` ou l'identifiant de session (`session.id`) d'un appareil Diffuser actif.
    pub id: String,
    /// Libellé lisible (ex. `"PC (source)"`, `"Samsung (Tizen)"`).
    pub label: String,
    /// `"pc"` ou `"diffuser"`.
    pub kind: String,
    /// Détail secondaire (ex. IP de l'appareil Diffuser).
    pub detail: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct TargetsSnapshot {
    pub active: String,
    pub targets: Vec<RemoteTarget>,
    pub remote_active: bool,
}

struct DiffuserConn {
    conn_id: u64,
    session_id: String,
    name: String,
    ip: String,
    tx: mpsc::UnboundedSender<String>,
}

struct RoutingState {
    next_conn_id: u64,
    active_target: String,
    conns: Vec<DiffuserConn>,
    last_pc_state: String,
    last_diffuser_states: HashMap<String, String>,
    remote_tx: Option<broadcast::Sender<String>>,
}

impl Default for RoutingState {
    fn default() -> Self {
        Self {
            next_conn_id: 1,
            active_target: TARGET_PC.to_string(),
            conns: Vec::new(),
            last_pc_state: String::new(),
            last_diffuser_states: HashMap::new(),
            remote_tx: None,
        }
    }
}

fn idle_state_json() -> String {
    json!({
        "type": "state",
        "title": null,
        "artist": null,
        "cover": null,
        "playing": false,
        "position": 0,
        "duration": 0,
        "volume": 1,
        "queueLength": 0,
    })
    .to_string()
}

impl RoutingState {
    fn targets(&self) -> Vec<RemoteTarget> {
        let mut out = vec![RemoteTarget {
            id: TARGET_PC.to_string(),
            label: "PC (source)".to_string(),
            kind: "pc".to_string(),
            detail: None,
        }];
        let mut seen = std::collections::HashSet::new();
        for conn in &self.conns {
            if seen.insert(conn.session_id.clone()) {
                out.push(RemoteTarget {
                    id: conn.session_id.clone(),
                    label: conn.name.clone(),
                    kind: "diffuser".to_string(),
                    detail: if conn.ip.is_empty() { None } else { Some(conn.ip.clone()) },
                });
            }
        }
        out
    }

    fn snapshot(&self) -> TargetsSnapshot {
        TargetsSnapshot {
            active: self.active_target.clone(),
            targets: self.targets(),
            remote_active: self.remote_tx.is_some(),
        }
    }

    fn targets_ws_message(&self) -> String {
        let snap = self.snapshot();
        json!({
            "type": "targets",
            "active": snap.active,
            "targets": snap.targets,
        })
        .to_string()
    }

    fn active_state_or_idle(&self) -> String {
        let raw = if self.active_target == TARGET_PC {
            self.last_pc_state.clone()
        } else {
            self.last_diffuser_states
                .get(&self.active_target)
                .cloned()
                .unwrap_or_default()
        };
        if raw.is_empty() {
            idle_state_json()
        } else {
            raw
        }
    }

    fn latest_conn_for(&self, session_id: &str) -> Option<&DiffuserConn> {
        self.conns.iter().rev().find(|c| c.session_id == session_id)
    }

    fn register_conn(
        &mut self,
        session_id: &str,
        name: &str,
        ip: &str,
        tx: mpsc::UnboundedSender<String>,
    ) -> (u64, bool) {
        let conn_id = self.next_conn_id;
        self.next_conn_id += 1;
        let had_session = self.conns.iter().any(|c| c.session_id == session_id);
        self.conns.push(DiffuserConn {
            conn_id,
            session_id: session_id.to_string(),
            name: name.to_string(),
            ip: ip.to_string(),
            tx,
        });
        // Bascule automatique dès qu'un nouvel appareil Diffuser devient actif.
        let switched = !had_session && self.active_target != session_id;
        if !had_session {
            self.active_target = session_id.to_string();
        }
        (conn_id, switched)
    }

    fn unregister_conn(&mut self, conn_id: u64) -> bool {
        let Some(pos) = self.conns.iter().position(|c| c.conn_id == conn_id) else {
            return false;
        };
        let removed = self.conns.remove(pos);
        let still_present = self.conns.iter().any(|c| c.session_id == removed.session_id);
        if !still_present {
            self.last_diffuser_states.remove(&removed.session_id);
        }
        if self.active_target == removed.session_id && !still_present {
            self.active_target = TARGET_PC.to_string();
            return true;
        }
        false
    }

    fn close_session(&mut self, session_id: &str) -> bool {
        let before = self.conns.len();
        self.conns.retain(|c| c.session_id != session_id);
        self.last_diffuser_states.remove(session_id);
        if before != self.conns.len() && self.active_target == session_id {
            self.active_target = TARGET_PC.to_string();
        }
        before != self.conns.len()
    }

    fn clear_conns(&mut self) -> bool {
        let had = !self.conns.is_empty() || self.active_target != TARGET_PC;
        self.conns.clear();
        self.last_diffuser_states.clear();
        self.active_target = TARGET_PC.to_string();
        had
    }

    fn set_target(&mut self, target: &str) -> Result<bool, String> {
        if target == TARGET_PC {
            let changed = self.active_target != TARGET_PC;
            self.active_target = TARGET_PC.to_string();
            return Ok(changed);
        }
        if self.conns.iter().any(|c| c.session_id == target) {
            let changed = self.active_target != target;
            self.active_target = target.to_string();
            return Ok(changed);
        }
        Err("Cet appareil Diffuser n'est pas connecté.".to_string())
    }

    fn toggle_target(&mut self) -> Result<bool, String> {
        if self.active_target == TARGET_PC {
            let Some(first) = self.conns.first() else {
                return Err("Aucun appareil Diffuser connecté.".to_string());
            };
            let id = first.session_id.clone();
            self.set_target(&id)
        } else {
            self.set_target(TARGET_PC)
        }
    }

    /// Met à jour le cache d'état PC ; renvoie l'état à diffuser aux téléphones si PC est actif.
    fn accept_pc_state(&mut self, raw: String) -> Option<String> {
        self.last_pc_state = raw.clone();
        if self.active_target == TARGET_PC {
            Some(raw)
        } else {
            None
        }
    }

    /// Met à jour le cache d'état Diffuser ; renvoie l'état à diffuser aux téléphones si cet appareil est actif.
    fn accept_diffuser_state(&mut self, conn_id: u64, session_id: &str, raw: String) -> Option<String> {
        let is_latest = self
            .latest_conn_for(session_id)
            .map(|c| c.conn_id == conn_id)
            .unwrap_or(false);
        if !is_latest {
            return None;
        }
        self.last_diffuser_states
            .insert(session_id.to_string(), raw.clone());
        if self.active_target == session_id {
            Some(raw)
        } else {
            None
        }
    }

    fn broadcast_targets_and_state(&self, send_state: bool) -> (TargetsSnapshot, Vec<mpsc::UnboundedSender<String>>) {
        let snap = self.snapshot();
        if let Some(tx) = &self.remote_tx {
            let _ = tx.send(self.targets_ws_message());
            if send_state {
                let _ = tx.send(self.active_state_or_idle());
            }
        }
        let mut diffuser_txs = Vec::new();
        for conn in &self.conns {
            diffuser_txs.push(conn.tx.clone());
        }
        (snap, diffuser_txs)
    }
}

struct Shared {
    token: String,
    app: AppHandle,
    tx: broadcast::Sender<String>,
}

pub struct Running {
    token: String,
    port: u16,
    task: tokio::task::JoinHandle<()>,
    listen_id: tauri::EventId,
}

#[derive(Default)]
pub struct RemoteManager {
    running: Mutex<Option<Running>>,
    routing: StdMutex<RoutingState>,
}

#[derive(Serialize, Clone)]
pub struct RemoteInfo {
    /// Adresse protégée sans IP (tunnel HTTPS actif, domaine configuré ou hôte mDNS `<nom>.local`).
    pub url: String,
    /// Adresse IP directe de secours (masquée par défaut dans l'interface).
    pub fallback_url: String,
    pub custom_url: Option<String>,
    pub tunnel_url: Option<String>,
    pub token: String,
    pub port: u16,
}

fn local_ip() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    Some(socket.local_addr().ok()?.ip().to_string())
}

fn load_custom_url(app: &AppHandle) -> Option<String> {
    let state = app.state::<crate::state::AppState>();
    let Ok(conn) = state.get_conn() else { return None };
    crate::db::repositories::settings_repository::get(&conn, KEY_REMOTE_CUSTOM_URL)
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty())
}

fn info(app: &AppHandle, token: &str, port: u16) -> RemoteInfo {
    let ip = local_ip().unwrap_or_else(|| "127.0.0.1".into());
    let custom_url = load_custom_url(app);
    let tunnel_url = app
        .state::<crate::services::tunnel::TunnelManager>()
        .active_url(crate::services::tunnel::TunnelKind::Remote);
    let url = match (&tunnel_url, &custom_url) {
        (Some(tun), _) => format!("{}/?token={}", tun.trim_end_matches('/'), token),
        (None, Some(base)) => format!("{}/?token={}", base.trim_end_matches('/'), token),
        (None, None) => format!("http://{}:{}/?token={}", crate::diffuser::local_mdns_host(), port, token),
    };
    RemoteInfo {
        url,
        fallback_url: format!("http://{}:{}/?token={}", ip, port, token),
        custom_url,
        tunnel_url,
        token: token.to_string(),
        port,
    }
}

async fn index() -> Html<&'static str> {
    Html(include_str!("remote_ui.html"))
}

async fn auth(
    State(shared): State<Arc<Shared>>,
    Query(params): Query<HashMap<String, String>>,
) -> axum::response::Response {
    if params.get("token").map(String::as_str) == Some(shared.token.as_str()) {
        (StatusCode::OK, Json(json!({ "ok": true }))).into_response()
    } else {
        (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "ok": false, "error": "token invalide" })),
        )
            .into_response()
    }
}

/* Chaîne brute à DEUX dièses : le JSON contient `"#` (couleurs hex,
   type MIME) qui fermerait prématurément un délimiteur `r#"…"#`. */
async fn manifest() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/manifest+json")],
        r##"{"name":"AetherVault Remote","short_name":"AV Remote","start_url":"/","display":"standalone","background_color":"#07080d","theme_color":"#07080d","icons":[{"src":"/icon.svg","sizes":"any","type":"image/svg+xml","purpose":"any"}]}"##,
    )
}

async fn sw() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "application/javascript")],
        r#"self.addEventListener("install",e=>{e.waitUntil(caches.open("avr2").then(c=>c.addAll(["/"])).catch(()=>{}))});self.addEventListener("fetch",e=>{if(e.request.mode==="navigate"){e.respondWith(fetch(e.request).catch(()=>caches.match("/")))} });"#,
    )
}

async fn icon() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "image/svg+xml")],
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#00c2ff"/></linearGradient></defs><rect width="64" height="64" rx="14" fill="url(#g)"/><text x="32" y="44" font-size="34" font-family="monospace" text-anchor="middle" fill="#fff">&#916;</text></svg>"##,
    )
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    State(shared): State<Arc<Shared>>,
    Query(params): Query<HashMap<String, String>>,
) -> axum::response::Response {
    if params.get("token").map(String::as_str) != Some(shared.token.as_str()) {
        return (StatusCode::UNAUTHORIZED, "token invalide").into_response();
    }
    ws.on_upgrade(move |socket| handle_socket(socket, shared))
}

async fn cover_handler(
    State(shared): State<Arc<Shared>>,
    Query(params): Query<HashMap<String, String>>,
) -> axum::response::Response {
    if params.get("token").map(String::as_str) != Some(shared.token.as_str()) {
        return (StatusCode::UNAUTHORIZED, "token invalide").into_response();
    }
    let raw = params.get("p").cloned().unwrap_or_default();
    crate::diffuser::server::serve_safe_image(&shared.app, raw).await
}

fn dispatch_target_change(
    app: &AppHandle,
    snap: &TargetsSnapshot,
    diffuser_txs: Vec<mpsc::UnboundedSender<String>>,
    request_pc: bool,
    request_diffuser_tx: Option<mpsc::UnboundedSender<String>>,
) {
    let _ = app.emit("remote-target-changed", snap);
    let msg = json!({ "event": "remote-target-changed", "payload": snap }).to_string();
    for tx in diffuser_txs {
        let _ = tx.send(msg.clone());
    }
    if request_pc {
        let _ = app.emit("remote-request-state", json!({}));
    } else if let Some(tx) = request_diffuser_tx {
        let _ = tx.send(json!({ "event": "remote-request-state", "payload": {} }).to_string());
    }
}

pub(crate) fn register_diffuser_conn(
    app: &AppHandle,
    session_id: &str,
    name: &str,
    ip: &str,
    tx: mpsc::UnboundedSender<String>,
) -> u64 {
    let manager = app.state::<RemoteManager>();
    let (conn_id, snap, diffuser_txs, request_pc, request_diffuser_tx) = {
        let mut r = manager.routing.lock().unwrap_or_else(|p| p.into_inner());
        let (conn_id, switched) = r.register_conn(session_id, name, ip, tx);
        let (snap, diffuser_txs) = r.broadcast_targets_and_state(switched);
        let req_pc = switched && r.active_target == TARGET_PC;
        let req_diff = if r.active_target != TARGET_PC {
            r.latest_conn_for(&r.active_target).map(|c| c.tx.clone())
        } else {
            None
        };
        (conn_id, snap, diffuser_txs, req_pc, req_diff)
    };
    dispatch_target_change(app, &snap, diffuser_txs, request_pc, request_diffuser_tx);
    conn_id
}

pub(crate) fn unregister_diffuser_conn(app: &AppHandle, conn_id: u64) {
    let manager = app.state::<RemoteManager>();
    let (snap, diffuser_txs, fell_back_to_pc) = {
        let mut r = manager.routing.lock().unwrap_or_else(|p| p.into_inner());
        let fell_back = r.unregister_conn(conn_id);
        let (snap, diffuser_txs) = r.broadcast_targets_and_state(fell_back);
        (snap, diffuser_txs, fell_back)
    };
    dispatch_target_change(app, &snap, diffuser_txs, fell_back_to_pc, None);
}

pub(crate) fn close_diffuser_session_conns(app: &AppHandle, session_id: &str) {
    let manager = app.state::<RemoteManager>();
    let (changed, snap, diffuser_txs, req_pc) = {
        let mut r = manager.routing.lock().unwrap_or_else(|p| p.into_inner());
        let had_active = r.active_target == session_id;
        let changed = r.close_session(session_id);
        let fell_back = changed && had_active && r.active_target == TARGET_PC;
        let (snap, diffuser_txs) = r.broadcast_targets_and_state(fell_back);
        (changed, snap, diffuser_txs, fell_back)
    };
    if changed {
        dispatch_target_change(app, &snap, diffuser_txs, req_pc, None);
    }
}

pub(crate) fn clear_diffuser_conns(app: &AppHandle) {
    let manager = app.state::<RemoteManager>();
    let (changed, snap) = {
        let mut r = manager.routing.lock().unwrap_or_else(|p| p.into_inner());
        let changed = r.clear_conns();
        let (snap, _) = r.broadcast_targets_and_state(changed);
        (changed, snap)
    };
    if changed {
        dispatch_target_change(app, &snap, Vec::new(), true, None);
    }
}

pub(crate) fn handle_diffuser_state(
    app: &AppHandle,
    conn_id: u64,
    session_id: &str,
    payload: Value,
) {
    let raw = payload.to_string();
    let manager = app.state::<RemoteManager>();
    let r = &mut manager.routing.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(forward) = r.accept_diffuser_state(conn_id, session_id, raw) {
        if let Some(tx) = &r.remote_tx {
            let _ = tx.send(forward);
        }
    }
}

pub(crate) fn targets_snapshot_of(app: &AppHandle) -> TargetsSnapshot {
    let manager = app.state::<RemoteManager>();
    let r = manager.routing.lock().unwrap_or_else(|p| p.into_inner());
    r.snapshot()
}

pub(crate) fn set_target_internal(app: &AppHandle, target: &str) -> Result<TargetsSnapshot, String> {
    let manager = app.state::<RemoteManager>();
    let (snap, diffuser_txs, req_pc, req_diff) = {
        let mut r = manager.routing.lock().unwrap_or_else(|p| p.into_inner());
        let changed = r.set_target(target)?;
        let (snap, diffuser_txs) = r.broadcast_targets_and_state(changed);
        let req_pc = r.active_target == TARGET_PC;
        let req_diff = if req_pc {
            None
        } else {
            r.latest_conn_for(&r.active_target).map(|c| c.tx.clone())
        };
        (snap, diffuser_txs, req_pc, req_diff)
    };
    dispatch_target_change(app, &snap, diffuser_txs, req_pc, req_diff);
    Ok(snap)
}

pub(crate) fn toggle_target_internal(app: &AppHandle) -> Result<TargetsSnapshot, String> {
    let manager = app.state::<RemoteManager>();
    let (snap, diffuser_txs, req_pc, req_diff) = {
        let mut r = manager.routing.lock().unwrap_or_else(|p| p.into_inner());
        let changed = r.toggle_target()?;
        let (snap, diffuser_txs) = r.broadcast_targets_and_state(changed);
        let req_pc = r.active_target == TARGET_PC;
        let req_diff = if req_pc {
            None
        } else {
            r.latest_conn_for(&r.active_target).map(|c| c.tx.clone())
        };
        (snap, diffuser_txs, req_pc, req_diff)
    };
    dispatch_target_change(app, &snap, diffuser_txs, req_pc, req_diff);
    Ok(snap)
}

pub(crate) async fn status_info(app: &AppHandle) -> Option<RemoteInfo> {
    let manager = app.state::<RemoteManager>();
    let guard = manager.running.lock().await;
    guard.as_ref().map(|r| info(app, &r.token, r.port))
}

async fn handle_socket(mut socket: WebSocket, shared: Arc<Shared>) {
    let mut rx = shared.tx.subscribe();
    let (targets_msg, state_msg, req_pc, req_diff) = {
        let manager = shared.app.state::<RemoteManager>();
        let r = manager.routing.lock().unwrap_or_else(|p| p.into_inner());
        let req_pc = r.active_target == TARGET_PC;
        let req_diff = if req_pc {
            None
        } else {
            r.latest_conn_for(&r.active_target).map(|c| c.tx.clone())
        };
        (r.targets_ws_message(), r.active_state_or_idle(), req_pc, req_diff)
    };
    if socket.send(Message::Text(targets_msg.into())).await.is_err() {
        return;
    }
    if socket.send(Message::Text(state_msg.into())).await.is_err() {
        return;
    }
    if req_pc {
        let _ = shared.app.emit("remote-request-state", json!({}));
    } else if let Some(tx) = req_diff {
        let _ = tx.send(json!({ "event": "remote-request-state", "payload": {} }).to_string());
    }

    loop {
        tokio::select! {
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(value) = serde_json::from_str::<serde_json::Value>(text.as_str()) {
                            let action = value.get("action").and_then(|a| a.as_str());
                            if action == Some("ping") {
                                let pong = json!({
                                    "type": "pong",
                                    "t": value.get("t").cloned().unwrap_or(json!(0)),
                                }).to_string();
                                if socket.send(Message::Text(pong.into())).await.is_err() { break; }
                            } else if action == Some("switch_target") {
                                if let Some(target) = value.get("target").and_then(|t| t.as_str()) {
                                    let _ = set_target_internal(&shared.app, target);
                                }
                            } else if action == Some("toggle_target") {
                                let _ = toggle_target_internal(&shared.app);
                            } else {
                                let diffuser_tx = {
                                    let manager = shared.app.state::<RemoteManager>();
                                    let r = manager.routing.lock().unwrap_or_else(|p| p.into_inner());
                                    if r.active_target == TARGET_PC {
                                        None
                                    } else {
                                        r.latest_conn_for(&r.active_target).map(|c| c.tx.clone())
                                    }
                                };
                                if let Some(tx) = diffuser_tx {
                                    let msg = json!({ "event": "remote-action", "payload": value }).to_string();
                                    let _ = tx.send(msg);
                                } else {
                                    let _ = shared.app.emit("remote-action", value);
                                }
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    _ => {}
                }
            }
            outgoing = rx.recv() => {
                match outgoing {
                    Ok(text) => {
                        if socket.send(Message::Text(text.into())).await.is_err() { break; }
                    }
                    // Un client lent ne doit JAMAIS être déconnecté pour retard.
                    Err(RecvError::Lagged(_)) => continue,
                    Err(RecvError::Closed) => break,
                }
            }
        }
    }
}

/// Diagnostic réseau de la télécommande (patch 53).
#[derive(Serialize, Clone)]
pub struct NetworkCheck {
    /// "windows" ou "other" (Linux / macOS : pas de diagnostic pour l'instant).
    pub platform: String,
    /// "Public", "Private" ou "DomainAuthenticated" ; `None` si inconnu.
    pub category: Option<String>,
    pub network_name: Option<String>,
    /// Vrai si le pare-feu Windows bloquera très probablement le téléphone.
    pub needs_fix: bool,
}

/// Résultat de la sonde PowerShell : `Catégorie|IndexInterface|NomDuRéseau`.
#[cfg_attr(not(windows), allow(dead_code))]
struct NetworkProbe {
    category: String,
    index: u32,
    name: String,
}

#[cfg_attr(not(windows), allow(dead_code))]
fn parse_probe(out: &str) -> Option<NetworkProbe> {
    let line = out.lines().map(str::trim).find(|l| !l.is_empty())?;
    let mut parts = line.splitn(3, '|');
    let category = parts.next()?.trim().to_string();
    let index = parts.next()?.trim().parse::<u32>().ok()?;
    let name = parts.next().unwrap_or("").trim().to_string();
    if category.is_empty() {
        return None;
    }
    Some(NetworkProbe { category, index, name })
}

#[cfg_attr(not(windows), allow(dead_code))]
fn check_from_probe(probe: Option<NetworkProbe>) -> NetworkCheck {
    match probe {
        Some(p) => NetworkCheck {
            platform: "windows".into(),
            needs_fix: p.category == "Public",
            network_name: if p.name.is_empty() { None } else { Some(p.name) },
            category: Some(p.category),
        },
        None => NetworkCheck {
            platform: "windows".into(),
            category: None,
            network_name: None,
            needs_fix: false,
        },
    }
}

#[cfg(windows)]
fn encode_powershell(script: &str) -> String {
    use base64::Engine;
    let utf16: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    base64::engine::general_purpose::STANDARD.encode(utf16)
}

/// Exécute un script PowerShell sans fenêtre ; renvoie (code de sortie, stdout).
#[cfg(windows)]
fn run_powershell(script: &str) -> Result<(i32, String), String> {
    let encoded = encode_powershell(script);
    let output = std::process::Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-ExecutionPolicy",
            "Bypass",
            "-EncodedCommand",
            encoded.as_str(),
        ])
        .creation_flags(0x08000000) // CREATE_NO_WINDOW
        .output()
        .map_err(|e| format!("PowerShell indisponible : {e}"))?;
    Ok((
        output.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&output.stdout).trim().to_string(),
    ))
}

/// Catégorie du réseau portant l'IP locale du PC (ou tout profil actif si VPN/adaptateur virtuel).
#[cfg(windows)]
fn probe_network() -> Option<NetworkProbe> {
    let ip_hint = local_ip()
        .and_then(|s| s.parse::<std::net::Ipv4Addr>().ok())
        .filter(|ip| !ip.is_loopback())
        .map(|ip| ip.to_string())
        .unwrap_or_default();
    let script = format!(
        r#"[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
try {{
  $profiles = @(Get-NetConnectionProfile | Where-Object {{ $_.IPv4Connectivity -ne 'Disconnected' -or $_.IPv6Connectivity -ne 'Disconnected' }})
  if (-not $profiles) {{ $profiles = @(Get-NetConnectionProfile) }}
  $pub = $profiles | Where-Object {{ $_.NetworkCategory -eq 'Public' }} | Select-Object -First 1
  if ($pub) {{
    Write-Output ('{{0}}|{{1}}|{{2}}' -f $pub.NetworkCategory, $pub.InterfaceIndex, $pub.Name)
    exit 0
  }}
  if ('{ip_hint}' -ne '') {{
    $idx = (Get-NetIPAddress -AddressFamily IPv4 -IPAddress '{ip_hint}' -ErrorAction SilentlyContinue | Select-Object -First 1).InterfaceIndex
    if ($idx) {{
      $p = Get-NetConnectionProfile -InterfaceIndex $idx -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($p) {{
        Write-Output ('{{0}}|{{1}}|{{2}}' -f $p.NetworkCategory, $idx, $p.Name)
        exit 0
      }}
    }}
  }}
  $first = $profiles | Select-Object -First 1
  if ($first) {{
    Write-Output ('{{0}}|{{1}}|{{2}}' -f $first.NetworkCategory, $first.InterfaceIndex, $first.Name)
    exit 0
  }}
  exit 3
}} catch {{ exit 3 }}"#
    );
    match run_powershell(&script) {
        Ok((0, out)) => parse_probe(&out),
        _ => None,
    }
}

#[cfg(windows)]
fn network_check_blocking() -> NetworkCheck {
    check_from_probe(probe_network())
}

#[cfg(not(windows))]
fn network_check_blocking() -> NetworkCheck {
    NetworkCheck {
        platform: "other".into(),
        category: None,
        network_name: None,
        needs_fix: false,
    }
}

/// Passe le réseau en « Privé » et (re)crée les règles pare-feu entrantes
/// pour la Télécommande (8765-8775), Diffuser (8780-8790) et mDNS (UDP 5353),
/// dans une session PowerShell élevée (invite UAC).
#[cfg(windows)]
fn fix_network_blocking() -> Result<NetworkCheck, String> {
    let probe = probe_network().ok_or_else(|| "Réseau local introuvable.".to_string())?;
    let exe = std::env::current_exe().map_err(|e| format!("Chemin de l'application inconnu : {e}"))?;
    let exe_ps = exe.to_string_lossy().replace('\'', "''");

    // Script exécuté en administrateur.
    let elevated = format!(
        r#"$ErrorActionPreference = 'Stop'
try {{
  Set-NetConnectionProfile -InterfaceIndex {index} -NetworkCategory Private
  Get-NetConnectionProfile | Where-Object {{ $_.NetworkCategory -eq 'Public' }} | ForEach-Object {{
    Set-NetConnectionProfile -InterfaceIndex $_.InterfaceIndex -NetworkCategory Private -ErrorAction SilentlyContinue
  }}
  Get-NetFirewallApplicationFilter -Program '{exe_ps}' -ErrorAction SilentlyContinue | Get-NetFirewallRule -ErrorAction SilentlyContinue | Where-Object {{ $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' }} | Remove-NetFirewallRule -ErrorAction SilentlyContinue
  Get-NetFirewallRule -DisplayName 'AetherVault Media - Telecommande' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Get-NetFirewallRule -DisplayName 'AetherVault Media - Diffuser' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  Get-NetFirewallRule -DisplayName 'AetherVault Media - mDNS' -ErrorAction SilentlyContinue | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName 'AetherVault Media - Telecommande' -Direction Inbound -Action Allow -Protocol TCP -LocalPort '8765-8775' -Program '{exe_ps}' -Profile Private | Out-Null
  New-NetFirewallRule -DisplayName 'AetherVault Media - Diffuser' -Direction Inbound -Action Allow -Protocol TCP -LocalPort '8780-8790' -Program '{exe_ps}' -Profile Private | Out-Null
  New-NetFirewallRule -DisplayName 'AetherVault Media - mDNS' -Direction Inbound -Action Allow -Protocol UDP -LocalPort '5353' -Program '{exe_ps}' -Profile Private | Out-Null
  exit 0
}} catch {{ exit 1 }}"#,
        index = probe.index,
    );
    // Lanceur non élevé : demande l'UAC ; code 5 = autorisation refusée.
    let launcher = format!(
        r#"$ErrorActionPreference = 'Stop'
try {{
  $p = Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-EncodedCommand','{encoded}'
  exit $p.ExitCode
}} catch {{ exit 5 }}"#,
        encoded = encode_powershell(&elevated),
    );

    log::info!("[remote] passage du réseau « {} » en Privé (UAC)", probe.name);
    let (code, _) = run_powershell(&launcher)?;
    match code {
        0 => {}
        5 => return Err("Autorisation administrateur refusée : le réseau n'a pas été modifié.".into()),
        other => return Err(format!("Windows a refusé la modification (code {other}).")),
    }

    let after_probe = probe_network().ok_or_else(|| {
    "La modification a été exécutée, mais le profil réseau n'a pas pu être vérifié. La correction n'est pas confirmée.".to_string()
})?;

if after_probe.category != "Private" {
    return Err(format!(
        "Le réseau est toujours classé « {} » : le passage en privé n'a pas été confirmé.",
        after_probe.category
    ));
}

Ok(check_from_probe(Some(after_probe)))
}

#[cfg(not(windows))]
fn fix_network_blocking() -> Result<NetworkCheck, String> {
    Err("Cette correction n'est disponible que sous Windows.".into())
}

#[tauri::command]
pub async fn remote_network_check() -> Result<NetworkCheck, String> {
    tauri::async_runtime::spawn_blocking(network_check_blocking)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remote_fix_network() -> Result<NetworkCheck, String> {
    tauri::async_runtime::spawn_blocking(fix_network_blocking)
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_probe_reads_category_index_and_name() {
        let p = parse_probe("Public|10|Bbox-ABCD 5G\r\n").unwrap();
        assert_eq!(p.category, "Public");
        assert_eq!(p.index, 10);
        assert_eq!(p.name, "Bbox-ABCD 5G");
    }

    #[test]
    fn parse_probe_keeps_pipes_inside_the_network_name() {
        let p = parse_probe("Private|3|Wi|Fi").unwrap();
        assert_eq!(p.name, "Wi|Fi");
    }

    #[test]
    fn parse_probe_rejects_garbage() {
        assert!(parse_probe("").is_none());
        assert!(parse_probe("Public|abc|x").is_none());
        assert!(parse_probe("|3|x").is_none());
    }

    #[test]
    fn only_public_networks_need_a_fix() {
        let public = check_from_probe(parse_probe("Public|10|Box"));
        let private = check_from_probe(parse_probe("Private|10|Box"));
        let domain = check_from_probe(parse_probe("DomainAuthenticated|10|Corp"));
        assert!(public.needs_fix);
        assert!(!private.needs_fix);
        assert!(!domain.needs_fix);
        assert!(!check_from_probe(None).needs_fix);
    }

    #[test]
    fn routing_auto_switches_on_diffuser_connect_and_falls_back_on_disconnect() {
        let mut r = RoutingState::default();
        assert_eq!(r.active_target, TARGET_PC);

        let (tx1, _rx1) = mpsc::unbounded_channel();
        let (c1, switched1) = r.register_conn("tv1", "Samsung (Tizen)", "192.168.1.40", tx1);
        assert!(switched1);
        assert_eq!(r.active_target, "tv1");
        assert_eq!(r.targets().len(), 2);

        // Deuxième onglet pour la même session : pas de bascule redondante, un seul élément dans la liste.
        let (tx1b, _rx1b) = mpsc::unbounded_channel();
        let (c1b, switched1b) = r.register_conn("tv1", "Samsung (Tizen)", "192.168.1.40", tx1b);
        assert!(!switched1b);
        assert_eq!(r.targets().len(), 2);

        // Fermeture du premier onglet : le second reste actif, pas de retour au PC.
        assert!(!r.unregister_conn(c1));
        assert_eq!(r.active_target, "tv1");

        // Fermeture du dernier onglet : retour automatique sur le PC.
        assert!(r.unregister_conn(c1b));
        assert_eq!(r.active_target, TARGET_PC);
        assert_eq!(r.targets().len(), 1);
    }

    #[test]
    fn routing_prevents_state_conflicts_across_targets() {
        let mut r = RoutingState::default();
        let (tx_tv, _rx_tv) = mpsc::unbounded_channel();
        let (c_tv, _) = r.register_conn("tv1", "LG (webOS)", "192.168.1.50", tx_tv);
        let (tx_pc_web, _rx_pc_web) = mpsc::unbounded_channel();
        let (c_web, _) = r.register_conn("web2", "Chrome", "192.168.1.25", tx_web_guard(tx_pc_web));

        assert_eq!(r.active_target, "web2");
        assert!(r.accept_pc_state(r#"{"title":"PC"}"#.into()).is_none());
        assert!(r.accept_diffuser_state(c_tv, "tv1", r#"{"title":"TV"}"#.into()).is_none());
        assert_eq!(
            r.accept_diffuser_state(c_web, "web2", r#"{"title":"Web"}"#.into()).as_deref(),
            Some(r#"{"title":"Web"}"#)
        );

        // Bascule manuelle sur le PC : seul le PC est relayé.
        assert!(r.set_target(TARGET_PC).unwrap());
        assert_eq!(
            r.accept_pc_state(r#"{"title":"PC 2"}"#.into()).as_deref(),
            Some(r#"{"title":"PC 2"}"#)
        );
        assert!(r.accept_diffuser_state(c_web, "web2", r#"{"title":"Web 2"}"#.into()).is_none());

        // Cible inconnue refusée.
        assert!(r.set_target("absent").is_err());

        // Arrêt de Diffuser : nettoyage complet.
        assert!(r.clear_conns());
        assert_eq!(r.active_target, TARGET_PC);
        assert!(r.toggle_target().is_err());
    }

    fn tx_web_guard(tx: mpsc::UnboundedSender<String>) -> mpsc::UnboundedSender<String> {
        tx
    }
}

#[tauri::command]
pub async fn remote_start(
    app: AppHandle,
    state: tauri::State<'_, RemoteManager>,
) -> Result<RemoteInfo, String> {
    let mut guard = state.running.lock().await;
    if let Some(running) = guard.as_ref() {
        return Ok(info(&app, &running.token, running.port));
    }
    let token = format!("{:032x}", rand::thread_rng().gen::<u128>());
    let mut listener = None;
    let mut port = 0u16;
    for candidate in PORT_RANGE {
        if let Ok(l) = tokio::net::TcpListener::bind(("0.0.0.0", candidate)).await {
            listener = Some(l);
            port = candidate;
            break;
        }
    }
    let listener = listener.ok_or_else(|| "Aucun port libre (8765-8775).".to_string())?;
    let (tx, _) = broadcast::channel::<String>(64);
    {
        let mut r = state.routing.lock().unwrap_or_else(|p| p.into_inner());
        r.remote_tx = Some(tx.clone());
    }
    let shared = Arc::new(Shared {
        token: token.clone(),
        app: app.clone(),
        tx: tx.clone(),
    });
    let listen_app = app.clone();
    let listen_id = app.listen("remote-state", move |event| {
        let raw = event.payload().to_string();
        let manager = listen_app.state::<RemoteManager>();
        let forward = {
            let mut r = manager.routing.lock().unwrap_or_else(|p| p.into_inner());
            r.accept_pc_state(raw)
        };
        if let Some(msg) = forward {
            let _ = tx.send(msg);
        }
    });
    let router = Router::new()
        .route("/", get(index))
        .route("/auth", get(auth))
        .route("/ws", get(ws_handler))
        .route("/cover", get(cover_handler))
        .route("/manifest.webmanifest", get(manifest))
        .route("/sw.js", get(sw))
        .route("/icon.svg", get(icon))
        .with_state(shared);
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    *guard = Some(Running { token: token.clone(), port, task, listen_id });
    drop(guard);
    crate::services::mdns::publish_remote(Some(port));

    let (snap, diffuser_txs) = {
        let r = state.routing.lock().unwrap_or_else(|p| p.into_inner());
        (r.snapshot(), r.conns.iter().map(|c| c.tx.clone()).collect::<Vec<_>>())
    };
    dispatch_target_change(&app, &snap, diffuser_txs, false, None);

    Ok(info(&app, &token, port))
}

#[tauri::command]
pub async fn remote_stop(
    app: AppHandle,
    state: tauri::State<'_, RemoteManager>,
) -> Result<(), String> {
    app.state::<crate::services::tunnel::TunnelManager>()
        .stop(crate::services::tunnel::TunnelKind::Remote);
    let mut guard = state.running.lock().await;
    if let Some(running) = guard.take() {
        crate::services::mdns::publish_remote(None);
        running.task.abort();
        app.unlisten(running.listen_id);
    }
    drop(guard);
    let (snap, diffuser_txs) = {
        let mut r = state.routing.lock().unwrap_or_else(|p| p.into_inner());
        r.remote_tx = None;
        (r.snapshot(), r.conns.iter().map(|c| c.tx.clone()).collect::<Vec<_>>())
    };
    dispatch_target_change(&app, &snap, diffuser_txs, false, None);
    Ok(())
}

#[tauri::command]
pub async fn remote_status(
    app: AppHandle,
    state: tauri::State<'_, RemoteManager>,
) -> Result<Option<RemoteInfo>, String> {
    let guard = state.running.lock().await;
    Ok(guard.as_ref().map(|r| info(&app, &r.token, r.port)))
}

#[tauri::command]
pub fn remote_get_custom_url(state: tauri::State<'_, crate::state::AppState>) -> Result<Option<String>, String> {
    let conn = state.get_conn()?;
    Ok(
        crate::db::repositories::settings_repository::get(&conn, KEY_REMOTE_CUSTOM_URL)
            .map_err(|e| e.to_string())?
            .filter(|s| !s.trim().is_empty()),
    )
}

#[tauri::command]
pub async fn remote_set_custom_url(
    app: AppHandle,
    state: tauri::State<'_, RemoteManager>,
    url: Option<String>,
) -> Result<Option<RemoteInfo>, String> {
    let normalized = crate::diffuser::normalize_custom_base_url(url.as_deref().unwrap_or(""))?;
    {
        let app_state = app.state::<crate::state::AppState>();
        let conn = app_state.get_conn()?;
        crate::db::repositories::settings_repository::set(
            &conn,
            KEY_REMOTE_CUSTOM_URL,
            normalized.as_deref().unwrap_or(""),
        )
        .map_err(|e| e.to_string())?;
    }
    let guard = state.running.lock().await;
    Ok(guard.as_ref().map(|r| info(&app, &r.token, r.port)))
}

#[tauri::command]
pub async fn remote_get_targets(app: AppHandle) -> Result<TargetsSnapshot, String> {
    Ok(targets_snapshot_of(&app))
}

#[tauri::command]
pub async fn remote_set_target(
    app: AppHandle,
    target: String,
) -> Result<TargetsSnapshot, String> {
    set_target_internal(&app, &target)
}

#[tauri::command]
pub fn remote_tunnel_status(app: AppHandle) -> crate::services::tunnel::TunnelStatus {
    crate::services::tunnel::status_of(&app, crate::services::tunnel::TunnelKind::Remote)
}

#[tauri::command]
pub async fn remote_tunnel_start(
    app: AppHandle,
    state: tauri::State<'_, RemoteManager>,
) -> Result<crate::services::tunnel::TunnelStatus, String> {
    let started = remote_start(app.clone(), state).await?;
    crate::services::tunnel::start_for(
        &app,
        crate::services::tunnel::TunnelKind::Remote,
        started.port,
    )
    .await
}

#[tauri::command]
pub async fn remote_tunnel_stop(app: AppHandle) -> Result<(), String> {
    app.state::<crate::services::tunnel::TunnelManager>()
        .stop(crate::services::tunnel::TunnelKind::Remote);
    Ok(())
}