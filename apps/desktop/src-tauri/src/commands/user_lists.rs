//! Notes personnelles (demi-étoiles) et Watchlist — PAR PROFIL (migration 0026).
//!
//! Distinct des Collections (listes globales et libres, `commands/title.rs`).
//! Toutes les commandes agissent sur le profil actif.

use serde::Serialize;

use crate::db::repositories::{custom_image_repository, user_list_repository as repo};
use crate::domain::title::TitleSummary;
use crate::state::AppState;

/// Note et statut de watchlist d'un titre pour le profil actif.
#[derive(Debug, Clone, Serialize)]
pub struct TitleUserState {
    pub title_id: i64,
    pub rating: Option<f64>,
    pub watch_status: Option<String>,
}

/// Entrée de la watchlist : le titre, son statut réel, sa date d'activité/ajout, sa note et marque-page.
#[derive(Debug, Clone, Serialize)]
pub struct WatchlistEntry {
    pub title: TitleSummary,
    pub status: String,
    pub added_at: String,
    pub rating: Option<f64>,
    pub in_watchlist: bool,
}

fn validate_status(status: &str) -> Result<(), String> {
    if repo::WATCH_STATUSES.contains(&status) {
        Ok(())
    } else {
        Err(format!("Statut de watchlist inconnu : {status}"))
    }
}

/// Pose la note d'un titre (0,5 à 5 par pas de 0,5) ; `null` retire la note.
#[tauri::command]
pub fn set_title_rating(
    state: tauri::State<AppState>,
    title_id: i64,
    rating: Option<f64>,
) -> Result<(), String> {
    if let Some(value) = rating {
        if !repo::is_valid_rating(value) {
            return Err("La note doit être comprise entre 0,5 et 5 par pas de 0,5.".to_string());
        }
    }
    let profile_id = state.read_active_profile_id()?;
    let conn = state.get_conn()?;
    repo::set_rating(&conn, profile_id, title_id, rating).map_err(|e| e.to_string())
}

/// Note et statut de watchlist d'UN titre (synchronisé avec l'état réel des médias).
#[tauri::command]
pub fn get_title_user_state(
    state: tauri::State<AppState>,
    title_id: i64,
) -> Result<TitleUserState, String> {
    let profile_id = state.read_active_profile_id()?;
    let conn = state.get_conn()?;
    let (rating, mut watch_status) =
        repo::user_state(&conn, profile_id, title_id).map_err(|e| e.to_string())?;
    if let Some(current) = watch_status.as_deref() {
        if let Some(real) = crate::domain::watch_state::title_states(&conn, profile_id, &[title_id])?
            .into_iter()
            .next()
        {
            if real.total > 0 && real.status != current {
                let _ = crate::db::repositories::watch_state_repository::mirror_into_watchlist(
                    &conn,
                    profile_id,
                    title_id,
                    &real.status,
                );
                watch_status = Some(real.status);
            }
        }
    }
    Ok(TitleUserState { title_id, rating, watch_status })
}

/// Notes et statuts de PLUSIEURS titres en une requête (grilles d'affiches).
/// Seuls les titres notés ou présents dans la watchlist sont renvoyés.
#[tauri::command]
pub fn list_title_user_states(
    state: tauri::State<AppState>,
    title_ids: Vec<i64>,
) -> Result<Vec<TitleUserState>, String> {
    let profile_id = state.read_active_profile_id()?;
    let conn = state.get_conn()?;
    let rows = repo::user_states(&conn, profile_id, &title_ids).map_err(|e| e.to_string())?;
    let watch_ids: Vec<i64> = rows
        .iter()
        .filter(|(_, _, ws)| ws.is_some())
        .map(|(id, _, _)| *id)
        .collect();
    let real_states: std::collections::HashMap<i64, (String, i64)> = if watch_ids.is_empty() {
        std::collections::HashMap::new()
    } else {
        crate::domain::watch_state::title_states(&conn, profile_id, &watch_ids)?
            .into_iter()
            .map(|s| (s.title_id, (s.status, s.total)))
            .collect()
    };
    Ok(rows
        .into_iter()
        .map(|(title_id, rating, mut watch_status)| {
            if let Some(current) = watch_status.as_deref() {
                if let Some((real_status, total)) = real_states.get(&title_id) {
                    if *total > 0 && real_status != current {
                        let _ = crate::db::repositories::watch_state_repository::mirror_into_watchlist(
                            &conn,
                            profile_id,
                            title_id,
                            real_status,
                        );
                        watch_status = Some(real_status.clone());
                    }
                }
            }
            TitleUserState { title_id, rating, watch_status }
        })
        .collect())
}

