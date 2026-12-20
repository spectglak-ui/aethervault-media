//! Commandes Tauri de la catégorie Lecture (0.7.0). Aucune donnée n'est
//! chiffrée ici (catégorie publique) : base `aethervault.db` classique.
use crate::db::repositories::reading_repository::{
    self, ContinueReadingRecord, ReadingBookRecord, ReadingFolderRecord, ReadingLibraryRecord,
    ReadingProgressRecord,
};
use crate::services::reading_scanner::{self, ReadingScanSummary};
use crate::state::AppState;
use base64::Engine;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, serde::Serialize)]
pub struct ReadingPageFile {
    pub index: usize,
    pub path: String,
}

const READING_PAGES_CACHE_MAX_BYTES: u64 = 1_500_000_000;

fn dir_size_and_mtime(dir: &Path) -> (u64, std::time::SystemTime) {
    let mut size = 0u64;
    let mtime = std::fs::metadata(dir)
        .and_then(|m| m.modified())
        .unwrap_or(std::time::UNIX_EPOCH);
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.filter_map(|e| e.ok()) {
            if let Ok(meta) = entry.metadata() {
                if meta.is_file() {
                    size = size.saturating_add(meta.len());
                }
            }
        }
    }
    (size, mtime)
}

fn prune_reading_pages_cache(data_dir: &str, active_book_id: i64) {
    let root = PathBuf::from(data_dir).join("cache").join("reading").join("pages");
    let Ok(entries) = std::fs::read_dir(&root) else {
        return;
    };
    let mut dirs: Vec<(PathBuf, u64, std::time::SystemTime, bool)> = Vec::new();
    let mut total = 0u64;
    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let is_active = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|s| s.parse::<i64>().ok())
            == Some(active_book_id);
        let (sz, mtime) = dir_size_and_mtime(&path);
        total = total.saturating_add(sz);
        dirs.push((path, sz, mtime, is_active));
    }
    if total <= READING_PAGES_CACHE_MAX_BYTES {
        return;
    }
    dirs.sort_by_key(|(_, _, mtime, _)| *mtime);
    for (path, sz, _, is_active) in dirs {
        if total <= READING_PAGES_CACHE_MAX_BYTES {
            break;
        }
        if is_active {
            continue;
        }
        if std::fs::remove_dir_all(&path).is_ok() {
            total = total.saturating_sub(sz);
        }
    }
}

fn cache_pages_dir(data_dir: &str, book_id: i64) -> PathBuf {
    let dir = PathBuf::from(data_dir)
        .join("cache")
        .join("reading")
        .join("pages")
        .join(book_id.to_string());
    let _ = std::fs::create_dir_all(&dir);
    dir
}

fn find_cached_pages(dir: &Path) -> HashMap<usize, String> {
    let mut map = HashMap::new();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return map;
    };
    for entry in entries.filter_map(|e| e.ok()) {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
            if let Ok(idx) = stem.parse::<usize>() {
                map.insert(idx, path.to_string_lossy().to_string());
            }
        }
    }
    map
}

