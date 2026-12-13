//! AetherFy Musique (0.7.9) — recherche de catalogue et résolution de lecture.
//!
//! MusicBrainz et les opérations yt-dlp bloquantes s'exécutent hors du fil
//! principal. La recherche YouTube Music InnerTube utilise le client Tokio asynchrone.

use crate::services::music::lyrics::{self, MusicLyrics};
use crate::services::music::models::{MusicAlbum, MusicAlbumDetail, MusicSearchResponse};
use crate::services::music::musicbrainz;
use crate::services::music::resolver::{self, Candidate, ResolveRequest, Resolution};
use crate::services::music::web;
use crate::services::youtube_music;
use crate::services::vaulttube::models::SearchResult;
use crate::services::vaulttube::{VaultTubeRepository, VaultTubeSync};
use crate::state::AppState;

const MAX_QUERY_CHARS: usize = 200;

async fn blocking<T: Send + 'static>(job: impl FnOnce() -> Result<T, String> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|e| format!("Opération interrompue : {e}"))?
}

fn clean_query(query: String) -> Result<String, String> {
    let query = query.trim().to_string();
    if query.chars().count() > MAX_QUERY_CHARS {
        return Err("La recherche est trop longue.".to_string());
    }
    Ok(query)
}

/// Recherche dans le catalogue : `kind` = `track` | `album` | `artist`.
#[tauri::command]
pub async fn music_search(kind: String, query: String) -> Result<MusicSearchResponse, String> {
    let query = clean_query(query)?;
    blocking(move || musicbrainz::search(&kind, &query)).await
}

/// Discographie d'un artiste (albums, EP, singles).
#[tauri::command]
pub async fn music_artist_albums(artist_id: String) -> Result<Vec<MusicAlbum>, String> {
    blocking(move || musicbrainz::artist_albums(&artist_id)).await
}

/// Pistes d'un album ; `null` si le catalogue n'en connaît pas la liste.
#[tauri::command]
pub async fn music_album_tracks(album_id: String) -> Result<Option<MusicAlbumDetail>, String> {
    blocking(move || musicbrainz::album_tracks(&album_id)).await
}

/// Playlists YouTube correspondant à la recherche.
#[tauri::command]
pub async fn music_search_playlists(
    state: tauri::State<'_, AppState>,
    query: String,
) -> Result<Vec<SearchResult>, String> {
    let query = clean_query(query)?;
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let pool = state.db_pool.clone();
    blocking(move || VaultTubeSync::new(VaultTubeRepository::new(pool)).search_playlists(&query)).await
}

/// Livres audio : vidéos YouTube d'au moins 30 minutes correspondant à la recherche.
#[tauri::command]
pub async fn music_search_audiobooks(
    state: tauri::State<'_, AppState>,
    query: String,
) -> Result<Vec<SearchResult>, String> {
    let query = clean_query(query)?;
    if query.is_empty() {
        return Ok(Vec::new());
    }
    let pool = state.db_pool.clone();
    blocking(move || {
        let sync = VaultTubeSync::new(VaultTubeRepository::new(pool));
        let found = sync.search(&format!("{query} livre audio"), Some("youtube"))?;
        Ok(web::keep_audiobooks(found))
    })
    .await
}

