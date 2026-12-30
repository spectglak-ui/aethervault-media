//! « Diffuser » — serveur HTTP + WebSocket embarqué (réseau local uniquement).
//!
//! Routes :
//! - `POST /_diffuser/pair`            appairage par code (public, limité en essais)
//! - `POST /_diffuser/invoke/{cmd}`    commande de la liste blanche (session requise)
//! - `GET  /_diffuser/events`          événements du logiciel (WebSocket)
//! - `GET  /_diffuser/file?p=…`        images (affiches, miniatures…) hors coffre
//! - `GET  /_diffuser/boot.js`         pont Tauri→HTTP + préférences du PC
//! - tout autre GET                    l'interface du logiciel (ou la page d'appairage)
use std::collections::HashMap;
use std::io::Read;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path as FsPath, PathBuf};
use std::sync::{Arc, Mutex};

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, Path, Query, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::ipc::InvokeResponseBody;
use tauri::{AppHandle, Manager};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::mpsc;

use super::auth::{PairError, Session, COOKIE_NAME, SESSION_MAX_AGE_SECS};
use super::media::{self, MediaError};
use super::{dispatch, Shared};
use crate::state::AppState;

const SHIM_JS: &str = include_str!("shim.js");
const PLAYER_JS: &str = include_str!("player.js");
const TVNAV_JS: &str = include_str!("tvnav.js");
/// hls.js (Apache-2.0, voir `hls.js.LICENSE.txt`) : lit le HLS dans les navigateurs sans HLS natif.
const HLS_JS: &str = include_str!("hls.min.js");
const PAIRING_HTML: &str = include_str!("pairing.html");
const MAX_IMAGE_BYTES: u64 = 25 * 1024 * 1024;
const MAX_ARGS_BYTES: usize = 256 * 1024;

pub fn router(shared: Arc<Shared>) -> Router {
    Router::new()
        .route("/_diffuser/pair", post(pair))
        .route("/_diffuser/logout", post(logout))
        .route("/_diffuser/invoke/{cmd}", post(invoke_cmd))
        .route("/_diffuser/events", get(events_ws))
        .route("/_diffuser/remote/state", get(remote_state_route))
        .route("/_diffuser/remote/target", post(remote_target_route))
        .route("/_diffuser/file", get(file))
        .route("/_diffuser/media", get(media_file))
        .route("/_diffuser/subtitle", get(subtitle_route))
        .route("/_diffuser/play", post(play_route))
        .route("/_diffuser/play/stop", post(play_stop_route))
        .route("/_diffuser/online_play", post(online_play_route))
        .route("/_diffuser/online_stream/{token}", get(online_stream_route))
        .route("/_diffuser/hls/{id}/{name}", get(hls_route))
        .route("/_diffuser/hls.min.js", get(hls_js_route))
        .route("/_diffuser/boot.js", get(boot_js))
        .fallback(get(static_files))
        .layer(middleware::from_fn_with_state(shared.clone(), guard))
        .with_state(shared)
}

// ---------------------------------------------------------------- utilitaires

fn json_response(status: StatusCode, value: Value) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, "application/json")],
        value.to_string(),
    )
        .into_response()
}

fn cookie_token(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    let prefix = format!("{COOKIE_NAME}=");
    raw.split(';')
        .map(str::trim)
        .find_map(|part| part.strip_prefix(prefix.as_str()))
        .map(str::to_string)
}

fn active_profile(shared: &Shared) -> Option<i64> {
    let state = shared.app.state::<AppState>();
    let guard = state
        .active_profile_id
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let value = *guard;
    drop(guard);
    value
}

/// Session valide ET toujours liée au profil actif du PC.
fn authenticate(shared: &Shared, headers: &HeaderMap) -> Result<Session, Response> {
    let unauthorized = |reason: &str| {
        json_response(
            StatusCode::UNAUTHORIZED,
            json!({ "error": "unauthorized", "reason": reason }),
        )
    };
    let token = cookie_token(headers).ok_or_else(|| unauthorized("no-session"))?;
    let session = shared
        .auth
        .authenticate(&token)
        .ok_or_else(|| unauthorized("invalid-session"))?;
    match active_profile(shared) {
        Some(id) if id == session.profile_id => Ok(session),
        _ => Err(unauthorized("profile-changed")),
    }
}

fn strip_default_origin_port<'a>(raw: &'a str, default_port: Option<&str>) -> &'a str {
    let trimmed = raw.trim().trim_end_matches('/');
    let host_part = trimmed.split('/').next().unwrap_or(trimmed);
    if let Some(port) = default_port {
        if let Some(stripped) = host_part.strip_suffix(port) {
            return stripped;
        }
    }
    host_part
}

/// Un navigateur qui envoie `Origin` doit viser le même hôte que `Host`.
pub(crate) fn same_origin(origin: Option<&str>, host: Option<&str>) -> bool {
    let Some(origin) = origin else { return true };
    let Some(host) = host else { return false };
    let (default_port, origin_rest) = if let Some(rest) = origin.trim().strip_prefix("https://") {
        (Some(":443"), rest)
    } else if let Some(rest) = origin.trim().strip_prefix("http://") {
        (Some(":80"), rest)
    } else {
        (None, origin.trim())
    };
    let norm_origin = strip_default_origin_port(origin_rest, default_port);
    let norm_host = strip_default_origin_port(host, default_port);
    norm_origin.eq_ignore_ascii_case(norm_host)
}

#[cfg(test)]
mod origin_port_tests {
    use super::*;

    #[test]
    fn same_origin_ignores_default_https_and_http_ports() {
        assert!(same_origin(
            Some("https://tv.example.com"),
            Some("tv.example.com:443")
        ));
        assert!(same_origin(
            Some("https://tv.example.com:443/"),
            Some("tv.example.com")
        ));
        assert!(same_origin(
            Some("http://salon.local:80"),
            Some("salon.local")
        ));
        assert!(!same_origin(
            Some("https://tv.example.com"),
            Some("tv.example.com:8443")
        ));
    }
}

pub(crate) fn effective_client_ip(addr: SocketAddr, headers: &HeaderMap) -> IpAddr {
    let peer = addr.ip();
    if peer.is_loopback() {
        if let Some(cf) = headers
            .get("cf-connecting-ip")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.trim().parse::<IpAddr>().ok())
        {
            return cf;
        }
        if let Some(first) = headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(',').next())
            .and_then(|s| s.trim().parse::<IpAddr>().ok())
        {
            return first;
        }
    }
    peer
}

