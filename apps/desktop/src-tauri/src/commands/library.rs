//! Commandes de gestion des bibliothèques : de simples wrappers autour de
//! `domain::library`, `services::scanner`, `services::watcher` et
//! `services::metadata` — aucune règle métier ni SQL direct ici.

use crate::db::repositories::{
    category_repository, custom_image_repository,
    media_repository::{self, MediaFileRecord},
    title_repository,
};
use crate::domain::library::{self, FolderSummary, LibrarySummary};
use crate::services::episode_thumbnails;
use crate::services::metadata::MetadataService;
use crate::services::playback_engine::MpvFunctions;
use crate::services::{auto_scan, scanner, watcher};
use crate::state::AppState;
use serde::Serialize;
use std::collections::HashSet;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::{AppHandle, Emitter};

/// Épisodes dont la vignette locale a déjà échoué dans cette session : évite
/// de relancer TMDB + mpv/ffmpeg en boucle à chaque ouverture de la page Saison.
static FAILED_STILL_EPISODES: OnceLock<Mutex<HashSet<i64>>> = OnceLock::new();

fn failed_stills_set() -> &'static Mutex<HashSet<i64>> {
    FAILED_STILL_EPISODES.get_or_init(|| Mutex::new(HashSet::new()))
}

fn clear_failed_stills_cache() {
    if let Ok(mut guard) = failed_stills_set().lock() {
        guard.clear();
    }
}

#[tauri::command]
pub fn list_libraries(state: tauri::State<AppState>) -> Result<Vec<LibrarySummary>, String> {
    library::list_libraries(&state.db_pool)
}

#[tauri::command]
pub fn create_library(
    state: tauri::State<AppState>,
    name: String,
    category_id: i64,
    icon: Option<String>,
    accent_color: Option<String>,
) -> Result<i64, String> {
    library::create_library(
        &state.db_pool,
        &name,
        category_id,
        icon.as_deref(),
        accent_color.as_deref(),
    )
}

/// Supprime la bibliothèque et arrête de surveiller tous ses dossiers — il
/// faut récupérer leurs chemins avant la suppression en base (la
/// cascade `ON DELETE CASCADE` les aura sinon déjà effacés).
#[tauri::command]
pub fn delete_library(state: tauri::State<AppState>, library_id: i64) -> Result<(), String> {
    let folders = library::list_folders(&state.db_pool, library_id)?;
    library::delete_library(&state.db_pool, library_id)?;
    for folder in folders {
        state.watcher.unwatch(&folder.path);
    }
    Ok(())
}

#[tauri::command]
pub fn list_library_folders(
    state: tauri::State<AppState>,
    library_id: i64,
) -> Result<Vec<FolderSummary>, String> {
    library::list_folders(&state.db_pool, library_id)
}

/// Ouvre le sélecteur de dossier natif de l'OS et attend la réponse de
/// l'utilisateur. L'API du plugin est basée sur un callback ; on la relie à
/// un canal synchrone pour renvoyer un `Result` classique à l'appelant, en
/// s'appuyant sur le fait que Tauri exécute les commandes non-`async` sur un
/// pool de threads dédié (un `recv()` bloquant ici ne gèle donc pas
/// l'interface).
#[tauri::command]
pub fn pick_folder(app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = std::sync::mpsc::channel();
    app.dialog().file().pick_folder(move |result| {
        let _ = tx.send(result);
    });
    let picked = rx.recv().map_err(|e| e.to_string())?;
    Ok(picked.map(|path| path.to_string()))
}

