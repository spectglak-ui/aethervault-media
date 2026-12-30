//! 0.5.0 — Abstraction multiplateforme : un seul point de vérité pour
//! les différences OS (noms de binaires, chemins de recherche).
//!
//! Ordre de résolution des binaires externes (libmpv, yt-dlp) :
//! 1. variable d'environnement `AVM_BIN_DIR` (override dev/tests) ;
//! 2. répertoire writable `data_dir/bin` (mises à jour runtime sans droits admin) ;
//! 3. répertoire des ressources Tauri (binaires bundlés) ;
//! 4. à côté de l'exécutable (comportement historique Windows) ;
//! 5. répertoires système standards (Homebrew macOS / Linux / PATH).

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static APP_DATA_DIR: OnceLock<PathBuf> = OnceLock::new();

/// Enregistre le répertoire de données applicatif et applique d'éventuelles
/// mises à jour de binaires mises en attente (`data_dir/bin/pending/`) avant
/// le chargement de `libmpv`.
pub fn init(data_dir: &Path) {
    let _ = APP_DATA_DIR.set(data_dir.to_path_buf());
    apply_pending_bin_updates(data_dir);
}

pub fn runtime_bin_dir_for(data_dir: &Path) -> PathBuf {
    data_dir.join("bin")
}

pub fn runtime_bin_dir() -> Option<PathBuf> {
    APP_DATA_DIR.get().map(|d| runtime_bin_dir_for(d))
}

pub fn apply_pending_bin_updates(data_dir: &Path) {
    let bin = runtime_bin_dir_for(data_dir);
    let pending = bin.join("pending");
    if !pending.is_dir() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(&pending) else {
        return;
    };
    for entry in entries.flatten() {
        let src = entry.path();
        if !src.is_file() {
            continue;
        }
        let Some(name) = src.file_name() else {
            continue;
        };
        let dst = bin.join(name);
        if dst.exists() {
            let _ = std::fs::remove_file(&dst);
        }
        match std::fs::rename(&src, &dst) {
            Ok(()) => {
                log::info!("[runtime-updater] mise à jour en attente activée : {}", dst.display());
            }
            Err(err) => {
                if std::fs::copy(&src, &dst).is_ok() {
                    let _ = std::fs::remove_file(&src);
                    log::info!(
                        "[runtime-updater] mise à jour en attente copiée : {}",
                        dst.display()
                    );
                } else {
                    log::warn!(
                        "[runtime-updater] impossible d'appliquer {} → {} : {err}",
                        src.display(),
                        dst.display()
                    );
                }
            }
        }
    }
    if let Ok(mut rem) = std::fs::read_dir(&pending) {
        if rem.next().is_none() {
            let _ = std::fs::remove_dir(&pending);
        }
    }
}

/// Noms candidats de la bibliothèque dynamique mpv, par OS.
pub fn mpv_lib_candidates() -> Vec<&'static str> {
    if cfg!(target_os = "windows") {
        vec!["libmpv-2.dll", "mpv-2.dll", "libmpv.dll"]
    } else if cfg!(target_os = "macos") {
        vec!["libmpv.2.dylib", "libmpv.dylib"]
    } else {
        vec!["libmpv.so.2", "libmpv.so.1", "libmpv.so"]
    }
}

/// Nom du binaire yt-dlp pour l'OS courant.
pub fn yt_dlp_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    }
}