pub(crate) fn is_https_request(headers: &HeaderMap) -> bool {
    if let Some(proto) = headers
        .get("x-forwarded-proto")
        .and_then(|v| v.to_str().ok())
    {
        if proto.trim().eq_ignore_ascii_case("https") {
            return true;
        }
    }
    if let Some(visitor) = headers.get("cf-visitor").and_then(|v| v.to_str().ok()) {
        if visitor.contains("\"https\"") {
            return true;
        }
    }
    false
}

fn is_lan_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => v6.is_loopback() || v6.is_unique_local() || v6.is_unicast_link_local(),
    }
}

pub(crate) fn is_remote_request(addr: SocketAddr, headers: &HeaderMap) -> bool {
    let client_ip = effective_client_ip(addr, headers);
    if addr.ip().is_loopback() {
        let proxied = headers.contains_key("cf-connecting-ip")
            || headers.contains_key("cf-ray")
            || headers.contains_key("x-forwarded-host");
        return proxied || !is_lan_ip(client_ip);
    }
    !is_lan_ip(client_ip)
}

fn same_origin_or_allowed(
    origin: Option<&str>,
    host: Option<&str>,
    custom_host: Option<&str>,
    tunnel_host: Option<&str>,
) -> bool {
    if same_origin_or_custom(origin, host, custom_host) {
        return true;
    }
    if let Some(tun) = tunnel_host {
        return same_origin(origin, Some(tun));
    }
    false
}

fn same_origin_or_custom(
    origin: Option<&str>,
    host: Option<&str>,
    custom_host: Option<&str>,
) -> bool {
    if same_origin(origin, host) {
        return true;
    }
    if let Some(custom) = custom_host {
        return same_origin(origin, Some(custom));
    }
    false
}

fn is_ws_upgrade(headers: &HeaderMap) -> bool {
    headers
        .get(header::UPGRADE)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.eq_ignore_ascii_case("websocket"))
        .unwrap_or(false)
}

/// Nom lisible d'un appareil, d'après son User-Agent.
pub(crate) fn device_label(ua: &str) -> String {
    let u = ua.to_ascii_lowercase();
    let label = if u.contains("tizen") {
        "Samsung (Tizen)"
    } else if u.contains("web0s") || u.contains("webos") {
        "LG (webOS)"
    } else if u.contains("aft") && u.contains("android") || u.contains("silk") {
        "Fire TV"
    } else if u.contains("android") && (u.contains("tv") || u.contains("bravia")) {
        "Android TV"
    } else if u.contains("android") {
        "Android"
    } else if u.contains("iphone") || u.contains("ipad") {
        "iPhone / iPad"
    } else if u.contains("edg/") {
        "Edge"
    } else if u.contains("firefox") {
        "Firefox"
    } else if u.contains("chrome") {
        "Chrome"
    } else if u.contains("safari") {
        "Safari"
    } else {
        "Navigateur"
    };
    label.to_string()
}

fn last_segment_has_extension(path: &str) -> bool {
    path.rsplit('/').next().map(|s| s.contains('.')).unwrap_or(false)
}

fn pairing_page(message: &str) -> Response {
    let html = PAIRING_HTML.replace("{{MESSAGE}}", message);
    (
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        html,
    )
        .into_response()
}

// ------------------------------------------------------------------ middleware

async fn guard(State(shared): State<Arc<Shared>>, req: Request, next: Next) -> Response {
    if *shared.stop_tx.borrow() {
        let mut res = json_response(StatusCode::SERVICE_UNAVAILABLE, json!({ "error": "stopped" }));
        res.headers_mut()
            .insert(header::CONNECTION, HeaderValue::from_static("close"));
        return res;
    }
    let state_changing = req.method() != Method::GET && req.method() != Method::HEAD;
    if state_changing || is_ws_upgrade(req.headers()) {
        let origin = req.headers().get(header::ORIGIN).and_then(|v| v.to_str().ok());
        let host = req.headers().get(header::HOST).and_then(|v| v.to_str().ok());
        let custom_host = shared
            .custom_origin
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        let tunnel_host = shared
            .app
            .state::<crate::services::tunnel::TunnelManager>()
            .active_url(crate::services::tunnel::TunnelKind::Diffuser)
            .and_then(|u| super::extract_host_port(&u));
        if !same_origin_or_allowed(origin, host, custom_host.as_deref(), tunnel_host.as_deref()) {
            return json_response(StatusCode::FORBIDDEN, json!({ "error": "origin" }));
        }
    }
    let mut res = next.run(req).await;
    let headers = res.headers_mut();
    headers.insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    headers.insert("referrer-policy", HeaderValue::from_static("no-referrer"));
    if !headers.contains_key(header::CACHE_CONTROL) {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    }
    res
}

// ------------------------------------------------------------------- appairage

#[derive(Deserialize)]
struct PairRequest {
    code: String,
}

async fn pair(
    State(shared): State<Arc<Shared>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<PairRequest>,
) -> Response {
    let Some(profile_id) = active_profile(&shared) else {
        return json_response(
            StatusCode::CONFLICT,
            json!({ "error": "no-profile", "message": "Aucun profil n'est connecté sur le PC." }),
        );
    };
    let ua = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let name = device_label(ua);
    let client_ip = effective_client_ip(addr, &headers);
    let secure_flag = if is_https_request(&headers) { "; Secure" } else { "" };
    match shared.auth.try_pair(client_ip, &req.code, profile_id, &name) {
        Ok((token, session)) => {
            super::persist_sessions(&shared);
            log::info!("[diffuser] appareil appairé : {} ({})", session.name, session.ip);
            let cookie = format!(
                "{COOKIE_NAME}={token}; Path=/; Max-Age={SESSION_MAX_AGE_SECS}; HttpOnly; SameSite=Lax{secure_flag}"
            );
            let mut res = json_response(StatusCode::OK, json!({ "ok": true }));
            if let Ok(value) = HeaderValue::from_str(&cookie) {
                res.headers_mut().insert(header::SET_COOKIE, value);
            }
            res
        }
        Err(PairError::Locked(secs)) => json_response(
            StatusCode::TOO_MANY_REQUESTS,
            json!({ "error": "locked", "retry_after": secs,
                    "message": format!("Trop d'essais. Réessayez dans {secs} s.") }),
        ),
        Err(PairError::Invalid { code_renewed }) => json_response(
            StatusCode::UNAUTHORIZED,
            json!({ "error": "invalid-code", "code_renewed": code_renewed,
                    "message": if code_renewed { "Code incorrect. Le code a été renouvelé sur le PC." } else { "Code incorrect." } }),
        ),
    }
}

