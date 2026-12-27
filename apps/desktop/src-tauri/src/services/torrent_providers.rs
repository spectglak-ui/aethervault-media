//! Service « Torrent fournisseurs » :
//! - Gestion de multiples API Torrent (Decypharr par défaut, Torznab/Jackett/Prowlarr, REST JSON)
//! - Recherche unifiée de médias Torrent / Debrid / WebDAV
//! - Téléchargement direct sur un disque choisi par l'utilisateur avec suivi temps réel.

use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use base64::Engine as _;
use regex::Regex;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::db::repositories::settings_repository;
use crate::diffuser::play::encode_component;

const SETTINGS_APIS_KEY: &str = "torrent_provider_apis_v1";
const SETTINGS_DIR_KEY: &str = "torrent_download_dir_v1";
const DECYPHARR_REPO_URL: &str = "https://github.com/sirrobot01/decypharr";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TorrentApiKind {
    Decypharr,
    Torznab,
    JsonRest,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentApiConfig {
    pub id: String,
    pub name: String,
    pub kind: TorrentApiKind,
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub webdav_url: String,
    #[serde(default)]
    pub docs_url: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub is_default: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentApiInput {
    pub id: Option<String>,
    pub name: String,
    pub kind: TorrentApiKind,
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub username: String,
    #[serde(default)]
    pub password: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub webdav_url: String,
    #[serde(default)]
    pub docs_url: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentApiTestResult {
    pub ok: bool,
    pub status_code: Option<u16>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentSearchResult {
    pub id: String,
    pub api_id: String,
    pub api_name: String,
    pub api_kind: TorrentApiKind,
    pub title: String,
    pub size_bytes: Option<u64>,
    pub seeders: Option<u32>,
    pub leechers: Option<u32>,
    pub category: Option<String>,
    pub source_status: Option<String>,
    pub info_hash: Option<String>,
    pub magnet_url: Option<String>,
    pub torrent_url: Option<String>,
    pub download_url: Option<String>,
    pub file_name: Option<String>,
    pub publish_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DownloadJobStatus {
    Queued,
    ResolvingDecypharr,
    Downloading,
    Completed,
    Cancelled,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TorrentDownloadJob {
    pub id: String,
    pub title: String,
    pub file_name: String,
    pub dest_dir: String,
    pub saved_paths: Vec<String>,
    pub status: DownloadJobStatus,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub speed_bps: u64,
    pub message: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StartDownloadRequest {
    pub title: String,
    pub api_id: Option<String>,
    pub dest_dir: String,
    pub download_url: Option<String>,
    pub magnet_url: Option<String>,
    pub torrent_url: Option<String>,
    pub info_hash: Option<String>,
    pub file_name: Option<String>,
}

#[derive(Clone, Default)]
pub struct TorrentDownloadManager(Arc<TorrentDownloadManagerInner>);

#[derive(Default)]
struct TorrentDownloadManagerInner {
    jobs: Mutex<Vec<TorrentDownloadJob>>,
    cancels: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

impl TorrentDownloadManager {
    pub fn list(&self) -> Vec<TorrentDownloadJob> {
        self.0
            .jobs
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    pub fn cancel(&self, id: &str) -> bool {
        if let Some(flag) = self
            .0
            .cancels
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(id)
            .cloned()
        {
            flag.store(true, Ordering::Relaxed);
            return true;
        }
        false
    }

    pub fn clear_finished(&self) {
        let mut jobs = self.0.jobs.lock().unwrap_or_else(|p| p.into_inner());
        jobs.retain(|j| {
            matches!(
                j.status,
                DownloadJobStatus::Queued
                    | DownloadJobStatus::ResolvingDecypharr
                    | DownloadJobStatus::Downloading
            )
        });
    }

    fn insert_job(&self, app: &AppHandle, job: TorrentDownloadJob, cancel: Arc<AtomicBool>) {
        {
            let mut cancels = self.0.cancels.lock().unwrap_or_else(|p| p.into_inner());
            cancels.insert(job.id.clone(), cancel);
        }
        {
            let mut jobs = self.0.jobs.lock().unwrap_or_else(|p| p.into_inner());
            jobs.insert(0, job.clone());
        }
        let _ = app.emit("torrent:download-progress", &job);
    }

    fn update_job<F>(&self, app: &AppHandle, id: &str, f: F)
    where
        F: FnOnce(&mut TorrentDownloadJob),
    {
        let snapshot = {
            let mut jobs = self.0.jobs.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(job) = jobs.iter_mut().find(|j| j.id == id) {
                f(job);
                Some(job.clone())
            } else {
                None
            }
        };
        if let Some(job) = snapshot {
            let _ = app.emit("torrent:download-progress", &job);
        }
    }

    fn finish_cancel_handle(&self, id: &str) {
        self.0
            .cancels
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(id);
    }
}

pub fn default_decypharr_config() -> TorrentApiConfig {
    TorrentApiConfig {
        id: "default-decypharr".to_string(),
        name: "Decypharr (Défaut)".to_string(),
        kind: TorrentApiKind::Decypharr,
        base_url: "http://127.0.0.1:8282".to_string(),
        api_key: String::new(),
        username: String::new(),
        password: String::new(),
        category: "aethervault".to_string(),
        webdav_url: String::new(),
        docs_url: DECYPHARR_REPO_URL.to_string(),
        enabled: true,
        is_default: true,
    }
}

pub fn default_download_dir(app: &AppHandle) -> PathBuf {
    if let Ok(dl) = app.path().download_dir() {
        return dl.join("AetherVault");
    }
    if let Ok(vid) = app.path().video_dir() {
        return vid.join("AetherVault");
    }
    PathBuf::from(app.state::<crate::state::AppState>().data_dir.clone()).join("downloads")
}

pub fn load_download_dir(app: &AppHandle, conn: &Connection) -> String {
    if let Ok(Some(saved)) = settings_repository::get(conn, SETTINGS_DIR_KEY) {
        let trimmed = saved.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    default_download_dir(app).to_string_lossy().to_string()
}

pub fn save_download_dir(conn: &Connection, dir: &str) -> Result<String, String> {
    let trimmed = dir.trim();
    if trimmed.is_empty() {
        return Err("Le dossier de destination ne peut pas être vide.".to_string());
    }
    fs::create_dir_all(trimmed).map_err(|e| format!("Dossier invalide ({trimmed}) : {e}"))?;
    settings_repository::set(conn, SETTINGS_DIR_KEY, trimmed).map_err(|e| e.to_string())?;
    Ok(trimmed.to_string())
}

pub fn load_apis(conn: &Connection) -> Vec<TorrentApiConfig> {
    if let Ok(Some(raw)) = settings_repository::get(conn, SETTINGS_APIS_KEY) {
        if let Ok(list) = serde_json::from_str::<Vec<TorrentApiConfig>>(&raw) {
            if !list.is_empty() {
                return list;
            }
        }
    }
    let seeded = vec![default_decypharr_config()];
    if let Ok(json) = serde_json::to_string(&seeded) {
        let _ = settings_repository::set(conn, SETTINGS_APIS_KEY, &json);
    }
    seeded
}

pub fn save_apis(conn: &Connection, apis: &[TorrentApiConfig]) -> Result<(), String> {
    let json = serde_json::to_string(apis).map_err(|e| e.to_string())?;
    settings_repository::set(conn, SETTINGS_APIS_KEY, &json).map_err(|e| e.to_string())
}

pub fn upsert_api(conn: &Connection, input: TorrentApiInput) -> Result<Vec<TorrentApiConfig>, String> {
    let name = input.name.trim();
    let base_url = normalize_base_url(&input.base_url)?;
    if name.is_empty() {
        return Err("Le nom de l'API est requis.".to_string());
    }

    let mut list = load_apis(conn);
    let target_id = input
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(|| format!("api-{}", chrono::Utc::now().timestamp_millis()));

    if input.is_default {
        for item in &mut list {
            item.is_default = false;
        }
    }

    let entry = TorrentApiConfig {
        id: target_id.clone(),
        name: name.to_string(),
        kind: input.kind,
        base_url,
        api_key: input.api_key.trim().to_string(),
        username: input.username.trim().to_string(),
        password: input.password,
        category: input.category.trim().to_string(),
        webdav_url: input.webdav_url.trim().trim_end_matches('/').to_string(),
        docs_url: input.docs_url.trim().to_string(),
        enabled: input.enabled,
        is_default: input.is_default,
    };

    if let Some(pos) = list.iter().position(|item| item.id == target_id) {
        list[pos] = entry;
    } else {
        list.push(entry);
    }

    if !list.iter().any(|item| item.is_default) {
        if let Some(first) = list.first_mut() {
            first.is_default = true;
        }
    }

    save_apis(conn, &list)?;
    Ok(list)
}

pub fn delete_api(conn: &Connection, id: &str) -> Result<Vec<TorrentApiConfig>, String> {
    let mut list = load_apis(conn);
    list.retain(|item| item.id != id);
    if !list.is_empty() && !list.iter().any(|item| item.is_default) {
        list[0].is_default = true;
    }
    save_apis(conn, &list)?;
    Ok(list)
}

pub fn restore_default_decypharr(conn: &Connection) -> Result<Vec<TorrentApiConfig>, String> {
    let mut list = load_apis(conn);
    if !list.iter().any(|item| item.id == "default-decypharr") {
        for item in &mut list {
            item.is_default = false;
        }
        list.insert(0, default_decypharr_config());
        save_apis(conn, &list)?;
    }
    Ok(list)
}

fn normalize_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("L'URL de l'API est requise.".to_string());
    }
    let with_scheme = if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        trimmed.to_string()
    } else {
        format!("http://{trimmed}")
    };
    let parsed = tauri::Url::parse(&with_scheme)
        .map_err(|_| format!("URL invalide : « {trimmed} »."))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Seuls les protocoles HTTP et HTTPS sont pris en charge.".to_string());
    }
    Ok(with_scheme)
}

fn http_agent(timeout_secs: u64) -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(10))
        .timeout(Duration::from_secs(timeout_secs))
        .build()
}

fn apply_auth_headers(req: ureq::Request, api: &TorrentApiConfig) -> ureq::Request {
    let mut r = req;
    if !api.api_key.trim().is_empty() {
        r = r
            .set("Authorization", &format!("Bearer {}", api.api_key.trim()))
            .set("X-Api-Key", api.api_key.trim());
    } else if !api.username.trim().is_empty() || !api.password.is_empty() {
        let token = base64::engine::general_purpose::STANDARD
            .encode(format!("{}:{}", api.username, api.password));
        r = r.set("Authorization", &format!("Basic {token}"));
    }
    r
}

fn decypharr_login(agent: &ureq::Agent, api: &TorrentApiConfig) {
    if api.username.trim().is_empty() && api.password.is_empty() {
        return;
    }
    let url = format!("{}/api/v2/auth/login", api.base_url.trim_end_matches('/'));
    let _ = agent.post(&url).send_form(&[
        ("username", api.username.as_str()),
        ("password", api.password.as_str()),
    ]);
}

pub fn test_api_connection(api: &TorrentApiConfig) -> TorrentApiTestResult {
    let agent = http_agent(12);
    match api.kind {
        TorrentApiKind::Decypharr => {
            decypharr_login(&agent, api);
            let base = api.base_url.trim_end_matches('/');
            let candidates = [
                format!("{base}/api/v2/app/version"),
                format!("{base}/api/v2/torrents/info?limit=1"),
                format!("{base}/api/torrents?page=1&limit=1"),
                format!("{base}/api/config"),
                format!("{base}/"),
            ];
            let mut last_err = String::new();
            for url in candidates {
                let req = apply_auth_headers(agent.get(&url), api);
                match req.call() {
                    Ok(resp) => {
                        let code = resp.status();
                        return TorrentApiTestResult {
                            ok: true,
                            status_code: Some(code),
                            message: format!("Connexion Decypharr réussie (HTTP {code})."),
                        };
                    }
                    Err(ureq::Error::Status(code, _)) if code == 401 || code == 403 => {
                        return TorrentApiTestResult {
                            ok: false,
                            status_code: Some(code),
                            message: format!(
                                "Serveur Decypharr joint mais authentification requise (HTTP {code}). Renseignez vos identifiants ou clé API via Modifier."
                            ),
                        };
                    }
                    Err(ureq::Error::Status(code, _)) => {
                        last_err = format!("HTTP {code} sur {url}");
                    }
                    Err(e) => {
                        last_err = format_connection_error(base, &e.to_string(), true);
                        break;
                    }
                }
            }
            TorrentApiTestResult {
                ok: false,
                status_code: None,
                message: if last_err.is_empty() {
                    format!("Aucune réponse de {base}.")
                } else {
                    last_err
                },
            }
        }
        TorrentApiKind::Torznab => {
            let base = api.base_url.trim_end_matches('/');
            let endpoint = if base.ends_with("/api") || base.contains("/api?") {
                base.to_string()
            } else {
                format!("{base}/api")
            };
            let sep = if endpoint.contains('?') { '&' } else { '?' };
            let url = if api.api_key.trim().is_empty() {
                format!("{endpoint}{sep}t=caps")
            } else {
                format!(
                    "{endpoint}{sep}t=caps&apikey={}",
                    encode_component(api.api_key.trim())
                )
            };
            match apply_auth_headers(agent.get(&url), api).call() {
                Ok(resp) => TorrentApiTestResult {
                    ok: true,
                    status_code: Some(resp.status()),
                    message: format!("Indexeur Torznab joignable (HTTP {}).", resp.status()),
                },
                Err(ureq::Error::Status(code, _)) => TorrentApiTestResult {
                    ok: false,
                    status_code: Some(code),
                    message: format!("Erreur Torznab HTTP {code}."),
                },
                Err(e) => TorrentApiTestResult {
                    ok: false,
                    status_code: None,
                    message: format!("Connexion impossible : {e}"),
                },
            }
        }
        TorrentApiKind::JsonRest => {
            let test_url = build_rest_search_url(api, "test");
            match apply_auth_headers(agent.get(&test_url), api).call() {
                Ok(resp) => TorrentApiTestResult {
                    ok: true,
                    status_code: Some(resp.status()),
                    message: format!("API JSON joignable (HTTP {}).", resp.status()),
                },
                Err(ureq::Error::Status(code, _)) => TorrentApiTestResult {
                    ok: false,
                    status_code: Some(code),
                    message: format!("Erreur API HTTP {code}."),
                },
                Err(e) => TorrentApiTestResult {
                    ok: false,
                    status_code: None,
                    message: format!("Connexion impossible : {e}"),
                },
            }
        }
    }
}

pub fn search_torrents(
    apis: &[TorrentApiConfig],
    query: &str,
    only_api_id: Option<&str>,
) -> Result<Vec<TorrentSearchResult>, String> {
    let q = query.trim();
    let targets: Vec<&TorrentApiConfig> = apis
        .iter()
        .filter(|api| api.enabled && only_api_id.map_or(true, |id| api.id == id))
        .collect();

    if targets.is_empty() {
        return Err("Aucune API Torrent active sélectionnée.".to_string());
    }

    let mut combined = Vec::new();
    let mut errors = Vec::new();

    for api in targets {
        let res = match api.kind {
            TorrentApiKind::Decypharr => search_decypharr(api, q),
            TorrentApiKind::Torznab => search_torznab(api, q),
            TorrentApiKind::JsonRest => search_json_rest(api, q),
        };
        match res {
            Ok(mut items) => combined.append(&mut items),
            Err(err) => errors.push(format!("{} : {err}", api.name)),
        }
    }

    if combined.is_empty() && !errors.is_empty() {
        return Err(errors.join(" | "));
    }

    Ok(combined)
}

fn search_decypharr(api: &TorrentApiConfig, query: &str) -> Result<Vec<TorrentSearchResult>, String> {
    let agent = http_agent(20);
    decypharr_login(&agent, api);
    let base = api.base_url.trim_end_matches('/');
    let q_lower = query.to_ascii_lowercase();
    let mut results = Vec::new();

    // 1. Torrents via API qBittorrent / interne Decypharr
    let mut torrent_json: Option<serde_json::Value> = None;
    for path in ["/api/v2/torrents/info", "/api/torrents?page=1&limit=100"] {
        let url = format!("{base}{path}");
        if let Ok(resp) = apply_auth_headers(agent.get(&url), api).call() {
            if let Ok(text) = resp.into_string() {
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
                    torrent_json = Some(val);
                    break;
                }
            }
        }
    }

    let mut any_connected = torrent_json.is_some();
    if let Some(val) = torrent_json {
        results.extend(parse_decypharr_torrents_json(api, &val, &q_lower));
    }

    // 2. Fichiers accessibles sur le WebDAV Decypharr (ex. /webdav/<provider>/...)
    let webdav_base = if !api.webdav_url.trim().is_empty() {
        api.webdav_url.trim_end_matches('/').to_string()
    } else {
        format!("{base}/webdav")
    };
    if let Ok(webdav_items) = browse_decypharr_webdav(&agent, api, &webdav_base, &q_lower, 2) {
        any_connected = true;
        results.extend(webdav_items);
    }

    if !any_connected {
        return Err(format!(
            "Impossible de joindre Decypharr sur {base}. Vérifiez que le service est lancé."
        ));
    }

    Ok(results)
}

pub(crate) fn parse_decypharr_torrents_json(
    api: &TorrentApiConfig,
    val: &serde_json::Value,
    q_lower: &str,
) -> Vec<TorrentSearchResult> {
    let arr_opt = val
        .as_array()
        .or_else(|| val.get("torrents").and_then(|v| v.as_array()))
        .or_else(|| val.get("data").and_then(|v| v.as_array()));
    let Some(items) = arr_opt else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let title = first_str(item, &["name", "title", "filename"]).unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        if !q_lower.is_empty() && !title.to_ascii_lowercase().contains(q_lower) {
            continue;
        }
        let hash = first_str(item, &["hash", "info_hash", "id"]);
        let size_bytes = first_u64(item, &["size", "total_size", "bytes"]);
        let state = first_str(item, &["state", "status"]);
        let category = first_str(item, &["category"]);
        let content_path = first_str(item, &["content_path", "save_path"]);
        let magnet_url = first_str(item, &["magnet_uri", "magnet"]);
        let direct_url = first_str(item, &["download_url", "url", "stream_url"]).or_else(|| {
            content_path.as_deref().and_then(|p| {
                let p_trim = p.trim_start_matches('/');
                if p_trim.is_empty() {
                    None
                } else {
                    Some(format!(
                        "{}/webdav/{}",
                        api.base_url.trim_end_matches('/'),
                        encode_url_path_segments(p_trim)
                    ))
                }
            })
        });

        out.push(TorrentSearchResult {
            id: format!(
                "{}:tor:{}:{}",
                api.id,
                hash.as_deref().unwrap_or("item"),
                idx
            ),
            api_id: api.id.clone(),
            api_name: api.name.clone(),
            api_kind: api.kind.clone(),
            title: title.clone(),
            size_bytes,
            seeders: None,
            leechers: None,
            category,
            source_status: state.or_else(|| Some("Decypharr".to_string())),
            info_hash: hash,
            magnet_url,
            torrent_url: None,
            download_url: direct_url,
            file_name: Some(sanitize_filename(&title)),
            publish_date: None,
        });
    }
    out
}

fn browse_decypharr_webdav(
    agent: &ureq::Agent,
    api: &TorrentApiConfig,
    root_url: &str,
    q_lower: &str,
    max_depth: u8,
) -> Result<Vec<TorrentSearchResult>, String> {
    let mut visited = Vec::new();
    let mut queue = vec![(root_url.trim_end_matches('/').to_string(), 0u8)];
    let mut found = Vec::new();

    while let Some((dir_url, depth)) = queue.pop() {
        if visited.contains(&dir_url) || found.len() >= 120 {
            continue;
        }
        visited.push(dir_url.clone());

        let req = apply_auth_headers(agent.request("PROPFIND", &format!("{dir_url}/")), api)
            .set("Depth", "1");
        let Ok(resp) = req.call() else {
            if depth == 0 {
                return Err("WebDAV indisponible".to_string());
            }
            continue;
        };
        let Ok(xml) = resp.into_string() else {
            continue;
        };

        let entries = parse_webdav_propfind_xml(&xml, &dir_url);
        for (idx, entry) in entries.into_iter().enumerate() {
            if entry.is_dir {
                if depth < max_depth {
                    queue.push((entry.full_url, depth + 1));
                }
                continue;
            }
            if !q_lower.is_empty() && !entry.name.to_ascii_lowercase().contains(q_lower) {
                continue;
            }
            found.push(TorrentSearchResult {
                id: format!("{}:dav:{}:{}", api.id, depth, found.len() + idx),
                api_id: api.id.clone(),
                api_name: api.name.clone(),
                api_kind: api.kind.clone(),
                title: entry.name.clone(),
                size_bytes: entry.size_bytes,
                seeders: None,
                leechers: None,
                category: Some("WebDAV".to_string()),
                source_status: Some("Prêt (WebDAV Decypharr)".to_string()),
                info_hash: None,
                magnet_url: None,
                torrent_url: None,
                download_url: Some(entry.full_url),
                file_name: Some(sanitize_filename(&entry.name)),
                publish_date: None,
            });
        }
    }

    Ok(found)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct WebDavEntry {
    pub name: String,
    pub full_url: String,
    pub is_dir: bool,
    pub size_bytes: Option<u64>,
}

pub(crate) fn parse_webdav_propfind_xml(xml: &str, base_dir_url: &str) -> Vec<WebDavEntry> {
    let Ok(resp_re) = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?response\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?response>") else {
        return Vec::new();
    };
    let Ok(href_re) = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?href\b[^>]*>(.*?)</(?:[a-z0-9_-]+:)?href>") else {
        return Vec::new();
    };
    let Ok(len_re) = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?getcontentlength\b[^>]*>\s*(\d+)\s*</(?:[a-z0-9_-]+:)?getcontentlength>") else {
        return Vec::new();
    };
    let Ok(coll_re) = Regex::new(r"(?is)<(?:[a-z0-9_-]+:)?collection\b") else {
        return Vec::new();
    };

    let base_parsed = tauri::Url::parse(base_dir_url).ok();
    let base_path = base_parsed
        .as_ref()
        .map(|u| u.path().trim_end_matches('/').to_string())
        .unwrap_or_default();

    let mut out = Vec::new();
    for cap in resp_re.captures_iter(xml) {
        let block = &cap[1];
        let Some(href_cap) = href_re.captures(block) else {
            continue;
        };
        let raw_href = decode_xml_entities(href_cap[1].trim());
        let resolved_url = if raw_href.starts_with("http://") || raw_href.starts_with("https://") {
            raw_href.clone()
        } else if let Some(ref bp) = base_parsed {
            bp.join(&raw_href).map(|u| u.to_string()).unwrap_or_else(|_| raw_href.clone())
        } else {
            format!("{}/{}", base_dir_url.trim_end_matches('/'), raw_href.trim_start_matches('/'))
        };

        let resolved_path = tauri::Url::parse(&resolved_url)
            .map(|u| u.path().trim_end_matches('/').to_string())
            .unwrap_or_else(|_| raw_href.trim_end_matches('/').to_string());
        if resolved_path == base_path {
            continue;
        }

        let is_dir = coll_re.is_match(block) || raw_href.ends_with('/');
        let name = resolved_path
            .rsplit('/')
            .next()
            .map(percent_decode_str)
            .unwrap_or_default();
        if name.is_empty() {
            continue;
        }
        let size_bytes = len_re
            .captures(block)
            .and_then(|c| c[1].parse::<u64>().ok());

        out.push(WebDavEntry {
            name,
            full_url: resolved_url.trim_end_matches('/').to_string(),
            is_dir,
            size_bytes,
        });
    }
    out
}

