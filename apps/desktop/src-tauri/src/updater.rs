//! Vérification des mises à jour (GitHub Releases + site officiel) et
//! téléchargement / lancement de l'installateur depuis l'application.
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

pub const GITHUB_RELEASES_API: &str =
    "https://api.github.com/repos/spectglak-ui/aethervault-media/releases/latest";
pub const GITHUB_RELEASES_ATOM: &str =
    "https://github.com/spectglak-ui/aethervault-media/releases.atom";
pub const GITHUB_RELEASES_PAGE: &str =
    "https://github.com/spectglak-ui/aethervault-media/releases";
pub const OFFICIAL_WEBSITE_URL: &str =
    "https://spectglak-ui.github.io/aethervault-website/#/";

const USER_AGENT: &str = concat!("AetherVault-Media/", env!("CARGO_PKG_VERSION"));
const ALLOWED_INSTALLER_EXTS: &[&str] = &[".exe", ".msi", ".dmg", ".appimage", ".deb"];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct UpdateAsset {
    pub name: String,
    pub url: String,
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub tag_name: String,
    pub update_available: bool,
    pub release_name: Option<String>,
    pub release_notes: Option<String>,
    pub published_at: Option<String>,
    pub release_url: String,
    pub website_url: String,
    pub asset: Option<UpdateAsset>,
    pub can_auto_install: bool,
    pub source: String,
}

#[derive(Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
    size: Option<u64>,
}

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    html_url: Option<String>,
    published_at: Option<String>,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

/// Extrait `(major, minor, patch, is_prerelease)` d'une chaîne de version.
pub(crate) fn parse_semver(raw: &str) -> Option<(u64, u64, u64, bool)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let token = trimmed.split_whitespace().next()?;
    let (core, is_pre) = match token.split_once('-') {
        Some((c, _)) => (c, true),
        None => (token, false),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = match parts.next() {
        Some(p) if !p.is_empty() => p.parse::<u64>().ok()?,
        _ => 0,
    };
    Some((major, minor, patch, is_pre))
}

pub(crate) fn clean_version_label(raw: &str) -> String {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    trimmed.split_whitespace().next().unwrap_or(trimmed).to_string()
}

pub(crate) fn is_newer_version(current: &str, candidate: &str) -> bool {
    let Some((cmaj, cmin, cpat, cpre)) = parse_semver(current) else {
        return false;
    };
    let Some((nmaj, nmin, npat, npre)) = parse_semver(candidate) else {
        return false;
    };
    match (nmaj, nmin, npat).cmp(&(cmaj, cmin, cpat)) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        std::cmp::Ordering::Equal => cpre && !npre,
    }
}

fn asset_arch_score(name_lower: &str, target_arch: &str) -> i32 {
    let is_arm = name_lower.contains("arm64") || name_lower.contains("aarch64");
    let is_x64 = name_lower.contains("x64")
        || name_lower.contains("x86_64")
        || name_lower.contains("amd64");
    let is_x86 = name_lower.contains("x86") && !is_x64;
    match target_arch {
        "aarch64" => {
            if is_arm { 20 }
            else if name_lower.contains("universal") { 15 }
            else if is_x64 || is_x86 { -50 }
            else { 0 }
        }
        "x86_64" => {
            if is_x64 { 20 }
            else if name_lower.contains("universal") { 15 }
            else if is_arm || is_x86 { -50 }
            else { 0 }
        }
        _ => 0,
    }
}

pub(crate) fn pick_installer_asset(
    assets: &[UpdateAsset],
    target_os: &str,
    target_arch: &str,
) -> Option<UpdateAsset> {
    let mut best: Option<(i32, &UpdateAsset)> = None;
    for asset in assets {
        let lower = asset.name.to_ascii_lowercase();
        if lower.ends_with(".sig")
            || lower.ends_with(".sha256")
            || lower.ends_with(".txt")
            || lower.ends_with(".json")
            || lower.ends_with(".blockmap")
        {
            continue;
        }
        let ext_score = match target_os {
            "windows" => {
                if lower.ends_with(".exe") { 100 }
                else if lower.ends_with(".msi") { 80 }
                else { continue }
            }
            "macos" => {
                if lower.ends_with(".dmg") { 100 }
                else { continue }
            }
            "linux" => {
                if lower.ends_with(".appimage") { 100 }
                else if lower.ends_with(".deb") { 80 }
                else { continue }
            }
            _ => continue,
        };
        let arch_score = asset_arch_score(&lower, target_arch);
        if arch_score < 0 {
            continue;
        }
        let score = ext_score + arch_score;
        if best.map(|(s, _)| score > s).unwrap_or(true) {
            best = Some((score, asset));
        }
    }
    best.map(|(_, a)| a.clone())
}