async fn logout(State(shared): State<Arc<Shared>>, headers: HeaderMap) -> Response {
    let session = match authenticate(&shared, &headers) {
        Ok(s) => s,
        Err(r) => return r,
    };
    shared.auth.remove(&session.id);
    super::persist_sessions(&shared);
    crate::remote::close_diffuser_session_conns(&shared.app, &session.id);
    let secure_flag = if is_https_request(&headers) { "; Secure" } else { "" };
    let mut res = json_response(StatusCode::OK, json!({ "ok": true }));
    res.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&format!("{COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax{secure_flag}"))
            .unwrap_or_else(|_| HeaderValue::from_static("")),
    );
    res
}

// ------------------------------------------------------------ commandes (invoke)

async fn invoke_cmd(
    State(shared): State<Arc<Shared>>,
    Path(cmd): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    if !dispatch::is_allowed(&cmd) {
        return json_response(
            StatusCode::FORBIDDEN,
            json!({ "error": "unavailable",
                    "message": format!("« {cmd} » n'est pas disponible sur la télé (réservé au PC).") }),
        );
    }
    if body.len() > MAX_ARGS_BYTES {
        return json_response(StatusCode::PAYLOAD_TOO_LARGE, json!({ "error": "too-large" }));
    }
    let args: Value = if body.is_empty() {
        json!({})
    } else {
        match serde_json::from_slice(&body) {
            Ok(v) => v,
            Err(_) => return json_response(StatusCode::BAD_REQUEST, json!({ "error": "bad-json" })),
        }
    };
    if !args.is_object() {
        return json_response(StatusCode::BAD_REQUEST, json!({ "error": "args-must-be-object" }));
    }
    match dispatch::invoke(&shared.app, &cmd, args).await {
        Ok(InvokeResponseBody::Json(text)) => (
            [(header::CONTENT_TYPE, "application/json")],
            dispatch::sanitize_json_text(&cmd, &text),
        )
            .into_response(),
        Ok(InvokeResponseBody::Raw(bytes)) => (
            [
                (header::CONTENT_TYPE, "application/octet-stream"),
                (header::HeaderName::from_static("x-diffuser-raw"), "1"),
            ],
            bytes,
        )
            .into_response(),
        Err(value) => json_response(StatusCode::UNPROCESSABLE_ENTITY, json!({ "error": value })),
    }
}

// ------------------------------------------------------------------ événements

struct ConnGuard {
    app: AppHandle,
    conn_id: u64,
}

impl Drop for ConnGuard {
    fn drop(&mut self) {
        crate::remote::unregister_diffuser_conn(&self.app, self.conn_id);
    }
}

async fn events_ws(
    ws: WebSocketUpgrade,
    State(shared): State<Arc<Shared>>,
    headers: HeaderMap,
) -> Response {
    let session = match authenticate(&shared, &headers) {
        Ok(s) => s,
        Err(r) => return r,
    };
    ws.on_upgrade(move |socket| ws_loop(socket, shared, session))
}

async fn ws_loop(mut socket: WebSocket, shared: Arc<Shared>, session: Session) {
    let mut rx = shared.events_tx.subscribe();
    let mut stop = shared.stop_tx.subscribe();
    let (direct_tx, mut direct_rx) = mpsc::unbounded_channel::<String>();
    let conn_id = crate::remote::register_diffuser_conn(
        &shared.app,
        &session.id,
        &session.name,
        &session.ip,
        direct_tx,
    );
    let _guard = ConnGuard {
        app: shared.app.clone(),
        conn_id,
    };
    loop {
        if *stop.borrow() {
            break;
        }
        tokio::select! {
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        if let Ok(value) = serde_json::from_str::<Value>(text.as_str()) {
                            if value.get("type").and_then(Value::as_str) == Some("remote-state") {
                                let payload = value.get("payload").cloned().unwrap_or(Value::Null);
                                crate::remote::handle_diffuser_state(
                                    &shared.app,
                                    conn_id,
                                    &session.id,
                                    payload,
                                );
                            }
                        }
                    }
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                    _ => {}
                }
            }
            direct = direct_rx.recv() => {
                match direct {
                    Some(text) => {
                        if active_profile(&shared) != Some(session.profile_id) { break; }
                        if socket.send(Message::Text(text.into())).await.is_err() { break; }
                    }
                    None => break,
                }
            }
            outgoing = rx.recv() => {
                match outgoing {
                    Ok(text) => {
                        if active_profile(&shared) != Some(session.profile_id) { break; }
                        if socket.send(Message::Text(text.into())).await.is_err() { break; }
                    }
                    // Un client lent ne doit jamais être déconnecté pour retard.
                    Err(RecvError::Lagged(_)) => continue,
                    Err(RecvError::Closed) => break,
                }
            }
            _ = stop.changed() => break,
        }
    }
}

#[derive(Deserialize)]
struct RemoteTargetRequest {
    target: String,
}

async fn remote_state_route(State(shared): State<Arc<Shared>>, headers: HeaderMap) -> Response {
    let session = match authenticate(&shared, &headers) {
        Ok(s) => s,
        Err(r) => return r,
    };
    let remote = crate::remote::status_info(&shared.app).await;
    let targets = crate::remote::targets_snapshot_of(&shared.app);
    json_response(
        StatusCode::OK,
        json!({
            "remote": remote,
            "targets": targets,
            "current_device_id": session.id,
        }),
    )
}

async fn remote_target_route(
    State(shared): State<Arc<Shared>>,
    headers: HeaderMap,
    Json(req): Json<RemoteTargetRequest>,
) -> Response {
    let session = match authenticate(&shared, &headers) {
        Ok(s) => s,
        Err(r) => return r,
    };
    match crate::remote::set_target_internal(&shared.app, &req.target) {
        Ok(targets) => {
            let remote = crate::remote::status_info(&shared.app).await;
            json_response(
                StatusCode::OK,
                json!({
                    "remote": remote,
                    "targets": targets,
                    "current_device_id": session.id,
                }),
            )
        }
        Err(message) => json_response(StatusCode::BAD_REQUEST, json!({ "error": message })),
    }
}

