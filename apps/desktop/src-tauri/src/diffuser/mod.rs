//! 0.8.x — « Diffuser » : diffuse l'interface du logiciel vers le navigateur
//! d'une télé (ou de tout appareil du réseau local), comme un serveur média.
//!
//! - Activable / désactivable à tout moment (Paramètres → Diffuser) ; désactiver
//!   ferme le port, coupe les connexions et révoque l'accès immédiatement.
//! - La télé charge la MÊME application que le PC : un pont (`shim.js`) remplace
//!   les appels Tauri par des requêtes HTTP vers une liste blanche de commandes.
//! - Accès protégé : code d'appairage à 6 chiffres affiché sur le PC, session
//!   liée au profil actif du PC (elle cesse de fonctionner si le profil change),
//!   coffre privé jamais exposé.
//! - Patch 54 : serveur, appairage, interface et images. La lecture vidéo
//!   (lecture directe, remux, transcodage H.264/H.265) arrive dans les patchs
//!   suivants.
pub(crate) mod auth;
mod dispatch;
pub(crate) mod ffmpeg;
pub(crate) mod media;
pub(crate) mod plan;
pub(crate) mod play;
pub(crate) mod probe;
pub(crate) mod server;

use std::net::SocketAddr;
use std::ops::RangeInclusive;
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Listener, Manager};
use tokio::sync::{broadcast, watch, Mutex as AsyncMutex};

use crate::db::repositories::settings_repository as settings;
use crate::state::AppState;

const PORT_RANGE: RangeInclusive<u16> = 8780..=8790;
const KEY_AUTOSTART: &str = "diffuser_autostart";
const KEY_SESSIONS: &str = "diffuser_sessions";
const KEY_CUSTOM_URL: &str = "diffuser_custom_url";
const KEY_CF_TUNNEL_TOKEN: &str = "diffuser_cf_tunnel_token";
const KEY_REMOTE_MAX_HEIGHT: &str = "diffuser_remote_max_height";
/// Préférences d'interface relayées du PC vers la télé : limites de taille.
const MAX_PREF_VALUE_BYTES: usize = 1024 * 1024;
const MAX_PREFS_TOTAL_BYTES: usize = 4 * 1024 * 1024;

pub(crate) struct OnlineTarget {
    pub url: String,
    pub allowed_host: Option<String>,
    pub user_agent: Option<String>,
    pub referrer: Option<String>,
    pub created_at: std::time::Instant,
}

pub(crate) struct Shared {
    pub app: AppHandle,
    /// Séances de lecture : analyse, remux / transcodage HLS (ffmpeg).
    pub play: Arc<play::PlayCtx>,
    pub auth: auth::AuthState,
    pub events_tx: broadcast::Sender<String>,
    /// Objet JSON `{clé: valeur}` des préférences d'interface du PC.
    pub prefs: Mutex<String>,
    /// Hôte personnalisé optionnel (tunnel/proxy) autorisé pour `Origin`.
    pub custom_origin: Mutex<Option<String>>,
    /// Cache bref des racines autorisées pour `/_diffuser/file`.
    pub roots_cache: Mutex<Option<(std::time::Instant, Vec<std::path::PathBuf>)>>,
    /// Flux en ligne résolus côté PC (TV / AetherFy) accessibles via jeton dédié.
    pub online_streams: Mutex<std::collections::HashMap<String, OnlineTarget>>,
    /// Passe à `true` à l'arrêt : coupe les requêtes et les WebSocket.
    pub stop_tx: watch::Sender<bool>,
}

pub struct Running {
    port: u16,
    /// `Some(false)` : l'interface embarquée ne connaît pas Diffuser (build périmé).
    frontend_ok: Option<bool>,
    task: tauri::async_runtime::JoinHandle<()>,
    shared: Arc<Shared>,
    listen_ids: Vec<tauri::EventId>,
}

#[derive(Default)]
pub struct DiffuserManager(pub AsyncMutex<Option<Running>>);

