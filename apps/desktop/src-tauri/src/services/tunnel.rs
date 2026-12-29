//! Tunnel HTTPS intégré (`cloudflared` Quick Tunnel) pour Diffuser et Télécommande mobile.
//!
//! Permet d'exposer le serveur local en `https://….trycloudflare.com` (sans compte,
//! sans ouverture de port sur la box, compatible CGNAT et 4G/5G) afin de supprimer
//! l'avertissement « Connexion non sécurisée » et d'activer le streaming à distance.

use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

use crate::diffuser::ffmpeg;
use crate::state::AppState;

const CLOUDFLARED_WIN_AMD64_URL: &str =
    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe";
const CLOUDFLARED_LINUX_AMD64_URL: &str =
    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64";
const CLOUDFLARED_LINUX_ARM64_URL: &str =
    "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TunnelKind {
    Diffuser,
    Remote,
}

impl TunnelKind {
    pub fn as_str(self) -> &'static str {
        match self {
            TunnelKind::Diffuser => "diffuser",
            TunnelKind::Remote => "remote",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct TunnelStatus {
    pub kind: String,
    pub active: bool,
    pub url: Option<String>,
    pub binary_found: bool,
    pub binary_path: Option<String>,
    pub can_install: bool,
}

struct ActiveTunnel {
    url: String,
    port: u16,
    child: Child,
}

#[derive(Default)]
pub struct TunnelManager {
    slots: StdMutex<HashMap<TunnelKind, ActiveTunnel>>,
}

impl Drop for TunnelManager {
    fn drop(&mut self) {
        self.stop_all();
    }
}

impl TunnelManager {
    pub fn active_url(&self, kind: TunnelKind) -> Option<String> {
        let mut guard = self.slots.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(entry) = guard.get_mut(&kind) {
            if matches!(entry.child.try_wait(), Ok(None)) {
                return Some(entry.url.clone());
            }
            let _ = entry.child.kill();
            let _ = entry.child.wait();
            guard.remove(&kind);
        }
        None
    }

    pub fn active_port(&self, kind: TunnelKind) -> Option<u16> {
        let mut guard = self.slots.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(entry) = guard.get_mut(&kind) {
            if matches!(entry.child.try_wait(), Ok(None)) {
                return Some(entry.port);
            }
            let _ = entry.child.kill();
            let _ = entry.child.wait();
            guard.remove(&kind);
        }
        None
    }

    pub fn stop(&self, kind: TunnelKind) {
        let mut guard = self.slots.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(mut entry) = guard.remove(&kind) {
            let _ = entry.child.kill();
            let _ = entry.child.wait();
            log::info!("[tunnel] tunnel {} arrêté", kind.as_str());
        }
    }

    pub fn stop_all(&self) {
        let mut guard = self.slots.lock().unwrap_or_else(|p| p.into_inner());
        for (kind, mut entry) in guard.drain() {
            let _ = entry.child.kill();
            let _ = entry.child.wait();
            log::info!("[tunnel] tunnel {} arrêté à la fermeture", kind.as_str());
        }
    }
}

fn exe_name() -> &'static str {
    if cfg!(windows) {
        "cloudflared.exe"
    } else {
        "cloudflared"
    }
}

fn candidate_dirs(data_dir: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![ffmpeg::bin_dir(data_dir)];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.to_path_buf());
            dirs.push(parent.join("bin"));
        }
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(local).join("Microsoft").join("WinGet").join("Links"));
    }
    dirs
}

pub fn locate(data_dir: &Path) -> Option<PathBuf> {
    let name = exe_name();
    candidate_dirs(data_dir)
        .into_iter()
        .map(|d| d.join(name))
        .find(|p| p.is_file())
}

fn install_download_url() -> Option<&'static str> {
    if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
        Some(CLOUDFLARED_WIN_AMD64_URL)
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some(CLOUDFLARED_LINUX_AMD64_URL)
    } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
        Some(CLOUDFLARED_LINUX_ARM64_URL)
    } else {
        None
    }
}

