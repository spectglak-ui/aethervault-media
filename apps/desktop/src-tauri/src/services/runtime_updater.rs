//! Vérificateur et installateur multiplateforme (Windows / Linux / macOS)
//! pour les composants vidéo externes : `yt-dlp` et `libmpv`.
//!
//! - `yt-dlp` : vérification + téléchargement/mise à jour automatique dans
//!   `<data_dir>/bin` (Windows, Linux, macOS, avec vérification SHA-256).
//! - `libmpv` :
//!   - Windows (`x86_64` / `aarch64`) : vérification contre `shinchiro/mpv-winbuild-cmake`
//!     + `mpv-player/mpv`, téléchargement de l'archive `.7z`, extraction de `libmpv-2.dll`
//!     via `tar` (`bsdtar`) ou `7z`, et mise en attente dans `<data_dir>/bin/pending`
//!     (activée au redémarrage avant le chargement FFI de `libmpv`).
//!   - macOS : vérification contre `mpv-player/mpv` + mise à jour via Homebrew (`brew`).
//!   - Linux : vérification contre `mpv-player/mpv` + commande exacte du gestionnaire
//!     de paquets détecté (`apt`, `dnf`, `pacman`, `zypper`, `flatpak`).

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};

use crate::diffuser::ffmpeg;
use crate::services::platform;
use crate::state::AppState;

const YTDLP_LATEST_API: &str =
    "https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest";
const YTDLP_RELEASES_PAGE: &str =
    "https://github.com/yt-dlp/yt-dlp/releases/latest";
const MPV_WINBUILD_LATEST_API: &str =
    "https://api.github.com/repos/shinchiro/mpv-winbuild-cmake/releases/latest";
const MPV_WINBUILD_RELEASES_PAGE: &str =
    "https://github.com/shinchiro/mpv-winbuild-cmake/releases/latest";
const MPV_UPSTREAM_LATEST_API: &str =
    "https://api.github.com/repos/mpv-player/mpv/releases/latest";
const MPV_UPSTREAM_RELEASES_PAGE: &str =
    "https://github.com/mpv-player/mpv/releases/latest";
const FFMPEG_BTBN_LATEST_API: &str =
    "https://api.github.com/repos/BtbN/FFmpeg-Builds/releases/tags/latest";
const FFMPEG_BTBN_RELEASES_PAGE: &str =
    "https://github.com/BtbN/FFmpeg-Builds/releases";