#[derive(Serialize, Clone)]
pub struct DiffuserInfo {
    /// Adresse protégée sans IP (tunnel HTTPS actif, domaine configuré ou hôte mDNS `<nom>.local`).
    pub url: String,
    /// Adresse IP directe de secours (masquée par défaut dans l'interface).
    pub fallback_url: String,
    pub custom_url: Option<String>,
    pub tunnel_url: Option<String>,
    pub remote_max_height: Option<u32>,
    pub port: u16,
    pub code: String,
    /// `Some(false)` : l'interface embarquée dans ce logiciel est plus ancienne
    /// que Diffuser (à reconstruire). `None` : non vérifiable (mode développement).
    pub frontend_ok: Option<bool>,
}

#[derive(Serialize, Clone)]
pub struct DeviceInfo {
    pub id: String,
    pub name: String,
    pub ip: String,
    pub created_at: i64,
    pub last_seen: i64,
    /// Vrai si la session correspond au profil actif du PC (donc utilisable).
    pub usable: bool,
}

fn local_ip() -> Option<String> {
    let socket = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    Some(socket.local_addr().ok()?.ip().to_string())
}

pub(crate) fn sanitize_mdns_label(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    let trimmed = out.trim_end_matches('-');
    if trimmed.is_empty() {
        "aethervault".to_string()
    } else {
        trimmed.to_string()
    }
}

pub(crate) fn local_mdns_host() -> String {
    let raw = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_default();
    format!("{}.local", sanitize_mdns_label(&raw))
}

pub(crate) fn extract_host_port(base_url: &str) -> Option<String> {
    let parsed = tauri::Url::parse(base_url).ok()?;
    let host = parsed.host_str()?;
    Some(match parsed.port() {
        Some(p) => format!("{host}:{p}"),
        None => host.to_string(),
    })
}

pub(crate) fn normalize_custom_base_url(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let candidate = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else if trimmed.ends_with(".local") || trimmed.contains(".local:") {
        format!("http://{trimmed}")
    } else {
        format!("https://{trimmed}")
    };
    let parsed = tauri::Url::parse(&candidate)
        .map_err(|_| "Adresse invalide (exemple : https://tv.mondomaine.com).".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("L'adresse ne doit pas contenir d'identifiants.".to_string());
    }
    let Some(host) = parsed.host_str() else {
        return Err("Nom d'hôte manquant.".to_string());
    };
    if host.parse::<std::net::IpAddr>().is_ok() {
        return Err("Saisissez un nom d'hôte ou domaine, pas une adresse IP directe.".to_string());
    }
    let scheme = parsed.scheme();
    if scheme != "http" && scheme != "https" {
        return Err("Seuls http:// et https:// sont autorisés.".to_string());
    }
    let host_port = match parsed.port() {
        Some(p) => format!("{host}:{p}"),
        None => host.to_string(),
    };
    Ok(Some(format!("{scheme}://{host_port}")))
}

fn load_custom_url(app: &AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    let Ok(conn) = state.get_conn() else { return None };
    settings::get(&conn, KEY_CUSTOM_URL)
        .ok()
        .flatten()
        .filter(|s| !s.trim().is_empty())
}

pub(crate) fn load_remote_max_height(app: &AppHandle) -> Option<u32> {
    let state = app.state::<AppState>();
    let Ok(conn) = state.get_conn() else {
        return Some(720);
    };
    match settings::get(&conn, KEY_REMOTE_MAX_HEIGHT).ok().flatten() {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed == "0" || trimmed.eq_ignore_ascii_case("none") {
                None
            } else {
                trimmed.parse::<u32>().ok().filter(|&h| h >= 480).or(Some(720))
            }
        }
        None => Some(720),
    }
}