pub fn install(data_dir: &Path, progress: &dyn Fn(u64, Option<u64>)) -> Result<PathBuf, String> {
    let Some(url) = install_download_url() else {
        return Err(
            "Installez cloudflared via votre gestionnaire de paquets (ex. brew install cloudflared), puis réessayez."
                .into(),
        );
    };
    let bin = ffmpeg::bin_dir(data_dir);
    std::fs::create_dir_all(&bin).map_err(|e| e.to_string())?;
    let target = bin.join(exe_name());
    let tmp = bin.join(format!("{}.part", exe_name()));
    if let Err(err) = ffmpeg::download(url, &tmp, progress) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(&tmp) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = std::fs::set_permissions(&tmp, perms);
        }
    }
    if target.exists() {
        let _ = std::fs::remove_file(&target);
    }
    std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
    Ok(target)
}

pub(crate) fn extract_trycloudflare_url(line: &str) -> Option<String> {
    let idx = line.find("https://")?;
    let rest = &line[idx..];
    let raw: String = rest
        .chars()
        .take_while(|c| !c.is_whitespace() && !matches!(c, '"' | '\'' | '|' | '<' | '>' | ')' | ']'))
        .collect();
    let trimmed = raw.trim_end_matches('/');
    let host = trimmed.strip_prefix("https://")?;
    if host.ends_with(".trycloudflare.com")
        && host.len() > ".trycloudflare.com".len()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn spawn_quick_tunnel(bin: &Path, port: u16) -> Result<(String, Child), String> {
    let mut attempt = 0u8;
    let mut last_url = String::new();
    while attempt < 2 {
        attempt += 1;
        let (url, mut child) = spawn_quick_tunnel_once(bin, port)?;
        let Some(host) = extract_url_host(&url) else {
            return Ok((url, child));
        };
        match verify_hostname_doh(&host, Duration::from_secs(10), &mut child) {
            Ok(DohOutcome::Verified) => {
                log::info!("[tunnel] DNS Quick Tunnel vérifié via DoH → {url}");
                return Ok((url, child));
            }
            Ok(DohOutcome::SkippedNoDoh) => {
                log::warn!("[tunnel] vérification DoH indisponible ; conservation de {url}");
                return Ok((url, child));
            }
            Ok(DohOutcome::FailedNxDomain) => {
                log::warn!(
                    "[tunnel] Quick Tunnel {url} non résolu en DNS (NXDOMAIN, tentative {attempt}/2)"
                );
                let _ = child.kill();
                let _ = child.wait();
                last_url = url;
                if attempt < 2 {
                    std::thread::sleep(Duration::from_millis(800));
                }
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(err);
            }
        }
    }

    Err(format!(
        "Cloudflare Quick Tunnel a créé l'adresse {last_url}, mais Cloudflare n'a pas publié son enregistrement DNS (NXDOMAIN — panne connue de trycloudflare.com). Utilisez un « Token tunnel Cloudflare nommé » (gratuit dans Cloudflare Zero Trust) ou une URL HTTPS personnalisée (ex. Tailscale Funnel / reverse-proxy)."
    ))
}

enum BootEvent {
    Url(String),
    Registered,
}

fn spawn_quick_tunnel_once(bin: &Path, port: u16) -> Result<(String, Child), String> {
    let target = format!("http://127.0.0.1:{port}");
    let mut cmd = Command::new(bin);
    cmd.args([
        "tunnel",
        "--no-autoupdate",
        "--metrics",
        "127.0.0.1:0",
        "--url",
        &target,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    ffmpeg::hide_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Impossible de démarrer cloudflared : {e}"))?;

    let (tx, rx) = std::sync::mpsc::channel::<BootEvent>();
    let recent_lines = Arc::new(StdMutex::new(Vec::<String>::new()));

    if let Some(stderr) = child.stderr.take() {
        spawn_log_reader(stderr, tx.clone(), Some(recent_lines.clone()));
    }
    if let Some(stdout) = child.stdout.take() {
        spawn_log_reader(stdout, tx, None);
    }

    let deadline = Instant::now() + Duration::from_secs(25);
    let mut found_url: Option<String> = None;
    let mut registered = false;

    loop {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(BootEvent::Url(url)) => {
                found_url = Some(url);
                if registered {
                    if let Some(u) = found_url {
                        return Ok((u, child));
                    }
                }
            }
            Ok(BootEvent::Registered) => {
                registered = true;
                if let Some(u) = found_url {
                    return Ok((u, child));
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(Some(status)) = child.try_wait() {
                    let tail = recent_lines
                        .lock()
                        .map(|v| v.join(" | "))
                        .unwrap_or_default();
                    return Err(format!(
                        "cloudflared s'est fermé prématurément ({status}) : {tail}"
                    ));
                }
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    if found_url.is_some() && !registered {
                        return Err(
                            "cloudflared n'a pas réussi à enregistrer de connexion edge Cloudflare (délai dépassé)."
                                .into(),
                        );
                    }
                    return Err(
                        "Délai dépassé en attendant l'adresse du tunnel HTTPS Cloudflare (vérifiez votre connexion Internet)."
                            .into(),
                    );
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                if let (Some(u), true) = (&found_url, registered) {
                    return Ok((u.clone(), child));
                }
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Tunnel HTTPS introuvable dans la sortie cloudflared.".into());
                }
            }
        }
    }
}

fn spawn_named_tunnel(bin: &Path, token: &str, public_url: &str) -> Result<(String, Child), String> {
    let clean_token = token.trim();
    if clean_token.is_empty() || clean_token.chars().any(char::is_whitespace) {
        return Err("Token tunnel Cloudflare invalide (ne doit contenir ni espaces ni retours à la ligne).".into());
    }
    let clean_url = public_url.trim().trim_end_matches('/').to_string();
    if !clean_url.starts_with("https://") || extract_url_host(&clean_url).is_none() {
        return Err(
            "Pour un tunnel Cloudflare nommé, renseignez aussi son URL publique https:// dans « Adresse personnalisée » (ex. https://tv.mondomaine.com)."
                .into(),
        );
    }

    let mut cmd = Command::new(bin);
    cmd.args([
        "tunnel",
        "--no-autoupdate",
        "--metrics",
        "127.0.0.1:0",
        "run",
        "--token",
        clean_token,
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    ffmpeg::hide_window(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Impossible de démarrer cloudflared : {e}"))?;

    let (tx, rx) = std::sync::mpsc::channel::<BootEvent>();
    let recent_lines = Arc::new(StdMutex::new(Vec::<String>::new()));

    if let Some(stderr) = child.stderr.take() {
        spawn_log_reader(stderr, tx.clone(), Some(recent_lines.clone()));
    }
    if let Some(stdout) = child.stdout.take() {
        spawn_log_reader(stdout, tx, None);
    }

    let deadline = Instant::now() + Duration::from_secs(25);
    loop {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(BootEvent::Registered) => return Ok((clean_url, child)),
            Ok(BootEvent::Url(_)) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if let Ok(Some(status)) = child.try_wait() {
                    let tail = recent_lines
                        .lock()
                        .map(|v| v.join(" | "))
                        .unwrap_or_default();
                    return Err(format!(
                        "Échec du tunnel Cloudflare nommé ({status}) : {tail}"
                    ));
                }
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(
                        "Délai dépassé lors de la connexion du tunnel Cloudflare nommé (vérifiez le token et votre connexion)."
                            .into(),
                    );
                }
            }
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("Le processus cloudflared s'est arrêté avant la connexion du tunnel nommé.".into());
                }
            }
        }
    }
}