// ---------------------------------------------------------------------- images

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum FileError {
    BadRequest,
    Forbidden,
    NotFound,
    TooLarge,
}

pub(crate) fn image_mime(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "avif" => Some("image/avif"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

/// Valide un chemin d'image demandé par la page : absolu, extension d'image,
/// à l'intérieur d'un dossier autorisé (données de l'app ou bibliothèque
/// publique), hors tout dossier « coffre » / « privé », taille raisonnable.
pub(crate) fn resolve_image(
    roots: &[PathBuf],
    raw: &str,
) -> Result<(PathBuf, &'static str), FileError> {
    if raw.is_empty() || raw.len() > 4096 || raw.contains('\0') {
        return Err(FileError::BadRequest);
    }
    let path = FsPath::new(raw);
    if !path.is_absolute() {
        return Err(FileError::BadRequest);
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .ok_or(FileError::Forbidden)?;
    let mime = image_mime(ext).ok_or(FileError::Forbidden)?;
    let canon = std::fs::canonicalize(path).map_err(|_| FileError::NotFound)?;
    for root in roots {
        let Ok(root_canon) = std::fs::canonicalize(root) else { continue };
        if let Ok(rel) = canon.strip_prefix(&root_canon) {
            let sensitive = rel.components().any(|c| {
                let s = c.as_os_str().to_string_lossy().to_ascii_lowercase();
                s.contains("vault") || s.starts_with("private")
            });
            if sensitive {
                return Err(FileError::Forbidden);
            }
            let meta = std::fs::metadata(&canon).map_err(|_| FileError::NotFound)?;
            if !meta.is_file() {
                return Err(FileError::NotFound);
            }
            if meta.len() > MAX_IMAGE_BYTES {
                return Err(FileError::TooLarge);
            }
            return Ok((canon, mime));
        }
    }
    Err(FileError::Forbidden)
}

fn allowed_roots(app: &AppHandle, cache: Option<&Mutex<Option<(std::time::Instant, Vec<PathBuf>)>>>) -> Vec<PathBuf> {
    if let Some(m) = cache {
        let guard = m.lock().unwrap_or_else(|p| p.into_inner());
        if let Some((at, roots)) = guard.as_ref() {
            if at.elapsed() < std::time::Duration::from_secs(10) {
                return roots.clone();
            }
        }
    }
    let state = app.state::<AppState>();
    let mut roots = vec![PathBuf::from(&state.data_dir)];
    if let Ok(conn) = state.get_conn() {
        if let Ok(mut stmt) = conn.prepare("SELECT path FROM library_folders") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                roots.extend(rows.flatten().map(PathBuf::from));
            }
        }
        if let Ok(mut stmt) = conn.prepare("SELECT path FROM reading_folders") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                roots.extend(rows.flatten().map(PathBuf::from));
            }
        }
    }
    if let Some(m) = cache {
        *m.lock().unwrap_or_else(|p| p.into_inner()) = Some((std::time::Instant::now(), roots.clone()));
    }
    roots
}

pub(crate) async fn serve_safe_image(app: &AppHandle, raw: String) -> Response {
    serve_safe_image_cached(app, raw, None).await
}