fn info_of(running: &Running) -> DiffuserInfo {
    let ip = local_ip().unwrap_or_else(|| "127.0.0.1".into());
    let custom_url = load_custom_url(&running.shared.app);
    let tunnel_url = running
        .shared
        .app
        .state::<crate::services::tunnel::TunnelManager>()
        .active_url(crate::services::tunnel::TunnelKind::Diffuser);
    let remote_max_height = load_remote_max_height(&running.shared.app);
    let url = match (&tunnel_url, &custom_url) {
        (Some(tun), _) => format!("{}/", tun.trim_end_matches('/')),
        (None, Some(base)) => format!("{}/", base.trim_end_matches('/')),
        (None, None) => format!("http://{}:{}/", local_mdns_host(), running.port),
    };
    DiffuserInfo {
        url,
        fallback_url: format!("http://{}:{}/", ip, running.port),
        custom_url,
        tunnel_url,
        remote_max_height,
        port: running.port,
        code: running.shared.auth.code(),
        frontend_ok: running.frontend_ok,
    }
}

/// Repères, dans le code de l'interface (côté React), de chaque morceau qui dépend de
/// Diffuser : ils doivent TOUS se retrouver dans l'interface embarquée.
/// - `data-diffuser` : écran de connexion contourné sur la télé (patch 54) ;
/// - `__DIFFUSER_PLAYER__` : surface vidéo du lecteur web (patch 55).
const FRONTEND_MARKERS: &[&[u8]] = &[b"data-diffuser", b"__DIFFUSER_PLAYER__"];

pub(crate) fn contains_marker(bytes: &[u8], marker: &[u8]) -> bool {
    !marker.is_empty() && bytes.windows(marker.len()).any(|w| w == marker)
}

/// Vérifie que l'interface EMBARQUÉE contient la prise en charge de Diffuser.
/// Une build d'interface antérieure au patch afficherait sur la télé un écran de
/// connexion inutilisable : on le détecte ici pour le signaler clairement.
/// `None` quand rien n'est embarqué (mode développement : l'interface vient de Vite).
fn frontend_supports_diffuser(app: &AppHandle) -> Option<bool> {
    let resolver = app.asset_resolver();
    let scripts: Vec<String> = resolver
        .iter()
        .map(|(path, _)| path.to_string())
        .filter(|path| path.ends_with(".js"))
        .collect();
    if scripts.is_empty() {
        return None;
    }
    let mut missing: Vec<&[u8]> = FRONTEND_MARKERS.to_vec();
    for path in scripts {
        if let Some(asset) = resolver.get(path) {
            missing.retain(|marker| !contains_marker(&asset.bytes, marker));
        }
        if missing.is_empty() {
            return Some(true);
        }
    }
    Some(false)
}

