//! Commandes de navigation dans le contenu (Titre/Saison/Épisode, doc
//! §6.3) : de simples wrappers autour de `domain::title` — aucune règle
//! métier ni SQL direct ici.
use crate::domain::title::{self, EpisodeSummary, TitleDetails, TitleSummary};
use crate::services::image_store;
use crate::state::AppState;

#[tauri::command]
pub fn list_titles_by_category(
    state: tauri::State<AppState>,
    category_id: i64,
) -> Result<Vec<TitleSummary>, String> {
    title::list_titles_by_category(&state.db_pool, category_id)
}

#[tauri::command]
pub fn get_title_details(state: tauri::State<AppState>, title_id: i64) -> Result<TitleDetails, String> {
    title::get_title_details(&state.db_pool, title_id)
}

#[tauri::command]
pub fn list_episodes(state: tauri::State<AppState>, season_id: i64) -> Result<Vec<EpisodeSummary>, String> {
    title::list_episodes(&state.db_pool, season_id)
}

/// `source_path` à `None` efface la personnalisation (retour à l'affiche
/// automatique du Metadata Service, si elle existe).
#[tauri::command]
pub fn set_title_poster(
    state: tauri::State<AppState>,
    title_id: i64,
    source_path: Option<String>,
) -> Result<(), String> {
    let path = match source_path {
        Some(source) => Some(image_store::store_custom_image(
            std::path::Path::new(&state.data_dir),
            "titles",
            title_id,
            "poster",
            &source,
        )?),
        None => None,
    };
    title::set_custom_poster(&state.db_pool, title_id, path.as_deref())
}

#[tauri::command]
pub fn set_title_banner(
    state: tauri::State<AppState>,
    title_id: i64,
    source_path: Option<String>,
) -> Result<(), String> {
    let path = match source_path {
        Some(source) => Some(image_store::store_custom_image(
            std::path::Path::new(&state.data_dir),
            "titles",
            title_id,
            "banner",
            &source,
        )?),
        None => None,
    };
    title::set_custom_banner(&state.db_pool, title_id, path.as_deref())
}

/// Suppression manuelle d'un Titre depuis sa carte (grille de Catégorie).
/// Ne touche jamais aux fichiers média sur le disque — voir
/// `domain::title::delete_title`.
#[tauri::command]
pub fn delete_title(state: tauri::State<AppState>, title_id: i64) -> Result<(), String> {
    title::delete_title(&state.db_pool, title_id)
}

/// Explorateur (Étape 7, lot 3) : recherche multicritère + facets.
#[tauri::command]
pub fn search_titles(
    state: tauri::State<AppState>,
    query: crate::db::repositories::title_repository::TitleSearchQuery,
) -> Result<Vec<crate::db::repositories::title_repository::TitleSearchResult>, String> {
    title::search_titles(&state.db_pool, query)
}

#[tauri::command]
pub fn search_facets(state: tauri::State<AppState>) -> Result<title::SearchFacets, String> {
    title::search_facets(&state.db_pool)
}

/// Compteurs de facettes pour les filtres (pages Catégorie, recherche
/// avancée). `category_keys` vide = tout le catalogue public.
#[tauri::command]
pub fn search_facet_counts(
    state: tauri::State<AppState>,
    category_keys: Vec<String>,
) -> Result<crate::db::repositories::title_repository::FacetCounts, String> {
    title::facet_counts(&state.db_pool, category_keys)
}

// ---- Collections intelligentes (automatiques) ------------------------

#[tauri::command]
pub fn list_smart_collections(
    state: tauri::State<AppState>,
) -> Result<Vec<crate::db::repositories::title_repository::SmartCollection>, String> {
    title::list_smart_collections(&state.db_pool)
}

#[tauri::command]
pub fn list_smart_collection_titles(
    state: tauri::State<AppState>,
    kind: String,
    key: String,
) -> Result<Vec<TitleSummary>, String> {
    title::smart_collection_titles(&state.db_pool, &kind, &key)
}

#[derive(serde::Serialize)]
pub struct SagaStatus {
    /// Films enrichis dont la saga n'a pas encore été vérifiée.
    pub unchecked: i64,
    /// Une clé API TMDB est-elle configurée (sinon pas de détection).
    pub tmdb_configured: bool,
    pub running: bool,
}