async fn serve_safe_image_cached(
    app: &AppHandle,
    raw: String,
    cache: Option<&Mutex<Option<(std::time::Instant, Vec<PathBuf>)>>>,
) -> Response {
    let roots = allowed_roots(app, cache);
    let result = tauri::async_runtime::spawn_blocking(move || {
        let (path, mime) = resolve_image(&roots, &raw)?;
        let bytes = std::fs::read(path).map_err(|_| FileError::NotFound)?;
        Ok::<_, FileError>((bytes, mime))
    })
    .await;
    match result {
        Ok(Ok((bytes, mime))) => (
            [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "private, max-age=86400"),
                // Une image SVG ouverte directement ne doit exécuter aucun script.
                (header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; sandbox"),
            ],
            bytes,
        )
            .into_response(),
        Ok(Err(FileError::BadRequest)) => StatusCode::BAD_REQUEST.into_response(),
        Ok(Err(FileError::Forbidden)) => StatusCode::FORBIDDEN.into_response(),
        Ok(Err(FileError::TooLarge)) => StatusCode::PAYLOAD_TOO_LARGE.into_response(),
        Ok(Err(FileError::NotFound)) | Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn file(
    State(shared): State<Arc<Shared>>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    let raw = query.get("p").cloned().unwrap_or_default();
    serve_safe_image_cached(&shared.app, raw, Some(&shared.roots_cache)).await
}

// ------------------------------------------------------------ lecture directe

async fn media_file(
    State(shared): State<Arc<Shared>>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    let raw = query.get("p").cloned().unwrap_or_default();
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let app = shared.app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || media::serve(&app, &raw, range.as_deref())).await;
    match result {
        Ok(Ok(chunk)) => {
            let status = if chunk.total == 0 { StatusCode::OK } else { StatusCode::PARTIAL_CONTENT };
            let mut res = (
                status,
                [
                    (header::CONTENT_TYPE, chunk.mime.to_string()),
                    (header::ACCEPT_RANGES, "bytes".to_string()),
                    (header::CACHE_CONTROL, "private, no-store".to_string()),
                ],
                chunk.bytes,
            )
                .into_response();
            if chunk.total > 0 {
                if let Ok(value) = HeaderValue::from_str(&format!("bytes {}-{}/{}", chunk.start, chunk.end, chunk.total)) {
                    res.headers_mut().insert(header::CONTENT_RANGE, value);
                }
            }
            res
        }
        Ok(Err(MediaError::BadRequest)) => StatusCode::BAD_REQUEST.into_response(),
        Ok(Err(MediaError::Forbidden)) => StatusCode::FORBIDDEN.into_response(),
        Ok(Err(MediaError::RangeNotSatisfiable { total })) => (
            StatusCode::RANGE_NOT_SATISFIABLE,
            [(header::CONTENT_RANGE, format!("bytes */{total}"))],
        )
            .into_response(),
        Ok(Err(MediaError::NotFound)) | Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn subtitle_route(
    State(shared): State<Arc<Shared>>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    let path = query.get("p").cloned().unwrap_or_default();
    let Some(stream) = query.get("stream").and_then(|s| s.parse::<u32>().ok()) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let offset = query
        .get("offset")
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);
    let play = shared.play.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        play.extract_subtitle_vtt_offset(&path, stream, offset)
    })
    .await;
    match res {
        Ok(Ok(bytes)) => (
            [
                (header::CONTENT_TYPE, "text/vtt; charset=utf-8"),
                (header::CACHE_CONTROL, "private, no-store"),
            ],
            bytes,
        )
            .into_response(),
        Ok(Err(msg)) => json_response(StatusCode::UNPROCESSABLE_ENTITY, json!({ "error": msg })),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

#[derive(Deserialize)]
struct OnlinePlayRequest {
    url: String,
    #[serde(default)]
    audio_only: bool,
    #[serde(default)]
    height: Option<i64>,
}

fn is_supported_online_video_url(raw: &str) -> bool {
    let Ok(parsed) = tauri::Url::parse(raw) else {
        return false;
    };
    if parsed.scheme() != "http" && parsed.scheme() != "https" {
        return false;
    }
    let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
    matches!(
        host.as_str(),
        "youtube.com"
            | "www.youtube.com"
            | "m.youtube.com"
            | "music.youtube.com"
            | "youtu.be"
            | "dailymotion.com"
            | "www.dailymotion.com"
            | "dai.ly"
    ) || host.ends_with(".youtube.com")
        || host.ends_with(".dailymotion.com")
}

fn is_registered_tv_url(app: &AppHandle, raw: &str) -> Option<(Option<String>, Option<String>)> {
    let state = app.state::<AppState>();
    let conn = state.get_conn().ok()?;
    conn.query_row(
        "SELECT http_user_agent, http_referrer FROM tv_channels WHERE url = ?1 LIMIT 1",
        [raw],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .ok()
}

fn sniff_is_hls_url(url: &str, user_agent: Option<&str>, referrer: Option<&str>) -> bool {
    let lower = url.to_ascii_lowercase();
    let path_only = lower.split(['?', '#']).next().unwrap_or(&lower);
    if path_only.ends_with(".m3u8") || path_only.ends_with(".m3u") || lower.contains("format=m3u8") {
        return true;
    }
    let ua = user_agent
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36");
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(std::time::Duration::from_secs(3))
        .timeout_read(std::time::Duration::from_secs(4))
        .build();
    let mut req = agent.get(url).set("User-Agent", ua).set("Range", "bytes=0-1023");
    if let Some(rf) = referrer.filter(|s| !s.trim().is_empty()) {
        req = req.set("Referer", rf);
    }
    let Ok(resp) = req.call() else {
        return false;
    };
    let ctype = resp.content_type().to_ascii_lowercase();
    if ctype.contains("mpegurl") || ctype.contains("vnd.apple") {
        return true;
    }
    let mut head = [0u8; 512];
    let n = resp.into_reader().read(&mut head).unwrap_or(0);
    String::from_utf8_lossy(&head[..n]).trim_start().starts_with("#EXTM3U")
}

fn register_online_target(
    shared: &Shared,
    url: String,
    allow_same_host: bool,
    user_agent: Option<String>,
    referrer: Option<String>,
) -> String {
    let allowed_host = if allow_same_host {
        tauri::Url::parse(&url)
            .ok()
            .and_then(|u| u.host_str().map(|h| h.to_ascii_lowercase()))
    } else {
        None
    };
    let token = super::auth::random_hex(16);
    let mut map = shared
        .online_streams
        .lock()
        .unwrap_or_else(|p| p.into_inner());
    let ttl = std::time::Duration::from_secs(6 * 3600);
    map.retain(|_, v| v.created_at.elapsed() < ttl);
    if map.len() >= 64 {
        if let Some(oldest) = map
            .iter()
            .min_by_key(|(_, v)| v.created_at)
            .map(|(k, _)| k.clone())
        {
            map.remove(&oldest);
        }
    }
    map.insert(
        token.clone(),
        super::OnlineTarget {
            url,
            allowed_host,
            user_agent,
            referrer,
            created_at: std::time::Instant::now(),
        },
    );
    token
}

async fn online_play_route(
    State(shared): State<Arc<Shared>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    let req: OnlinePlayRequest = match serde_json::from_slice(&body) {
        Ok(r) => r,
        Err(e) => {
            return json_response(
                StatusCode::BAD_REQUEST,
                json!({ "error": "bad-json", "message": e.to_string() }),
            )
        }
    };
    let raw_url = req.url.trim().to_string();
    if let Some((ua, rf)) = is_registered_tv_url(&shared.app, &raw_url) {
        let probe_url = raw_url.clone();
        let probe_ua = ua.clone();
        let probe_rf = rf.clone();
        let is_hls = tauri::async_runtime::spawn_blocking(move || {
            sniff_is_hls_url(&probe_url, probe_ua.as_deref(), probe_rf.as_deref())
        })
        .await
        .unwrap_or_else(|_| raw_url.to_ascii_lowercase().contains(".m3u8"));
        let tok = register_online_target(&shared, raw_url, true, ua, rf);
        return json_response(
            StatusCode::OK,
            json!({
                "kind": if is_hls { "hls" } else { "merged" },
                "url": format!("/_diffuser/online_stream/{tok}"),
                "is_hls": is_hls,
            }),
        );
    }
    if !is_supported_online_video_url(&raw_url) {
        return json_response(
            StatusCode::FORBIDDEN,
            json!({ "error": "forbidden", "message": "Source en ligne non autorisée." }),
        );
    }
    let app = shared.app.clone();
    let audio_only = req.audio_only;
    let remote_cap = if is_remote_request(addr, &headers) {
        super::load_remote_max_height(&shared.app).map(i64::from)
    } else {
        None
    };
    let height = match (req.height, remote_cap) {
        (Some(r), Some(c)) => Some(r.min(c)),
        (a, b) => a.or(b),
    };
    let extracted = tauri::async_runtime::spawn_blocking(move || {
        let app_state = app.state::<AppState>();
        let engine = app_state.playback_engine.handle()?;
        engine.extract_media_with_options(&raw_url, height, audio_only)
    })
    .await;

    match extracted {
        Ok(Ok(media)) => {
            let main_tok = register_online_target(&shared, media.url, true, None, None);
            let audio_proxy = media
                .audio_url
                .map(|au| format!("/_diffuser/online_stream/{}", register_online_target(&shared, au, true, None, None)));
            json_response(
                StatusCode::OK,
                json!({
                    "kind": media.kind,
                    "url": format!("/_diffuser/online_stream/{main_tok}"),
                    "audio_url": audio_proxy,
                    "is_hls": false,
                }),
            )
        }
        Ok(Err(msg)) => {
            json_response(StatusCode::UNPROCESSABLE_ENTITY, json!({ "error": "extract-failed", "message": msg }))
        }
        Err(e) => json_response(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "extract-failed", "message": e.to_string() }),
        ),
    }
}

fn rewrite_m3u8_body(raw: &str, base_url: &str, token: &str) -> String {
    let base = tauri::Url::parse(base_url).ok();
    let mut out = String::with_capacity(raw.len() + 256);
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            // Aussi réécrire URI="..." (ex. #EXT-X-MAP / #EXT-X-KEY / média alternatif)
            if let Some(pos) = trimmed.find("URI=\"") {
                let start = pos + 5;
                if let Some(end) = trimmed[start..].find('"') {
                    let uri = &trimmed[start..start + end];
                    if let Some(resolved) = base.as_ref().and_then(|b| b.join(uri).ok()) {
                        let proxied = format!(
                            "/_diffuser/online_stream/{token}?seg={}",
                            super::play::encode_component(resolved.as_str())
                        );
                        out.push_str(&trimmed[..start]);
                        out.push_str(&proxied);
                        out.push_str(&trimmed[start + end..]);
                        out.push('\n');
                        continue;
                    }
                }
            }
            out.push_str(line);
            out.push('\n');
            continue;
        }
        if let Some(resolved) = base.as_ref().and_then(|b| b.join(trimmed).ok()) {
            out.push_str(&format!(
                "/_diffuser/online_stream/{token}?seg={}\n",
                super::play::encode_component(resolved.as_str())
            ));
        } else {
            out.push_str(line);
            out.push('\n');
        }
    }
    out
}