fn load_sessions(app: &AppHandle) -> Vec<auth::Session> {
    let state = app.state::<AppState>();
    let Ok(conn) = state.get_conn() else { return Vec::new() };
    settings::get(&conn, KEY_SESSIONS)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub(crate) fn persist_sessions(shared: &Shared) {
    let state = shared.app.state::<AppState>();
    let Ok(conn) = state.get_conn() else { return };
    if let Ok(raw) = serde_json::to_string(&shared.auth.list()) {
        if let Err(err) = settings::set(&conn, KEY_SESSIONS, &raw) {
            log::warn!("[diffuser] sessions non enregistrées : {err}");
        }
    }
}

/// Démarre le serveur (sans effet s'il tourne déjà).
pub async fn start(app: &AppHandle) -> Result<DiffuserInfo, String> {
    let manager = app.state::<DiffuserManager>();
    let mut guard = manager.0.lock().await;
    if let Some(running) = guard.as_ref() {
        return Ok(info_of(running));
    }
    let mut bound = None;
    for candidate in PORT_RANGE {
        if let Ok(listener) = tokio::net::TcpListener::bind(("0.0.0.0", candidate)).await {
            bound = Some((listener, candidate));
            break;
        }
    }
    let (listener, port) =
        bound.ok_or_else(|| "Aucun port libre (8780-8790).".to_string())?;

    let (events_tx, _) = broadcast::channel::<String>(64);
    let (stop_tx, _) = watch::channel(false);
    let play_ctx = {
        let data_dir = std::path::PathBuf::from(&app.state::<AppState>().data_dir);
        let tmp_root = std::env::temp_dir().join("aethervault-diffuser");
        let library_app = app.clone();
        Arc::new(play::PlayCtx::new(
            data_dir,
            tmp_root,
            Box::new(move |path| media::is_library_file(&library_app, path)),
        ))
    };
    // Nettoyage des séances restées sans activité (page fermée, télé éteinte).
    {
        let ctx = play_ctx.clone();
        let mut stop = stop_tx.subscribe();
        std::thread::spawn(move || {
            while !*stop.borrow_and_update() {
                std::thread::sleep(std::time::Duration::from_secs(5));
                ctx.reap_idle(play::IDLE_TIMEOUT);
            }
        });
    }
    let initial_custom_origin = load_custom_url(app).and_then(|u| extract_host_port(&u));
    let shared = Arc::new(Shared {
        app: app.clone(),
        play: play_ctx,
        auth: auth::AuthState::new(load_sessions(app)),
        events_tx: events_tx.clone(),
        prefs: Mutex::new("{}".to_string()),
        custom_origin: Mutex::new(initial_custom_origin),
        roots_cache: Mutex::new(None),
        online_streams: Mutex::new(std::collections::HashMap::new()),
        stop_tx,
    });

    let mut listen_ids = Vec::new();
    for name in dispatch::FORWARDED_EVENTS {
        let tx = events_tx.clone();
        let event_name = (*name).to_string();
        let shared_for_ev = shared.clone();
        listen_ids.push(app.listen(*name, move |event| {
            if event_name == "library:updated" {
                *shared_for_ev.roots_cache.lock().unwrap_or_else(|p| p.into_inner()) = None;
            }
            let payload: serde_json::Value =
                serde_json::from_str(event.payload()).unwrap_or(serde_json::Value::Null);
            let message = serde_json::json!({ "event": event_name, "payload": payload });
            let _ = tx.send(message.to_string());
        }));
    }

    let router = server::router(shared.clone());
    let task = tauri::async_runtime::spawn(async move {
        let _ = axum::serve(
            listener,
            router.into_make_service_with_connect_info::<SocketAddr>(),
        )
        .await;
    });
    let frontend_ok = frontend_supports_diffuser(app);
    if frontend_ok == Some(false) {
        log::warn!("[diffuser] l'interface embarquée est antérieure à Diffuser : reconstruisez-la (pnpm build)");
    }
    let running = Running { port, frontend_ok, task, shared, listen_ids };
    let info = info_of(&running);
    *guard = Some(running);
    crate::services::mdns::publish_diffuser(Some(port));
    log::info!("[diffuser] activé sur le port {port}");
    Ok(info)
}

/// Arrête le serveur : refuse toute nouvelle requête, ferme les WebSocket.
pub async fn stop(app: &AppHandle) -> Result<(), String> {
    app.state::<crate::services::tunnel::TunnelManager>()
        .stop(crate::services::tunnel::TunnelKind::Diffuser);
    let manager = app.state::<DiffuserManager>();
    let mut guard = manager.0.lock().await;
    if let Some(running) = guard.take() {
        crate::services::mdns::publish_diffuser(None);
        // Les connexions déjà ouvertes survivent à l'arrêt de la tâche du
        // serveur : le drapeau d'arrêt les fait répondre 503 / se fermer.
        let _ = running.shared.stop_tx.send(true);
        running.shared.play.stop_all(); // coupe les ffmpeg en cours
        running.task.abort();
        for id in running.listen_ids {
            app.unlisten(id);
        }
        persist_sessions(&running.shared);
        crate::remote::clear_diffuser_conns(app);
        log::info!("[diffuser] désactivé");
    }
    Ok(())
}

/// Démarrage automatique au lancement si l'option est cochée.
pub fn autostart_if_enabled(app: &AppHandle) {
    let enabled = {
        let state = app.state::<AppState>();
        match state.get_conn() {
            Ok(conn) => settings::get(&conn, KEY_AUTOSTART)
                .ok()
                .flatten()
                .map(|v| v == "1")
                .unwrap_or(false),
            Err(_) => false,
        }
    };
    if enabled {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(err) = start(&app).await {
                log::warn!("[diffuser] démarrage automatique impossible : {err}");
            }
        });
    }
}