fn search_torznab(api: &TorrentApiConfig, query: &str) -> Result<Vec<TorrentSearchResult>, String> {
    let agent = http_agent(20);
    let base = api.base_url.trim_end_matches('/');
    let endpoint = if base.ends_with("/api") || base.contains("/api?") {
        base.to_string()
    } else {
        format!("{base}/api")
    };
    let sep = if endpoint.contains('?') { '&' } else { '?' };
    let mut url = format!("{endpoint}{sep}t=search&q={}", encode_component(query));
    if !api.api_key.trim().is_empty() {
        url.push_str(&format!("&apikey={}", encode_component(api.api_key.trim())));
    }
    let resp = apply_auth_headers(agent.get(&url), api)
        .call()
        .map_err(|e| format!("Requête Torznab échouée : {e}"))?;
    let xml = resp.into_string().map_err(|e| e.to_string())?;
    Ok(parse_torznab_xml(api, &xml))
}

pub(crate) fn parse_torznab_xml(api: &TorrentApiConfig, xml: &str) -> Vec<TorrentSearchResult> {
    let Ok(item_re) = Regex::new(r"(?is)<item\b[^>]*>(.*?)</item>") else {
        return Vec::new();
    };
    let Ok(title_re) = Regex::new(r"(?is)<title\b[^>]*>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</title>") else {
        return Vec::new();
    };
    let Ok(link_re) = Regex::new(r"(?is)<link\b[^>]*>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</link>") else {
        return Vec::new();
    };
    let Ok(size_re) = Regex::new(r"(?is)<size\b[^>]*>\s*(\d+)\s*</size>") else {
        return Vec::new();
    };
    let Ok(cat_re) = Regex::new(r"(?is)<category\b[^>]*>(.*?)</category>") else {
        return Vec::new();
    };
    let Ok(pub_re) = Regex::new(r"(?is)<pubDate\b[^>]*>(.*?)</pubDate>") else {
        return Vec::new();
    };
    let Ok(enc_re) = Regex::new(r#"(?is)<enclosure\b[^>]*\burl=["']([^"']+)["'][^>]*>"#) else {
        return Vec::new();
    };
    let Ok(enc_len_re) = Regex::new(r#"(?is)<enclosure\b[^>]*\blength=["'](\d+)["']"#) else {
        return Vec::new();
    };
    let Ok(attr_re) = Regex::new(
        r#"(?is)<(?:torznab|newznab):attr\b[^>]*\bname=["']([^"']+)["'][^>]*\bvalue=["']([^"']*)["']"#,
    ) else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for (idx, cap) in item_re.captures_iter(xml).enumerate() {
        let block = &cap[1];
        let title = title_re
            .captures(block)
            .map(|c| decode_xml_entities(c[1].trim()))
            .unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let link = link_re
            .captures(block)
            .map(|c| decode_xml_entities(c[1].trim()))
            .filter(|s| !s.is_empty());
        let enc_url = enc_re
            .captures(block)
            .map(|c| decode_xml_entities(c[1].trim()));
        let mut size_bytes = size_re
            .captures(block)
            .and_then(|c| c[1].parse::<u64>().ok())
            .or_else(|| enc_len_re.captures(block).and_then(|c| c[1].parse::<u64>().ok()));
        let mut seeders = None;
        let mut leechers = None;
        let mut magnet_url = None;
        let mut info_hash = None;

        for attr in attr_re.captures_iter(block) {
            let k = attr[1].to_ascii_lowercase();
            let v = decode_xml_entities(attr[2].trim());
            match k.as_str() {
                "magneturl" if !v.is_empty() => magnet_url = Some(v),
                "infohash" if !v.is_empty() => info_hash = Some(v),
                "seeders" => seeders = v.parse::<u32>().ok(),
                "peers" => leechers = v.parse::<u32>().ok(),
                "size" if size_bytes.is_none() => size_bytes = v.parse::<u64>().ok(),
                _ => {}
            }
        }

        let candidate = enc_url.or(link);
        let mut torrent_url = None;
        if let Some(ref c) = candidate {
            if c.starts_with("magnet:") {
                if magnet_url.is_none() {
                    magnet_url = Some(c.clone());
                }
            } else {
                torrent_url = Some(c.clone());
            }
        }
        if magnet_url.is_none() {
            if let Some(ref hash) = info_hash {
                magnet_url = Some(format!(
                    "magnet:?xt=urn:btih:{hash}&dn={}",
                    encode_component(&title)
                ));
            }
        }

        out.push(TorrentSearchResult {
            id: format!("{}:znab:{idx}", api.id),
            api_id: api.id.clone(),
            api_name: api.name.clone(),
            api_kind: api.kind.clone(),
            title: title.clone(),
            size_bytes,
            seeders,
            leechers,
            category: cat_re.captures(block).map(|c| decode_xml_entities(c[1].trim())),
            source_status: Some("Torznab".to_string()),
            info_hash,
            magnet_url,
            torrent_url,
            download_url: None,
            file_name: Some(sanitize_filename(&title)),
            publish_date: pub_re.captures(block).map(|c| decode_xml_entities(c[1].trim())),
        });
    }
    out
}