#[tauri::command]
pub fn get_saga_status(state: tauri::State<AppState>) -> Result<SagaStatus, String> {
    let conn = state.get_conn()?;
    let unchecked = crate::db::repositories::title_repository::count_titles_to_check_saga(&conn)
        .map_err(|e| e.to_string())?;
    let settings = crate::services::metadata::tmdb::load_settings(&conn);
    Ok(SagaStatus {
        unchecked,
        tmdb_configured: !settings.api_key.is_empty(),
        running: crate::services::metadata::tmdb::saga_detection_running(),
    })
}

/// Lance en tâche de fond la détection des sagas des films déjà présents
/// (événements `collections:sagas-progress` puis `collections:sagas-updated`).
/// Retourne `false` si une détection était déjà en cours.
#[tauri::command]
pub fn detect_sagas(app: tauri::AppHandle, state: tauri::State<AppState>) -> Result<bool, String> {
    Ok(crate::services::metadata::tmdb::spawn_saga_detection(
        app,
        state.db_pool.clone(),
    ))
}

/// Accueil v2 (Étape 7) : rangée « Ajouts récents ».
#[tauri::command]
pub fn list_recent_titles(state: tauri::State<AppState>) -> Result<Vec<TitleSummary>, String> {
    title::list_recent_titles(&state.db_pool, 20)
}

/// Accueil v2 (Étape 7) : héro « à la une » (aléatoire parmi les Titres
/// ayant un backdrop), `null` si aucun Titre enrichi pour l'instant.
#[tauri::command]
pub fn get_home_hero(state: tauri::State<AppState>) -> Result<Option<TitleDetails>, String> {
    title::home_hero(&state.db_pool)
}