/// Ne garde des `localStorage` du PC que les préférences d'interface
/// (thème, barre latérale, sons, lecteur…) : jamais de compte, jeton ou code.
pub(crate) fn sanitize_prefs(raw: &str) -> Result<String, String> {
    let parsed: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(raw).map_err(|e| format!("Préférences invalides : {e}"))?;
    let mut kept = serde_json::Map::new();
    let mut total = 0usize;
    for (key, value) in parsed {
        let lower = key.to_ascii_lowercase();
        let allowed_prefix = lower.starts_with("avm-")
            || lower.starts_with("avm.")
            || lower.starts_with("aethervault:");
        let sensitive = ["token", "secret", "account", "password", "pin", "remote-enabled", "afy"]
            .iter()
            .any(|word| lower.contains(word));
        if !allowed_prefix || sensitive {
            continue;
        }
        let Some(text) = value.as_str() else { continue };
        if text.len() > MAX_PREF_VALUE_BYTES || total + text.len() > MAX_PREFS_TOTAL_BYTES {
            continue;
        }
        total += text.len();
        kept.insert(key, value);
    }
    serde_json::to_string(&kept).map_err(|e| e.to_string())
}

// ------------------------------------------------------------ commandes Tauri

fn data_dir_of(app: &AppHandle) -> std::path::PathBuf {
    std::path::PathBuf::from(&app.state::<AppState>().data_dir)
}

/// État de ffmpeg (présence, version, encodeurs matériels) pour Paramètres → Diffuser.
#[tauri::command]
pub async fn diffuser_ffmpeg_status(app: AppHandle) -> Result<ffmpeg::FfmpegStatus, String> {
    let data_dir = data_dir_of(&app);
    tauri::async_runtime::spawn_blocking(move || ffmpeg::status(&data_dir).0)
        .await
        .map_err(|e| e.to_string())
}

/// Télécharge et installe ffmpeg (Windows). Progression : événement `diffuser-ffmpeg-progress`.
#[tauri::command]
pub async fn diffuser_ffmpeg_install(app: AppHandle) -> Result<ffmpeg::FfmpegStatus, String> {
    let data_dir = data_dir_of(&app);
    let emitter = app.clone();
    let status = tauri::async_runtime::spawn_blocking(move || {
        ffmpeg::install(&data_dir, &|done, total| {
            let _ = emitter.emit("diffuser-ffmpeg-progress", serde_json::json!({ "downloaded": done, "total": total }));
        })?;
        Ok::<_, String>(ffmpeg::status(&data_dir).0)
    })
    .await
    .map_err(|e| e.to_string())??;
    // Un Diffuser déjà actif doit voir ffmpeg sans redémarrer.
    if let Some(running) = app.state::<DiffuserManager>().0.lock().await.as_ref() {
        running.shared.play.refresh_ffmpeg();
    }
    Ok(status)
}

#[tauri::command]
pub async fn diffuser_start(app: AppHandle) -> Result<DiffuserInfo, String> {
    start(&app).await
}

#[tauri::command]
pub async fn diffuser_stop(app: AppHandle) -> Result<(), String> {
    stop(&app).await
}

#[tauri::command]
pub async fn diffuser_status(
    state: tauri::State<'_, DiffuserManager>,
) -> Result<Option<DiffuserInfo>, String> {
    let guard = state.0.lock().await;
    Ok(guard.as_ref().map(info_of))
}

#[tauri::command]
pub async fn diffuser_new_code(
    state: tauri::State<'_, DiffuserManager>,
) -> Result<DiffuserInfo, String> {
    let guard = state.0.lock().await;
    let running = guard
        .as_ref()
        .ok_or_else(|| "Diffuser n'est pas activé.".to_string())?;
    running.shared.auth.renew_code();
    Ok(info_of(running))
}