#[tauri::command]
pub fn add_library_folder(
    app: AppHandle,
    state: tauri::State<AppState>,
    library_id: i64,
    path: String,
) -> Result<i64, String> {
    let folder_id = library::add_folder(&state.db_pool, library_id, &path)?;
    state.watcher.watch(&path);
    // Analyse immédiate du dossier qui vient d'être ajouté, pour ne pas
    // laisser la bibliothèque vide en attendant une action manuelle. Si un
    // scan est déjà en cours pour cette bibliothèque (cas rare), on ne
    // bloque pas l'ajout du dossier pour autant : il sera pris en compte au
    // prochain scan ou dès le premier événement du watcher sur ce dossier.
    if watcher::try_start(&state.scanning_libraries, library_id) {
        trigger_scan(
            app,
            state.db_pool.clone(),
            state.scanning_libraries.clone(),
            state.metadata_service.clone(),
            state.data_dir.clone(),
            state.playback_engine.handle().ok().map(|h| h.mpv_functions()),
            library_id,
        );
    }
    Ok(folder_id)
}

/// Retire le dossier et arrête de le surveiller (le chemin est renvoyé par
/// `remove_folder` avant suppression, voir `folder_repository::delete`).
#[tauri::command]
pub fn remove_library_folder(state: tauri::State<AppState>, folder_id: i64) -> Result<(), String> {
    if let Some(path) = library::remove_folder(&state.db_pool, folder_id)? {
        state.watcher.unwatch(&path);
    }
    Ok(())
}

#[tauri::command]
pub fn list_media_files(
    state: tauri::State<AppState>,
    library_id: i64,
) -> Result<Vec<MediaFileRecord>, String> {
    let conn = state.get_conn()?;
    media_repository::list_by_library(&conn, library_id).map_err(|e| e.to_string())
}