pub(crate) fn is_allowed_download_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if !trimmed.starts_with("https://") || trimmed.chars().any(char::is_control) {
        return false;
    }
    let after_scheme = &trimmed["https://".len()..];
    let host_port = after_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("");
    let host = host_port
        .split(':')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    host == "github.com"
        || host.ends_with(".github.com")
        || host.ends_with(".githubusercontent.com")
        || host == "spectglak-ui.github.io"
}

fn sanitize_installer_filename(raw: &str) -> Result<String, String> {
    let base = Path::new(raw)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .trim();
    if base.is_empty() || base.contains("..") || base.contains('\0') {
        return Err("Nom de fichier d'installation invalide.".to_string());
    }
    let lower = base.to_ascii_lowercase();
    if !ALLOWED_INSTALLER_EXTS.iter().any(|ext| lower.ends_with(ext)) {
        return Err("Format d'installateur non pris en charge.".to_string());
    }
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    Ok(cleaned)
}

fn extract_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}");
    let start = xml.find(&open)?;
    let gt = xml[start..].find('>')? + start + 1;
    let close = format!("</{tag}>");
    let end = xml[gt..].find(&close)? + gt;
    Some(xml[gt..end].trim().to_string())
}

fn extract_link_href(xml: &str) -> Option<String> {
    let start = xml.find("<link")?;
    let end = xml[start..].find('>')? + start;
    let tag = &xml[start..end];
    let href_idx = tag.find("href=\"")? + "href=\"".len();
    let href_end = tag[href_idx..].find('"')? + href_idx;
    Some(tag[href_idx..href_end].to_string())
}

pub(crate) fn parse_atom_latest(atom_xml: &str) -> Option<(String, Option<String>, Option<String>, String)> {
    let entry_start = atom_xml.find("<entry>")?;
    let entry_end = atom_xml[entry_start..].find("</entry>")? + entry_start;
    let entry = &atom_xml[entry_start..entry_end];

    let link = extract_link_href(entry).unwrap_or_else(|| GITHUB_RELEASES_PAGE.to_string());
    let tag_name = link
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            extract_tag(entry, "id")
                .and_then(|id| id.rsplit('/').next().map(str::to_string))
        })?;
    let title = extract_tag(entry, "title").filter(|s| !s.is_empty());
    let updated = extract_tag(entry, "updated").filter(|s| !s.is_empty());
    Some((tag_name, title, updated, link))
}

fn no_update_result(current: &str, source: &str) -> UpdateCheckResult {
    UpdateCheckResult {
        current_version: current.to_string(),
        latest_version: current.to_string(),
        tag_name: format!("v{current}"),
        update_available: false,
        release_name: None,
        release_notes: None,
        published_at: None,
        release_url: GITHUB_RELEASES_PAGE.to_string(),
        website_url: OFFICIAL_WEBSITE_URL.to_string(),
        asset: None,
        can_auto_install: false,
        source: source.to_string(),
    }
}

fn check_blocking(current_version: &str) -> Result<UpdateCheckResult, String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(8))
        .timeout_read(Duration::from_secs(12))
        .build();

    let api_resp = agent
        .get(GITHUB_RELEASES_API)
        .set("User-Agent", USER_AGENT)
        .set("Accept", "application/vnd.github+json")
        .call();

    match api_resp {
        Ok(resp) => {
            let release: GithubRelease = resp
                .into_json()
                .map_err(|e| format!("Réponse GitHub invalide : {e}"))?;
            if release.draft || release.prerelease {
                return Ok(no_update_result(current_version, "github-api"));
            }
            let latest_version = clean_version_label(&release.tag_name);
            let update_available = is_newer_version(current_version, &release.tag_name);
            let assets: Vec<UpdateAsset> = release
                .assets
                .into_iter()
                .map(|a| UpdateAsset {
                    name: a.name,
                    url: a.browser_download_url,
                    size: a.size,
                })
                .collect();
            let asset = pick_installer_asset(&assets, std::env::consts::OS, std::env::consts::ARCH);
            let can_auto_install = asset
                .as_ref()
                .map(|a| is_allowed_download_url(&a.url))
                .unwrap_or(false);
            return Ok(UpdateCheckResult {
                current_version: current_version.to_string(),
                latest_version,
                tag_name: release.tag_name,
                update_available,
                release_name: release.name.filter(|s| !s.trim().is_empty()),
                release_notes: release.body.filter(|s| !s.trim().is_empty()),
                published_at: release.published_at,
                release_url: release
                    .html_url
                    .unwrap_or_else(|| GITHUB_RELEASES_PAGE.to_string()),
                website_url: OFFICIAL_WEBSITE_URL.to_string(),
                asset,
                can_auto_install,
                source: "github-api".to_string(),
            });
        }
        Err(ureq::Error::Status(404, _)) => {
            // Aucune release publiée sur le dépôt pour le moment.
            return Ok(no_update_result(current_version, "github-api"));
        }
        Err(_) => {
            // Repli sur le flux Atom public (sans limite de quota API).
        }
    }

    let atom_resp = agent
        .get(GITHUB_RELEASES_ATOM)
        .set("User-Agent", USER_AGENT)
        .call()
        .map_err(|e| format!("Impossible de contacter GitHub : {e}"))?;
    let xml = atom_resp
        .into_string()
        .map_err(|e| format!("Flux de versions illisible : {e}"))?;
    let Some((tag_name, title, updated, link)) = parse_atom_latest(&xml) else {
        return Ok(no_update_result(current_version, "github-atom"));
    };
    let latest_version = clean_version_label(&tag_name);
    let update_available = is_newer_version(current_version, &tag_name);
    Ok(UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version,
        tag_name,
        update_available,
        release_name: title,
        release_notes: None,
        published_at: updated,
        release_url: link,
        website_url: OFFICIAL_WEBSITE_URL.to_string(),
        asset: None,
        can_auto_install: false,
        source: "github-atom".to_string(),
    })
}