#[tauri::command]
pub async fn diffuser_list_devices(
    app: AppHandle,
    state: tauri::State<'_, DiffuserManager>,
) -> Result<Vec<DeviceInfo>, String> {
    let guard = state.0.lock().await;
    let Some(running) = guard.as_ref() else { return Ok(Vec::new()) };
    let active = {
        let app_state = app.state::<AppState>();
        let profile = app_state
            .active_profile_id
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        let value = *profile;
        drop(profile);
        value
    };
    let mut devices: Vec<DeviceInfo> = running
        .shared
        .auth
        .list()
        .into_iter()
        .map(|s| DeviceInfo {
            usable: active == Some(s.profile_id),
            id: s.id,
            name: s.name,
            ip: s.ip,
            created_at: s.created_at,
            last_seen: s.last_seen,
        })
        .collect();
    devices.sort_by(|a, b| b.last_seen.cmp(&a.last_seen));
    Ok(devices)
}

#[tauri::command]
pub async fn diffuser_disconnect_device(
    app: AppHandle,
    state: tauri::State<'_, DiffuserManager>,
    id: String,
) -> Result<(), String> {
    let guard = state.0.lock().await;
    if let Some(running) = guard.as_ref() {
        running.shared.auth.remove(&id);
        persist_sessions(&running.shared);
    }
    drop(guard);
    crate::remote::close_diffuser_session_conns(&app, &id);
    Ok(())
}

#[tauri::command]
pub fn diffuser_get_autostart(state: tauri::State<AppState>) -> Result<bool, String> {
    let conn = state.get_conn()?;
    Ok(settings::get(&conn, KEY_AUTOSTART)
        .map_err(|e| e.to_string())?
        .map(|v| v == "1")
        .unwrap_or(false))
}