fn extract_pages_blocking(
    book: &ReadingBookRecord,
    data_dir: &str,
    indices: &[usize],
) -> Result<Vec<ReadingPageFile>, String> {
    let dir = cache_pages_dir(data_dir, book.id);
    let mut cached = find_cached_pages(&dir);

    let missing: Vec<usize> = indices
        .iter()
        .copied()
        .filter(|i| !cached.contains_key(i))
        .collect();

    if !missing.is_empty() {
        prune_reading_pages_cache(data_dir, book.id);
        let book_path = PathBuf::from(&book.path);
        match book.format.as_str() {
            "folder" => {
                let pages = reading_scanner::folder_images(&book_path)?;
                for &idx in &missing {
                    if let Some(src) = pages.get(idx) {
                        let ext = src
                            .extension()
                            .map(|e| e.to_string_lossy().to_lowercase())
                            .unwrap_or_else(|| "jpg".into());
                        let dest = dir.join(format!("{idx}.{ext}"));
                        if !dest.exists() {
                            std::fs::copy(src, &dest).map_err(|e| e.to_string())?;
                        }
                        cached.insert(idx, dest.to_string_lossy().to_string());
                    }
                }
            }
            "cbz" | "zip" => {
                let names = reading_scanner::zip_image_entries(&book_path)?;
                let file = std::fs::File::open(&book_path).map_err(|e| e.to_string())?;
                let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
                for &idx in &missing {
                    if let Some(name) = names.get(idx) {
                        let ext = name.rsplit('.').next().unwrap_or("jpg").to_lowercase();
                        let dest = dir.join(format!("{idx}.{ext}"));
                        if !dest.exists() {
                            let mut entry = archive.by_name(name).map_err(|e| e.to_string())?;
                            let mut buf = Vec::new();
                            std::io::Read::read_to_end(&mut entry, &mut buf)
                                .map_err(|e| e.to_string())?;
                            std::fs::write(&dest, buf).map_err(|e| e.to_string())?;
                        }
                        cached.insert(idx, dest.to_string_lossy().to_string());
                    }
                }
            }
            other => {
                return Err(format!("Format sans pages image : {other}"));
            }
        }
    }

    let mut out = Vec::with_capacity(indices.len());
    for &idx in indices {
        if let Some(path) = cached.get(&idx) {
            out.push(ReadingPageFile {
                index: idx,
                path: path.clone(),
            });
        }
    }
    Ok(out)
}

/// Macro utilitaire : obtient une connexion depuis le pool, la lie à un
/// nom local (`conn`) et évalue le bloc. Le pool (et donc la connexion)
/// vit jusqu'à la fin du bloc — suffisant pour toutes ces commandes
/// brèves. La macro renvoie directement ce que produit le bloc (un
/// `Result<..., String>` dans tous les cas ci-dessous).
macro_rules! with_conn {
    ($state:expr, $conn:ident, $body:block) => {{
        let pooled = $state.get_conn()?;
        let $conn: &rusqlite::Connection = &pooled;
        $body
    }};
}