fn download_installer(
    url: &str,
    dest: &Path,
    progress: &dyn Fn(u64, Option<u64>),
) -> Result<(), String> {
    if !is_allowed_download_url(url) {
        return Err("Origine de téléchargement non autorisée.".to_string());
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let part = dest.with_extension("part");
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .build();
    let response = agent
        .get(url)
        .set("User-Agent", USER_AGENT)
        .call()
        .map_err(|e| format!("Téléchargement impossible : {e}"))?;
    let total = response
        .header("content-length")
        .and_then(|v| v.parse::<u64>().ok());
    let mut reader = response.into_reader();
    let mut file = std::fs::File::create(&part).map_err(|e| e.to_string())?;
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
        return Err("Le fichier téléchargé est vide.".to_string());
    }
    progress(done, total);
    if dest.exists() {
        let _ = std::fs::remove_file(dest);
    }
    std::fs::rename(&part, dest).map_err(|e| e.to_string())?;
    Ok(())
}

fn launch_installer(path: &Path) -> Result<bool, String> {
    let lower = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    #[cfg(windows)]
    {
        if lower.ends_with(".msi") {
            Command::new("msiexec")
                .arg("/i")
                .arg(path)
                .spawn()
                .map_err(|e| format!("Impossible de lancer msiexec : {e}"))?;
            return Ok(true);
        }
        if lower.ends_with(".exe") {
            Command::new(path)
                .spawn()
                .map_err(|e| format!("Impossible de lancer l'installateur : {e}"))?;
            return Ok(true);
        }
    }

    #[cfg(target_os = "macos")]
    {
        if lower.ends_with(".dmg") {
            Command::new("open")
                .arg(path)
                .spawn()
                .map_err(|e| format!("Impossible d'ouvrir l'image disque : {e}"))?;
            return Ok(false);
        }
    }

    #[cfg(target_os = "linux")]
    {
        if lower.ends_with(".appimage") {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(path) {
                let mut perms = meta.permissions();
                perms.set_mode(0o755);
                let _ = std::fs::set_permissions(path, perms);
            }
            Command::new(path)
                .spawn()
                .map_err(|e| format!("Impossible de lancer l'AppImage : {e}"))?;
            return Ok(true);
        }
        if lower.ends_with(".deb") {
            Command::new("xdg-open")
                .arg(path)
                .spawn()
                .map_err(|e| format!("Impossible d'ouvrir le paquet .deb : {e}"))?;
            return Ok(false);
        }
    }

    let _ = lower;
    Err("Lancement automatique indisponible sur cette plateforme.".to_string())
}