async fn online_stream_route(
    State(shared): State<Arc<Shared>>,
    headers: HeaderMap,
    axum::extract::Path(token): axum::extract::Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    let entry = {
        let map = shared
            .online_streams
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        map.get(&token)
            .map(|e| (e.url.clone(), e.allowed_host.clone(), e.user_agent.clone(), e.referrer.clone()))
    };
    let Some((base_url, allowed_host, custom_ua, custom_rf)) = entry else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let fetch_url = if let Some(seg) = query.get("seg") {
        let Ok(parsed) = tauri::Url::parse(seg) else {
            return StatusCode::BAD_REQUEST.into_response();
        };
        if parsed.scheme() != "http" && parsed.scheme() != "https" {
            return StatusCode::FORBIDDEN.into_response();
        }
        let seg_host = parsed.host_str().map(|h| h.to_ascii_lowercase());
        // Bloquer les adresses loopback/locales en redirection CDN pour éviter SSRF
        let is_local_host = seg_host.as_deref().is_some_and(|h| {
            h == "localhost"
                || h == "127.0.0.1"
                || h == "::1"
                || h.starts_with("192.168.")
                || h.starts_with("10.")
                || h.ends_with(".local")
        });
        if is_local_host {
            return StatusCode::FORBIDDEN.into_response();
        }
        if allowed_host.is_some() && seg_host != allowed_host {
            let p_low = parsed.path().to_ascii_lowercase();
            let media_seg = p_low.ends_with(".m3u8")
                || p_low.ends_with(".ts")
                || p_low.ends_with(".m4s")
                || p_low.ends_with(".mp4")
                || p_low.ends_with(".aac")
                || p_low.ends_with(".m4a")
                || p_low.ends_with(".cmfv")
                || p_low.ends_with(".cmfa")
                || p_low.ends_with(".vtt")
                || p_low.ends_with(".key")
                || parsed.query().is_some();
            if !media_seg {
                return StatusCode::FORBIDDEN.into_response();
            }
        }
        seg.clone()
    } else {
        base_url
    };

    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let token_clone = token.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let ua = custom_ua
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36");
        let mut req = ureq::get(&fetch_url)
            .timeout(std::time::Duration::from_secs(15))
            .set("User-Agent", ua);
        if let Some(rf) = custom_rf.as_deref().filter(|s| !s.trim().is_empty()) {
            req = req.set("Referer", rf);
        }
        if let Some(ref r) = range {
            req = req.set("Range", r);
        }
        let resp = req.call().map_err(|e| e.to_string())?;
        let status = StatusCode::from_u16(resp.status()).unwrap_or(StatusCode::OK);
        let ctype = resp.content_type().to_string();
        let content_range = resp.header("Content-Range").map(str::to_string);
        let accept_ranges = resp.header("Accept-Ranges").map(str::to_string);
        let has_length = resp.header("Content-Length").is_some();
        let is_m3u8_hint = ctype.to_ascii_lowercase().contains("mpegurl")
            || fetch_url.to_ascii_lowercase().contains(".m3u8");
        let max_bytes: u64 = if !has_length && !is_m3u8_hint {
            2 * 1024 * 1024
        } else {
            12 * 1024 * 1024
        };
        let mut buf = Vec::new();
        resp.into_reader()
            .take(max_bytes)
            .read_to_end(&mut buf)
            .map_err(|e| e.to_string())?;
        Ok::<_, String>((status, ctype, content_range, accept_ranges, buf, fetch_url))
    })
    .await;

    match res {
        Ok(Ok((status, ctype, content_range, accept_ranges, mut bytes, final_url))) => {
            let is_m3u8 = ctype.to_ascii_lowercase().contains("mpegurl")
                || final_url.to_ascii_lowercase().contains(".m3u8");
            if is_m3u8 {
                let text = String::from_utf8_lossy(&bytes);
                if text.trim_start().starts_with("#EXTM3U") {
                    bytes = rewrite_m3u8_body(&text, &final_url, &token_clone).into_bytes();
                }
            }
            let mut resp = (
                status,
                [
                    (header::CONTENT_TYPE, if is_m3u8 { "application/vnd.apple.mpegurl".to_string() } else { ctype }),
                    (header::CACHE_CONTROL, "private, no-store".to_string()),
                ],
                bytes,
            )
                .into_response();
            if let Some(cr) = content_range {
                if let Ok(v) = HeaderValue::from_str(&cr) {
                    resp.headers_mut().insert(header::CONTENT_RANGE, v);
                }
            }
            if let Some(ar) = accept_ranges {
                if let Ok(v) = HeaderValue::from_str(&ar) {
                    resp.headers_mut().insert(header::ACCEPT_RANGES, v);
                }
            }
            resp
        }
        _ => StatusCode::BAD_GATEWAY.into_response(),
    }
}