const USER_AGENT: &str = concat!("AetherVault-Media/", env!("CARGO_PKG_VERSION"));
const LIBMPV_META_FILE: &str = "libmpv.meta.json";
const FFMPEG_META_FILE: &str = "ffmpeg.meta.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RuntimeAsset {
    pub name: String,
    pub url: String,
    pub size: Option<u64>,
    #[serde(default)]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LibmpvMeta {
    pub build_tag: String,
    pub upstream_version: Option<String>,
    pub asset_name: String,
    pub installed_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct FfmpegMeta {
    pub updated_at: String,
    pub version: Option<String>,
    pub asset_name: String,
    pub installed_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeToolStatus {
    pub id: String,
    pub name: String,
    pub installed: bool,
    pub current_version: Option<String>,
    pub current_path: Option<String>,
    pub latest_version: Option<String>,
    pub latest_tag: Option<String>,
    pub asset_name: Option<String>,
    pub asset_size: Option<u64>,
    pub download_url: Option<String>,
    pub update_available: bool,
    pub can_auto_install: bool,
    pub pending_restart: bool,
    pub staged_version: Option<String>,
    pub install_method: String,
    pub manual_command: Option<String>,
    pub release_url: String,
    pub note: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct RuntimeUpdatesStatus {
    pub os: String,
    pub arch: String,
    pub platform_label: String,
    pub bin_dir: String,
    pub ytdlp: RuntimeToolStatus,
    pub libmpv: RuntimeToolStatus,
    pub ffmpeg: RuntimeToolStatus,
}

#[derive(Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    size: Option<u64>,
    #[serde(default)]
    updated_at: Option<String>,
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    html_url: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

pub(crate) fn is_allowed_github_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if !trimmed.starts_with("https://") || trimmed.chars().any(char::is_control) {
        return false;
    }
    let after = &trimmed["https://".len()..];
    let host_port = after.split(['/', '?', '#']).next().unwrap_or("");
    let host = host_port
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    host == "github.com"
        || host.ends_with(".github.com")
        || host.ends_with(".githubusercontent.com")
}

fn platform_label(os: &str, arch: &str) -> String {
    let os_label = match os {
        "windows" => "Windows",
        "macos" => "macOS",
        "linux" => "Linux",
        other => other,
    };
    let arch_label = match (os, arch) {
        ("macos", "aarch64") => "Apple Silicon (arm64)",
        ("macos", "x86_64") => "Intel (x64)",
        (_, "x86_64") => "x64",
        (_, "aarch64") => "ARM64",
        (_, "x86") => "x86",
        (_, other) => other,
    };
    format!("{os_label} ({arch_label})")
}

pub(crate) fn parse_dot_version_segments(raw: &str) -> Option<Vec<u64>> {
    let cleaned = raw
        .trim()
        .trim_start_matches(['v', 'V'])
        .split(['-', '+', ' '])
        .next()?
        .trim();
    if cleaned.is_empty() {
        return None;
    }
    let mut nums = Vec::new();
    for part in cleaned.split('.') {
        if part.is_empty() || !part.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        nums.push(part.parse::<u64>().ok()?);
    }
    if nums.is_empty() {
        None
    } else {
        Some(nums)
    }
}

pub(crate) fn is_newer_dot_version(current: &str, candidate: &str) -> bool {
    let Some(mut cur) = parse_dot_version_segments(current) else {
        return false;
    };
    let Some(mut cand) = parse_dot_version_segments(candidate) else {
        return false;
    };
    let len = cur.len().max(cand.len());
    cur.resize(len, 0);
    cand.resize(len, 0);
    cand > cur
}

/// Extrait `(semver_string, git_short_hash)` depuis `"mpv v0.41.0-928-ge7191f2a6"`.
pub(crate) fn extract_mpv_semver_and_hash(raw: &str) -> (Option<String>, Option<String>) {
    let mut semver = None;
    let mut hash = None;
    for token in raw.split_whitespace() {
        let stripped = token.trim().trim_start_matches(['v', 'V']);
        if stripped.chars().next().is_some_and(|c| c.is_ascii_digit()) && stripped.contains('.') {
            let core = stripped.split(['-', '+']).next().unwrap_or(stripped);
            if parse_dot_version_segments(core).is_some() {
                semver = Some(core.to_string());
            }
            if let Some(pos) = stripped.rfind("-g") {
                let candidate = &stripped[pos + 2..];
                if candidate.len() >= 7 && candidate.chars().all(|c| c.is_ascii_hexdigit()) {
                    hash = Some(candidate.to_ascii_lowercase());
                }
            }
        }
    }
    (semver, hash)
}

/// Extrait le hash git court d'un asset shinchiro `mpv-dev-x86_64-20261210-git-afd386480c.7z`.
pub(crate) fn extract_asset_git_hash(asset_name: &str) -> Option<String> {
    let stem = asset_name.strip_suffix(".7z").unwrap_or(asset_name);
    let (_, after) = stem.rsplit_once("-git-")?;
    let clean: String = after
        .chars()
        .take_while(|c| c.is_ascii_hexdigit())
        .collect();
    if clean.len() >= 7 {
        Some(clean.to_ascii_lowercase())
    } else {
        None
    }
}

pub(crate) fn pick_ytdlp_asset(
    assets: &[RuntimeAsset],
    target_os: &str,
    target_arch: &str,
) -> Option<RuntimeAsset> {
    let wanted_names: &[&str] = match (target_os, target_arch) {
        ("windows", "aarch64") => &["yt-dlp_arm64.exe"],
        ("windows", "x86") => &["yt-dlp_x86.exe"],
        ("windows", _) => &["yt-dlp.exe"],
        ("macos", _) => &["yt-dlp_macos"],
        ("linux", "aarch64") => &["yt-dlp_linux_aarch64"],
        ("linux", _) => &["yt-dlp_linux"],
        _ => return None,
    };
    for wanted in wanted_names {
        if let Some(asset) = assets.iter().find(|a| a.name == *wanted) {
            return Some(asset.clone());
        }
    }
    None
}

pub(crate) fn pick_windows_libmpv_asset(
    assets: &[RuntimeAsset],
    target_arch: &str,
) -> Option<RuntimeAsset> {
    let arch_tag = match target_arch {
        "aarch64" => "aarch64",
        "x86" => "i686",
        _ => "x86_64",
    };
    let standard_prefix = format!("mpv-dev-{arch_tag}-");
    let v3_prefix = "mpv-dev-x86_64-v3-";
    if let Some(found) = assets.iter().find(|a| {
        let lower = a.name.to_ascii_lowercase();
        lower.starts_with(&standard_prefix)
            && !lower.starts_with(v3_prefix)
            && lower.ends_with(".7z")
    }) {
        return Some(found.clone());
    }
    if target_arch == "x86_64" {
        if let Some(found) = assets.iter().find(|a| {
            let lower = a.name.to_ascii_lowercase();
            lower.starts_with(v3_prefix) && lower.ends_with(".7z")
        }) {
            return Some(found.clone());
        }
    }
    None
}

pub(crate) fn extract_asset_sha256(sums_text: &str, asset_name: &str) -> Option<String> {
    for line in sums_text.lines() {
        let mut parts = line.split_whitespace();
        let Some(hash) = parts.next() else {
            continue;
        };
        let Some(name) = parts.next() else {
            continue;
        };
        let clean_name = name.trim_start_matches('*');
        if clean_name == asset_name
            && hash.len() == 64
            && hash.chars().all(|c| c.is_ascii_hexdigit())
        {
            return Some(hash.to_ascii_lowercase());
        }
    }
    None
}

fn read_ytdlp_version(bin: &Path) -> Option<String> {
    let mut cmd = Command::new(bin);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    ffmpeg::hide_window(&mut cmd);
    let child = cmd.spawn().ok()?;
    let out = ffmpeg::wait_with_timeout(child, Duration::from_secs(6)).ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let first = text.lines().next()?.trim();
    if first.is_empty() {
        None
    } else {
        Some(first.to_string())
    }
}

fn read_libmpv_meta(path: &Path) -> Option<LibmpvMeta> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn write_libmpv_meta(path: &Path, meta: &LibmpvMeta) -> Result<(), String> {
    let body = serde_json::to_string_pretty(meta).map_err(|e| e.to_string())?;
    std::fs::write(path, body).map_err(|e| e.to_string())
}

fn fetch_github_release(url: &str) -> Result<GithubRelease, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(12))
        .build();
    let resp = agent
        .get(url)
        .set("User-Agent", USER_AGENT)
        .set("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("Impossible de contacter GitHub ({url}) : {e}"))?;
    let rel: GithubRelease = resp
        .into_json()
        .map_err(|e| format!("Réponse GitHub invalide : {e}"))?;
    if rel.draft || rel.prerelease {
        return Err("La dernière publication GitHub est marquée brouillon ou pré-version.".into());
    }
    Ok(rel)
}