#[tauri::command]
pub fn diffuser_set_autostart(state: tauri::State<AppState>, enabled: bool) -> Result<(), String> {
    let conn = state.get_conn()?;
    settings::set(&conn, KEY_AUTOSTART, if enabled { "1" } else { "0" }).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn diffuser_get_custom_url(state: tauri::State<AppState>) -> Result<Option<String>, String> {
    let conn = state.get_conn()?;
    Ok(settings::get(&conn, KEY_CUSTOM_URL)
        .map_err(|e| e.to_string())?
        .filter(|s| !s.trim().is_empty()))
}

#[tauri::command]
pub async fn diffuser_set_custom_url(
    app: AppHandle,
    state: tauri::State<'_, DiffuserManager>,
    url: Option<String>,
) -> Result<Option<DiffuserInfo>, String> {
    let normalized = normalize_custom_base_url(url.as_deref().unwrap_or(""))?;
    {
        let app_state = app.state::<AppState>();
        let conn = app_state.get_conn()?;
        settings::set(&conn, KEY_CUSTOM_URL, normalized.as_deref().unwrap_or(""))
            .map_err(|e| e.to_string())?;
    }
    let guard = state.0.lock().await;
    if let Some(running) = guard.as_ref() {
        *running
            .shared
            .custom_origin
            .lock()
            .unwrap_or_else(|p| p.into_inner()) =
            normalized.as_deref().and_then(extract_host_port);
        return Ok(Some(info_of(running)));
    }
    Ok(None)
}

#[tauri::command]
pub fn diffuser_get_remote_max_height(app: AppHandle) -> Option<u32> {
    load_remote_max_height(&app)
}

#[tauri::command]
pub async fn diffuser_set_remote_max_height(
    app: AppHandle,
    state: tauri::State<'_, DiffuserManager>,
    max_height: Option<u32>,
) -> Result<Option<DiffuserInfo>, String> {
    let encoded = match max_height {
        Some(h) if h >= 480 => h.to_string(),
        Some(0) | None => "0".to_string(),
        Some(other) => {
            return Err(format!("Hauteur invalide ({other}p) : choisissez 480, 720, 1080 ou illimité."));
        }
    };
    {
        let app_state = app.state::<AppState>();
        let conn = app_state.get_conn()?;
        settings::set(&conn, KEY_REMOTE_MAX_HEIGHT, &encoded).map_err(|e| e.to_string())?;
    }
    let guard = state.0.lock().await;
    Ok(guard.as_ref().map(info_of))
}

#[derive(Serialize, Clone)]
pub struct CfTokenStatus {
    pub configured: bool,
    pub hint: Option<String>,
}

fn mask_cf_token(token: &str) -> String {
    let trimmed = token.trim();
    if trimmed.len() <= 8 {
        return "••••••••".to_string();
    }
    let tail = &trimmed[trimmed.len().saturating_sub(4)..];
    format!("••••{tail}")
}

#[tauri::command]
pub fn diffuser_get_cf_token_status(
    state: tauri::State<'_, AppState>,
) -> Result<CfTokenStatus, String> {
    let conn = state.get_conn()?;
    let raw = settings::get(&conn, KEY_CF_TUNNEL_TOKEN)
        .map_err(|e| e.to_string())?
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    Ok(match raw {
        Some(tok) => CfTokenStatus {
            configured: true,
            hint: Some(mask_cf_token(&tok)),
        },
        None => CfTokenStatus {
            configured: false,
            hint: None,
        },
    })
}

#[tauri::command]
pub async fn diffuser_set_cf_token(
    app: AppHandle,
    token: Option<String>,
) -> Result<CfTokenStatus, String> {
    let cleaned = token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if let Some(ref tok) = cleaned {
        if tok.chars().any(char::is_whitespace) {
            return Err(
                "Token tunnel Cloudflare invalide (ne doit contenir ni espaces ni retours à la ligne)."
                    .into(),
            );
        }
    }
    {
        let app_state = app.state::<AppState>();
        let conn = app_state.get_conn()?;
        settings::set(&conn, KEY_CF_TUNNEL_TOKEN, cleaned.as_deref().unwrap_or(""))
            .map_err(|e| e.to_string())?;
    }
    Ok(match cleaned {
        Some(tok) => CfTokenStatus {
            configured: true,
            hint: Some(mask_cf_token(&tok)),
        },
        None => CfTokenStatus {
            configured: false,
            hint: None,
        },
    })
}

#[tauri::command]
pub fn diffuser_tunnel_status(app: AppHandle) -> crate::services::tunnel::TunnelStatus {
    crate::services::tunnel::status_of(&app, crate::services::tunnel::TunnelKind::Diffuser)
}

#[tauri::command]
pub async fn diffuser_tunnel_start(
    app: AppHandle,
) -> Result<crate::services::tunnel::TunnelStatus, String> {
    let info = start(&app).await?;
    let cf_token = {
        let app_state = app.state::<AppState>();
        let conn = app_state.get_conn()?;
        settings::get(&conn, KEY_CF_TUNNEL_TOKEN)
            .map_err(|e| e.to_string())?
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let status = if let Some(token) = cf_token {
        let Some(public_url) = info.custom_url.clone().filter(|u| u.starts_with("https://")) else {
            return Err(
                "Un token tunnel Cloudflare nommé est enregistré : renseignez aussi son URL publique https:// (ex. https://tv.mondomaine.com) dans « Adresse personnalisée / Tunnel » ci-dessous."
                    .into(),
            );
        };
        crate::services::tunnel::start_named_for(
            &app,
            crate::services::tunnel::TunnelKind::Diffuser,
            info.port,
            token,
            public_url,
        )
        .await?
    } else {
        crate::services::tunnel::start_for(
            &app,
            crate::services::tunnel::TunnelKind::Diffuser,
            info.port,
        )
        .await?
    };
    Ok(status)
}

#[tauri::command]
pub async fn diffuser_tunnel_stop(app: AppHandle) -> Result<(), String> {
    app.state::<crate::services::tunnel::TunnelManager>()
        .stop(crate::services::tunnel::TunnelKind::Diffuser);
    Ok(())
}

/// Reçoit les préférences d'interface du PC (thème, etc.) à relayer vers la télé.
#[tauri::command]
pub async fn diffuser_sync_prefs(
    state: tauri::State<'_, DiffuserManager>,
    prefs: String,
) -> Result<(), String> {
    let cleaned = sanitize_prefs(&prefs)?;
    let guard = state.0.lock().await;
    if let Some(running) = guard.as_ref() {
        *running
            .shared
            .prefs
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = cleaned;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_prefs_keeps_only_interface_preferences() {
        let raw = serde_json::json!({
            "aethervault:settings:theme": "{\"accent\":\"#7c5cff\"}",
            "avm-ui-sounds": "1",
            "avm.afy.searchScope": "all",
            "afy_account_v1": "{\"token\":\"secret\"}",
            "avm-remote-enabled": "1",
            "avm-some-token": "abc",
            "avm-recovery-pin": "1234",
            "autre-site": "x",
            "avm-not-a-string": 12
        })
        .to_string();
        let kept: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(&sanitize_prefs(&raw).unwrap()).unwrap();
        let mut keys: Vec<&str> = kept.keys().map(String::as_str).collect();
        keys.sort();
        // « avm.afy.* » contient « afy » : écarté par prudence (compte AetherFy).
        assert_eq!(keys, vec!["aethervault:settings:theme", "avm-ui-sounds"]);
    }

    #[test]
    fn sanitize_prefs_drops_oversized_values_and_rejects_garbage() {
        let big = "x".repeat(MAX_PREF_VALUE_BYTES + 1);
        let raw = serde_json::json!({ "avm-big": big, "avm-small": "ok" }).to_string();
        let kept: serde_json::Map<String, serde_json::Value> =
            serde_json::from_str(&sanitize_prefs(&raw).unwrap()).unwrap();
        assert!(kept.contains_key("avm-small") && !kept.contains_key("avm-big"));
        assert!(sanitize_prefs("pas du json").is_err());
        assert!(sanitize_prefs("[1,2]").is_err());
    }

    #[test]
    fn markers_are_found_only_in_up_to_date_bundles() {
        let login = b"...document.documentElement.getAttribute(\"data-diffuser\")===";
        let player = b"...window.__DIFFUSER_PLAYER__??null...";
        assert!(contains_marker(login, FRONTEND_MARKERS[0]));
        assert!(contains_marker(player, FRONTEND_MARKERS[1]));
        // une interface du patch 54 (sans surface vidéo web) ne contient pas le 2e repère
        assert!(!contains_marker(login, FRONTEND_MARKERS[1]));
        assert!(!contains_marker(b"...getLoginState().then(setLoginState)...", FRONTEND_MARKERS[0]));
        assert!(!contains_marker(b"", FRONTEND_MARKERS[0]));
        assert!(!contains_marker(login, b""));
    }

    #[test]
    fn port_range_is_dedicated_to_diffuser() {
        // Distinct de la télécommande mobile (8765-8775).
        assert!(*PORT_RANGE.start() > 8775);
    }

    #[test]
    fn sanitize_mdns_label_normalizes_hostnames() {
        assert_eq!(sanitize_mdns_label("DESKTOP-9A2_B!"), "desktop-9a2-b");
        assert_eq!(sanitize_mdns_label("   "), "aethervault");
        assert_eq!(sanitize_mdns_label("Mon PC Salon"), "mon-pc-salon");
    }

    #[test]
    fn normalize_custom_base_url_blocks_raw_ips_and_accepts_domains() {
        assert_eq!(normalize_custom_base_url("   ").unwrap(), None);
        assert_eq!(
            normalize_custom_base_url("tv.example.com/").unwrap().as_deref(),
            Some("https://tv.example.com")
        );
        assert_eq!(
            normalize_custom_base_url("http://salon.local:8780/").unwrap().as_deref(),
            Some("http://salon.local:8780")
        );
        assert!(normalize_custom_base_url("http://192.168.1.25:8780").is_err());
        assert!(normalize_custom_base_url("https://user:pass@tv.example.com").is_err());
    }
}
