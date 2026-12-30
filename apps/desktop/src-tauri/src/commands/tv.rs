//! Commandes de la catégorie TV (0.9.x) — chaînes, sources M3U persistées,
//! synchronisation automatique des listes IPTV, favoris et test de santé des flux.

use crate::services::tv::{self, TvChannel, TvSource};
use crate::state::AppState;
use serde::Serialize;
use tauri::State;

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

#[derive(Debug, Clone, Serialize)]
pub struct TvSyncReport {
    pub sources_checked: usize,
    pub channels_added: usize,
    pub channels_updated: usize,
    pub failed_sources: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TvHealthReport {
    pub checked: usize,
    pub alive_ids: Vec<i64>,
    pub dead_ids: Vec<i64>,
}

#[tauri::command]
pub fn tv_list_channels(state: State<'_, AppState>) -> Result<Vec<TvChannel>, String> {
    let conn = state.db_pool.get().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, name, url, logo_url, group_name, country, added_at,
                    http_user_agent, http_referrer, COALESCE(is_favorite, 0)
             FROM tv_channels
             ORDER BY COALESCE(is_favorite, 0) DESC, group_name ASC NULLS LAST, name ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(TvChannel {
                id: row.get(0)?,
                name: row.get(1)?,
                url: row.get(2)?,
                logo_url: row.get(3)?,
                group_name: row.get(4)?,
                country: row.get(5)?,
                added_at: row.get(6)?,
                http_user_agent: row.get(7)?,
                http_referrer: row.get(8)?,
                is_favorite: row.get::<_, i64>(9)? != 0,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    Ok(rows)
}

#[tauri::command]
pub fn tv_add_channel(
    state: State<'_, AppState>,
    name: String,
    url: String,
    logo_url: Option<String>,
    group_name: Option<String>,
) -> Result<i64, String> {
    let clean_name = name.trim();
    let clean_url = url.trim();
    if clean_name.is_empty() {
        return Err("Nom de chaîne vide.".to_string());
    }
    if !tv::is_valid_stream_url(clean_url) {
        return Err("URL de flux invalide (http://, https://, rtmp:// ou rtsp:// attendu).".to_string());
    }
    let conn = state.db_pool.get().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT OR REPLACE INTO tv_channels (name, url, logo_url, group_name, country, added_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        rusqlite::params![clean_name, clean_url, logo_url, group_name, None::<String>, now_secs()],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

#[tauri::command]
pub fn tv_remove_channel(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let conn = state.db_pool.get().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM tv_channels WHERE id = ?1", rusqlite::params![id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn tv_toggle_favorite(state: State<'_, AppState>, id: i64) -> Result<bool, String> {
    let conn = state.db_pool.get().map_err(|e| e.to_string())?;
    let current: i64 = conn
        .query_row(
            "SELECT COALESCE(is_favorite, 0) FROM tv_channels WHERE id = ?1",
            [id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let next = if current == 0 { 1 } else { 0 };
    conn.execute(
        "UPDATE tv_channels SET is_favorite = ?1 WHERE id = ?2",
        rusqlite::params![next, id],
    )
    .map_err(|e| e.to_string())?;
    Ok(next != 0)
}

fn import_parsed_into_db(
    conn: &rusqlite::Connection,
    parsed: &[tv::ParsedChannel],
    country: Option<&str>,
) -> Result<(usize, usize), String> {
    let ts = now_secs();
    let mut added = 0usize;
    let mut updated = 0usize;
    for ch in parsed {
        let inserted = conn
            .execute(
                "INSERT OR IGNORE INTO tv_channels
                 (name, url, logo_url, group_name, country, added_at, http_user_agent, http_referrer)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                rusqlite::params![
                    ch.name,
                    ch.url,
                    ch.logo_url,
                    ch.group_name,
                    country,
                    ts,
                    ch.http_user_agent,
                    ch.http_referrer
                ],
            )
            .map_err(|e| e.to_string())?;
        if inserted > 0 {
            added += inserted;
        } else {
            let changed = conn
                .execute(
                    "UPDATE tv_channels
                     SET name = ?1,
                         logo_url = COALESCE(?2, logo_url),
                         group_name = COALESCE(?3, group_name),
                         http_user_agent = COALESCE(?4, http_user_agent),
                         http_referrer = COALESCE(?5, http_referrer)
                     WHERE url = ?6
                       AND (name != ?1
                            OR COALESCE(logo_url, '') != COALESCE(?2, logo_url, '')
                            OR COALESCE(group_name, '') != COALESCE(?3, group_name, ''))",
                    rusqlite::params![
                        ch.name,
                        ch.logo_url,
                        ch.group_name,
                        ch.http_user_agent,
                        ch.http_referrer,
                        ch.url
                    ],
                )
                .unwrap_or(0);
            updated += changed;
        }
    }
    Ok((added, updated))
}

fn upsert_source_record(
    conn: &rusqlite::Connection,
    source: &str,
    country: Option<&str>,
    channel_count: usize,
    updated: bool,
) {
    let trimmed = source.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return;
    }
    let ts = now_secs();
    let name = tv::derive_source_name(trimmed, country);
    let _ = conn.execute(
        "INSERT INTO tv_sources (name, source, country, channel_count, auto_update, last_checked_at, last_updated_at)
         VALUES (?1, ?2, ?3, ?4, 1, ?5, ?5)
         ON CONFLICT(source) DO UPDATE SET
           country = COALESCE(excluded.country, tv_sources.country),
           channel_count = excluded.channel_count,
           last_checked_at = excluded.last_checked_at,
           last_updated_at = CASE WHEN ?6 THEN excluded.last_updated_at ELSE tv_sources.last_updated_at END",
        rusqlite::params![name, trimmed, country, channel_count as i64, ts, updated],
    );
}

/// Importe une playlist M3U (URL distante ou chemin local).
/// Enregistre les sources http(s) pour permettre leur actualisation automatique.
#[tauri::command]
pub async fn tv_import_m3u(
    state: State<'_, AppState>,
    source: String,
    country: Option<String>,
) -> Result<usize, String> {
    let pool = state.db_pool.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let text = tv::load_m3u(&source)?;
        let parsed = tv::parse_m3u(&text);
        if parsed.is_empty() {
            return Err("Aucune chaîne trouvée dans cette playlist.".to_string());
        }
        let conn = pool.get().map_err(|e| e.to_string())?;
        let (added, updated) = import_parsed_into_db(&conn, &parsed, country.as_deref())?;
        upsert_source_record(&conn, &source, country.as_deref(), parsed.len(), added + updated > 0);
        log::info!(
            "[tv] import M3U : {} ajoutée(s), {} actualisée(s) sur {}",
            added,
            updated,
            parsed.len()
        );
        Ok(added)
    })
    .await
    .map_err(|e| format!("Import interrompu : {e}"))?
}

#[tauri::command]
pub fn tv_list_sources(state: State<'_, AppState>) -> Result<Vec<TvSource>, String> {
    let conn = state.db_pool.get().map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT id, name, source, country, channel_count, auto_update, last_checked_at, last_updated_at
             FROM tv_sources
             ORDER BY id ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(TvSource {
                id: row.get(0)?,
                name: row.get(1)?,
                source: row.get(2)?,
                country: row.get(3)?,
                channel_count: row.get(4)?,
                auto_update: row.get::<_, i64>(5)? != 0,
                last_checked_at: row.get(6)?,
                last_updated_at: row.get(7)?,
            })
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();
    Ok(rows)
}

#[tauri::command]
pub fn tv_remove_source(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    let conn = state.db_pool.get().map_err(|e| e.to_string())?;
    conn.execute("DELETE FROM tv_sources WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Actualise une source M3U spécifique ou toutes les sources enregistrées.
#[tauri::command]
pub async fn tv_sync_sources(
    state: State<'_, AppState>,
    source_id: Option<i64>,
) -> Result<TvSyncReport, String> {
    let pool = state.db_pool.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let sources: Vec<TvSource> = {
            let conn = pool.get().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare(
                    "SELECT id, name, source, country, channel_count, auto_update, last_checked_at, last_updated_at
                     FROM tv_sources
                     WHERE (?1 IS NULL OR id = ?1)",
                )
                .map_err(|e| e.to_string())?;
            let items: Vec<TvSource> = stmt
                .query_map([source_id], |row| {
                    Ok(TvSource {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        source: row.get(2)?,
                        country: row.get(3)?,
                        channel_count: row.get(4)?,
                        auto_update: row.get::<_, i64>(5)? != 0,
                        last_checked_at: row.get(6)?,
                        last_updated_at: row.get(7)?,
                    })
                })
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .collect();
            items
        };

        let mut report = TvSyncReport {
            sources_checked: sources.len(),
            channels_added: 0,
            channels_updated: 0,
            failed_sources: Vec::new(),
        };

        for src in &sources {
            match tv::load_m3u(&src.source) {
                Ok(text) => {
                    let parsed = tv::parse_m3u(&text);
                    if parsed.is_empty() {
                        report.failed_sources.push(src.name.clone());
                        continue;
                    }
                    let conn = pool.get().map_err(|e| e.to_string())?;
                    let (added, updated) =
                        import_parsed_into_db(&conn, &parsed, src.country.as_deref())?;
                    upsert_source_record(
                        &conn,
                        &src.source,
                        src.country.as_deref(),
                        parsed.len(),
                        added + updated > 0,
                    );
                    report.channels_added += added;
                    report.channels_updated += updated;
                }
                Err(_) => {
                    report.failed_sources.push(src.name.clone());
                }
            }
        }
        Ok(report)
    })
    .await
    .map_err(|e| format!("Synchronisation interrompue : {e}"))?
}

/// Teste en parallèle la disponibilité réelle des flux IPTV (HTTP HEAD/Range).
#[tauri::command]
pub async fn tv_check_channels(
    state: State<'_, AppState>,
    channel_ids: Option<Vec<i64>>,
) -> Result<TvHealthReport, String> {
    let pool = state.db_pool.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let targets: Vec<(i64, String, Option<String>, Option<String>)> = {
            let conn = pool.get().map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare("SELECT id, url, http_user_agent, http_referrer FROM tv_channels")
                .map_err(|e| e.to_string())?;
            let filter_set: Option<std::collections::HashSet<i64>> =
                channel_ids.map(|v| v.into_iter().collect());
            let items: Vec<(i64, String, Option<String>, Option<String>)> = stmt
                .query_map([], |row| {
                    Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
                })
                .map_err(|e| e.to_string())?
                .filter_map(|r| r.ok())
                .filter(|(id, _, _, _)| {
                    filter_set.as_ref().is_none_or(|set| set.contains(id))
                })
                .collect();
            items
        };

        use rayon::prelude::*;
        let probe_pool = rayon::ThreadPoolBuilder::new()
            .num_threads(6)
            .build()
            .map_err(|e| e.to_string())?;
        let results: Vec<(i64, bool)> = probe_pool.install(|| {
            targets
                .par_iter()
                .map(|(id, url, ua, rf)| {
                    (*id, tv::probe_stream_alive(url, ua.as_deref(), rf.as_deref()))
                })
                .collect()
        });

        let mut alive_ids = Vec::new();
        let mut dead_ids = Vec::new();
        for (id, alive) in &results {
            if *alive {
                alive_ids.push(*id);
            } else {
                dead_ids.push(*id);
            }
        }
        Ok(TvHealthReport {
            checked: results.len(),
            alive_ids,
            dead_ids,
        })
    })
    .await
    .map_err(|e| format!("Vérification des flux interrompue : {e}"))?
}

#[tauri::command]
pub fn tv_prune_channels(state: State<'_, AppState>, ids: Vec<i64>) -> Result<usize, String> {
    if ids.is_empty() {
        return Ok(0);
    }
    let mut conn = state.db_pool.get().map_err(|e| e.to_string())?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut deleted = 0usize;
    for id in ids {
        deleted += tx
            .execute("DELETE FROM tv_channels WHERE id = ?1", [id])
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(deleted)
}
