//! Commandes des paramètres applicatifs (Étape 7) : wrapper autour de
//! `services::metadata::tmdb` pour la section « Métadonnées en ligne ».
use crate::services::metadata::tmdb::{self, MetadataSettings};
use crate::services::playback_engine::{CinemaLevel, SpatialLevel};
use crate::state::AppState;

/// Scan automatique des bibliothèques (Films, Séries, Anime, Documentaires) quand de nouveaux
/// fichiers apparaissent dans leurs dossiers — activé par défaut (voir `services::auto_scan`).
#[tauri::command]
pub fn get_auto_scan_enabled(state: tauri::State<AppState>) -> Result<bool, String> {
    let conn = state.get_conn()?;
    Ok(crate::services::auto_scan::is_enabled(&conn))
}

#[tauri::command]
pub fn set_auto_scan_enabled(state: tauri::State<AppState>, enabled: bool) -> Result<(), String> {
    let conn = state.get_conn()?;
    crate::services::auto_scan::set_enabled(&conn, enabled).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn get_metadata_settings(state: tauri::State<AppState>) -> Result<MetadataSettings, String> {
    let conn = state.get_conn()?;
    Ok(tmdb::load_settings(&conn))
}

#[tauri::command]
pub fn save_metadata_settings(
    state: tauri::State<AppState>,
    settings: MetadataSettings,
) -> Result<(), String> {
    let conn = state.get_conn()?;
    tmdb::save_settings(&conn, &settings)
}

// ---- Amélioration audio — spatialisation (FONCTIONNALITÉ) ----------
//
// Réglage global, stocké dans `app_settings`. Quatre niveaux : off, light,
// medium, strong (voir `services::playback_engine::SpatialLevel`). L'effet
// est porté par le moteur : `set_audio_spatialization_level` l'applique tout
// de suite, puis le moteur le ré-applique avant chaque chargement ; au
// démarrage, `lib.rs` pousse le niveau persisté dans le moteur.
const AUDIO_SPATIALIZATION_LEVEL_KEY: &str = "audio_spatialization_level";
/// Ancien interrupteur on/off (avant les niveaux) — lu seulement pour migrer :
/// « 1 » correspondait au crossfeed par défaut, donc au niveau « light ».
const AUDIO_SPATIALIZATION_LEGACY_KEY: &str = "audio_spatialization_enabled";

/// Niveau persisté (avec migration de l'ancien réglage booléen).
pub fn read_audio_spatialization_level(conn: &rusqlite::Connection) -> SpatialLevel {
    use crate::db::repositories::settings_repository as settings;
    if let Some(level) = settings::get(conn, AUDIO_SPATIALIZATION_LEVEL_KEY)
        .ok()
        .flatten()
        .as_deref()
        .and_then(SpatialLevel::parse)
    {
        return level;
    }
    let legacy_on = settings::get(conn, AUDIO_SPATIALIZATION_LEGACY_KEY)
        .ok()
        .flatten()
        .as_deref()
        == Some("1");
    if legacy_on {
        SpatialLevel::Light
    } else {
        SpatialLevel::Off
    }
}

#[tauri::command]
pub fn get_audio_spatialization_level(state: tauri::State<AppState>) -> Result<String, String> {
    let conn = state.get_conn()?;
    Ok(read_audio_spatialization_level(&conn).key().to_string())
}

#[tauri::command]
pub fn set_audio_spatialization_level(
    state: tauri::State<AppState>,
    level: String,
) -> Result<(), String> {
    let parsed = SpatialLevel::parse(&level)
        .ok_or_else(|| format!("Niveau de spatialisation inconnu : {level}"))?;
    {
        let conn = state.get_conn()?;
        crate::db::repositories::settings_repository::set(
            &conn,
            AUDIO_SPATIALIZATION_LEVEL_KEY,
            parsed.key(),
        )
        .map_err(|e| e.to_string())?;
    }
    // Moteur indisponible (libmpv absente) : le réglage reste enregistré.
    match state.playback_engine.handle() {
        Ok(engine) => engine.set_spatial_level(parsed),
        Err(_) => Ok(()),
    }
}

// ---- Amélioration audio — ambiance cinéma (FONCTIONNALITÉ) ----------
//
// Même principe que la spatialisation : réglage global à quatre niveaux
// (off, light, medium, strong), porté par le moteur (une seule chaîne `af`
// combine spatialisation et cinéma) et poussé dans le moteur au démarrage.
const AUDIO_CINEMA_LEVEL_KEY: &str = "audio_cinema_level";

/// Niveau d'ambiance cinéma persisté (« off » par défaut).
pub fn read_audio_cinema_level(conn: &rusqlite::Connection) -> CinemaLevel {
    crate::db::repositories::settings_repository::get(conn, AUDIO_CINEMA_LEVEL_KEY)
        .ok()
        .flatten()
        .as_deref()
        .and_then(CinemaLevel::parse)
        .unwrap_or(CinemaLevel::Off)
}

#[tauri::command]
pub fn get_audio_cinema_level(state: tauri::State<AppState>) -> Result<String, String> {
    let conn = state.get_conn()?;
    Ok(read_audio_cinema_level(&conn).key().to_string())
}

#[tauri::command]
pub fn set_audio_cinema_level(state: tauri::State<AppState>, level: String) -> Result<(), String> {
    let parsed = CinemaLevel::parse(&level)
        .ok_or_else(|| format!("Niveau d'ambiance cinéma inconnu : {level}"))?;
    {
        let conn = state.get_conn()?;
        crate::db::repositories::settings_repository::set(
            &conn,
            AUDIO_CINEMA_LEVEL_KEY,
            parsed.key(),
        )
        .map_err(|e| e.to_string())?;
    }
    // Moteur indisponible (libmpv absente) : le réglage reste enregistré.
    match state.playback_engine.handle() {
        Ok(engine) => engine.set_cinema_level(parsed),
        Err(_) => Ok(()),
    }
}

// ---- Égaliseur audio 10 bandes + profils personnalisés ----------------

const AUDIO_EQ_STATE_KEY: &str = "audio_eq_state";
const AUDIO_EQ_PROFILES_KEY: &str = "audio_eq_custom_profiles";

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
pub struct EqualizerProfile {
    pub id: String,
    pub name: String,
    pub builtin: bool,
    pub config: crate::services::playback_engine::EqualizerFilterConfig,
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
struct PersistedEqState {
    active_profile_id: String,
    config: crate::services::playback_engine::EqualizerFilterConfig,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct EqualizerStatePayload {
    pub active_profile_id: String,
    pub config: crate::services::playback_engine::EqualizerFilterConfig,
    pub builtin_presets: Vec<EqualizerProfile>,
    pub custom_profiles: Vec<EqualizerProfile>,
}

fn builtin_eq_presets() -> Vec<EqualizerProfile> {
    use crate::services::playback_engine::EqualizerFilterConfig;
    vec![
        EqualizerProfile {
            id: "off".to_string(),
            name: "Désactivé".to_string(),
            builtin: true,
            config: EqualizerFilterConfig::default(),
        },
        EqualizerProfile {
            id: "general".to_string(),
            name: "Général".to_string(),
            builtin: true,
            config: EqualizerFilterConfig {
                enabled: true,
                bands: [0.0, 0.0, 1.0, 2.0, 0.0, -1.0, 0.0, -1.0, -2.0, 0.0],
                clarity: 6,
                ambience: 0,
                surround: 0,
                dynamic_boost: 5,
                bass_boost: 5,
            },
        },
        EqualizerProfile {
            id: "music".to_string(),
            name: "Musique".to_string(),
            builtin: true,
            config: EqualizerFilterConfig {
                enabled: true,
                bands: [3.0, 2.0, 0.5, -1.0, 0.0, 1.0, 2.5, 3.5, 3.0, 2.0],
                clarity: 7,
                ambience: 2,
                surround: 3,
                dynamic_boost: 4,
                bass_boost: 6,
            },
        },
        EqualizerProfile {
            id: "cinema".to_string(),
            name: "Cinéma".to_string(),
            builtin: true,
            config: EqualizerFilterConfig {
                enabled: true,
                bands: [4.0, 3.0, 1.0, 0.0, -0.5, 1.5, 2.0, 1.0, 0.0, 1.0],
                clarity: 5,
                ambience: 4,
                surround: 6,
                dynamic_boost: 6,
                bass_boost: 7,
            },
        },
        EqualizerProfile {
            id: "voice".to_string(),
            name: "Voix & Dialogues".to_string(),
            builtin: true,
            config: EqualizerFilterConfig {
                enabled: true,
                bands: [-2.0, -1.0, 0.0, 2.0, 3.5, 4.0, 3.0, 1.0, 0.0, -1.0],
                clarity: 8,
                ambience: 0,
                surround: 0,
                dynamic_boost: 7,
                bass_boost: 0,
            },
        },
        EqualizerProfile {
            id: "bass".to_string(),
            name: "Basses & Impact".to_string(),
            builtin: true,
            config: EqualizerFilterConfig {
                enabled: true,
                bands: [5.5, 4.5, 2.0, 0.0, -1.0, 0.0, 1.5, 2.5, 2.0, 1.0],
                clarity: 5,
                ambience: 1,
                surround: 2,
                dynamic_boost: 6,
                bass_boost: 9,
            },
        },
    ]
}

fn load_custom_eq_profiles(conn: &rusqlite::Connection) -> Vec<EqualizerProfile> {
    let raw = crate::db::repositories::settings_repository::get(conn, AUDIO_EQ_PROFILES_KEY)
        .ok()
        .flatten();
    let Some(json) = raw else {
        return Vec::new();
    };
    let mut profiles: Vec<EqualizerProfile> = serde_json::from_str(&json).unwrap_or_default();
    for p in &mut profiles {
        p.builtin = false;
        p.config = p.config.clone().sanitized();
    }
    profiles
}

fn save_custom_eq_profiles(
    conn: &rusqlite::Connection,
    profiles: &[EqualizerProfile],
) -> Result<(), String> {
    let json = serde_json::to_string(profiles).map_err(|e| e.to_string())?;
    crate::db::repositories::settings_repository::set(conn, AUDIO_EQ_PROFILES_KEY, &json)
        .map_err(|e| e.to_string())
}

pub fn read_audio_equalizer_config(
    conn: &rusqlite::Connection,
) -> crate::services::playback_engine::EqualizerFilterConfig {
    read_audio_equalizer_state(conn).config
}

fn read_audio_equalizer_state(conn: &rusqlite::Connection) -> EqualizerStatePayload {
    let builtin_presets = builtin_eq_presets();
    let custom_profiles = load_custom_eq_profiles(conn);
    let persisted = crate::db::repositories::settings_repository::get(conn, AUDIO_EQ_STATE_KEY)
        .ok()
        .flatten()
        .and_then(|json| serde_json::from_str::<PersistedEqState>(&json).ok());
    let (active_profile_id, config) = match persisted {
        Some(st) => (st.active_profile_id, st.config.sanitized()),
        None => (
            "off".to_string(),
            crate::services::playback_engine::EqualizerFilterConfig::default(),
        ),
    };
    EqualizerStatePayload {
        active_profile_id,
        config,
        builtin_presets,
        custom_profiles,
    }
}

fn push_eq_to_engine_and_emit(
    app: &tauri::AppHandle,
    state: &crate::state::AppState,
    payload: &EqualizerStatePayload,
) {
    use tauri::Emitter;
    if let Ok(engine) = state.playback_engine.handle() {
        if let Err(err) = engine.set_equalizer(payload.config.clone()) {
            log::warn!("[equalizer] filtre non appliqué : {err}");
        }
    }
    let _ = app.emit("audio:equalizer-changed", payload);
}

#[tauri::command]
pub fn get_audio_equalizer_state(
    state: tauri::State<AppState>,
) -> Result<EqualizerStatePayload, String> {
    let conn = state.get_conn()?;
    Ok(read_audio_equalizer_state(&conn))
}

#[tauri::command]
pub fn apply_audio_equalizer(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
    active_profile_id: String,
    config: crate::services::playback_engine::EqualizerFilterConfig,
) -> Result<EqualizerStatePayload, String> {
    let clean = config.sanitized();
    let persisted = PersistedEqState {
        active_profile_id: if active_profile_id.trim().is_empty() {
            "custom".to_string()
        } else {
            active_profile_id.trim().to_string()
        },
        config: clean,
    };
    let payload = {
        let conn = state.get_conn()?;
        let json = serde_json::to_string(&persisted).map_err(|e| e.to_string())?;
        crate::db::repositories::settings_repository::set(&conn, AUDIO_EQ_STATE_KEY, &json)
            .map_err(|e| e.to_string())?;
        read_audio_equalizer_state(&conn)
    };
    push_eq_to_engine_and_emit(&app, &state, &payload);
    Ok(payload)
}

#[tauri::command]
pub fn select_audio_equalizer_profile(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
    profile_id: String,
) -> Result<EqualizerStatePayload, String> {
    let payload = {
        let conn = state.get_conn()?;
        let builtins = builtin_eq_presets();
        let customs = load_custom_eq_profiles(&conn);
        let found = builtins
            .into_iter()
            .chain(customs)
            .find(|p| p.id == profile_id)
            .ok_or_else(|| format!("Profil d'égaliseur introuvable : {profile_id}"))?;
        let persisted = PersistedEqState {
            active_profile_id: found.id,
            config: found.config.sanitized(),
        };
        let json = serde_json::to_string(&persisted).map_err(|e| e.to_string())?;
        crate::db::repositories::settings_repository::set(&conn, AUDIO_EQ_STATE_KEY, &json)
            .map_err(|e| e.to_string())?;
        read_audio_equalizer_state(&conn)
    };
    push_eq_to_engine_and_emit(&app, &state, &payload);
    Ok(payload)
}

#[tauri::command]
pub fn save_audio_equalizer_profile(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
    name: String,
    config: crate::services::playback_engine::EqualizerFilterConfig,
    overwrite_id: Option<String>,
) -> Result<EqualizerStatePayload, String> {
    let clean_name = name.trim().to_string();
    if clean_name.is_empty() {
        return Err("Le nom du profil est obligatoire.".to_string());
    }
    let clean_cfg = config.sanitized();
    let payload = {
        let conn = state.get_conn()?;
        let mut customs = load_custom_eq_profiles(&conn);
        let id = match overwrite_id.filter(|id| !id.trim().is_empty()) {
            Some(existing_id) => {
                if let Some(target) = customs.iter_mut().find(|p| p.id == existing_id) {
                    target.name = clean_name;
                    target.config = clean_cfg.clone();
                } else {
                    customs.push(EqualizerProfile {
                        id: existing_id.clone(),
                        name: clean_name,
                        builtin: false,
                        config: clean_cfg.clone(),
                    });
                }
                existing_id
            }
            None => {
                let new_id = format!("custom-{}", chrono::Utc::now().timestamp_millis());
                customs.push(EqualizerProfile {
                    id: new_id.clone(),
                    name: clean_name,
                    builtin: false,
                    config: clean_cfg.clone(),
                });
                new_id
            }
        };
        save_custom_eq_profiles(&conn, &customs)?;
        let persisted = PersistedEqState {
            active_profile_id: id,
            config: clean_cfg,
        };
        let json = serde_json::to_string(&persisted).map_err(|e| e.to_string())?;
        crate::db::repositories::settings_repository::set(&conn, AUDIO_EQ_STATE_KEY, &json)
            .map_err(|e| e.to_string())?;
        read_audio_equalizer_state(&conn)
    };
    push_eq_to_engine_and_emit(&app, &state, &payload);
    Ok(payload)
}

#[tauri::command]
pub fn delete_audio_equalizer_profile(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
    profile_id: String,
) -> Result<EqualizerStatePayload, String> {
    let payload = {
        let conn = state.get_conn()?;
        let mut customs = load_custom_eq_profiles(&conn);
        let before = customs.len();
        customs.retain(|p| p.id != profile_id);
        if customs.len() == before {
            return Err("Profil personnalisé introuvable.".to_string());
        }
        save_custom_eq_profiles(&conn, &customs)?;
        let current = read_audio_equalizer_state(&conn);
        if current.active_profile_id == profile_id {
            let persisted = PersistedEqState {
                active_profile_id: "custom".to_string(),
                config: current.config,
            };
            let json = serde_json::to_string(&persisted).map_err(|e| e.to_string())?;
            crate::db::repositories::settings_repository::set(&conn, AUDIO_EQ_STATE_KEY, &json)
                .map_err(|e| e.to_string())?;
        }
        read_audio_equalizer_state(&conn)
    };
    push_eq_to_engine_and_emit(&app, &state, &payload);
    Ok(payload)
}

// ---- Accès rapide (FONCTIONNALITÉ) --------------------------------
//
// Un profil protégé par mot de passe peut, si ce réglage est activé,
// être ouvert d'un simple clic depuis l'écran de connexion (voir
// `commands::auth::quick_login_profile`). Réglage global (pas par
// profil pour l'instant), stocké dans `app_settings` (non sensible :
// c'est un booléen d'activation, jamais un secret).
//
// N'affecte JAMAIS le Coffre privé, qui dérive sa propre clé de
// chiffrement à partir d'une phrase secrète distincte (voir
// `security::vault`/`security::kdf`) — l'Accès rapide contourne
// uniquement la porte de connexion de PROFIL, pas le chiffrement du
// Coffre.
const QUICK_ACCESS_KEY: &str = "quick_access_enabled";

/// Lisible AVANT connexion — l'écran de login en a besoin pour savoir
/// s'il doit proposer un clic direct sur le profil ou exiger le mot de
/// passe. N'expose rien de sensible (un simple booléen).
#[tauri::command]
pub fn get_quick_access_enabled(state: tauri::State<AppState>) -> Result<bool, String> {
    let conn = state.get_conn()?;
    Ok(
        crate::db::repositories::settings_repository::get(&conn, QUICK_ACCESS_KEY)
            .map_err(|e| e.to_string())?
            .as_deref()
            == Some("1"),
    )
}

/// Modifiable UNIQUEMENT depuis un profil déjà connecté
/// (`read_active_profile_id` échoue sinon) : jamais depuis l'écran de
/// login lui-même, pour qu'un simple accès physique à l'écran de
/// verrouillage ne suffise pas à l'activer soi-même — conformément à la
/// demande (« activable/désactivable uniquement depuis les paramètres
/// utilisateur »).
#[tauri::command]
pub fn set_quick_access_enabled(
    state: tauri::State<AppState>,
    enabled: bool,
) -> Result<(), String> {
    state.read_active_profile_id()?;
    let conn = state.get_conn()?;
    crate::db::repositories::settings_repository::set(
        &conn,
        QUICK_ACCESS_KEY,
        if enabled { "1" } else { "0" },
    )
    .map_err(|e| e.to_string())
}

// ---- Fond d'Accueil personnalisé (0.3.0) -------------------------

/// Fond d'Accueil (0.3.0) : même pattern que l'avatar de profil —
/// image envoyée en bytes, copiée dans app_data/backdrops/, référence
/// dans app_settings (clé "home_backdrop").
#[tauri::command]
pub fn set_home_backdrop(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::state::AppState>,
    file_name: String,
    bytes: Vec<u8>,
) -> Result<(), String> {
    use tauri::Manager;
    if bytes.is_empty() || bytes.len() > 25 * 1024 * 1024 {
        return Err("Image invalide (taille attendue : entre 1 o et 25 Mo).".to_string());
    }
    let ext = std::path::Path::new(&file_name)
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .filter(|e| matches!(e.as_str(), "png" | "jpg" | "jpeg" | "webp"))
        .unwrap_or_else(|| "jpg".to_string());
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("backdrops");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = dir.join(format!("home_backdrop.{ext}"));
    std::fs::write(&target, bytes).map_err(|e| e.to_string())?;
    let conn = state.get_conn()?;
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        rusqlite::params!["home_backdrop", target.to_string_lossy()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Fond d'Accueil (0.3.0) : lit le chemin du fond personnalisé.
#[tauri::command]
pub fn get_home_backdrop(
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<Option<String>, String> {
    use rusqlite::OptionalExtension;
    let conn = state.get_conn()?;
    conn.query_row(
        "SELECT value FROM app_settings WHERE key = ?1",
        rusqlite::params!["home_backdrop"],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

/// Fond d'Accueil (0.3.0) : retire le fond personnalisé (fichier + référence).
#[tauri::command]
pub fn clear_home_backdrop(
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<(), String> {
    use rusqlite::OptionalExtension;
    let conn = state.get_conn()?;
    let existing: Option<String> = conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            rusqlite::params!["home_backdrop"],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(path) = existing {
        let _ = std::fs::remove_file(path);
    }
    conn.execute(
        "DELETE FROM app_settings WHERE key = ?1",
        rusqlite::params!["home_backdrop"],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

// ---- Fond animé (FONCTIONNALITÉ) -----------------------------------
//
// Même principe que le fond d'Accueil ci-dessus (fichier copié dans
// `<données app>/backdrops/`, chemin retenu dans `app_settings`), mais
// pour une VIDÉO qui remplace le fond image partout où `AppBackdrop`
// est affiché (voir components/AppBackdrop.tsx — déjà une couche
// globale, derrière toute l'appli) quand le réglage
// `backdrop_video_enabled` est actif. Vidéo choisie via le sélecteur de
// fichier NATIF (`@tauri-apps/plugin-dialog`, déjà utilisé ailleurs
// dans l'app) plutôt qu'un `<input type="file">` + lecture en octets :
// une vidéo peut peser plusieurs dizaines de Mo, la transférer via l'IPC
// Tauri (JSON) serait lent et gonflerait sa taille en mémoire pour rien
// — le chemin choisi est copié directement sur disque côté Rust.
#[tauri::command]
pub fn set_home_backdrop_video(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::state::AppState>,
    source_path: String,
) -> Result<(), String> {
    use tauri::Manager;
    let src = std::path::Path::new(&source_path);
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .filter(|e| matches!(e.as_str(), "mp4" | "webm"))
        .ok_or_else(|| "Format vidéo non pris en charge (utilisez .mp4 ou .webm).".to_string())?;
    let metadata = std::fs::metadata(src).map_err(|e| e.to_string())?;
    // 300 Mo : un fond en boucle, pas un film — si votre fichier dépasse
    // cette limite, dites-le, c'est un chiffre choisi arbitrairement et
    // facilement ajustable.
    const MAX_VIDEO_BYTES: u64 = 300 * 1024 * 1024;
    if metadata.len() == 0 || metadata.len() > MAX_VIDEO_BYTES {
        return Err("Vidéo invalide (taille attendue : entre 1 o et 300 Mo).".to_string());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("backdrops");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let target = dir.join(format!("home_backdrop_video.{ext}"));
    std::fs::copy(src, &target).map_err(|e| e.to_string())?;
    let conn = state.get_conn()?;
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        rusqlite::params!["home_backdrop_video", target.to_string_lossy().to_string()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_home_backdrop_video(
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<Option<String>, String> {
    use rusqlite::OptionalExtension;
    let conn = state.get_conn()?;
    conn.query_row(
        "SELECT value FROM app_settings WHERE key = ?1",
        rusqlite::params!["home_backdrop_video"],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_home_backdrop_video(
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<(), String> {
    use rusqlite::OptionalExtension;
    let conn = state.get_conn()?;
    let existing: Option<String> = conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            rusqlite::params!["home_backdrop_video"],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(path) = existing {
        let _ = std::fs::remove_file(path);
    }
    conn.execute(
        "DELETE FROM app_settings WHERE key = ?1",
        rusqlite::params!["home_backdrop_video"],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

/// Réglage global : quand actif, `AppBackdrop` affiche la vidéo au lieu
/// de l'image (le fond vidéo remplace le fond image partout — c'est LE
/// fond par défaut du logiciel tant qu'il est activé). Un futur réglage
/// pourra affiner, page par page, lequel des deux s'applique — pas
/// nécessaire pour cette première version.
///
/// ACTIVÉ PAR DÉFAUT : seul un « 0 » explicitement enregistré (case décochée
/// par l'utilisateur) le désactive ; absence de valeur = activé.
#[tauri::command]
pub fn get_backdrop_video_enabled(state: tauri::State<AppState>) -> Result<bool, String> {
    let conn = state.get_conn()?;
    Ok(
        crate::db::repositories::settings_repository::get(&conn, "backdrop_video_enabled")
            .map_err(|e| e.to_string())?
            .as_deref()
            != Some("0"),
    )
}

#[tauri::command]
pub fn set_backdrop_video_enabled(
    state: tauri::State<AppState>,
    enabled: bool,
) -> Result<(), String> {
    let conn = state.get_conn()?;
    crate::db::repositories::settings_repository::set(
        &conn,
        "backdrop_video_enabled",
        if enabled { "1" } else { "0" },
    )
    .map_err(|e| e.to_string())
}

/// Bande-annonce d'un Titre (0.3.0) : liste de clés YouTube des trailers
/// officiels via TMDB (triés par priorité) — le frontend essaiera la
/// première, puis la suivante en cas d'erreur (fallback automatique).
/// Liste vide si pas de clé TMDB, pas de tmdb_id, pas de trailer
/// ou pas de réseau.
#[tauri::command]
pub fn get_title_trailer(
    state: tauri::State<'_, crate::state::AppState>,
    title_id: i64,
) -> Result<Vec<String>, String> {
    use rusqlite::OptionalExtension;
    let conn = state.get_conn()?;
    let custom_key = crate::commands::title::get_custom_trailer_key(&conn, title_id);
    let (kind, tmdb_id): (String, Option<i64>) = conn
        .query_row(
            "SELECT kind, tmdb_id FROM titles WHERE id = ?1",
            rusqlite::params![title_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Titre introuvable.".to_string())?;
    log::info!("[trailer] title {title_id} kind={kind} tmdb_id={tmdb_id:?} custom={custom_key:?}");
    let mut keys = Vec::new();
    if let Some(ref custom) = custom_key {
        keys.push(custom.clone());
    }
    let Some(tmdb_id) = tmdb_id else {
        return Ok(keys);
    };
    let settings = crate::services::metadata::tmdb::load_settings(&conn);
    if settings.api_key.is_empty() {
        return Ok(keys);
    }
    let client = crate::services::metadata::tmdb::TmdbClient {
        api_key: settings.api_key,
        lang: settings.language,
    };
    for key in client.fetch_trailer_keys(&kind, tmdb_id) {
        if !keys.contains(&key) {
            keys.push(key);
        }
    }
    log::info!("[trailer] {} clé(s) YouTube renvoyée(s)", keys.len());
    Ok(keys)
}

// ---- Typographie personnalisée (0.5.4) ---------------------------

/// 0.5.4 — typographie personnalisée (4 familles remplaçables :
/// display / ui / body / mono), persistée dans app_settings.
/// ⚠️ UNE SEULE définition de chaque commande : le doublon précédent
/// (copie collée deux fois) provoquait E0428 + E0433.
#[tauri::command]
pub fn get_typography_settings(
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<serde_json::Value, String> {
    let conn = state.db_pool.get().map_err(|e| e.to_string())?;
    let get = |key: &str, default: &str| -> String {
        crate::db::repositories::settings_repository::get(&conn, key)
            .ok()
            .flatten()
            .unwrap_or_else(|| default.to_string())
    };
    Ok(serde_json::json!({
        "display": get("typography_display", "Panchang"),
        "ui": get("typography_ui", "Panchang"),
        "body": get("typography_body", "Space Grotesk"),
        "mono": get("typography_mono", "Space Grotesk"),
    }))
}

#[tauri::command]
pub fn save_typography_settings(
    state: tauri::State<'_, crate::state::AppState>,
    display: String,
    ui: String,
    body: String,
    mono: String,
) -> Result<(), String> {
    let conn = state.db_pool.get().map_err(|e| e.to_string())?;
    let set = |key: &str, value: &str| -> Result<(), String> {
        crate::db::repositories::settings_repository::set(&conn, key, value)
            .map_err(|e| e.to_string())
    };
    set("typography_display", &display)?;
    set("typography_ui", &ui)?;
    set("typography_body", &body)?;
    set("typography_mono", &mono)
}