/// Un seul fichier par id — utilisé par les pages Titre/Épisode (Étape 4)
/// pour retrouver le chemin à lire à partir de `media_file_id`, sans que
/// `domain::title` ait à porter cette responsabilité (séparation entre
/// métadonnées de contenu et accès au fichier physique).
#[tauri::command]
pub fn get_media_file(
    state: tauri::State<AppState>,
    media_file_id: i64,
) -> Result<MediaFileRecord, String> {
    let conn = state.get_conn()?;
    media_repository::get(&conn, media_file_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Fichier média {media_file_id} introuvable"))
}

/// Déclenche un scan complet. Renvoie une erreur explicite plutôt que de
/// démarrer un second scan si un traitement est déjà en cours pour cette
/// bibliothèque (scan manuel précédent, ou lot d'événements du watcher) —
/// c'est une action utilisateur délibérée, elle mérite un retour clair
/// plutôt qu'un échec silencieux.
#[tauri::command]
pub fn scan_library(
    app: AppHandle,
    state: tauri::State<AppState>,
    library_id: i64,
) -> Result<(), String> {
    if !watcher::try_start(&state.scanning_libraries, library_id) {
        return Err("Un scan est déjà en cours pour cette bibliothèque.".to_string());
    }
    trigger_scan(
        app,
        state.db_pool.clone(),
        state.scanning_libraries.clone(),
        state.metadata_service.clone(),
        state.data_dir.clone(),
        state.playback_engine.handle().ok().map(|h| h.mpv_functions()),
        library_id,
    );
    Ok(())
}

/// 0.8.1 (patch 60) — scan déclenché par une PAGE DE CATÉGORIE.
///
/// C'est le seul déclencheur automatique désormais : le watcher ne fait que
/// marquer les bibliothèques « nouveautés en attente », et le scan global
/// de démarrage a disparu. Une catégorie jamais consultée ne provoque donc
/// aucun accès disque.
///
/// Portée : UNIQUEMENT les bibliothèques de `category_id`, et parmi elles
/// uniquement celles qui ont des nouveautés signalées — plus celles jamais
/// réconciliées dans cette session (rattrapage des fichiers ajoutés pendant
/// que le logiciel était fermé). `force` = bouton « Scanner » : toutes.
///
/// Les bibliothèques retenues sont scannées UNE PAR UNE dans un thread
/// dédié (`wait_until_free` entre chacune) : jamais deux pipelines
/// simultanés sur le même disque externe.
///
/// Renvoie les identifiants réservés (le frontend s'en sert pour savoir
/// qu'un scan a été lancé ; la progression arrive par `library:scan-progress`).
#[tauri::command]
pub fn scan_category_pending(
    app: AppHandle,
    state: tauri::State<AppState>,
    category_id: i64,
    force: bool,
) -> Result<Vec<i64>, String> {
    let conn = state.get_conn()?;
    // Interrupteur « Analyser automatiquement » coupé : un déclenchement
    // automatique ne fait RIEN et surtout ne CONSOMME PAS les drapeaux —
    // une réactivation retrouvera les nouveautés en attente. Le bouton
    // manuel (`force`) passe toujours outre.
    if !force && !auto_scan::is_enabled(&conn) {
        return Ok(Vec::new());
    }
    let targets = auto_scan::claim_category(&state.scan_activity, &conn, category_id, force);
    drop(conn);
    if targets.is_empty() {
        return Ok(Vec::new());
    }
    log::info!(
        "[auto-scan] catégorie {category_id} : {} bibliothèque(s) à scanner (force={force}).",
        targets.len()
    );
    let activity = state.scan_activity.clone();
    let queued = targets.clone();
    std::thread::spawn(move || {
        use crate::services::auto_scan::Launch;
        for library_id in queued {
            let mut attempts = 0;
            loop {
                match auto_scan::launch(&app, library_id, force) {
                    Launch::Started => {
                        // Sérialisation : on attend la fin de TOUTE la chaîne
                        // (scan → appariement → TMDB → vignettes → sonde)
                        // avant de passer à la bibliothèque suivante.
                        auto_scan::wait_until_free(&app, library_id);
                        break;
                    }
                    Launch::Busy => {
                        attempts += 1;
                        if attempts > 30 {
                            // Trop d'attente : on rend la main et on remet le
                            // drapeau pour la prochaine visite de la page.
                            auto_scan::mark_dirty(&activity, library_id);
                            break;
                        }
                        std::thread::sleep(auto_scan::AUTO_SCAN_RETRY);
                    }
                    Launch::Skipped(reason) => {
                        log::debug!("[auto-scan] bibliothèque {library_id} ignorée : {reason}");
                        break;
                    }
                }
            }
        }
    });
    Ok(targets)
}

/// Garde RAII : libère la réservation de la bibliothèque sur TOUS les
/// chemins de sortie du thread de scan, y compris en cas de panique — sans
/// elle, un incident pendant la chaîne laisserait la bibliothèque
/// « occupée » jusqu'au redémarrage.
struct ScanReservation(watcher::ScanningLibraries, i64);

impl Drop for ScanReservation {
    fn drop(&mut self) {
        watcher::finish(&self.0, self.1);
    }
}

/// Lance un scan dans un thread dédié et notifie le frontend par événement
/// une fois terminé — jamais sur le thread de la commande elle-même, pour
/// ne jamais bloquer l'interface le temps d'un parcours de disque.
///
/// Suppose que la bibliothèque a déjà été réservée via `watcher::try_start`
/// par l'appelant ; libère systématiquement la réservation à la fin, succès
/// ou échec.
///
/// Une fois le scan terminé avec succès, enchaîne dans le même thread
/// d'arrière-plan avec le Metadata Service (Étape 4, doc §6.3), puis avec
/// les vignettes d'épisodes : les nouveaux fichiers découverts sont
/// aussitôt rattachés à un Titre/Épisode ET illustrés d'une miniature.
#[derive(Debug, Clone, Serialize)]
struct ScanDiscoveryCard {
    id: i64,
    category_id: i64,
    kind: String,
    name: String,
    year: Option<i64>,
    rating: Option<f64>,
    poster: Option<String>,
    banner: Option<String>,
    description: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct ScanDiscoveriesPayload {
    library_id: i64,
    library_name: String,
    category_id: i64,
    category_key: String,
    category_name: String,
    total_added_files: u64,
    total_new_titles: usize,
    cards: Vec<ScanDiscoveryCard>,
}

const MAX_DISCOVERY_CARDS: usize = 8;

fn snapshot_library_title_ids(pool: &crate::db::DbPool, library_id: i64) -> HashSet<i64> {
    let mut ids = HashSet::new();
    let Ok(conn) = pool.get() else { return ids };
    let sql = "SELECT DISTINCT COALESCE(mf.title_id, e.title_id)
               FROM media_files mf
               LEFT JOIN episodes e ON e.id = mf.episode_id
               WHERE mf.library_id = ?1
                 AND COALESCE(mf.title_id, e.title_id) IS NOT NULL";
    if let Ok(mut stmt) = conn.prepare(sql) {
        if let Ok(rows) = stmt.query_map([library_id], |row| row.get::<_, i64>(0)) {
            for id in rows.flatten() {
                ids.insert(id);
            }
        }
    }
    ids
}

fn emit_scan_discoveries(
    app: &AppHandle,
    pool: &crate::db::DbPool,
    library_id: i64,
    before_ids: &HashSet<i64>,
    added_files: u64,
) {
    // Remarque : ne pas court-circuiter sur `added_files == 0` : quand
    // l'application est ouverte, `services::watcher::apply_batch` insère
    // déjà le fichier brut dans `media_files` avant le scan complet, ce qui
    // fait passer `scanner::scan_library` par `updated` (et non `added`).
    // La différence d'identifiants de titres avant/après `match_library_metadata`
    // reste fiable dans les deux cas (0 nouveau titre = différence vide).
    let after_ids = snapshot_library_title_ids(pool, library_id);
    let new_ids: Vec<i64> = after_ids.difference(before_ids).copied().collect();
    if new_ids.is_empty() {
        return;
    }
    let Ok(conn) = pool.get() else { return };
    let Ok(Some(lib)) = crate::db::repositories::library_repository::get(&conn, library_id) else {
        return;
    };
    let Some(category_id) = lib.category_id else { return };
    let Ok(Some(cat)) = category_repository::get(&conn, category_id) else {
        return;
    };
    let mut cards: Vec<ScanDiscoveryCard> = Vec::with_capacity(new_ids.len());
    for id in new_ids {
        let Ok(Some(rec)) = title_repository::get(&conn, id) else {
            continue;
        };
        let custom_poster = custom_image_repository::get(&conn, "title", id, "poster")
            .ok()
            .flatten();
        let custom_banner = custom_image_repository::get(&conn, "title", id, "banner")
            .ok()
            .flatten();
        cards.push(ScanDiscoveryCard {
            id: rec.id,
            category_id: rec.category_id,
            kind: rec.kind,
            name: rec.name,
            year: rec.year,
            rating: rec.rating,
            poster: custom_poster.or(rec.poster_path),
            banner: custom_banner.or(rec.banner_path),
            description: rec.description,
        });
    }
    if cards.is_empty() {
        return;
    }
    // Priorise les titres avec affiche puis les mieux notés et les plus récents.
    cards.sort_by(|a, b| {
        b.poster
            .is_some()
            .cmp(&a.poster.is_some())
            .then_with(|| {
                b.rating
                    .unwrap_or(0.0)
                    .total_cmp(&a.rating.unwrap_or(0.0))
            })
            .then_with(|| b.id.cmp(&a.id))
    });
    let total_new_titles = cards.len();
    cards.truncate(MAX_DISCOVERY_CARDS);
    let payload = ScanDiscoveriesPayload {
        library_id,
        library_name: lib.name,
        category_id,
        category_key: cat.key,
        category_name: cat.name,
        total_added_files: added_files.max(total_new_titles as u64),
        total_new_titles,
        cards,
    };
    log::info!(
        "[scan-booster] bibliothèque {library_id} ({}) : +{total_new_titles} nouveau(x) titre(s) émis.",
        payload.category_key
    );
    let _ = app.emit("library:scan-discoveries", payload);
}

pub(crate) fn trigger_scan(
    app: AppHandle,
    pool: crate::db::DbPool,
    scanning_libraries: watcher::ScanningLibraries,
    metadata_service: Arc<MetadataService>,
    data_dir: String,
    mpv_functions: Option<Arc<MpvFunctions>>,
    library_id: i64,
) {
    clear_failed_stills_cache();
    std::thread::spawn(move || {
        // La réservation couvre TOUTE la chaîne scan → appariement → TMDB →
        // vignettes → sonde. Avant, elle était libérée dès la fin du parcours
        // de fichiers : un second scan de la MÊME bibliothèque pouvait
        // démarrer pendant que le premier générait encore ses vignettes.
        let _reservation = ScanReservation(scanning_libraries.clone(), library_id);
        let before_title_ids = snapshot_library_title_ids(&pool, library_id);
        let result = scanner::scan_library(&pool, library_id, &app);
        match result {
            Ok(summary) => {
                let added_files = summary.added;
                let _ = app.emit("library:scan-complete", summary);
                match_library_metadata(
                    &app,
                    &pool,
                    &metadata_service,
                    library_id,
                    data_dir,
                    mpv_functions,
                );
                emit_scan_discoveries(&app, &pool, library_id, &before_title_ids, added_files);
                // Fin de TOUTE la chaîne : signal unique pour que le frontend
                // masque sa barre de progression.
                let _ = app.emit(
                    "library:scan-progress",
                    serde_json::json!({ "library_id": library_id, "phase": "done" }),
                );
            }
            Err(err) => {
                log::error!("Échec du scan de la bibliothèque {library_id} : {err}");
                let _ = app.emit("library:scan-error", err.to_string());
                let _ = app.emit(
                    "library:scan-progress",
                    serde_json::json!({ "library_id": library_id, "phase": "done" }),
                );
            }
        }
    });
}

/// Voir `trigger_scan` — appelée après chaque scan réussi, mais aussi
/// exposée telle quelle via la commande `match_library_metadata_command`
/// pour permettre de relancer l'appariement sans repasser par un scan
/// complet (ex. après l'ajout d'un futur fournisseur en ligne).
fn match_library_metadata(
    app: &AppHandle,
    pool: &crate::db::DbPool,
    metadata_service: &MetadataService,
    library_id: i64,
    data_dir: String,
    mpv_functions: Option<Arc<MpvFunctions>>,
) {
    let conn = match pool.get() {
        Ok(conn) => conn,
        Err(err) => {
            log::error!(
                "Connexion base de données indisponible pour l'appariement de métadonnées : {err}"
            );
            return;
        }
    };
    let library = match crate::db::repositories::library_repository::get(&conn, library_id) {
        Ok(Some(library)) => library,
        Ok(None) => {
            log::warn!("Bibliothèque {library_id} introuvable, appariement de métadonnées ignoré.");
            return;
        }
        Err(err) => {
            log::error!("Impossible de lire la bibliothèque {library_id} : {err}");
            return;
        }
    };
    // Libère explicitement cette connexion avant d'en reprendre une via
    // `metadata_service.match_library` (qui repioche dans le même pool).
    drop(conn);
    let Some(category_id) = library.category_id else {
        log::warn!("Bibliothèque {library_id} sans catégorie, appariement de métadonnées ignoré.");
        return;
    };
    // Phase 2 de la barre de progression : l'appariement est rapide mais pas
    // instantané sur les grosses bibliothèques — phase indéterminée.
    let _ = app.emit(
        "library:scan-progress",
        serde_json::json!({
            "library_id": library_id,
            "phase": "metadata",
            "processed": 0,
            "total": 0,
            "current": "",
        }),
    );
    match metadata_service.match_library(pool, library_id, category_id) {
        Ok(summary) => {
            let _ = app.emit("library:metadata-matched", summary);
            // Étape 7 : enrichissement TMDB (Titres sans tmdb_id), si
            // l'option est active et une clé présente — best-effort,
            // avant les vignettes.
            let auto = pool
                .get()
                .ok()
                .map(|conn| crate::services::metadata::tmdb::load_settings(&conn).auto_enrich)
                .unwrap_or(false);
            if auto {
                crate::services::metadata::tmdb::enrich_library(app, pool, &data_dir, library_id);
            }
            // Vignettes automatiques RÉSERVÉES aux catégories Séries et Anime.
            // Les Films n'ont pas d'épisodes ; les Documentaires à épisodes
            // sont explicitement exclus ; les vidéos privées ont leur propre
            // pipeline chiffré, traité séparément.
            let allowed = pool
                .get()
                .ok()
                .and_then(|conn| {
                    crate::db::repositories::category_repository::get(&conn, category_id)
                        .ok()
                        .flatten()
                })
                .map(|category| matches!(category.key.as_str(), "series" | "anime"))
                .unwrap_or(false);
            if allowed {
                // 0.8.1 (patch 62) : vignettes d'épisodes DEPUIS TMDB quand
                // l'enrichissement en ligne est disponible — une requête par
                // saison, zéro lecture du disque des médias. L'extraction
                // mpv locale ne reste que le filet de sécurité « pas de clé
                // TMDB » ; sinon elle est paresseuse, à l'ouverture de la
                // page Saison (voir `fetch_season_stills`).
                let online = pool
                    .get()
                    .ok()
                    .map(|conn| {
                        let settings = crate::services::metadata::tmdb::load_settings(&conn);
                        settings.auto_enrich && !settings.api_key.is_empty()
                    })
                    .unwrap_or(false);
                if online {
                    crate::services::metadata::tmdb::enrich_episode_stills(
                        app, pool, &data_dir, library_id,
                    );
                } else {
                    episode_thumbnails::generate_missing(
                        app,
                        pool,
                        &data_dir,
                        mpv_functions.clone(),
                        library_id,
                    );
                }
            }
            // Étape 7 (lot 2) : sonde technique (résolution/codec/langues/
            // sous-titres) des fichiers non sondés — TOUTES les catégories
            // publiques (Films compris), best-effort, avant le signal « done ».
            crate::services::media_probe::probe_missing(app, pool, mpv_functions, library_id);
        }
        Err(err) => {
            log::error!(
                "Échec de l'appariement de métadonnées pour la bibliothèque {library_id} : {err}"
            );
        }
    }
}

/// Relance explicitement l'appariement de métadonnées d'une bibliothèque,
/// sans repasser par un scan complet — utile après l'ajout d'un futur
/// fournisseur en ligne, ou pour retenter les fichiers restés orphelins.
#[tauri::command]
pub fn match_library_metadata_command(
    app: AppHandle,
    state: tauri::State<AppState>,
    library_id: i64,
) -> Result<(), String> {
    let metadata_service = state.metadata_service.clone();
    let pool = state.db_pool.clone();
    let data_dir = state.data_dir.clone();
    let mpv_functions = state.playback_engine.handle().ok().map(|h| h.mpv_functions());
    match_library_metadata(&app, &pool, &metadata_service, library_id, data_dir, mpv_functions);
    let _ = app.emit(
        "library:scan-progress",
        serde_json::json!({ "library_id": library_id, "phase": "done" }),
    );
    Ok(())
}

/// Relance manuellement la génération LOCALE des vignettes d'épisodes d'une
/// bibliothèque — rattrapage des fichiers scannés avant le patch 62 (leurs
/// épisodes ont `still_path` NULL) ou des échecs précédents. Depuis le
/// patch 62, le chemin nominal est TMDB ; cette commande reste l'outil de
/// rattrapage local explicite.
#[tauri::command]
pub fn generate_episode_thumbnails(
    app: AppHandle,
    state: tauri::State<AppState>,
    library_id: i64,
) -> Result<(), String> {
    clear_failed_stills_cache();
    let pool = state.db_pool.clone();
    let data_dir = state.data_dir.clone();
    let mpv_functions = state.playback_engine.handle().ok().map(|h| h.mpv_functions());
    std::thread::spawn(move || {
        episode_thumbnails::generate_missing(&app, &pool, &data_dir, mpv_functions, library_id);
    });
    Ok(())
}

/// 0.8.1 (patch 62, option B) — vignettes d'une Saison, à la demande :
/// 1) passe TMDB (UNE requête pour toute la saison, zéro lecture disque) ;
/// 2) secours local UNIQUEMENT pour les épisodes que TMDB n'a pas illustrés
///    (animes mal découpés, films compilations, titre non apparié).
///
/// Appelée à l'ouverture de la page de la Saison. Idempotente : si tous les
/// épisodes ont déjà une vignette, on sort sans réseau ni disque. Émet
/// `season:stills-updated` pour que la page se rafraîchisse.
#[tauri::command]
pub fn fetch_season_stills(
    app: AppHandle,
    state: tauri::State<AppState>,
    season_id: i64,
) -> Result<(), String> {
    let pool = state.db_pool.clone();
    let data_dir = state.data_dir.clone();
    let mpv_functions = state.playback_engine.handle().ok().map(|h| h.mpv_functions());
    std::thread::spawn(move || {
        use crate::db::repositories::{episode_repository, season_repository, title_repository};
        use crate::services::metadata::tmdb;
        let Ok(conn) = pool.get() else { return };
        let episodes = match episode_repository::list_by_season(&conn, season_id) {
            Ok(episodes) => episodes,
            Err(err) => {
                log::warn!("[vignettes] saison {season_id} illisible : {err}");
                return;
            }
        };
        let targets: Vec<(i64, i64)> = {
            let skipped = failed_stills_set()
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            episodes
                .iter()
                .filter(|e| {
                    e.still_path.as_deref().unwrap_or("").is_empty()
                        && !skipped.contains(&e.id)
                })
                .map(|e| (e.id, e.episode_number))
                .collect()
        };
        if targets.is_empty() {
            return; // idempotence : rien à faire, ni réseau ni disque
        }
        let Some(title_id) = episodes.first().map(|e| e.title_id) else { return };
        let season_number = season_repository::list_by_title(&conn, title_id)
            .ok()
            .and_then(|seasons| {
                seasons
                    .into_iter()
                    .find(|s| s.id == season_id)
                    .map(|s| s.season_number)
            });
        let online_ids = title_repository::get_tmdb_id(&conn, title_id).ok().flatten();
        let settings = tmdb::load_settings(&conn);
        let mut illustrated = 0u32;
        if !settings.api_key.is_empty() {
            if let (Some(season_number), Some((tmdb_id, kind))) = (season_number, online_ids) {
                if kind != "movie" {
                    let client = tmdb::TmdbClient {
                        api_key: settings.api_key,
                        lang: settings.language,
                    };
                    let dir = std::path::Path::new(&data_dir)
                        .join("thumbnails")
                        .join("episodes_tmdb");
                    let (ok, _ko) = tmdb::illustrate_season(
                        &conn,
                        &client,
                        &dir,
                        tmdb_id,
                        season_number,
                        &targets,
                    );
                    illustrated = ok;
                }
            }
        }
        // Libère la connexion avant le secours local, qui repioche dans le pool.
        drop(conn);
        if illustrated > 0 {
            let _ = app.emit(
                "season:stills-updated",
                serde_json::json!({ "season_id": season_id }),
            );
        }
        let (local, _failed, failed_ids) =
            episode_thumbnails::generate_for_season(&pool, &data_dir, mpv_functions, season_id);
        if !failed_ids.is_empty() {
            if let Ok(mut guard) = failed_stills_set().lock() {
                for eid in failed_ids {
                    guard.insert(eid);
                }
            }
        }
        if local > 0 {
            let _ = app.emit(
                "season:stills-updated",
                serde_json::json!({ "season_id": season_id }),
            );
        }
    });
    Ok(())
}