fn command_exists(name: &str) -> Option<PathBuf> {
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let p = dir.join(name);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn locate_brew() -> Option<PathBuf> {
    if !cfg!(target_os = "macos") {
        return None;
    }
    for fixed in ["/opt/homebrew/bin/brew", "/usr/local/bin/brew"] {
        let p = Path::new(fixed);
        if p.is_file() {
            return Some(p.to_path_buf());
        }
    }
    command_exists("brew")
}

fn detect_linux_mpv_command() -> &'static str {
    if command_exists("apt-get").is_some() {
        "sudo apt update && sudo apt install --only-upgrade libmpv2 mpv"
    } else if command_exists("dnf").is_some() {
        "sudo dnf upgrade mpv mpv-libs"
    } else if command_exists("pacman").is_some() {
        "sudo pacman -Syu mpv"
    } else if command_exists("zypper").is_some() {
        "sudo zypper update mpv"
    } else if command_exists("apk").is_some() {
        "sudo apk upgrade mpv mpv-libs"
    } else {
        "Mettez à jour libmpv2 / mpv via le gestionnaire de paquets de votre distribution."
    }
}

fn current_exe_dirs() -> (PathBuf, Option<PathBuf>) {
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| PathBuf::from("."));
    let res_dir = Some(exe_dir.join("resources"));
    (exe_dir, res_dir)
}

fn build_ytdlp_status(os: &str, arch: &str) -> RuntimeToolStatus {
    let (exe_dir, res_dir) = current_exe_dirs();
    let current_path = platform::locate_existing_yt_dlp(&exe_dir, res_dir.as_deref());
    let current_version = current_path.as_deref().and_then(read_ytdlp_version);

    let mut status = RuntimeToolStatus {
        id: "ytdlp".into(),
        name: "yt-dlp".into(),
        installed: current_path.is_some(),
        current_version: current_version.clone(),
        current_path: current_path.map(|p| p.display().to_string()),
        latest_version: None,
        latest_tag: None,
        asset_name: None,
        asset_size: None,
        download_url: None,
        update_available: false,
        can_auto_install: false,
        pending_restart: false,
        staged_version: None,
        install_method: "direct".into(),
        manual_command: None,
        release_url: YTDLP_RELEASES_PAGE.into(),
        note: None,
    };

    match fetch_github_release(YTDLP_LATEST_API) {
        Ok(rel) => {
            let assets: Vec<RuntimeAsset> = rel
                .assets
                .into_iter()
                .map(|a| RuntimeAsset {
                    name: a.name,
                    url: a.browser_download_url,
                    size: a.size,
                    updated_at: a.updated_at,
                })
                .collect();
            let picked = pick_ytdlp_asset(&assets, os, arch);
            let latest_tag = rel.tag_name.trim().to_string();
            status.latest_version = Some(latest_tag.clone());
            status.latest_tag = Some(latest_tag.clone());
            if let Some(url) = rel.html_url {
                status.release_url = url;
            }
            if let Some(asset) = picked {
                let valid = is_allowed_github_url(&asset.url);
                status.asset_name = Some(asset.name);
                status.asset_size = asset.size;
                if valid {
                    status.download_url = Some(asset.url);
                    status.can_auto_install = true;
                }
            }
            status.update_available = match current_version.as_deref() {
                Some(cur) => is_newer_dot_version(cur, &latest_tag),
                None => true,
            };
        }
        Err(err) => {
            status.note = Some(err);
        }
    }
    status
}

