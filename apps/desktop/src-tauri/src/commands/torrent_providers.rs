//! Commandes Tauri — Torrent fournisseurs (APIs multi-sources, recherche & téléchargement sur disque).

use crate::services::torrent_providers::{
    self, StartDownloadRequest, TorrentApiConfig, TorrentApiInput, TorrentApiTestResult,
    TorrentDownloadJob, TorrentDownloadManager, TorrentSearchResult,
};
use crate::state::AppState;

#[tauri::command]
pub fn torrent_list_apis(state: tauri::State<AppState>) -> Result<Vec<TorrentApiConfig>, String> {
    let conn = state.get_conn()?;
    Ok(torrent_providers::load_apis(&conn))
}

#[tauri::command]
pub fn torrent_upsert_api(
    state: tauri::State<AppState>,
    input: TorrentApiInput,
) -> Result<Vec<TorrentApiConfig>, String> {
    let conn = state.get_conn()?;
    torrent_providers::upsert_api(&conn, input)
}

#[tauri::command]
pub fn torrent_delete_api(
    state: tauri::State<AppState>,
    id: String,
) -> Result<Vec<TorrentApiConfig>, String> {
    let conn = state.get_conn()?;
    torrent_providers::delete_api(&conn, &id)
}

#[tauri::command]
pub fn torrent_restore_default_decypharr(
    state: tauri::State<AppState>,
) -> Result<Vec<TorrentApiConfig>, String> {
    let conn = state.get_conn()?;
    torrent_providers::restore_default_decypharr(&conn)
}

#[tauri::command]
pub async fn torrent_test_api(
    state: tauri::State<'_, AppState>,
    id: String,
) -> Result<TorrentApiTestResult, String> {
    let api = {
        let conn = state.get_conn()?;
        torrent_providers::load_apis(&conn)
            .into_iter()
            .find(|item| item.id == id)
            .ok_or_else(|| "API introuvable.".to_string())?
    };
    tauri::async_runtime::spawn_blocking(move || torrent_providers::test_api_connection(&api))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn torrent_search(
    state: tauri::State<'_, AppState>,
    query: String,
    api_id: Option<String>,
) -> Result<Vec<TorrentSearchResult>, String> {
    let apis = {
        let conn = state.get_conn()?;
        torrent_providers::load_apis(&conn)
    };
    tauri::async_runtime::spawn_blocking(move || {
        torrent_providers::search_torrents(&apis, &query, api_id.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn torrent_get_download_dir(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
) -> Result<String, String> {
    let conn = state.get_conn()?;
    Ok(torrent_providers::load_download_dir(&app, &conn))
}

#[tauri::command]
pub fn torrent_set_download_dir(
    state: tauri::State<AppState>,
    dir: String,
) -> Result<String, String> {
    let conn = state.get_conn()?;
    torrent_providers::save_download_dir(&conn, &dir)
}

#[tauri::command]
pub fn torrent_start_download(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
    downloads: tauri::State<TorrentDownloadManager>,
    request: StartDownloadRequest,
) -> Result<TorrentDownloadJob, String> {
    let apis = {
        let conn = state.get_conn()?;
        torrent_providers::load_apis(&conn)
    };
    torrent_providers::start_download(&app, downloads.inner().clone(), apis, request)
}

#[tauri::command]
pub fn torrent_list_downloads(
    downloads: tauri::State<TorrentDownloadManager>,
) -> Vec<TorrentDownloadJob> {
    downloads.list()
}

#[tauri::command]
pub fn torrent_cancel_download(
    downloads: tauri::State<TorrentDownloadManager>,
    id: String,
) -> bool {
    downloads.cancel(&id)
}

#[tauri::command]
pub fn torrent_clear_finished_downloads(downloads: tauri::State<TorrentDownloadManager>) {
    downloads.clear_finished();
}

#[tauri::command]
pub fn torrent_open_folder(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let p = std::path::PathBuf::from(path.trim());
    if !p.exists() {
        return Err("Le dossier ou fichier n'existe pas encore.".to_string());
    }
    app.opener()
        .open_path(p.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("Impossible d'ouvrir le dossier : {e}"))
}