fn build_rest_search_url(api: &TorrentApiConfig, query: &str) -> String {
    let raw = api.base_url.trim();
    if raw.contains("{query}") {
        raw.replace("{query}", &encode_component(query))
    } else if raw.contains('?') {
        format!("{raw}&q={}", encode_component(query))
    } else {
        format!("{raw}?q={}", encode_component(query))
    }
}

fn search_json_rest(api: &TorrentApiConfig, query: &str) -> Result<Vec<TorrentSearchResult>, String> {
    let agent = http_agent(20);
    let url = build_rest_search_url(api, query);
    let resp = apply_auth_headers(agent.get(&url), api)
        .call()
        .map_err(|e| format!("Requête JSON échouée : {e}"))?;
    let val: serde_json::Value = resp.into_json().map_err(|e| e.to_string())?;
    let arr = val
        .as_array()
        .or_else(|| val.get("results").and_then(|v| v.as_array()))
        .or_else(|| val.get("data").and_then(|v| v.as_array()))
        .or_else(|| val.get("items").and_then(|v| v.as_array()))
        .or_else(|| val.get("torrents").and_then(|v| v.as_array()))
        .or_else(|| val.get("streams").and_then(|v| v.as_array()))
        .cloned()
        .unwrap_or_default();

    let mut out = Vec::new();
    for (idx, item) in arr.iter().enumerate() {
        let title = first_str(item, &["title", "name", "filename"]).unwrap_or_default();
        if title.is_empty() {
            continue;
        }
        let info_hash = first_str(item, &["infoHash", "info_hash", "hash"]);
        if info_hash.as_deref() == Some("0000000000000000000000000000000000000000") {
            continue;
        }
        let raw_link = first_str(item, &["magnet", "magnet_url", "magnetUrl", "link", "url"]);
        let direct_dl = first_str(item, &["download_url", "downloadUrl", "file_url"]);
        let mut magnet_url = raw_link
            .as_deref()
            .filter(|u| u.starts_with("magnet:"))
            .map(ToOwned::to_owned);
        if magnet_url.is_none() {
            if let Some(ref hash) = info_hash {
                magnet_url = Some(format!(
                    "magnet:?xt=urn:btih:{hash}&dn={}",
                    encode_component(&title)
                ));
            }
        }
        let torrent_url = raw_link.filter(|u| !u.starts_with("magnet:"));
        out.push(TorrentSearchResult {
            id: format!("{}:json:{idx}", api.id),
            api_id: api.id.clone(),
            api_name: api.name.clone(),
            api_kind: api.kind.clone(),
            title: title.clone(),
            size_bytes: first_u64(item, &["size", "size_bytes", "bytes"]),
            seeders: first_u64(item, &["seeders", "seeds"]).map(|v| v as u32),
            leechers: first_u64(item, &["leechers", "peers"]).map(|v| v as u32),
            category: first_str(item, &["category", "type"]),
            source_status: Some(api.name.clone()),
            info_hash,
            magnet_url,
            torrent_url,
            download_url: direct_dl,
            file_name: Some(sanitize_filename(&title)),
            publish_date: first_str(item, &["publish_date", "created_at", "date"]),
        });
    }
    Ok(out)
}