fn find_in_dir(dir: &Path, candidates: &[&str]) -> Option<PathBuf> {
    for name in candidates {
        let p = dir.join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

/// Recherche un binaire dans les emplacements existants sur le disque.
pub fn locate_existing_binary(
    candidates: &[&str],
    exe_dir: &Path,
    resource_dir: Option<&Path>,
) -> Option<PathBuf> {
    // 1. Override explicite
    if let Ok(dir) = std::env::var("AVM_BIN_DIR") {
        if let Some(p) = find_in_dir(Path::new(&dir), candidates) {
            return Some(p);
        }
    }
    // 2. Dossier runtime utilisateur writable (`data_dir/bin`)
    if let Some(bin) = runtime_bin_dir() {
        if let Some(p) = find_in_dir(&bin, candidates) {
            return Some(p);
        }
    }
    // 3. Ressources bundlées
    if let Some(res) = resource_dir {
        if let Some(p) = find_in_dir(res, candidates) {
            return Some(p);
        }
    }
    // 4. À côté de l'exécutable
    if let Some(p) = find_in_dir(exe_dir, candidates) {
        return Some(p);
    }
    // 5. Chemins système courants sur Unix (Homebrew Apple Silicon/Intel, paquets Linux)
    #[cfg(unix)]
    {
        let unix_dirs = [
            "/opt/homebrew/bin",
            "/opt/homebrew/lib",
            "/usr/local/bin",
            "/usr/local/lib",
            "/usr/lib/x86_64-linux-gnu",
            "/usr/lib/aarch64-linux-gnu",
            "/usr/lib64",
            "/usr/lib",
            "/usr/bin",
        ];
        for dir in unix_dirs {
            if let Some(p) = find_in_dir(Path::new(dir), candidates) {
                return Some(p);
            }
        }
    }
    // 6. PATH système
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            if let Some(p) = find_in_dir(&dir, candidates) {
                return Some(p);
            }
        }
    }
    None
}

/// Résout un binaire externe selon l'ordre de recherche documenté.
/// `exe_dir` : répertoire de l'exécutable ; `resource_dir` : ressources
/// Tauri (Option car indisponible avant setup).
pub fn resolve_binary(
    candidates: &[&str],
    exe_dir: &Path,
    resource_dir: Option<&Path>,
) -> Option<PathBuf> {
    locate_existing_binary(candidates, exe_dir, resource_dir)
        .or_else(|| Some(PathBuf::from(candidates[0])))
}

/// Résolution yt-dlp (un seul nom, même ordre).
pub fn locate_existing_yt_dlp(exe_dir: &Path, resource_dir: Option<&Path>) -> Option<PathBuf> {
    locate_existing_binary(&[yt_dlp_name()], exe_dir, resource_dir)
}

/// Résolution libmpv (plusieurs noms candidats).
pub fn resolve_mpv(exe_dir: &Path, resource_dir: Option<&Path>) -> PathBuf {
    resolve_binary(&mpv_lib_candidates(), exe_dir, resource_dir)
        .unwrap_or_else(|| PathBuf::from(mpv_lib_candidates()[0]))
}

pub fn locate_existing_mpv(exe_dir: &Path, resource_dir: Option<&Path>) -> Option<PathBuf> {
    locate_existing_binary(&mpv_lib_candidates(), exe_dir, resource_dir)
}

/// Message d'aide par OS si libmpv introuvable.
pub fn mpv_install_hint() -> &'static str {
    if cfg!(target_os = "windows") {
        "Placez libmpv-2.dll à côté de l'exécutable (ou téléchargez-la via Paramètres → Système)."
    } else if cfg!(target_os = "macos") {
        "Installez mpv : brew install mpv"
    } else {
        "Installez mpv : sudo apt install libmpv2 (ou libmpv1)"
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_updates_are_promoted_to_bin_dir() {
        let root = std::env::temp_dir().join(format!("avm-platform-pending-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let bin = root.join("bin");
        let pending = bin.join("pending");
        std::fs::create_dir_all(&pending).unwrap();
        std::fs::write(bin.join("libmpv-2.dll"), b"old").unwrap();
        std::fs::write(pending.join("libmpv-2.dll"), b"new-dll").unwrap();
        std::fs::write(pending.join("libmpv.meta.json"), b"{\"tag\":\"20261210\"}").unwrap();

        apply_pending_bin_updates(&root);

        assert_eq!(std::fs::read(bin.join("libmpv-2.dll")).unwrap(), b"new-dll");
        assert!(bin.join("libmpv.meta.json").is_file());
        assert!(!pending.exists());
        let _ = std::fs::remove_dir_all(&root);
    }
}