#[tauri::command]
pub fn watchlist_add(state: tauri::State<AppState>, title_id: i64) -> Result<(), String> {
    let profile_id = state.read_active_profile_id()?;
    let conn = state.get_conn()?;
    let initial_status = crate::domain::watch_state::title_states(&conn, profile_id, &[title_id])?
        .into_iter()
        .next()
        .filter(|s| s.total > 0)
        .map(|s| s.status)
        .unwrap_or_else(|| "todo".to_string());
    repo::watchlist_add_with_status(&conn, profile_id, title_id, &initial_status)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn watchlist_remove(state: tauri::State<AppState>, title_id: i64) -> Result<(), String> {
    let profile_id = state.read_active_profile_id()?;
    let conn = state.get_conn()?;
    repo::watchlist_remove(&conn, profile_id, title_id).map_err(|e| e.to_string())
}

/// Change le statut (`todo` | `in_progress` | `done`) ; ajoute le titre à la
/// watchlist s'il n'y était pas et synchronise les médias associés.
#[tauri::command]
pub fn watchlist_set_status(
    state: tauri::State<AppState>,
    title_id: i64,
    status: String,
) -> Result<(), String> {
    validate_status(&status)?;
    let profile_id = state.read_active_profile_id()?;
    let conn = state.get_conn()?;
    repo::watchlist_set_status(&conn, profile_id, title_id, &status).map_err(|e| e.to_string())?;
    if status == "done" || status == "todo" {
        crate::domain::watch_state::set_title_status(&conn, profile_id, title_id, &status)?;
    } else if status == "in_progress" {
        crate::domain::watch_state::set_title_in_progress(&conn, profile_id, title_id)?;
    }
    Ok(())
}

/// Watchlist du profil actif, synchronisée avec tous les médias publics
/// (Films, Séries, Anime, Documentaires) et leur état réel `À voir / En cours / Vu`.
#[tauri::command]
pub fn watchlist_list(
    state: tauri::State<AppState>,
    category_id: Option<i64>,
    status: Option<String>,
) -> Result<Vec<WatchlistEntry>, String> {
    if let Some(s) = status.as_deref() {
        validate_status(s)?;
    }
    let profile_id = state.read_active_profile_id()?;
    let conn = state.get_conn()?;
    let mut rows = repo::catalog_watchlist_rows(&conn, profile_id, category_id)
        .map_err(|e| e.to_string())?;
    let ids: Vec<i64> = rows.iter().map(|r| r.title_id).collect();
    let real_states: std::collections::HashMap<i64, (String, i64)> = if ids.is_empty() {
        std::collections::HashMap::new()
    } else {
        crate::domain::watch_state::title_states(&conn, profile_id, &ids)?
            .into_iter()
            .map(|s| (s.title_id, (s.status, s.total)))
            .collect()
    };
    for r in &mut rows {
        let computed = real_states
            .get(&r.title_id)
            .filter(|(_, total)| *total > 0)
            .map(|(st, _)| st.clone())
            .unwrap_or_else(|| "todo".to_string());
        if r.in_watchlist && r.status != computed {
            let _ = crate::db::repositories::watch_state_repository::mirror_into_watchlist(
                &conn,
                profile_id,
                r.title_id,
                &computed,
            );
        }
        r.status = computed;
    }
    if let Some(filter_status) = status.as_deref() {
        rows.retain(|r| r.status == filter_status);
    }
    let filtered_ids: Vec<i64> = rows.iter().map(|r| r.title_id).collect();
    let mut custom = std::collections::HashMap::new();
    for chunk in filtered_ids.chunks(250) {
        if let Ok(part) = custom_image_repository::get_batch_posters(&conn, chunk) {
            custom.extend(part);
        }
    }
    Ok(rows
        .into_iter()
        .map(|r| WatchlistEntry {
            title: TitleSummary {
                id: r.title_id,
                category_id: r.category_id,
                kind: r.kind,
                name: r.name,
                year: r.year,
                poster: custom.get(&r.title_id).cloned().or(r.poster_path),
            },
            status: r.status,
            added_at: r.added_at,
            rating: r.rating,
            in_watchlist: r.in_watchlist,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::validate_status;

    #[test]
    fn status_validation() {
        for ok in ["todo", "in_progress", "done"] {
            assert!(validate_status(ok).is_ok());
        }
        assert!(validate_status("watching").is_err());
        assert!(validate_status("").is_err());
    }
}