// ---------------------------------------------- conversion (remux / transcodage HLS)

async fn play_route(
    State(shared): State<Arc<Shared>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    let remote_cap = if is_remote_request(addr, &headers) {
        super::load_remote_max_height(&shared.app)
    } else {
        None
    };
    super::play::handle_play_with_remote_cap(shared.play.clone(), body, remote_cap).await
}

async fn play_stop_route(State(shared): State<Arc<Shared>>, headers: HeaderMap, body: Bytes) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    super::play::handle_stop(shared.play.clone(), body).await
}

async fn hls_route(
    State(shared): State<Arc<Shared>>,
    headers: HeaderMap,
    Path((id, name)): Path<(String, String)>,
) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    super::play::handle_hls(shared.play.clone(), id, name).await
}

async fn hls_js_route(State(shared): State<Arc<Shared>>, headers: HeaderMap) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    (
        [
            (header::CONTENT_TYPE, "application/javascript; charset=utf-8"),
            (header::CACHE_CONTROL, "private, max-age=86400"),
        ],
        HLS_JS,
    )
        .into_response()
}

// ---------------------------------------------------------- interface (statique)

async fn boot_js(State(shared): State<Arc<Shared>>, headers: HeaderMap) -> Response {
    if let Err(r) = authenticate(&shared, &headers) {
        return r;
    }
    let prefs = shared
        .prefs
        .lock()
        .unwrap_or_else(|p| p.into_inner())
        .clone();
    let body = format!("window.__DIFFUSER_PREFS__={prefs};\n{SHIM_JS}\n{PLAYER_JS}\n{TVNAV_JS}");
    (
        [
            (header::CONTENT_TYPE, "application/javascript; charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        body,
    )
        .into_response()
}

/// Insère le script de pont juste après `<head>` (avant tout script de l'app).
pub(crate) fn inject_boot(html: &[u8]) -> Vec<u8> {
    const TAG: &str = r#"<script src="/_diffuser/boot.js"></script>"#;
    let text = String::from_utf8_lossy(html);
    let lower = text.to_ascii_lowercase();
    if let Some(start) = lower.find("<head") {
        if let Some(end) = lower[start..].find('>') {
            let at = start + end + 1;
            let mut out = String::with_capacity(text.len() + TAG.len());
            out.push_str(&text[..at]);
            out.push_str(TAG);
            out.push_str(&text[at..]);
            return out.into_bytes();
        }
    }
    format!("{TAG}{text}").into_bytes()
}

fn asset_response(mime: &str, body: Vec<u8>, rel: &str) -> Response {
    let cache = if rel.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    (
        [
            (header::CONTENT_TYPE, mime.to_string()),
            (header::CACHE_CONTROL, cache.to_string()),
        ],
        body,
    )
        .into_response()
}

async fn static_files(State(shared): State<Arc<Shared>>, uri: Uri, headers: HeaderMap) -> Response {
    let path = uri.path().to_string();
    if path.starts_with("/_diffuser/") {
        return StatusCode::NOT_FOUND.into_response();
    }
    if let Err(unauthorized) = authenticate(&shared, &headers) {
        // Navigation : page d'appairage ; ressource : 401 (rien de l'app n'est servi).
        let navigation = path == "/" || !last_segment_has_extension(&path);
        if !navigation {
            return unauthorized;
        }
        let message = if cookie_token(&headers).is_some() {
            "Le profil actif du PC a changé ou la session a expiré : saisissez de nouveau le code."
        } else {
            ""
        };
        return pairing_page(message);
    }
    let rel = path.trim_start_matches('/');
    let rel = if rel.is_empty() { "index.html" } else { rel };
    if rel.contains("..") {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let query = uri.query().map(str::to_string);
    let resolver = shared.app.asset_resolver();
    let asset = resolver.get(rel.to_string()).or_else(|| {
        if last_segment_has_extension(rel) {
            None
        } else {
            resolver.get("index.html".to_string())
        }
    });
    match asset {
        Some(asset) => {
            let mime = asset.mime_type.clone();
            let body: Vec<u8> = if mime.starts_with("text/html") {
                inject_boot(&asset.bytes)
            } else {
                asset.bytes.to_vec()
            };
            asset_response(&mime, body, rel)
        }
        None => dev_proxy(&shared, rel, query.as_deref()).await,
    }
}

/// Adresse à relayer vers le serveur Vite : chemin ET chaîne de requête.
/// Sans la chaîne (`?import`, `?v=…`, `?t=…`…), Vite renvoie autre chose que les
/// modules attendus et la page reste blanche.
pub(crate) fn dev_target(dev: &tauri::Url, rel: &str, query: Option<&str>) -> Option<tauri::Url> {
    match query {
        Some(q) if !q.is_empty() => dev.join(&format!("{rel}?{q}")).ok(),
        _ => dev.join(rel).ok(),
    }
}

/// Mode développement (`pnpm dev`) : l'interface n'est pas embarquée, on la
/// relaie depuis le serveur Vite (`devUrl`).
async fn dev_proxy(shared: &Arc<Shared>, rel: &str, query: Option<&str>) -> Response {
    let Some(dev) = shared.app.config().build.dev_url.clone() else {
        return (
            StatusCode::NOT_FOUND,
            "Interface introuvable : construisez-la d'abord (pnpm build).",
        )
            .into_response();
    };
    let Some(target) = dev_target(&dev, rel, query) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let rel_owned = rel.to_string();
    let fetched = tauri::async_runtime::spawn_blocking(move || {
        let resp = ureq::get(target.as_str()).call().map_err(|e| e.to_string())?;
        let mime = resp.content_type().to_string();
        let mut buf = Vec::new();
        resp.into_reader()
            .take(64 * 1024 * 1024)
            .read_to_end(&mut buf)
            .map_err(|e| e.to_string())?;
        Ok::<_, String>((mime, buf))
    })
    .await;
    match fetched {
        Ok(Ok((mime, body))) => {
            let body = if mime.starts_with("text/html") { inject_boot(&body) } else { body };
            let mut res = asset_response(&mime, body, &rel_owned);
            res.headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
            res
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_tree(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("avm-diffuser-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn resolve_image_accepts_images_inside_a_root() {
        let root = temp_tree("ok");
        fs::create_dir_all(root.join("images/movies")).unwrap();
        let img = root.join("images/movies/1-poster.jpg");
        fs::write(&img, b"jpg").unwrap();
        let (path, mime) = resolve_image(&[root.clone()], img.to_str().unwrap()).unwrap();
        assert_eq!(mime, "image/jpeg");
        assert!(path.ends_with("1-poster.jpg"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_image_rejects_everything_else() {
        let root = temp_tree("deny");
        let outside = temp_tree("outside");
        fs::write(root.join("aethervault.db"), b"db").unwrap();
        fs::write(root.join("notes.txt"), b"x").unwrap();
        fs::write(outside.join("secret.png"), b"png").unwrap();
        fs::create_dir_all(root.join("vault")).unwrap();
        fs::write(root.join("vault/a.jpg"), b"x").unwrap();
        fs::create_dir_all(root.join("Private Album")).unwrap();
        fs::write(root.join("Private Album/b.jpg"), b"x").unwrap();
        let roots = [root.clone()];
        let p = |f: &PathBuf| f.to_str().unwrap().to_string();

        // extension qui n'est pas une image (base de données, texte)
        assert_eq!(resolve_image(&roots, &p(&root.join("aethervault.db"))), Err(FileError::Forbidden));
        assert_eq!(resolve_image(&roots, &p(&root.join("notes.txt"))), Err(FileError::Forbidden));
        // image hors des dossiers autorisés
        assert_eq!(resolve_image(&roots, &p(&outside.join("secret.png"))), Err(FileError::Forbidden));
        // dossiers coffre / privé
        assert_eq!(resolve_image(&roots, &p(&root.join("vault/a.jpg"))), Err(FileError::Forbidden));
        assert_eq!(resolve_image(&roots, &p(&root.join("Private Album/b.jpg"))), Err(FileError::Forbidden));
        // évasion par « .. »
        let escape = format!("{}/../{}/secret.png", root.display(), outside.file_name().unwrap().to_string_lossy());
        assert_eq!(resolve_image(&roots, &escape), Err(FileError::Forbidden));
        // chemins invalides
        assert_eq!(resolve_image(&roots, ""), Err(FileError::BadRequest));
        assert_eq!(resolve_image(&roots, "relatif/a.jpg"), Err(FileError::BadRequest));
        assert_eq!(resolve_image(&roots, "/tmp/a\0.jpg"), Err(FileError::BadRequest));
        assert_eq!(resolve_image(&roots, &p(&root.join("absent.jpg"))), Err(FileError::NotFound));
        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&outside);
    }

    #[test]
    fn same_origin_requires_matching_host() {
        assert!(same_origin(None, Some("192.168.1.20:8780")));
        assert!(same_origin(Some("http://192.168.1.20:8780"), Some("192.168.1.20:8780")));
        assert!(!same_origin(Some("http://evil.example"), Some("192.168.1.20:8780")));
        assert!(!same_origin(Some("http://192.168.1.20:8780"), None));
        assert!(same_origin_or_custom(
            Some("https://tv.example.com"),
            Some("127.0.0.1:8780"),
            Some("tv.example.com")
        ));
        assert!(!same_origin_or_custom(
            Some("https://evil.example"),
            Some("127.0.0.1:8780"),
            Some("tv.example.com")
        ));
    }

    #[test]
    fn cookie_token_is_extracted() {
        let mut h = HeaderMap::new();
        h.insert(header::COOKIE, HeaderValue::from_static("a=1; avm_diffuser=abc123; b=2"));
        assert_eq!(cookie_token(&h).as_deref(), Some("abc123"));
        assert_eq!(cookie_token(&HeaderMap::new()), None);
    }

    #[test]
    fn device_labels_are_readable() {
        assert_eq!(device_label("Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit"), "Samsung (Tizen)");
        assert_eq!(device_label("Mozilla/5.0 (Web0S; Linux/SmartTV) Chrome/79"), "LG (webOS)");
        assert_eq!(device_label("Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS) Silk"), "Fire TV");
        assert_eq!(device_label("Mozilla/5.0 (Linux; Android 11; BRAVIA 4K TV) Chrome/90"), "Android TV");
        assert_eq!(device_label("Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537 Edg/120"), "Edge");
        assert_eq!(device_label(""), "Navigateur");
    }

    #[test]
    fn inject_boot_goes_right_after_head() {
        let out = String::from_utf8(inject_boot(b"<!doctype html><html><HEAD lang=x><title>t</title></head><body></body></html>")).unwrap();
        assert!(out.contains("<HEAD lang=x><script src=\"/_diffuser/boot.js\"></script><title>"));
        let no_head = String::from_utf8(inject_boot(b"<p>hi</p>")).unwrap();
        assert!(no_head.starts_with("<script src=\"/_diffuser/boot.js\"></script><p>"));
    }

    #[test]
    fn dev_target_keeps_the_query_string() {
        let dev = tauri::Url::parse("http://localhost:1420").unwrap();
        assert_eq!(
            dev_target(&dev, "src/logo.png", Some("import")).unwrap().as_str(),
            "http://localhost:1420/src/logo.png?import"
        );
        assert_eq!(
            dev_target(&dev, "node_modules/.vite/deps/react.js", Some("v=5e5e305e")).unwrap().as_str(),
            "http://localhost:1420/node_modules/.vite/deps/react.js?v=5e5e305e"
        );
        assert_eq!(dev_target(&dev, "index.html", None).unwrap().as_str(), "http://localhost:1420/index.html");
        assert_eq!(dev_target(&dev, "index.html", Some("")).unwrap().as_str(), "http://localhost:1420/index.html");
    }

    #[test]
    fn extension_detection() {
        assert!(last_segment_has_extension("/assets/index-abc.js"));
        assert!(!last_segment_has_extension("/library/12"));
        assert!(!last_segment_has_extension("/"));
    }
}