#[tauri::command]
pub async fn app_check_update() -> Result<UpdateCheckResult, String> {
    let current = env!("CARGO_PKG_VERSION");
    tauri::async_runtime::spawn_blocking(move || check_blocking(current))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn app_install_update(
    app: AppHandle,
    url: String,
    file_name: String,
) -> Result<String, String> {
    let safe_name = sanitize_installer_filename(&file_name)?;
    if !is_allowed_download_url(&url) {
        return Err("Origine de téléchargement non autorisée.".to_string());
    }
    let dest: PathBuf = std::env::temp_dir()
        .join("aethervault-updates")
        .join(safe_name);
    let emitter = app.clone();
    let download_path = dest.clone();
    tauri::async_runtime::spawn_blocking(move || {
        download_installer(&url, &download_path, &|downloaded, total| {
            let _ = emitter.emit(
                "app-update-progress",
                serde_json::json!({ "downloaded": downloaded, "total": total }),
            );
        })
    })
    .await
    .map_err(|e| e.to_string())??;

    let should_exit = launch_installer(&dest)?;
    let path_str = dest.display().to_string();
    if should_exit {
        let app_exit = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(450));
            app_exit.exit(0);
        });
    }
    Ok(path_str)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_compares_versions_correctly() {
        assert!(is_newer_version("0.8.2", "v0.8.3"));
        assert!(is_newer_version("0.8.2", "0.9.0"));
        assert!(is_newer_version("0.8.2", "1.0.0"));
        assert!(!is_newer_version("0.8.2", "v0.8.2"));
        assert!(!is_newer_version("0.8.2", "0.8.1"));
        assert!(!is_newer_version("0.8.2", "0.8.2-beta.1"));
        assert!(is_newer_version("0.9.0-beta.1", "0.9.0"));
        assert_eq!(clean_version_label("v0.8.3"), "0.8.3");
    }

    #[test]
    fn pick_installer_prefers_os_matching_installer() {
        let assets = vec![
            UpdateAsset {
                name: "AetherVault Media_0.8.3_x64_en-US.msi".into(),
                url: "https://github.com/spectglak-ui/aethervault-media/releases/download/v0.8.3/app.msi".into(),
                size: Some(100),
            },
            UpdateAsset {
                name: "AetherVault Media_0.8.3_x64-setup.exe".into(),
                url: "https://github.com/spectglak-ui/aethervault-media/releases/download/v0.8.3/setup.exe".into(),
                size: Some(90),
            },
            UpdateAsset {
                name: "AetherVault Media_0.8.3_universal.dmg".into(),
                url: "https://github.com/spectglak-ui/aethervault-media/releases/download/v0.8.3/app.dmg".into(),
                size: Some(120),
            },
            UpdateAsset {
                name: "AetherVault Media_0.8.3_amd64.AppImage".into(),
                url: "https://github.com/spectglak-ui/aethervault-media/releases/download/v0.8.3/app.AppImage".into(),
                size: Some(110),
            },
            UpdateAsset {
                name: "AetherVault Media_0.8.3_amd64.deb".into(),
                url: "https://github.com/spectglak-ui/aethervault-media/releases/download/v0.8.3/app.deb".into(),
                size: Some(105),
            },
        ];

        assert_eq!(
            pick_installer_asset(&assets, "windows", "x86_64").unwrap().name,
            "AetherVault Media_0.8.3_x64-setup.exe"
        );
        assert_eq!(
            pick_installer_asset(&assets, "macos", "aarch64").unwrap().name,
            "AetherVault Media_0.8.3_universal.dmg"
        );
        assert_eq!(
            pick_installer_asset(&assets, "linux", "x86_64").unwrap().name,
            "AetherVault Media_0.8.3_amd64.AppImage"
        );
    }

    #[test]
    fn atom_parser_reads_latest_tag_and_link() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>tag:github.com,2008:Repository/123/v0.8.3</id>
    <updated>2026-12-01T12:00:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/spectglak-ui/aethervault-media/releases/tag/v0.8.3"/>
    <title>AetherVault Media 0.8.3</title>
  </entry>
</feed>"#;
        let (tag, title, updated, link) = parse_atom_latest(xml).unwrap();
        assert_eq!(tag, "v0.8.3");
        assert_eq!(title.as_deref(), Some("AetherVault Media 0.8.3"));
        assert_eq!(updated.as_deref(), Some("2026-12-01T12:00:00Z"));
        assert_eq!(
            link,
            "https://github.com/spectglak-ui/aethervault-media/releases/tag/v0.8.3"
        );
    }

    #[test]
    fn download_url_and_filename_are_validated() {
        assert!(is_allowed_download_url(
            "https://github.com/spectglak-ui/aethervault-media/releases/download/v0.8.3/setup.exe"
        ));
        assert!(is_allowed_download_url(
            "https://objects.githubusercontent.com/github-production-release-asset-2e65be/setup.exe"
        ));
        assert!(!is_allowed_download_url("http://github.com/setup.exe"));
        assert!(!is_allowed_download_url("https://evil.example.com/setup.exe"));
        assert!(sanitize_installer_filename("AetherVault_0.8.3_x64-setup.exe").is_ok());
        assert!(sanitize_installer_filename("malware.bat").is_err());
        assert!(sanitize_installer_filename("").is_err());
    }
}