pub fn start_download(
    app: &AppHandle,
    manager: TorrentDownloadManager,
    apis: Vec<TorrentApiConfig>,
    req: StartDownloadRequest,
) -> Result<TorrentDownloadJob, String> {
    let dest_dir = req.dest_dir.trim().to_string();
    if dest_dir.is_empty() {
        return Err("Choisissez un dossier de destination sur un disque.".to_string());
    }
    fs::create_dir_all(&dest_dir)
        .map_err(|e| format!("Impossible de créer le dossier « {dest_dir} » : {e}"))?;

    let job_id = format!("dl-{}", chrono::Utc::now().timestamp_millis());
    let base_name = req
        .file_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&req.title);
    let safe_name = sanitize_filename(base_name);

    let job = TorrentDownloadJob {
        id: job_id.clone(),
        title: req.title.clone(),
        file_name: safe_name.clone(),
        dest_dir: dest_dir.clone(),
        saved_paths: Vec::new(),
        status: DownloadJobStatus::Queued,
        downloaded_bytes: 0,
        total_bytes: None,
        speed_bps: 0,
        message: Some("Préparation du téléchargement…".to_string()),
        created_at: chrono::Utc::now().timestamp(),
    };

    let cancel = Arc::new(AtomicBool::new(false));
    manager.insert_job(app, job.clone(), cancel.clone());

    let app_handle = app.clone();
    std::thread::spawn(move || {
        let outcome = run_download_worker(
            &app_handle,
            &manager,
            &apis,
            &req,
            &job_id,
            &safe_name,
            Path::new(&dest_dir),
            &cancel,
        );
        match outcome {
            Ok(saved) => manager.update_job(&app_handle, &job_id, |j| {
                j.status = DownloadJobStatus::Completed;
                j.saved_paths = saved;
                j.speed_bps = 0;
                j.message = Some("Téléchargement terminé sur disque.".to_string());
            }),
            Err(err) => {
                let cancelled = cancel.load(Ordering::Relaxed);
                manager.update_job(&app_handle, &job_id, |j| {
                    j.status = if cancelled {
                        DownloadJobStatus::Cancelled
                    } else {
                        DownloadJobStatus::Failed
                    };
                    j.speed_bps = 0;
                    j.message = Some(err);
                });
            }
        }
        manager.finish_cancel_handle(&job_id);
    });

    Ok(job)
}