fn build_libmpv_status(
    os: &str,
    arch: &str,
    data_dir: &Path,
    loaded_version: Option<String>,
) -> RuntimeToolStatus {
    let (exe_dir, res_dir) = current_exe_dirs();
    let current_path = platform::locate_existing_mpv(&exe_dir, res_dir.as_deref());
    let bin = platform::runtime_bin_dir_for(data_dir);
    let pending_dir = bin.join("pending");
    let lib_name = platform::mpv_lib_candidates()[0];
    let pending_meta = if pending_dir.join(lib_name).is_file() {
        read_libmpv_meta(&pending_dir.join(LIBMPV_META_FILE))
    } else {
        None
    };
    let active_meta = if current_path
        .as_ref()
        .is_some_and(|p| p.starts_with(&bin))
    {
        read_libmpv_meta(&bin.join(LIBMPV_META_FILE))
    } else {
        None
    };

    let (installed_semver, installed_hash) = loaded_version
        .as_deref()
        .map(extract_mpv_semver_and_hash)
        .unwrap_or((None, None));
    let clean_current_label = loaded_version
        .as_deref()
        .map(|v| v.trim().strip_prefix("mpv ").unwrap_or(v.trim()).to_string())
        .or_else(|| active_meta.as_ref().map(|m| m.build_tag.clone()));

    let mut status = RuntimeToolStatus {
        id: "libmpv".into(),
        name: if os == "windows" {
            "libmpv-2.dll".into()
        } else {
            "libmpv".into()
        },
        installed: current_path.is_some() || loaded_version.is_some(),
        current_version: clean_current_label,
        current_path: current_path.map(|p| p.display().to_string()),
        latest_version: None,
        latest_tag: None,
        asset_name: None,
        asset_size: None,
        download_url: None,
        update_available: false,
        can_auto_install: false,
        pending_restart: pending_meta.is_some() || pending_dir.join(lib_name).is_file(),
        staged_version: pending_meta.as_ref().map(|m| {
            m.upstream_version
                .as_ref()
                .map(|u| format!("{u} (build {})", m.build_tag))
                .unwrap_or_else(|| m.build_tag.clone())
        }),
        install_method: if os == "windows" {
            "7z".into()
        } else if os == "macos" {
            if locate_brew().is_some() {
                "brew".into()
            } else {
                "manual".into()
            }
        } else {
            "package_manager".into()
        },
        manual_command: None,
        release_url: if os == "windows" {
            MPV_WINBUILD_RELEASES_PAGE.into()
        } else {
            MPV_UPSTREAM_RELEASES_PAGE.into()
        },
        note: None,
    };

    let upstream = fetch_github_release(MPV_UPSTREAM_LATEST_API).ok();
    let upstream_ver = upstream
        .as_ref()
        .map(|r| r.tag_name.trim().trim_start_matches(['v', 'V']).to_string());

    if os == "windows" {
        match fetch_github_release(MPV_WINBUILD_LATEST_API) {
            Ok(win_rel) => {
                let assets: Vec<RuntimeAsset> = win_rel
                    .assets
                    .into_iter()
                    .map(|a| RuntimeAsset {
                        name: a.name,
                        url: a.browser_download_url,
                        size: a.size,
                        updated_at: a.updated_at,
                    })
                    .collect();
                let picked = pick_windows_libmpv_asset(&assets, arch);
                let latest_tag = win_rel.tag_name.trim().to_string();
                status.latest_tag = Some(latest_tag.clone());
                status.latest_version = Some(match upstream_ver.as_deref() {
                    Some(uv) => format!("v{uv} (build {latest_tag})"),
                    None => format!("build {latest_tag}"),
                });
                if let Some(url) = win_rel.html_url {
                    status.release_url = url;
                }
                if let Some(asset) = picked {
                    let asset_hash = extract_asset_git_hash(&asset.name);
                    let valid = is_allowed_github_url(&asset.url);
                    status.asset_name = Some(asset.name.clone());
                    status.asset_size = asset.size;
                    if valid {
                        status.download_url = Some(asset.url);
                        status.can_auto_install = true;
                    }
                    let already_staged = pending_meta
                        .as_ref()
                        .is_some_and(|m| m.build_tag == latest_tag);
                    if !already_staged {
                        status.update_available = match active_meta.as_ref() {
                            Some(meta) => latest_tag > meta.build_tag,
                            None => {
                                let same_hash = matches!(
                                    (&installed_hash, &asset_hash),
                                    (Some(cur_h), Some(new_h)) if cur_h.starts_with(new_h) || new_h.starts_with(cur_h)
                                );
                                if same_hash {
                                    false
                                } else if !status.installed {
                                    true
                                } else if let (Some(cur_s), Some(up_s)) =
                                    (installed_semver.as_deref(), upstream_ver.as_deref())
                                {
                                    is_newer_dot_version(cur_s, up_s) || asset_hash.is_some()
                                } else {
                                    true
                                }
                            }
                        };
                    }
                } else {
                    status.note = Some(format!(
                        "Aucune archive mpv-dev compatible pour Windows {arch}."
                    ));
                }
            }
            Err(err) => {
                status.note = Some(err);
            }
        }
    } else if os == "macos" {
        if let Some(up) = upstream {
            let tag = up.tag_name.trim().to_string();
            status.latest_tag = Some(tag.clone());
            status.latest_version = Some(tag.clone());
            if let Some(url) = up.html_url {
                status.release_url = url;
            }
            status.update_available = match installed_semver.as_deref() {
                Some(cur_s) => is_newer_dot_version(cur_s, &tag),
                None => !status.installed,
            };
        }
        status.manual_command = Some("brew upgrade mpv || brew install mpv".into());
        if locate_brew().is_some() {
            status.can_auto_install = true;
            status.note = Some("Mise à jour gérée via Homebrew (sans droits administrateur).".into());
        } else {
            status.note = Some("Homebrew est recommandé sur macOS : brew install mpv".into());
        }
    } else {
        if let Some(up) = upstream {
            let tag = up.tag_name.trim().to_string();
            status.latest_tag = Some(tag.clone());
            status.latest_version = Some(tag.clone());
            if let Some(url) = up.html_url {
                status.release_url = url;
            }
            status.update_available = match installed_semver.as_deref() {
                Some(cur_s) => is_newer_dot_version(cur_s, &tag),
                None => !status.installed,
            };
        }
        status.manual_command = Some(detect_linux_mpv_command().into());
        status.note = Some(
            "Sous Linux, libmpv est lié aux bibliothèques système : mettez à jour via votre gestionnaire de paquets."
                .into(),
        );
    }

    status
}