fn spawn_log_reader<R: std::io::Read + Send + 'static>(
    stream: R,
    tx: std::sync::mpsc::Sender<BootEvent>,
    recent_lines: Option<Arc<StdMutex<Vec<String>>>>,
) {
    std::thread::spawn(move || {
        let reader = BufReader::new(stream);
        for line in reader.lines().map_while(Result::ok) {
            if let Some(ref buf_arc) = recent_lines {
                if let Ok(mut buf) = buf_arc.lock() {
                    if buf.len() >= 20 {
                        buf.remove(0);
                    }
                    buf.push(line.clone());
                }
            }
            if let Some(url) = extract_trycloudflare_url(&line) {
                let _ = tx.send(BootEvent::Url(url));
            }
            if line.contains("Registered tunnel connection") {
                let _ = tx.send(BootEvent::Registered);
            }
        }
    });
}

pub(crate) fn extract_url_host(url: &str) -> Option<String> {
    let rest = url
        .trim()
        .strip_prefix("https://")
        .or_else(|| url.trim().strip_prefix("http://"))?;
    let host_port = rest.split(['/', '?', '#']).next()?;
    if host_port.is_empty() {
        return None;
    }
    let host = if host_port.starts_with('[') {
        host_port.split(']').next()?.trim_start_matches('[')
    } else {
        host_port.split(':').next()?
    };
    if host.is_empty() {
        None
    } else {
        Some(host.to_ascii_lowercase())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DohAnswer {
    Resolved,
    NxDomain,
    Pending,
}

enum DohOutcome {
    Verified,
    FailedNxDomain,
    SkippedNoDoh,
}

fn parse_doh_answer(json: &serde_json::Value) -> DohAnswer {
    let status = json.get("Status").and_then(|v| v.as_u64());
    let has_answer = json
        .get("Answer")
        .and_then(|v| v.as_array())
        .is_some_and(|arr| !arr.is_empty());
    match (status, has_answer) {
        (Some(0), true) => DohAnswer::Resolved,
        (Some(3), _) => DohAnswer::NxDomain,
        _ => DohAnswer::Pending,
    }
}

fn query_doh_once(host: &str) -> Result<DohAnswer, String> {
    let endpoints = [
        format!("https://cloudflare-dns.com/dns-query?name={host}&type=A"),
        format!("https://dns.google/resolve?name={host}&type=A"),
    ];
    let mut last_err = String::new();
    for url in endpoints {
        match ureq::get(&url)
            .set("Accept", "application/dns-json")
            .timeout(Duration::from_secs(3))
            .call()
        {
            Ok(resp) => match resp.into_json::<serde_json::Value>() {
                Ok(json) => return Ok(parse_doh_answer(&json)),
                Err(e) => last_err = e.to_string(),
            },
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(last_err)
}

fn verify_hostname_doh(
    host: &str,
    max_wait: Duration,
    child: &mut Child,
) -> Result<DohOutcome, String> {
    std::thread::sleep(Duration::from_millis(1200));
    let deadline = Instant::now() + max_wait;
    let mut any_doh_response = false;

    loop {
        if let Ok(Some(status)) = child.try_wait() {
            return Err(format!(
                "cloudflared s'est arrêté pendant la vérification DNS ({status})."
            ));
        }
        if let Ok(ans) = query_doh_once(host) {
            any_doh_response = true;
            if ans == DohAnswer::Resolved {
                return Ok(DohOutcome::Verified);
            }
        }
        if Instant::now() >= deadline {
            return Ok(if any_doh_response {
                DohOutcome::FailedNxDomain
            } else {
                DohOutcome::SkippedNoDoh
            });
        }
        std::thread::sleep(Duration::from_millis(1800));
    }
}

pub fn status_of(app: &AppHandle, kind: TunnelKind) -> TunnelStatus {
    let data_dir = PathBuf::from(&app.state::<AppState>().data_dir);
    let bin = locate(&data_dir);
    let manager = app.state::<TunnelManager>();
    let url = manager.active_url(kind);
    TunnelStatus {
        kind: kind.as_str().to_string(),
        active: url.is_some(),
        url,
        binary_found: bin.is_some(),
        binary_path: bin.and_then(|p| p.parent().map(|d| d.display().to_string())),
        can_install: install_download_url().is_some(),
    }
}

pub async fn start_for(app: &AppHandle, kind: TunnelKind, port: u16) -> Result<TunnelStatus, String> {
    start_with_mode(app, kind, port, None).await
}

pub async fn start_named_for(
    app: &AppHandle,
    kind: TunnelKind,
    port: u16,
    token: String,
    public_url: String,
) -> Result<TunnelStatus, String> {
    start_with_mode(app, kind, port, Some((token, public_url))).await
}

async fn start_with_mode(
    app: &AppHandle,
    kind: TunnelKind,
    port: u16,
    named: Option<(String, String)>,
) -> Result<TunnelStatus, String> {
    {
        let manager = app.state::<TunnelManager>();
        if manager.active_url(kind).is_some() && manager.active_port(kind) == Some(port) {
            if let Some((_, ref wanted_url)) = named {
                if manager.active_url(kind).as_deref() == Some(wanted_url.trim().trim_end_matches('/')) {
                    return Ok(status_of(app, kind));
                }
            } else {
                return Ok(status_of(app, kind));
            }
        }
        manager.stop(kind);
    }

    let data_dir = PathBuf::from(&app.state::<AppState>().data_dir);
    let emitter = app.clone();
    let (url, child) = tauri::async_runtime::spawn_blocking(move || {
        let bin = match locate(&data_dir) {
            Some(existing) => existing,
            None => install(&data_dir, &|done, total| {
                let _ = emitter.emit(
                    "tunnel-install-progress",
                    serde_json::json!({ "downloaded": done, "total": total }),
                );
            })?,
        };
        match named {
            Some((token, public_url)) => spawn_named_tunnel(&bin, &token, &public_url),
            None => spawn_quick_tunnel(&bin, port),
        }
    })
    .await
    .map_err(|e| e.to_string())??;

    {
        let manager = app.state::<TunnelManager>();
        let mut guard = manager.slots.lock().unwrap_or_else(|p| p.into_inner());
        guard.insert(
            kind,
            ActiveTunnel {
                url: url.clone(),
                port,
                child,
            },
        );
    }
    log::info!("[tunnel] tunnel {} actif → {}", kind.as_str(), url);
    Ok(status_of(app, kind))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_trycloudflare_url_from_log_lines() {
        let log = "2026-12-27T11:30:00Z INF |  https://amber-ocean-forest-99.trycloudflare.com  |";
        assert_eq!(
            extract_trycloudflare_url(log).as_deref(),
            Some("https://amber-ocean-forest-99.trycloudflare.com")
        );
        assert_eq!(
            extract_trycloudflare_url("Visit https://a1-b2.trycloudflare.com/ now").as_deref(),
            Some("https://a1-b2.trycloudflare.com")
        );
        assert_eq!(
            extract_trycloudflare_url("https://api.cloudflare.com/"),
            None
        );
        assert_eq!(
            extract_trycloudflare_url("https://trycloudflare.com"),
            None
        );
    }

    #[test]
    fn parses_doh_dns_json_answers() {
        let ok_json = serde_json::json!({
            "Status": 0,
            "Answer": [{ "name": "demo.trycloudflare.com", "type": 1, "data": "104.16.230.132" }]
        });
        assert_eq!(parse_doh_answer(&ok_json), DohAnswer::Resolved);

        let nx_json = serde_json::json!({
            "Status": 3,
            "Authority": [{ "name": "trycloudflare.com", "type": 6 }]
        });
        assert_eq!(parse_doh_answer(&nx_json), DohAnswer::NxDomain);

        let empty_ok = serde_json::json!({ "Status": 0, "Answer": [] });
        assert_eq!(parse_doh_answer(&empty_ok), DohAnswer::Pending);
    }

    #[test]
    fn extracts_url_host_cleanly() {
        assert_eq!(
            extract_url_host("https://demo.trycloudflare.com/foo").as_deref(),
            Some("demo.trycloudflare.com")
        );
        assert_eq!(
            extract_url_host("https://TV.Example.com:443/").as_deref(),
            Some("tv.example.com")
        );
        assert_eq!(extract_url_host("not-a-url"), None);
    }
}