fn run_download_worker(
    app: &AppHandle,
    manager: &TorrentDownloadManager,
    apis: &[TorrentApiConfig],
    req: &StartDownloadRequest,
    job_id: &str,
    safe_name: &str,
    dest_dir: &Path,
    cancel: &AtomicBool,
) -> Result<Vec<String>, String> {
    let matched_api = req
        .api_id
        .as_deref()
        .and_then(|id| apis.iter().find(|a| a.id == id))
        .or_else(|| {
            apis.iter()
                .find(|a| a.enabled && a.kind == TorrentApiKind::Decypharr && a.is_default)
        })
        .or_else(|| apis.iter().find(|a| a.enabled && a.kind == TorrentApiKind::Decypharr));

    // Cas 1 : URL directe de téléchargement (WebDAV Decypharr / HTTP direct)
    if let Some(ref direct) = req.download_url {
        let auth_api = matched_api.filter(|a| direct.starts_with(a.base_url.trim_end_matches('/')));
        let saved = stream_url_to_disk(
            app,
            manager,
            job_id,
            direct,
            dest_dir,
            safe_name,
            auth_api,
            cancel,
        )?;
        return Ok(vec![saved]);
    }

    // Cas 2 : Magnet / .torrent / Hash via Decypharr -> résolution Débrideur -> WebDAV -> Disque
    let decypharr = matched_api
        .filter(|a| a.kind == TorrentApiKind::Decypharr)
        .or_else(|| apis.iter().find(|a| a.enabled && a.kind == TorrentApiKind::Decypharr))
        .ok_or_else(|| {
            "Aucune API Decypharr active pour résoudre ce lien magnet/.torrent vers un fichier téléchargeable."
                .to_string()
        })?;

    let torrent_source = req
        .magnet_url
        .clone()
        .or_else(|| req.torrent_url.clone())
        .or_else(|| {
            req.info_hash.as_deref().map(|h| {
                format!(
                    "magnet:?xt=urn:btih:{h}&dn={}",
                    encode_component(&req.title)
                )
            })
        })
        .ok_or_else(|| "Aucun lien magnet, .torrent ou URL de fichier fourni.".to_string())?;

    manager.update_job(app, job_id, |j| {
        j.status = DownloadJobStatus::ResolvingDecypharr;
        j.message = Some(format!("Envoi vers {}…", decypharr.name));
    });

    let agent = http_agent(60);
    decypharr_login(&agent, decypharr);
    let base = decypharr.base_url.trim_end_matches('/');
    let cat = if decypharr.category.trim().is_empty() {
        "aethervault"
    } else {
        decypharr.category.trim()
    };

    // Envoie le magnet / URL vers Decypharr (/api/v2/torrents/add)
    let add_url = format!("{base}/api/v2/torrents/add");
    let add_res = apply_auth_headers(agent.post(&add_url), decypharr).send_form(&[
        ("urls", torrent_source.as_str()),
        ("category", cat),
    ]);
    if let Err(err) = add_res {
        return Err(format!(
            "Decypharr ({base}) est injoignable : {err}. Démarrez Decypharr ou vérifiez son URL."
        ));
    }

    // Attente que Decypharr / WebDAV rende le(s) fichier(s) disponibles (jusqu'à 3 minutes)
    let webdav_root = if !decypharr.webdav_url.trim().is_empty() {
        decypharr.webdav_url.trim_end_matches('/').to_string()
    } else {
        format!("{base}/webdav")
    };
    let needle_hash = req
        .info_hash
        .clone()
        .or_else(|| extract_magnet_btih(&torrent_source))
        .map(|s| s.to_ascii_lowercase());
    let needle_title = req.title.to_ascii_lowercase();

    let deadline = Instant::now() + Duration::from_secs(180);
    let mut matched_files: Vec<WebDavEntry> = Vec::new();
    while Instant::now() < deadline {
        if cancel.load(Ordering::Relaxed) {
            return Err("Téléchargement annulé.".to_string());
        }
        manager.update_job(app, job_id, |j| {
            j.status = DownloadJobStatus::ResolvingDecypharr;
            j.message = Some("Résolution et mise en cache sur Decypharr / WebDAV…".to_string());
        });

        // Vérifie les fichiers WebDAV correspondants au titre ou au hash
        if let Ok(all_dav) = browse_decypharr_webdav(&agent, decypharr, &webdav_root, "", 3) {
            let candidates: Vec<WebDavEntry> = all_dav
                .into_iter()
                .filter_map(|item| {
                    let url = item.download_url?;
                    let low = format!("{} {}", item.title, url).to_ascii_lowercase();
                    let matches_hash = needle_hash.as_deref().is_some_and(|h| low.contains(h));
                    let matches_name = !needle_title.is_empty()
                        && needle_title
                            .split_whitespace()
                            .filter(|w| w.len() >= 3)
                            .take(3)
                            .all(|w| low.contains(w));
                    if matches_hash || matches_name {
                        Some(WebDavEntry {
                            name: item.title,
                            full_url: url,
                            is_dir: false,
                            size_bytes: item.size_bytes,
                        })
                    } else {
                        None
                    }
                })
                .collect();
            if !candidates.is_empty() {
                matched_files = candidates;
                break;
            }
        }
        std::thread::sleep(Duration::from_secs(3));
    }

    if matched_files.is_empty() {
        return Err(
            "Torrent ajouté dans Decypharr, mais aucun fichier prêt n'est encore apparu sur son WebDAV."
                .to_string(),
        );
    }

    let target_folder = if matched_files.len() > 1 {
        let sub = dest_dir.join(safe_name);
        fs::create_dir_all(&sub).map_err(|e| e.to_string())?;
        sub
    } else {
        dest_dir.to_path_buf()
    };

    let mut saved = Vec::new();
    for entry in matched_files {
        if cancel.load(Ordering::Relaxed) {
            return Err("Téléchargement annulé.".to_string());
        }
        let path = stream_url_to_disk(
            app,
            manager,
            job_id,
            &entry.full_url,
            &target_folder,
            &sanitize_filename(&entry.name),
            Some(decypharr),
            cancel,
        )?;
        saved.push(path);
    }
    Ok(saved)
}