// ---- Collections utilisateur (Étape 8) -------------------------------
#[tauri::command]
pub fn create_collection(state: tauri::State<AppState>, name: String) -> Result<i64, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err("Le nom de la collection ne peut pas être vide.".to_string());
    }
    let conn = state.get_conn()?;
    crate::db::repositories::title_repository::create_collection(&conn, trimmed)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_collections(
    state: tauri::State<AppState>,
) -> Result<Vec<crate::db::repositories::title_repository::CollectionRecord>, String> {
    let conn = state.get_conn()?;
    crate::db::repositories::title_repository::list_collections(&conn).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn delete_collection(state: tauri::State<AppState>, id: i64) -> Result<(), String> {
    let conn = state.get_conn()?;
    crate::db::repositories::title_repository::delete_collection(&conn, id).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn add_to_collection(
    state: tauri::State<AppState>,
    collection_id: i64,
    title_id: i64,
) -> Result<(), String> {
    let conn = state.get_conn()?;
    crate::db::repositories::title_repository::add_to_collection(&conn, collection_id, title_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn remove_from_collection(
    state: tauri::State<AppState>,
    collection_id: i64,
    title_id: i64,
) -> Result<(), String> {
    let conn = state.get_conn()?;
    crate::db::repositories::title_repository::remove_from_collection(&conn, collection_id, title_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_collections_for_title(
    state: tauri::State<AppState>,
    title_id: i64,
) -> Result<Vec<i64>, String> {
    let conn = state.get_conn()?;
    crate::db::repositories::title_repository::list_collections_for_title(&conn, title_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn list_collection_titles(
    state: tauri::State<AppState>,
    collection_id: i64,
) -> Result<Vec<TitleSummary>, String> {
    let conn = state.get_conn()?;
    let rows =
        crate::db::repositories::title_repository::list_collection_titles(&conn, collection_id)
            .map_err(|e| e.to_string())?;
    let mut summaries = Vec::with_capacity(rows.len());
    for (id, category_id, kind, name, year, poster_path) in rows {
        let custom_poster =
            crate::db::repositories::custom_image_repository::get(&conn, "title", id, "poster")
                .map_err(|e| e.to_string())?;
        summaries.push(TitleSummary {
            id,
            category_id,
            kind,
            name,
            year,
            poster: custom_poster.or(poster_path),
        });
    }
    Ok(summaries)
}

/// 0.6.0 : acteurs d'un Titre (crédits TMDB, photos locales).
#[tauri::command]
pub fn get_title_cast(
    state: tauri::State<AppState>,
    title_id: i64,
) -> Result<Vec<crate::services::metadata::tmdb::TmdbCreditPerson>, String> {
    let conn = state.get_conn()?;
    let (tmdb_id, kind) = crate::db::repositories::title_repository::get_tmdb_id(&conn, title_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Titre sans identifiant TMDB (scan/enrichissement incomplet)".to_string())?;
    let settings = crate::services::metadata::tmdb::load_settings(&conn);
    if settings.api_key.is_empty() {
        return Ok(Vec::new());
    }
    let client = crate::services::metadata::tmdb::TmdbClient {
        api_key: settings.api_key,
        lang: settings.language,
    };
    Ok(client.fetch_title_cast(&kind, tmdb_id, &state.data_dir))
}

/// FONCTIONNALITÉ (correction manuelle de correspondance TMDB) :
/// candidats pour le sélecteur affiché quand le scan a retenu une
/// mauvaise source pour un Titre.
#[tauri::command]
pub fn search_tmdb_matches(
    state: tauri::State<AppState>,
    kind: String,
    query: String,
) -> Result<Vec<crate::services::metadata::tmdb::TmdbSearchCandidate>, String> {
    let conn = state.get_conn()?;
    let settings = crate::services::metadata::tmdb::load_settings(&conn);
    if settings.api_key.is_empty() {
        return Err("Clé API TMDB absente (Paramètres → Métadonnées).".to_string());
    }
    let client = crate::services::metadata::tmdb::TmdbClient {
        api_key: settings.api_key,
        lang: settings.language,
    };
    Ok(client.search_candidates(&kind, &query))
}

/// FONCTIONNALITÉ (correction manuelle de correspondance TMDB) : corrige
/// la correspondance d'un Titre à partir du `tmdb_id` choisi par
/// l'utilisateur dans `search_tmdb_matches` — réinitialise puis
/// réapplique tout ce qui vient du fournisseur (synopsis, genres,
/// casting, affiche/bannière, tmdb_id/imdb_id).
#[tauri::command]
pub fn rematch_title_tmdb(
    state: tauri::State<AppState>,
    title_id: i64,
    tmdb_id: i64,
) -> Result<(), String> {
    let conn = state.get_conn()?;
    let record = crate::db::repositories::title_repository::get(&conn, title_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Titre introuvable.".to_string())?;
    let settings = crate::services::metadata::tmdb::load_settings(&conn);
    if settings.api_key.is_empty() {
        return Err("Clé API TMDB absente (Paramètres → Métadonnées).".to_string());
    }
    let client = crate::services::metadata::tmdb::TmdbClient {
        api_key: settings.api_key,
        lang: settings.language,
    };
    client.apply_match(&conn, title_id, &record.kind, tmdb_id, &state.data_dir)
}

/// 0.6.0 : fiche personne TMDB.
#[tauri::command]
pub fn get_person(
    state: tauri::State<AppState>,
    person_id: i64,
) -> Result<crate::services::metadata::tmdb::TmdbPerson, String> {
    let conn = state.get_conn()?;
    let settings = crate::services::metadata::tmdb::load_settings(&conn);
    if settings.api_key.is_empty() {
        return Err("Clé API TMDB absente".to_string());
    }
    let client = crate::services::metadata::tmdb::TmdbClient {
        api_key: settings.api_key,
        lang: settings.language,
    };
    client
        .fetch_person(person_id, &state.data_dir)
        .ok_or_else(|| "Personne introuvable sur TMDB".to_string())
}

/// 0.6.0 : titres POSSÉDÉS dans lesquels la personne apparaît.
#[tauri::command]
pub fn list_person_titles(
    state: tauri::State<AppState>,
    person_id: i64,
) -> Result<Vec<TitleSummary>, String> {
    let conn = state.get_conn()?;
    let settings = crate::services::metadata::tmdb::load_settings(&conn);
    if settings.api_key.is_empty() {
        return Ok(Vec::new());
    }
    let client = crate::services::metadata::tmdb::TmdbClient {
        api_key: settings.api_key,
        lang: settings.language,
    };
    let credits = client.fetch_person_credits(person_id);
    let movie_ids: Vec<i64> = credits
        .iter()
        .filter(|(_, m)| m == "movie")
        .map(|(id, _)| *id)
        .collect();
    let tv_ids: Vec<i64> = credits
        .iter()
        .filter(|(_, m)| m != "movie")
        .map(|(id, _)| *id)
        .collect();
    let mut summaries = Vec::new();
    for (kind, ids) in [("movie", &movie_ids), ("series", &tv_ids)] {
        let rows = crate::db::repositories::title_repository::list_titles_by_tmdb_ids(
            &conn, kind, ids,
        )
        .map_err(|e| e.to_string())?;
        for (id, category_id, k, name, year, poster_path) in rows {
            let custom =
                crate::db::repositories::custom_image_repository::get(&conn, "title", id, "poster")
                    .map_err(|e| e.to_string())?;
            summaries.push(TitleSummary {
    id,
    category_id,
    kind: k,
    name,
    year: year.map(|y| y as i64), // Conversion explicite de i32 vers i64
    poster: custom.or(poster_path),
});
        }
    }
    Ok(summaries)
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TitlePosterCatalog {
    pub has_tmdb_id: bool,
    pub has_api_key: bool,
    pub tmdb_id: Option<i64>,
    pub posters: Vec<crate::services::metadata::tmdb::TmdbPosterOption>,
}

fn load_title_kind_tmdb(
    conn: &rusqlite::Connection,
    title_id: i64,
) -> Result<(String, Option<i64>), String> {
    use rusqlite::OptionalExtension;
    conn.query_row(
        "SELECT kind, tmdb_id FROM titles WHERE id = ?1",
        rusqlite::params![title_id],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?)),
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "Titre introuvable.".to_string())
}

/// Liste les affiches disponibles sur TMDB pour un Titre (Film, Série, Anime, Documentaire).
#[tauri::command]
pub fn list_title_tmdb_posters(
    state: tauri::State<AppState>,
    title_id: i64,
) -> Result<TitlePosterCatalog, String> {
    let conn = state.get_conn()?;
    let (kind, tmdb_id) = load_title_kind_tmdb(&conn, title_id)?;
    let settings = crate::services::metadata::tmdb::load_settings(&conn);
    drop(conn);
    let has_api_key = !settings.api_key.is_empty();
    let Some(tmdb) = tmdb_id else {
        return Ok(TitlePosterCatalog {
            has_tmdb_id: false,
            has_api_key,
            tmdb_id: None,
            posters: Vec::new(),
        });
    };
    if !has_api_key {
        return Ok(TitlePosterCatalog {
            has_tmdb_id: true,
            has_api_key: false,
            tmdb_id: Some(tmdb),
            posters: Vec::new(),
        });
    }
    let client = crate::services::metadata::tmdb::TmdbClient {
        api_key: settings.api_key,
        lang: settings.language,
    };
    let posters = client.fetch_poster_options(&kind, tmdb);
    Ok(TitlePosterCatalog {
        has_tmdb_id: true,
        has_api_key: true,
        tmdb_id: Some(tmdb),
        posters,
    })
}

fn validate_tmdb_file_path(file_path: &str) -> Result<(&str, &str), String> {
    let trimmed = file_path.trim();
    if !trimmed.starts_with('/')
        || trimmed.len() < 5
        || trimmed.len() > 128
        || trimmed.contains("..")
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'/' | b'.' | b'_' | b'-'))
    {
        return Err("Chemin d'affiche TMDB invalide.".to_string());
    }
    let ext = std::path::Path::new(trimmed)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| matches!(e.to_ascii_lowercase().as_str(), "jpg" | "jpeg" | "png" | "webp"))
        .unwrap_or("jpg");
    Ok((trimmed, ext))
}

fn short_path_hash(s: &str) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for b in s.bytes() {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

/// Télécharge l'affiche TMDB choisie dans `{data_dir}/images/titles/` et
/// l'enregistre comme affiche personnalisée du Titre (rafraîchissement instantané).
#[tauri::command]
pub fn set_title_tmdb_poster(
    state: tauri::State<AppState>,
    title_id: i64,
    file_path: String,
) -> Result<(), String> {
    let (clean_path, ext) = validate_tmdb_file_path(&file_path)?;
    {
        let conn = state.get_conn()?;
        let _ = load_title_kind_tmdb(&conn, title_id)?;
    }
    let url = format!("https://image.tmdb.org/t/p/w780{clean_path}");
    let suffix = format!("{:08x}", short_path_hash(clean_path) & 0xffff_ffff);
    let dest = std::path::Path::new(&state.data_dir)
        .join("images")
        .join("titles")
        .join(format!("{title_id}-poster-{suffix}.{ext}"));
    crate::services::metadata::tmdb::download_image_overwrite(&url, &dest)?;
    let dest_str = dest.to_string_lossy().to_string();
    title::set_custom_poster(&state.db_pool, title_id, Some(&dest_str))
}

fn trailer_override_setting_key(title_id: i64) -> String {
    format!("title_trailer_custom:{title_id}")
}

pub fn get_custom_trailer_key(conn: &rusqlite::Connection, title_id: i64) -> Option<String> {
    crate::db::repositories::settings_repository::get(conn, &trailer_override_setting_key(title_id))
        .ok()
        .flatten()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub fn extract_youtube_video_id(input: &str) -> Result<String, String> {
    let raw = input.trim();
    let is_valid_id = |s: &str| {
        s.len() == 11
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    if is_valid_id(raw) {
        return Ok(raw.to_string());
    }
    // Extrait l'identifiant d'une URL youtu.be/ID, youtube.com/watch?v=ID, /embed/ID, /shorts/ID.
    if let Some(after_v) = raw.split("v=").nth(1) {
        let candidate = after_v.split(&['&', '#', '/', '?'][..]).next().unwrap_or("");
        if is_valid_id(candidate) {
            return Ok(candidate.to_string());
        }
    }
    for marker in ["youtu.be/", "/embed/", "/shorts/", "/live/"] {
        if let Some(after) = raw.split(marker).nth(1) {
            let candidate = after.split(&['?', '&', '#', '/'][..]).next().unwrap_or("");
            if is_valid_id(candidate) {
                return Ok(candidate.to_string());
            }
        }
    }
    Err("Identifiant ou lien YouTube invalide (attendu : lien YouTube ou code vidéo de 11 caractères).".to_string())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct TitleTrailerCatalog {
    pub has_tmdb_id: bool,
    pub has_api_key: bool,
    pub selected_key: Option<String>,
    pub tmdb_options: Vec<crate::services::metadata::tmdb::TmdbTrailerOption>,
}

/// Liste le choix actuel et les bandes-annonces YouTube TMDB disponibles pour ce Titre.
#[tauri::command]
pub fn list_title_trailer_options(
    state: tauri::State<AppState>,
    title_id: i64,
) -> Result<TitleTrailerCatalog, String> {
    let conn = state.get_conn()?;
    let (kind, tmdb_id) = load_title_kind_tmdb(&conn, title_id)?;
    let selected_key = get_custom_trailer_key(&conn, title_id);
    let settings = crate::services::metadata::tmdb::load_settings(&conn);
    drop(conn);
    let has_api_key = !settings.api_key.is_empty();
    let tmdb_options = match (tmdb_id, has_api_key) {
        (Some(id), true) => {
            let client = crate::services::metadata::tmdb::TmdbClient {
                api_key: settings.api_key,
                lang: settings.language,
            };
            client.fetch_trailer_options(&kind, id)
        }
        _ => Vec::new(),
    };
    Ok(TitleTrailerCatalog {
        has_tmdb_id: tmdb_id.is_some(),
        has_api_key,
        selected_key,
        tmdb_options,
    })
}

/// Définit ou réinitialise (`None`) la bande-annonce YouTube choisie pour un Titre.
#[tauri::command]
pub fn set_title_trailer(
    state: tauri::State<AppState>,
    title_id: i64,
    youtube_key_or_url: Option<String>,
) -> Result<Option<String>, String> {
    let conn = state.get_conn()?;
    let _ = load_title_kind_tmdb(&conn, title_id)?;
    let key = trailer_override_setting_key(title_id);
    match youtube_key_or_url.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let id = extract_youtube_video_id(&raw)?;
            crate::db::repositories::settings_repository::set(&conn, &key, &id)
                .map_err(|e| e.to_string())?;
            Ok(Some(id))
        }
        None => {
            conn.execute(
                "DELETE FROM app_settings WHERE key = ?1",
                rusqlite::params![key],
            )
            .map_err(|e| e.to_string())?;
            Ok(None)
        }
    }
}