fn download_file_with_progress(
    url: &str,
    dest: &Path,
    expected_sha256: Option<&str>,
    progress: &dyn Fn(u64, Option<u64>),
) -> Result<(), String> {
    if !is_allowed_github_url(url) {
        return Err("Origine de téléchargement non autorisée.".into());
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .timeout_read(Duration::from_secs(30))
        .build();
    let resp = agent
        .get(url)
        .set("User-Agent", USER_AGENT)
        .call()
        .map_err(|e| format!("Téléchargement impossible : {e}"))?;
    let total = resp
        .header("content-length")
        .and_then(|v| v.parse::<u64>().ok());
    let mut reader = resp.into_reader();
    let part = dest.with_extension("part");
    let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 128 * 1024];
    let mut done = 0u64;
    let mut reported = 0u64;

    loop {
        let n = reader
            .read(&mut buf)
            .map_err(|e| format!("Téléchargement interrompu : {e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        hasher.update(&buf[..n]);
        done += n as u64;
        if done - reported >= 256 * 1024 {
            reported = done;
            progress(done, total);
        }
    }
    file.flush().map_err(|e| e.to_string())?;
    drop(file);
    if done == 0 {
        let _ = std::fs::remove_file(&part);
        return Err("Le fichier téléchargé est vide.".into());
    }
    progress(done, total);

    if let Some(expected) = expected_sha256 {
        let actual = format!("{:x}", hasher.finalize());
        if !actual.eq_ignore_ascii_case(expected) {
            let _ = std::fs::remove_file(&part);
            return Err(format!(
                "Vérification SHA-256 échouée (attendu {expected}, reçu {actual})."
            ));
        }
    }

    if dest.exists() {
        let _ = std::fs::remove_file(dest);
    }
    std::fs::rename(&part, dest).map_err(|e| e.to_string())?;
    Ok(())
}

fn fetch_ytdlp_expected_sha(assets: &[GithubAsset], asset_name: &str) -> Option<String> {
    let sums = assets.iter().find(|a| a.name == "SHA2-256SUMS")?;
    if !is_allowed_github_url(&sums.browser_download_url) {
        return None;
    }
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(10))
        .build();
    let text = agent
        .get(&sums.browser_download_url)
        .set("User-Agent", USER_AGENT)
        .call()
        .ok()?
        .into_string()
        .ok()?;
    extract_asset_sha256(&text, asset_name)
}

fn install_ytdlp(app: &AppHandle, data_dir: &Path) -> Result<String, String> {
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let rel = fetch_github_release(YTDLP_LATEST_API)?;
    let raw_assets: Vec<GithubAsset> = rel.assets;
    let assets: Vec<RuntimeAsset> = raw_assets
        .iter()
        .map(|a| RuntimeAsset {
            name: a.name.clone(),
            url: a.browser_download_url.clone(),
            size: a.size,
            updated_at: a.updated_at.clone(),
        })
        .collect();
    let asset = pick_ytdlp_asset(&assets, os, arch)
        .ok_or_else(|| format!("Aucun binaire yt-dlp disponible pour {os} {arch}."))?;
    let expected_sha = fetch_ytdlp_expected_sha(&raw_assets, &asset.name);

    let bin_dir = platform::runtime_bin_dir_for(data_dir);
    std::fs::create_dir_all(&bin_dir).map_err(|e| e.to_string())?;
    let dest = bin_dir.join(platform::yt_dlp_name());
    let emitter = app.clone();
    download_file_with_progress(&asset.url, &dest, expected_sha.as_deref(), &|done, total| {
        let _ = emitter.emit(
            "runtime-update-progress",
            serde_json::json!({
                "tool": "ytdlp",
                "phase": "downloading",
                "downloaded": done,
                "total": total
            }),
        );
    })?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(&dest) {
            let mut perms = meta.permissions();
            perms.set_mode(0o755);
            let _ = std::fs::set_permissions(&dest, perms);
        }
    }

    log::info!(
        "[runtime-updater] yt-dlp {} installé dans {}",
        rel.tag_name,
        dest.display()
    );
    Ok(rel.tag_name)
}

fn find_file_recursive(dir: &Path, filename: &str) -> Option<PathBuf> {
    let entries = std::fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file()
            && path
                .file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.eq_ignore_ascii_case(filename))
        {
            return Some(path);
        }
        if path.is_dir() {
            if let Some(found) = find_file_recursive(&path, filename) {
                return Some(found);
            }
        }
    }
    None
}

fn extract_7z_libmpv(archive: &Path, extract_dir: &Path) -> Result<PathBuf, String> {
    std::fs::create_dir_all(extract_dir).map_err(|e| e.to_string())?;
    let mut tar_cmd = Command::new("tar");
    tar_cmd
        .arg("-xf")
        .arg(archive)
        .arg("-C")
        .arg(extract_dir)
        .arg("libmpv-2.dll")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    ffmpeg::hide_window(&mut tar_cmd);
    let tar_ok = tar_cmd
        .spawn()
        .and_then(|child| ffmpeg::wait_with_timeout(child, Duration::from_secs(90)).map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e)))
        .is_ok_and(|o| o.status.success());

    if tar_ok {
        if let Some(found) = find_file_recursive(extract_dir, "libmpv-2.dll") {
            return Ok(found);
        }
    }

    // Repli : extraction complète (si la DLL est dans un sous-dossier) via tar ou 7z.
    let mut full_tar = Command::new("tar");
    full_tar
        .arg("-xf")
        .arg(archive)
        .arg("-C")
        .arg(extract_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    ffmpeg::hide_window(&mut full_tar);
    if let Ok(child) = full_tar.spawn() {
        if let Ok(out) = ffmpeg::wait_with_timeout(child, Duration::from_secs(120)) {
            if out.status.success() {
                if let Some(found) = find_file_recursive(extract_dir, "libmpv-2.dll") {
                    return Ok(found);
                }
            }
        }
    }

    for sevenz in [
        Path::new("7z"),
        Path::new("C:\\Program Files\\7-Zip\\7z.exe"),
        Path::new("C:\\Program Files (x86)\\7-Zip\\7z.exe"),
    ] {
        let mut cmd = Command::new(sevenz);
        cmd.arg("x")
            .arg("-y")
            .arg(format!("-o{}", extract_dir.display()))
            .arg(archive)
            .arg("libmpv-2.dll")
            .arg("-r")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        ffmpeg::hide_window(&mut cmd);
        if let Ok(child) = cmd.spawn() {
            if let Ok(out) = ffmpeg::wait_with_timeout(child, Duration::from_secs(120)) {
                if out.status.success() {
                    if let Some(found) = find_file_recursive(extract_dir, "libmpv-2.dll") {
                        return Ok(found);
                    }
                }
            }
        }
    }

    Err(
        "Impossible d'extraire libmpv-2.dll de l'archive .7z (vérifiez tar Windows 10/11 ou 7-Zip)."
            .into(),
    )
}