fn stream_url_to_disk(
    app: &AppHandle,
    manager: &TorrentDownloadManager,
    job_id: &str,
    url: &str,
    dest_dir: &Path,
    preferred_name: &str,
    auth_api: Option<&TorrentApiConfig>,
    cancel: &AtomicBool,
) -> Result<String, String> {
    let agent = http_agent(60);
    if let Some(api) = auth_api {
        if api.kind == TorrentApiKind::Decypharr {
            decypharr_login(&agent, api);
        }
    }
    let mut req = agent.get(url);
    if let Some(api) = auth_api {
        req = apply_auth_headers(req, api);
    }
    let resp = req
        .call()
        .map_err(|e| format!("Échec du téléchargement HTTP ({url}) : {e}"))?;

    let total_bytes = resp
        .header("content-length")
        .and_then(|s| s.parse::<u64>().ok());

    let final_name = filename_from_headers_or_url(&resp, url, preferred_name);
    let final_path = unique_target_path(dest_dir, &final_name);
    let part_path = PathBuf::from(format!("{}.part", final_path.display()));

    manager.update_job(app, job_id, |j| {
        j.status = DownloadJobStatus::Downloading;
        j.file_name = final_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| final_name.clone());
        j.total_bytes = total_bytes;
        j.message = Some("Téléchargement en cours…".to_string());
    });

    let file = File::create(&part_path).map_err(|e| format!("Écriture impossible : {e}"))?;
    let mut writer = BufWriter::with_capacity(256 * 1024, file);
    let mut reader = resp.into_reader();
    let mut buf = vec![0u8; 64 * 1024];
    let mut downloaded = 0u64;
    let mut last_tick = Instant::now();
    let mut bytes_since_tick = 0u64;

    loop {
        if cancel.load(Ordering::Relaxed) {
            drop(writer);
            let _ = fs::remove_file(&part_path);
            return Err("Téléchargement annulé par l'utilisateur.".to_string());
        }
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Erreur lecture flux : {e}"))?;
        if n == 0 {
            break;
        }
        writer
            .write_all(&buf[..n])
            .map_err(|e| format!("Erreur écriture disque : {e}"))?;
        downloaded += n as u64;
        bytes_since_tick += n as u64;

        let elapsed = last_tick.elapsed();
        if elapsed >= Duration::from_millis(350) {
            let speed = ((bytes_since_tick as f64) / elapsed.as_secs_f64().max(0.05)) as u64;
            manager.update_job(app, job_id, |j| {
                j.downloaded_bytes = downloaded;
                j.speed_bps = speed;
            });
            last_tick = Instant::now();
            bytes_since_tick = 0;
        }
    }

    writer
        .flush()
        .map_err(|e| format!("Erreur finalisation fichier : {e}"))?;
    drop(writer);
    fs::rename(&part_path, &final_path).map_err(|e| format!("Renommage impossible : {e}"))?;

    manager.update_job(app, job_id, |j| {
        j.downloaded_bytes = downloaded;
        j.total_bytes = total_bytes.or(Some(downloaded));
    });

    Ok(final_path.to_string_lossy().to_string())
}