#[tauri::command]
pub fn reading_list_libraries(
    state: tauri::State<AppState>,
) -> Result<Vec<ReadingLibraryRecord>, String> {
    with_conn!(state, conn, {
        reading_repository::list_libraries(conn).map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn reading_create_library(
    state: tauri::State<AppState>,
    name: String,
    kind: String,
) -> Result<i64, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Le nom de la bibliothèque ne peut pas être vide.".to_string());
    }
    let allowed = ["manga", "webtoon", "bd", "roman", "custom"];
    if !allowed.contains(&kind.as_str()) {
        return Err("Type de bibliothèque invalide.".to_string());
    }
    with_conn!(state, conn, {
        reading_repository::create_library(conn, trimmed, &kind).map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn reading_rename_library(
    state: tauri::State<AppState>,
    library_id: i64,
    name: String,
) -> Result<(), String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Nom vide.".to_string());
    }
    with_conn!(state, conn, {
        reading_repository::rename_library(conn, library_id, trimmed).map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn reading_delete_library(
    state: tauri::State<AppState>,
    library_id: i64,
) -> Result<(), String> {
    let data_dir = PathBuf::from(&state.data_dir);
    let book_ids = with_conn!(state, conn, {
        let ids = reading_repository::list_book_ids_by_library(conn, library_id)
            .map_err(|e| e.to_string())?;
        reading_repository::delete_library(conn, library_id).map_err(|e| e.to_string())?;
        Ok::<Vec<i64>, String>(ids)
    })?;
    for id in book_ids {
        reading_scanner::purge_book_cache(&data_dir, id);
    }
    Ok(())
}

#[tauri::command]
pub fn reading_list_folders(
    state: tauri::State<AppState>,
    library_id: i64,
) -> Result<Vec<ReadingFolderRecord>, String> {
    with_conn!(state, conn, {
        reading_repository::list_folders_by_library(conn, library_id).map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub async fn reading_add_folder(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    library_id: i64,
    path: String,
) -> Result<ReadingScanSummary, String> {
    if !PathBuf::from(&path).is_dir() {
        return Err("Le chemin choisi n'est pas un dossier accessible.".to_string());
    }
    let db_pool = state.db_pool.clone();
    let data_dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db_pool.get().map_err(|e| format!("DB pool error: {e}"))?;
        reading_repository::create_folder(&conn, library_id, &path).map_err(|e| e.to_string())?;
        reading_scanner::scan_library(&conn, library_id, &PathBuf::from(&data_dir), &app)
    })
    .await
    .map_err(|e| format!("Scan task error: {e}"))?
}

#[tauri::command]
pub fn reading_remove_folder(
    state: tauri::State<AppState>,
    folder_id: i64,
) -> Result<(), String> {
    let data_dir = PathBuf::from(&state.data_dir);
    let book_ids = with_conn!(state, conn, {
        let ids = reading_repository::list_book_ids_by_folder(conn, folder_id)
            .map_err(|e| e.to_string())?;
        reading_repository::delete_folder(conn, folder_id).map_err(|e| e.to_string())?;
        Ok::<Vec<i64>, String>(ids)
    })?;
    for id in book_ids {
        reading_scanner::purge_book_cache(&data_dir, id);
    }
    Ok(())
}

#[tauri::command]
pub async fn reading_scan_library(
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    library_id: i64,
) -> Result<ReadingScanSummary, String> {
    let db_pool = state.db_pool.clone();
    let data_dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = db_pool.get().map_err(|e| format!("DB pool error: {e}"))?;
        reading_scanner::scan_library(&conn, library_id, &PathBuf::from(&data_dir), &app)
    })
    .await
    .map_err(|e| format!("Scan task error: {e}"))?
}

#[tauri::command]
pub fn reading_list_books(
    state: tauri::State<AppState>,
    library_id: i64,
) -> Result<Vec<ReadingBookRecord>, String> {
    with_conn!(state, conn, {
        reading_repository::list_books_by_library(conn, library_id).map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn reading_get_book(
    state: tauri::State<AppState>,
    book_id: i64,
) -> Result<ReadingBookRecord, String> {
    with_conn!(state, conn, {
        reading_repository::get_book(conn, book_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Livre introuvable.".to_string())
    })
}

/// Renvoie le chemin CACHE d'une page (extraction paresseuse) — le
/// frontend le convertit en URL asset via convertFileSrc.
#[tauri::command]
pub async fn reading_get_page(
    state: tauri::State<'_, AppState>,
    book_id: i64,
    page_index: i64,
) -> Result<String, String> {
    if page_index < 0 {
        return Err("Page hors limites.".to_string());
    }
    let book = with_conn!(state, conn, {
        reading_repository::get_book(conn, book_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Livre introuvable.".to_string())
    })?;
    let data_dir = state.data_dir.clone();
    let idx = page_index as usize;
    tauri::async_runtime::spawn_blocking(move || {
        let mut files = extract_pages_blocking(&book, &data_dir, &[idx])?;
        files
            .pop()
            .map(|f| f.path)
            .ok_or_else(|| "Page hors limites.".to_string())
    })
    .await
    .map_err(|e| format!("Page task error: {e}"))?
}

/// Extrait en un seul passage une fenêtre de pages d'un livre (.cbz/.zip/dossier),
/// en réutilisant instantanément le cache disque déjà présent.
#[tauri::command]
pub async fn reading_get_page_batch(
    state: tauri::State<'_, AppState>,
    book_id: i64,
    indices: Vec<usize>,
) -> Result<Vec<ReadingPageFile>, String> {
    if indices.is_empty() {
        return Ok(Vec::new());
    }
    let book = with_conn!(state, conn, {
        reading_repository::get_book(conn, book_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Livre introuvable.".to_string())
    })?;
    let data_dir = state.data_dir.clone();
    tauri::async_runtime::spawn_blocking(move || extract_pages_blocking(&book, &data_dir, &indices))
        .await
        .map_err(|e| format!("Batch task error: {e}"))?
}

/// Lit les octets bruts d'un livre (.epub, .pdf) pour un chargement fiable
/// en mémoire dans le lecteur (évite les limites de fetch asset sur certains chemins).
#[tauri::command]
pub async fn reading_read_binary(
    state: tauri::State<'_, AppState>,
    book_id: i64,
) -> Result<tauri::ipc::Response, String> {
    let book = with_conn!(state, conn, {
        reading_repository::get_book(conn, book_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Livre introuvable.".to_string())
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = std::fs::read(&book.path).map_err(|e| e.to_string())?;
        Ok::<tauri::ipc::Response, String>(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|e| format!("Binary read error: {e}"))?
}

#[tauri::command]
pub fn reading_save_book_meta(
    state: tauri::State<AppState>,
    book_id: i64,
    page_count: Option<i64>,
    cover_base64: Option<String>,
) -> Result<Option<String>, String> {
    let mut saved_cover: Option<String> = None;
    if let Some(b64) = cover_base64 {
        let raw_b64 = b64.split_once(',').map(|(_, d)| d).unwrap_or(&b64);
        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(raw_b64) {
            if let Ok(img) = image::load_from_memory(&bytes) {
                let scaled = img.resize(600, 900, image::imageops::FilterType::Triangle);
                let dest_dir = PathBuf::from(&state.data_dir)
                    .join("cache")
                    .join("reading")
                    .join("covers");
                let _ = std::fs::create_dir_all(&dest_dir);
                let dest = dest_dir.join(format!("book_{book_id}.jpg"));
                if scaled
                    .save_with_format(&dest, image::ImageFormat::Jpeg)
                    .is_ok()
                {
                    saved_cover = Some(dest.to_string_lossy().to_string());
                }
            }
        }
    }
    with_conn!(state, conn, {
        reading_repository::update_book_runtime_meta(
            conn,
            book_id,
            page_count,
            saved_cover.as_deref(),
        )
        .map_err(|e| e.to_string())?;
    });
    Ok(saved_cover)
}

#[tauri::command]
pub fn reading_list_progress_by_library(
    state: tauri::State<AppState>,
    library_id: i64,
) -> Result<Vec<ReadingProgressRecord>, String> {
    let profile_id = state.read_active_profile_id()?;
    with_conn!(state, conn, {
        reading_repository::list_progress_by_library(conn, profile_id, library_id)
            .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn reading_get_progress(
    state: tauri::State<AppState>,
    book_id: i64,
) -> Result<Option<ReadingProgressRecord>, String> {
    let profile_id = state.read_active_profile_id()?;
    with_conn!(state, conn, {
        reading_repository::get_progress(conn, profile_id, book_id).map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn reading_save_progress(
    state: tauri::State<AppState>,
    book_id: i64,
    current_page: i64,
    total_pages: i64,
    completed: bool,
) -> Result<(), String> {
    let profile_id = state.read_active_profile_id()?;
    with_conn!(state, conn, {
        reading_repository::upsert_progress(
            conn,
            profile_id,
            book_id,
            current_page,
            total_pages,
            completed,
        )
        .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn reading_list_continue(
    state: tauri::State<AppState>,
    limit: i64,
) -> Result<Vec<ContinueReadingRecord>, String> {
    let profile_id = state.read_active_profile_id()?;
    with_conn!(state, conn, {
        reading_repository::list_continue(conn, profile_id, limit).map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn reading_get_settings(state: tauri::State<AppState>) -> Result<Option<String>, String> {
    let profile_id = state.read_active_profile_id()?;
    with_conn!(state, conn, {
        reading_repository::get_settings(conn, profile_id).map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn reading_save_settings(
    state: tauri::State<AppState>,
    settings_json: String,
) -> Result<(), String> {
    let profile_id = state.read_active_profile_id()?;
    with_conn!(state, conn, {
        reading_repository::save_settings(conn, profile_id, &settings_json)
            .map_err(|e| e.to_string())
    })
}
	
	#[tauri::command]
pub fn reading_reset_progress(
    state: tauri::State<AppState>,
    book_id: i64,
) -> Result<(), String> {
    let profile_id = state.read_active_profile_id()?;
    with_conn!(state, conn, {
        reading_repository::delete_progress(conn, profile_id, book_id)
            .map_err(|e| e.to_string())
    })
}

#[tauri::command]
pub fn reading_reset_all_progress(state: tauri::State<AppState>) -> Result<u64, String> {
    let profile_id = state.read_active_profile_id()?;
    with_conn!(state, conn, {
        reading_repository::delete_all_progress(conn, profile_id).map_err(|e| e.to_string())
    })
}