/// Retrouve la vidéo YouTube à jouer pour un titre.
///
/// Ordre des fournisseurs : YouTube Music InnerTube (natif Rust), seconde requête
/// ciblée si le classement est faible, puis yt-dlp uniquement comme secours.
#[tauri::command]
pub async fn music_resolve_track(
    state: tauri::State<'_, AppState>,
    mbid: Option<String>,
    artist: String,
    title: String,
    duration_ms: Option<u64>,
) -> Result<Resolution, String> {
    if artist.trim().is_empty() || title.trim().is_empty() {
        return Err("Titre ou artiste manquant.".to_string());
    }

    let pool = state.db_pool.clone();
    let request = ResolveRequest {
        mbid,
        artist,
        title,
        duration_ms,
    };

    // Le cache SQLite est consulté avant tout accès réseau : les titres déjà
    // résolus ne déclenchent aucune requête YouTube Music ni yt-dlp.
    let cache_pool = pool.clone();
    let cache_request = request.clone();
    if let Some(hit) = blocking(move || {
        let conn = cache_pool.get().map_err(|error| error.to_string())?;
        resolver::cached_resolution(&conn, &cache_request)
    })
    .await?
    {
        return Ok(hit);
    }

    let (first_query, second_query) = resolver::search_queries(&request);

    let mut candidate_sets: Vec<Vec<Candidate>> = Vec::new();
    let mut last_error: Option<String> = None;

    match youtube_music::search_songs(&first_query).await {
        Ok(candidates) => candidate_sets.push(candidates),
        Err(error) => {
            log::warn!("[aetherfy/music] InnerTube recherche initiale : {error}");
            last_error = Some(error);
        }
    }

    // La requête ciblée n'est faite que si les premiers résultats ne donnent
    // pas un candidat suffisamment proche du titre/durée demandé.
    if resolver::best_confidence(&request, &candidate_sets) < resolver::GOOD_ENOUGH {
        match youtube_music::search_songs(&second_query).await {
            Ok(candidates) => candidate_sets.push(candidates),
            Err(error) => {
                log::warn!("[aetherfy/music] InnerTube recherche audio : {error}");
                last_error = Some(error);
            }
        }
    }

    // yt-dlp reste disponible pour les cas où InnerTube ne renvoie rien ou
    // où les candidats ne sont pas assez fiables. Il n'est plus le chemin normal.
    if resolver::best_confidence(&request, &candidate_sets) < resolver::GOOD_ENOUGH {
        let fallback_pool = pool.clone();
        let fallback_request = request.clone();
        let fallback_queries = vec![first_query, second_query];
        let fallback = blocking(move || {
            let sync = VaultTubeSync::new(VaultTubeRepository::new(fallback_pool));
            let mut sets = Vec::new();
            let mut fallback_error = None;

            for query in fallback_queries {
                match sync.search(&query, Some("youtube")) {
                    Ok(results) => {
                        let candidates: Vec<Candidate> = results
                            .into_iter()
                            .filter(|result| result.kind == "video")
                            .map(|result| Candidate {
                                video_id: result.id,
                                title: result.title,
                                channel: result.channel.unwrap_or_default(),
                                duration_s: result.duration_seconds,
                            })
                            .collect();

                        let good_enough = resolver::best_confidence(
                            &fallback_request,
                            std::slice::from_ref(&candidates),
                        ) >= resolver::GOOD_ENOUGH;
                        sets.push(candidates);
                        if good_enough {
                            break;
                        }
                    }
                    Err(error) => fallback_error = Some(error),
                }
            }
            Ok::<_, String>((sets, fallback_error))
        })
        .await;

        match fallback {
            Ok((fallback_sets, fallback_error)) => {
                candidate_sets.extend(fallback_sets);
                if last_error.is_none() {
                    last_error = fallback_error;
                }
            }
            Err(error) => {
                log::warn!("[aetherfy/music] fallback yt-dlp : {error}");
                if last_error.is_none() {
                    last_error = Some(error);
                }
            }
        }
    }

    blocking(move || {
        let conn = pool.get().map_err(|error| error.to_string())?;
        resolver::resolve_with_candidate_sets(
            &conn,
            &request,
            &candidate_sets,
            last_error,
        )
    })
    .await
}

/// L'utilisateur choisit lui-même la version à jouer pour un titre.
#[tauri::command]
pub fn music_set_match(state: tauri::State<'_, AppState>, track_key: String, video_id: String) -> Result<(), String> {
    let conn = state.get_conn()?;
    resolver::set_manual_match(&conn, &track_key, &video_id)
}

/// Récupère des paroles synchronisées (LRC) ou brutes via LRCLIB.
#[tauri::command]
pub async fn music_get_lyrics(
    title: String,
    artist: String,
    duration_ms: Option<u64>,
) -> Result<Option<MusicLyrics>, String> {
    if title.trim().is_empty() {
        return Ok(None);
    }
    blocking(move || lyrics::get_lyrics(&title, &artist, duration_ms)).await
}