fn filename_from_headers_or_url(
    resp: &ureq::Response,
    url: &str,
    preferred_name: &str,
) -> String {
    if let Some(cd) = resp.header("content-disposition") {
        if let Some(idx) = cd.to_ascii_lowercase().find("filename=") {
            let val = cd[idx + 9..]
                .trim()
                .trim_matches('"')
                .trim_matches('\'')
                .split(';')
                .next()
                .unwrap_or("")
                .trim();
            if !val.is_empty() {
                return sanitize_filename(val);
            }
        }
    }
    if let Ok(parsed) = tauri::Url::parse(url) {
        if let Some(seg) = parsed.path_segments().and_then(|mut s| s.next_back()) {
            let decoded = percent_decode_str(seg);
            if decoded.contains('.') && !decoded.is_empty() {
                return sanitize_filename(&decoded);
            }
        }
    }
    sanitize_filename(preferred_name)
}

fn unique_target_path(dir: &Path, file_name: &str) -> PathBuf {
    let candidate = dir.join(file_name);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("media");
    let ext = Path::new(file_name).extension().and_then(|s| s.to_str());
    for idx in 1..1000 {
        let next_name = match ext {
            Some(e) => format!("{stem} ({idx}).{e}"),
            None => format!("{stem} ({idx})"),
        };
        let next = dir.join(next_name);
        if !next.exists() {
            return next;
        }
    }
    dir.join(format!("{}-{}", chrono::Utc::now().timestamp(), file_name))
}