fn install_libmpv(app: &AppHandle, data_dir: &Path, engine_loaded: bool) -> Result<String, String> {
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;

    if os == "macos" {
        let brew = locate_brew()
            .ok_or_else(|| "Homebrew introuvable : lancez `brew install mpv` dans Terminal.".to_string())?;
        let _ = app.emit(
            "runtime-update-progress",
            serde_json::json!({ "tool": "libmpv", "phase": "extracting", "downloaded": 0, "total": null }),
        );
        let mut cmd = Command::new(&brew);
        cmd.args(["upgrade", "mpv"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let out = cmd
            .spawn()
            .map_err(|e| format!("Impossible de lancer brew : {e}"))
            .and_then(|c| ffmpeg::wait_with_timeout(c, Duration::from_secs(300)))?;
        if !out.status.success() {
            let mut install_cmd = Command::new(&brew);
            install_cmd
                .args(["install", "mpv"])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            let out2 = install_cmd
                .spawn()
                .map_err(|e| format!("brew install mpv : {e}"))
                .and_then(|c| ffmpeg::wait_with_timeout(c, Duration::from_secs(300)))?;
            if !out2.status.success() {
                return Err(format!(
                    "Échec Homebrew : {}",
                    String::from_utf8_lossy(&out2.stderr).trim()
                ));
            }
        }
        return Ok("brew".into());
    }

    if os != "windows" {
        return Err(format!(
            "Mise à jour automatique de libmpv non prise en charge sur {os} — utilisez votre gestionnaire de paquets."
        ));
    }

    let win_rel = fetch_github_release(MPV_WINBUILD_LATEST_API)?;
    let upstream_ver = fetch_github_release(MPV_UPSTREAM_LATEST_API)
        .ok()
        .map(|r| r.tag_name.trim().trim_start_matches(['v', 'V']).to_string());
    let assets: Vec<RuntimeAsset> = win_rel
        .assets
        .into_iter()
        .map(|a| RuntimeAsset {
            name: a.name,
            url: a.browser_download_url,
            size: a.size,
            updated_at: a.updated_at,
        })
        .collect();
    let asset = pick_windows_libmpv_asset(&assets, arch)
        .ok_or_else(|| format!("Aucune archive mpv-dev trouvée pour Windows {arch}."))?;

    let bin_dir = platform::runtime_bin_dir_for(data_dir);
    let work_dir = bin_dir.join("_tmp_mpv");
    let _ = std::fs::remove_dir_all(&work_dir);
    std::fs::create_dir_all(&work_dir).map_err(|e| e.to_string())?;
    let archive_path = work_dir.join(&asset.name);

    let emitter = app.clone();
    let dl_res = download_file_with_progress(&asset.url, &archive_path, None, &|done, total| {
        let _ = emitter.emit(
            "runtime-update-progress",
            serde_json::json!({
                "tool": "libmpv",
                "phase": "downloading",
                "downloaded": done,
                "total": total
            }),
        );
    });
    if let Err(err) = dl_res {
        let _ = std::fs::remove_dir_all(&work_dir);
        return Err(err);
    }

    let _ = app.emit(
        "runtime-update-progress",
        serde_json::json!({
            "tool": "libmpv",
            "phase": "extracting",
            "downloaded": 0,
            "total": null
        }),
    );

    let extract_dir = work_dir.join("extracted");
    let extracted_dll = match extract_7z_libmpv(&archive_path, &extract_dir) {
        Ok(p) => p,
        Err(err) => {
            let _ = std::fs::remove_dir_all(&work_dir);
            return Err(err);
        }
    };
    let dll_size = std::fs::metadata(&extracted_dll)
        .map(|m| m.len())
        .unwrap_or(0);
    if dll_size < 1_000_000 {
        let _ = std::fs::remove_dir_all(&work_dir);
        return Err("libmpv-2.dll extraite semble incomplète.".into());
    }

    let target_dir = if engine_loaded {
        bin_dir.join("pending")
    } else {
        bin_dir.clone()
    };
    std::fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
    let final_dll = target_dir.join("libmpv-2.dll");
    let tmp_dll = target_dir.join("libmpv-2.dll.part");
    std::fs::copy(&extracted_dll, &tmp_dll).map_err(|e| e.to_string())?;
    if final_dll.exists() {
        let _ = std::fs::remove_file(&final_dll);
    }
    std::fs::rename(&tmp_dll, &final_dll).map_err(|e| e.to_string())?;

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let meta = LibmpvMeta {
        build_tag: win_rel.tag_name.clone(),
        upstream_version: upstream_ver,
        asset_name: asset.name,
        installed_at: now,
    };
    write_libmpv_meta(&target_dir.join(LIBMPV_META_FILE), &meta)?;
    let _ = std::fs::remove_dir_all(&work_dir);

    log::info!(
        "[runtime-updater] libmpv-2.dll ({}) préparée dans {}",
        win_rel.tag_name,
        final_dll.display()
    );
    Ok(win_rel.tag_name)
}

fn build_ffmpeg_status(os: &str, arch: &str, data_dir: &Path) -> RuntimeToolStatus {
    let existing = ffmpeg::locate(data_dir);
    let current_ver = existing.as_ref().and_then(ffmpeg::version);
    let meta = read_ffmpeg_meta(&ffmpeg::bin_dir(data_dir).join(FFMPEG_META_FILE));

    let mut status = RuntimeToolStatus {
        id: "ffmpeg".into(),
        name: "ffmpeg / ffprobe (IPTV & Diffuser)".into(),
        installed: existing.is_some(),
        current_version: current_ver,
        current_path: existing
            .as_ref()
            .and_then(|p| p.ffmpeg.parent().map(|d| d.display().to_string())),
        latest_version: None,
        latest_tag: None,
        asset_name: None,
        asset_size: None,
        download_url: None,
        update_available: false,
        can_auto_install: false,
        pending_restart: false,
        staged_version: None,
        install_method: if os == "windows" {
            "zip".into()
        } else if os == "macos" && locate_brew().is_some() {
            "brew".into()
        } else {
            "package_manager".into()
        },
        manual_command: None,
        release_url: FFMPEG_BTBN_RELEASES_PAGE.into(),
        note: None,
    };

    if os == "windows" {
        if arch == "aarch64" {
            status.note = Some(
                "Utilisez `winget upgrade Gyan.FFmpeg` sur Windows ARM64.".into(),
            );
            status.manual_command = Some("winget install Gyan.FFmpeg".into());
            return status;
        }
        match fetch_github_release(FFMPEG_BTBN_LATEST_API) {
            Ok(rel) => {
                if let Some(asset) = rel
                    .assets
                    .into_iter()
                    .find(|a| a.name == "ffmpeg-master-latest-win64-gpl.zip")
                {
                    let remote_date = asset
                        .updated_at
                        .as_deref()
                        .map(|s| s.chars().take(10).collect::<String>());
                    status.latest_tag = asset.updated_at.clone();
                    status.latest_version = remote_date.clone().map(|d| format!("build {d}"));
                    status.asset_name = Some(asset.name);
                    status.asset_size = asset.size;
                    if is_allowed_github_url(&asset.browser_download_url) {
                        status.download_url = Some(asset.browser_download_url);
                        status.can_auto_install = true;
                    }
                    if !status.installed {
                        status.update_available = true;
                    } else if let (Some(rem_ts), Some(ref m)) =
                        (asset.updated_at.as_deref(), meta.as_ref())
                    {
                        status.update_available = rem_ts > m.updated_at.as_str();
                    } else if let Some(ref date) = remote_date {
                        status.note = Some(format!(
                            "Build GPL BtbN disponible ({date}) — vérifiable/actualisable en 1 clic."
                        ));
                    }
                }
            }
            Err(err) => {
                status.note = Some(err);
            }
        }
    } else if os == "macos" {
        status.manual_command = Some("brew upgrade ffmpeg || brew install ffmpeg".into());
        if locate_brew().is_some() {
            status.can_auto_install = !status.installed;
            status.note = Some("Géré via Homebrew sur macOS.".into());
        }
    } else {
        status.manual_command = Some(if command_exists("apt-get").is_some() {
            "sudo apt update && sudo apt install --only-upgrade ffmpeg".into()
        } else if command_exists("dnf").is_some() {
            "sudo dnf upgrade ffmpeg".into()
        } else if command_exists("pacman").is_some() {
            "sudo pacman -Syu ffmpeg".into()
        } else {
            "Mettez à jour ffmpeg via votre gestionnaire de paquets.".into()
        });
    }

    status
}

fn read_ffmpeg_meta(path: &Path) -> Option<FfmpegMeta> {
    let raw = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&raw).ok()
}

fn install_ffmpeg_tool(app: &AppHandle, data_dir: &Path) -> Result<String, String> {
    if cfg!(target_os = "macos") {
        let brew = locate_brew()
            .ok_or_else(|| "Homebrew introuvable : lancez `brew install ffmpeg`.".to_string())?;
        let mut cmd = Command::new(&brew);
        cmd.args(["upgrade", "ffmpeg"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let out = cmd
            .spawn()
            .map_err(|e| format!("brew : {e}"))
            .and_then(|c| ffmpeg::wait_with_timeout(c, Duration::from_secs(300)))?;
        if !out.status.success() {
            let mut cmd2 = Command::new(&brew);
            cmd2.args(["install", "ffmpeg"])
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());
            let out2 = cmd2
                .spawn()
                .map_err(|e| format!("brew install ffmpeg : {e}"))
                .and_then(|c| ffmpeg::wait_with_timeout(c, Duration::from_secs(300)))?;
            if !out2.status.success() {
                return Err(String::from_utf8_lossy(&out2.stderr).trim().to_string());
            }
        }
        return Ok("brew".into());
    }
    if !cfg!(windows) {
        return Err("Utilisez votre gestionnaire de paquets pour installer/mettre à jour ffmpeg.".into());
    }
    let rel = fetch_github_release(FFMPEG_BTBN_LATEST_API)?;
    let remote_updated = rel
        .assets
        .into_iter()
        .find(|a| a.name == "ffmpeg-master-latest-win64-gpl.zip")
        .and_then(|a| a.updated_at)
        .unwrap_or_default();

    let emitter = app.clone();
    let paths = ffmpeg::install(data_dir, &|done, total| {
        let _ = emitter.emit(
            "runtime-update-progress",
            serde_json::json!({
                "tool": "ffmpeg",
                "phase": "downloading",
                "downloaded": done,
                "total": total
            }),
        );
    })?;
    let ver = ffmpeg::version(&paths);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let meta = FfmpegMeta {
        updated_at: remote_updated.clone(),
        version: ver,
        asset_name: "ffmpeg-master-latest-win64-gpl.zip".into(),
        installed_at: now,
    };
    let meta_path = ffmpeg::bin_dir(data_dir).join(FFMPEG_META_FILE);
    if let Ok(body) = serde_json::to_string_pretty(&meta) {
        let _ = std::fs::write(meta_path, body);
    }
    Ok(remote_updated)
}

fn check_updates_blocking(app: &AppHandle) -> RuntimeUpdatesStatus {
    let os = std::env::consts::OS;
    let arch = std::env::consts::ARCH;
    let state = app.state::<AppState>();
    let data_dir = PathBuf::from(&state.data_dir);
    let loaded_mpv_version = state
        .playback_engine
        .handle()
        .ok()
        .and_then(|h| h.library_version());
    let bin_dir = platform::runtime_bin_dir_for(&data_dir);

    RuntimeUpdatesStatus {
        os: os.to_string(),
        arch: arch.to_string(),
        platform_label: platform_label(os, arch),
        bin_dir: bin_dir.display().to_string(),
        ytdlp: build_ytdlp_status(os, arch),
        libmpv: build_libmpv_status(os, arch, &data_dir, loaded_mpv_version),
        ffmpeg: build_ffmpeg_status(os, arch, &data_dir),
    }
}

#[tauri::command]
pub async fn runtime_check_updates(app: AppHandle) -> Result<RuntimeUpdatesStatus, String> {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || check_updates_blocking(&handle))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn runtime_update_tool(
    app: AppHandle,
    tool: String,
) -> Result<RuntimeUpdatesStatus, String> {
    let state = app.state::<AppState>();
    let data_dir = PathBuf::from(&state.data_dir);
    let engine_loaded = state.playback_engine.handle().is_ok();
    let app_clone = app.clone();
    let kind = tool.trim().to_ascii_lowercase();

    tauri::async_runtime::spawn_blocking(move || -> Result<RuntimeUpdatesStatus, String> {
        match kind.as_str() {
            "ytdlp" | "yt-dlp" => {
                install_ytdlp(&app_clone, &data_dir)?;
            }
            "libmpv" | "mpv" => {
                install_libmpv(&app_clone, &data_dir, engine_loaded)?;
            }
            "ffmpeg" => {
                install_ffmpeg_tool(&app_clone, &data_dir)?;
            }
            _ => return Err(format!("Composant inconnu : {tool}")),
        }
        Ok(check_updates_blocking(&app_clone))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn runtime_restart_app(app: AppHandle) -> bool {
    let handle = app.clone();
    if cfg!(debug_assertions) {
        // En mode `pnpm dev`, app.restart() fermerait Vite (localhost:1420) tout
        // en relançant un binaire sans serveur dev : on ferme proprement l'app.
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(120));
            handle.exit(0);
        });
        return false;
    }
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(120));
        handle.restart();
    });
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_calver_and_semver_versions() {
        assert!(is_newer_dot_version("2026.11.23", "2026.12.12"));
        assert!(is_newer_dot_version("2026.12.12", "2026.12.12.1"));
        assert!(!is_newer_dot_version("2026.12.12", "2026.12.12"));
        assert!(!is_newer_dot_version("2026.12.12", "2026.11.23"));
        assert!(is_newer_dot_version("0.41.0", "v0.42.0"));
        assert!(!is_newer_dot_version("0.42.0", "0.41.0"));
    }

    #[test]
    fn extracts_mpv_semver_and_git_hash() {
        let (ver, hash) = extract_mpv_semver_and_hash("mpv v0.41.0-928-ge7191f2a6");
        assert_eq!(ver.as_deref(), Some("0.41.0"));
        assert_eq!(hash.as_deref(), Some("e7191f2a6"));

        let (ver2, hash2) = extract_mpv_semver_and_hash("mpv 0.38.0");
        assert_eq!(ver2.as_deref(), Some("0.38.0"));
        assert_eq!(hash2, None);

        assert_eq!(
            extract_asset_git_hash("mpv-dev-x86_64-20261210-git-afd386480c.7z").as_deref(),
            Some("afd386480c")
        );
    }

    #[test]
    fn picks_right_ytdlp_asset_for_every_os_and_arch() {
        let assets: Vec<RuntimeAsset> = [
            "yt-dlp.exe",
            "yt-dlp_arm64.exe",
            "yt-dlp_macos",
            "yt-dlp_linux",
            "yt-dlp_linux_aarch64",
        ]
        .into_iter()
        .map(|name| RuntimeAsset {
            name: name.into(),
            url: format!("https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/{name}"),
            size: Some(100),
            updated_at: None,
        })
        .collect();

        assert_eq!(pick_ytdlp_asset(&assets, "windows", "x86_64").unwrap().name, "yt-dlp.exe");
        assert_eq!(pick_ytdlp_asset(&assets, "windows", "aarch64").unwrap().name, "yt-dlp_arm64.exe");
        assert_eq!(pick_ytdlp_asset(&assets, "macos", "aarch64").unwrap().name, "yt-dlp_macos");
        assert_eq!(pick_ytdlp_asset(&assets, "macos", "x86_64").unwrap().name, "yt-dlp_macos");
        assert_eq!(pick_ytdlp_asset(&assets, "linux", "x86_64").unwrap().name, "yt-dlp_linux");
        assert_eq!(pick_ytdlp_asset(&assets, "linux", "aarch64").unwrap().name, "yt-dlp_linux_aarch64");
    }

    #[test]
    fn picks_standard_windows_libmpv_dev_archive() {
        let assets: Vec<RuntimeAsset> = [
            "mpv-x86_64-20261210-git-afd386480c.7z",
            "mpv-dev-x86_64-v3-20261210-git-afd386480c.7z",
            "mpv-dev-x86_64-20261210-git-afd386480c.7z",
            "mpv-dev-aarch64-20261210-git-afd386480c.7z",
        ]
        .into_iter()
        .map(|name| RuntimeAsset {
            name: name.into(),
            url: format!("https://github.com/shinchiro/mpv-winbuild-cmake/releases/download/20261210/{name}"),
            size: Some(32_000_000),
            updated_at: None,
        })
        .collect();

        assert_eq!(
            pick_windows_libmpv_asset(&assets, "x86_64").unwrap().name,
            "mpv-dev-x86_64-20261210-git-afd386480c.7z"
        );
        assert_eq!(
            pick_windows_libmpv_asset(&assets, "aarch64").unwrap().name,
            "mpv-dev-aarch64-20261210-git-afd386480c.7z"
        );
    }

    #[test]
    fn extracts_matching_sha256_sum() {
        let body = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  yt-dlp.tar.gz\n\
                    0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  yt-dlp.exe\n";
        assert_eq!(
            extract_asset_sha256(body, "yt-dlp.exe").as_deref(),
            Some("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
        );
        assert_eq!(extract_asset_sha256(body, "missing.exe"), None);
    }
}