pub(crate) fn sanitize_filename(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('.');
    let replaced: String = trimmed
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' | '\0'..='\x1f' => '_',
            _ => c,
        })
        .collect();
    let cleaned = replaced.trim().trim_matches('.').to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "torrent-media".to_string()
    } else {
        cleaned
    }
}

fn extract_magnet_btih(magnet: &str) -> Option<String> {
    let lower = magnet.to_ascii_lowercase();
    let marker = "urn:btih:";
    let idx = lower.find(marker)?;
    let rest = &magnet[idx + marker.len()..];
    let hash: String = rest.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
    if hash.is_empty() {
        None
    } else {
        Some(hash)
    }
}

fn encode_url_path_segments(path: &str) -> String {
    path.split('/')
        .filter(|seg| !seg.is_empty())
        .map(encode_component)
        .collect::<Vec<_>>()
        .join("/")
}

fn percent_decode_str(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

fn decode_xml_entities(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
}

fn format_connection_error(base_url: &str, raw_err: &str, is_decypharr: bool) -> String {
    let lower = raw_err.to_ascii_lowercase();
    if lower.contains("10061") || lower.contains("connection refused") || lower.contains("refusée") {
        if is_decypharr {
            return format!(
                "Aucun serveur Decypharr détecté sur {base_url}. Lancez votre instance Decypharr (Docker / binaire) ou modifiez l'URL si elle tourne sur un autre port ou une autre machine."
            );
        }
        return format!(
            "Connexion refusée sur {base_url}. Vérifiez que le service est démarré et que l'adresse/port est correct."
        );
    }
    format!("Impossible de joindre {base_url} : {raw_err}")
}

fn first_str(v: &serde_json::Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(s) = v.get(*k).and_then(|x| x.as_str()) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn first_u64(v: &serde_json::Value, keys: &[&str]) -> Option<u64> {
    for k in keys {
        if let Some(n) = v.get(*k).and_then(|x| x.as_u64()) {
            return Some(n);
        }
        if let Some(s) = v.get(*k).and_then(|x| x.as_str()) {
            if let Ok(n) = s.trim().parse::<u64>() {
                return Some(n);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seeds_default_decypharr_config() {
        let def = default_decypharr_config();
        assert_eq!(def.kind, TorrentApiKind::Decypharr);
        assert_eq!(def.base_url, "http://127.0.0.1:8282");
        assert_eq!(def.docs_url, "https://github.com/sirrobot01/decypharr");
        assert!(def.is_default);
        assert!(def.enabled);
    }

    #[test]
    fn parses_decypharr_torrents_json() {
        let api = default_decypharr_config();
        let json = serde_json::json!([
            {
                "name": "Inception.2010.1080p.mkv",
                "hash": "abc123",
                "size": 2147483648u64,
                "state": "uploading",
                "category": "movies"
            },
            {
                "name": "Other.Movie.2020.mp4",
                "hash": "def456",
                "size": 1000000u64
            }
        ]);
        let found = parse_decypharr_torrents_json(&api, &json, "inception");
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].title, "Inception.2010.1080p.mkv");
        assert_eq!(found[0].size_bytes, Some(2147483648));
        assert_eq!(found[0].info_hash.as_deref(), Some("abc123"));
    }

    #[test]
    fn parses_webdav_propfind_entries() {
        let xml = r#"<?xml version="1.0" encoding="utf-8"?>
        <D:multistatus xmlns:D="DAV:">
          <D:response>
            <D:href>/webdav/realdebrid/</D:href>
            <D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat>
          </D:response>
          <D:response>
            <D:href>/webdav/realdebrid/Dune%20Part%20Two.mkv</D:href>
            <D:propstat><D:prop><D:getcontentlength>4294967296</D:getcontentlength><D:resourcetype/></D:prop></D:propstat>
          </D:response>
        </D:multistatus>"#;
        let items = parse_webdav_propfind_xml(xml, "http://127.0.0.1:8282/webdav/realdebrid");
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].name, "Dune Part Two.mkv");
        assert_eq!(items[0].size_bytes, Some(4294967296));
        assert!(!items[0].is_dir);
    }

    #[test]
    fn parses_torznab_xml_items() {
        let api = TorrentApiConfig {
            id: "znab-1".into(),
            name: "Jackett".into(),
            kind: TorrentApiKind::Torznab,
            base_url: "http://127.0.0.1:9117/api/v2.0/indexers/all/results/torznab".into(),
            api_key: "secret".into(),
            username: String::new(),
            password: String::new(),
            category: String::new(),
            webdav_url: String::new(),
            docs_url: String::new(),
            enabled: true,
            is_default: false,
        };
        let xml = r#"<rss xmlns:torznab="http://torznab.com/schemas/2015/feed"><channel>
          <item>
            <title>Interstellar.2014.1080p.BluRay</title>
            <size>5000000000</size>
            <torznab:attr name="seeders" value="42" />
            <torznab:attr name="peers" value="7" />
            <torznab:attr name="magneturl" value="magnet:?xt=urn:btih:1234567890abcdef" />
          </item>
        </channel></rss>"#;
        let items = parse_torznab_xml(&api, xml);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].title, "Interstellar.2014.1080p.BluRay");
        assert_eq!(items[0].seeders, Some(42));
        assert_eq!(items[0].leechers, Some(7));
        assert_eq!(items[0].size_bytes, Some(5000000000));
        assert_eq!(
            items[0].magnet_url.as_deref(),
            Some("magnet:?xt=urn:btih:1234567890abcdef")
        );
    }

    #[test]
    fn sanitizes_filenames_against_traversal_and_invalid_chars() {
        assert_eq!(sanitize_filename("../evil:movie?.mkv"), "_evil_movie_.mkv");
        assert_eq!(sanitize_filename(".."), "torrent-media");
        assert_eq!(sanitize_filename("   "), "torrent-media");
    }
}
