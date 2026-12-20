//! « Diffuser » — appel des commandes Tauri existantes depuis le serveur web.
//!
//! L'interface servie à la télé est la MÊME application que sur le PC : ses
//! appels `invoke(...)` arrivent ici en HTTP et sont rejoués sur la fenêtre
//! principale avec le mécanisme d'invocation interne de Tauri
//! (`WebviewWindow::on_message`, prévu pour les « custom invoke systems »).
//! Aucune commande n'est réécrite : on maintient seulement une LISTE BLANCHE
//! de noms. Tout ce qui n'y figure pas (administration, coffre privé, dossiers,
//! fenêtres, fichiers…) reste réservé au PC.
use serde_json::{json, Value};
use tauri::http::HeaderMap;
use tauri::ipc::{CallbackFn, InvokeBody, InvokeError, InvokeResponse, InvokeResponseBody};
use tauri::webview::InvokeRequest;
use tauri::{AppHandle, Manager};

/// Commandes autorisées pour un appareil appairé : consultation de la
/// bibliothèque, fiches, recherche, collections, listes personnelles et état
/// de visionnage du profil actif. (Lecture vidéo : patch 55.)
pub const ALLOWED_COMMANDS: &[&str] = &[
    // session / profil actif (lecture seule)
    "get_active_profile",
    "list_profiles",
    "get_profile_avatar",
    "get_app_status",
    // catégories et bibliothèques
    "list_categories",
    "list_libraries",
    "list_media_files",
    "get_media_file",
    // fiches, recherche, collections
    "get_home_hero",
    "get_person",
    "get_saga_status",
    "get_title_cast",
    "get_title_details",
    "list_collection_titles",
    "list_collections",
    "list_collections_for_title",
    "list_episodes",
    "list_person_titles",
    "list_recent_titles",
    "list_smart_collection_titles",
    "list_smart_collections",
    "list_titles_by_category",
    "search_facet_counts",
    "search_facets",
    "search_titles",
    // liste de suivi, notes, état « vu / en cours »
    "get_title_user_state",
    "list_title_user_states",
    "set_title_rating",
    "watchlist_add",
    "watchlist_list",
    "watchlist_remove",
    "watchlist_set_status",
    "get_title_resume_target",
    "get_playback_progress",
    // lecture : la progression et l'historique du profil actif (écriture de SES propres données)
    "save_playback_progress",
    "record_watch",
    "get_post_shader",
    "list_continue_watching",
    "list_similar_titles",
    // statistiques de visionnage (lecture seule)
    "get_watch_stats",
    "get_top_genres",
    "get_top_titles",
    "get_watch_sessions",
    "list_media_watch_states",
    "list_title_watch_states",
    "set_media_watch_status",
    "set_title_watch_status",
    "get_media_segment_context",
    // réglages d'affichage, audio & segments (lecture / lecteur)
    "get_backdrop_video_enabled",
    "get_home_backdrop",
    "get_home_backdrop_video",
    "get_quick_access_enabled",
    "get_title_trailer",
    "get_typography_settings",
    "get_player_settings",
    "get_episode_segments",
    "get_watch_thresholds",
    "get_audio_equalizer_state",
    "get_audio_spatialization_level",
    "get_audio_cinema_level",
    // bandes-annonces & qualités en ligne
    "player_find_trailer",
    "player_search_trailers",
    "player_list_qualities",
    "player_set_preferred_quality",
    // catégorie Lecture (consultation, pages, progression — sans gestion de dossiers)
    "reading_list_libraries",
    "reading_list_folders",
    "reading_list_books",
    "reading_get_book",
    "reading_get_page",
    "reading_get_page_batch",
    "reading_read_binary",
    "reading_save_book_meta",
    "reading_get_progress",
    "reading_list_progress_by_library",
    "reading_save_progress",
    "reading_list_continue",
    "reading_get_settings",
    "reading_save_settings",
    "reading_reset_progress",
    "reading_reset_all_progress",
    // télévision en direct (chaînes en lecture seule)
    "tv_list_channels",
    // AetherFy Vidéo & Musique (catalogue, recherche, playlists, résolution)
    "vaulttube_list_subscriptions",
    "vaulttube_list_videos",
    "vaulttube_list_playlists",
    "vaulttube_preview_videos",
    "vaulttube_search",
    "vaulttube_list_user_playlists",
    "vaulttube_list_user_playlist_items",
    "vaulttube_get_comments",
    "music_search",
    "music_artist_albums",
    "music_album_tracks",
    "music_search_playlists",
    "music_search_audiobooks",
    "music_resolve_track",
    "music_get_lyrics",
    // amis / activité (lecture seule)
    "list_friends",
    "get_friends_activity",
    "get_activity_visibility",
    "friends_list_remote",
    "friends_ping_all",
    "friends_fetch_catalog",
    "friends_list_requests",
];

/// Événements du logiciel relayés vers les appareils (via WebSocket).
pub const FORWARDED_EVENTS: &[&str] = &[
    "library:updated",
    "library:scan-complete",
    "library:scan-error",
    "library:metadata-matched",
    "library:auto-scan",
];

pub fn is_allowed(cmd: &str) -> bool {
    ALLOWED_COMMANDS.contains(&cmd)
}

/// Mots (dans un nom de champ) qui désignent un secret : un champ texte
/// correspondant n'est JAMAIS envoyé à un appareil. Les profils contiennent des
/// hash Argon2id (mot de passe / PIN de 4 à 8 chiffres, code de récupération)
/// qui se casseraient hors ligne : on garde seulement « il y en a un ».
const SECRET_FIELD_WORDS: &[&str] = &["password", "recovery", "secret", "token", "api_key", "apikey"];
const REDACTED: &str = "[masqué]";

pub fn redact_secrets(value: &mut Value) {
    match value {
        Value::Object(map) => {
            for (key, field) in map.iter_mut() {
                let lower = key.to_ascii_lowercase();
                if SECRET_FIELD_WORDS.iter().any(|w| lower.contains(w)) {
                    if field.is_string() {
                        *field = Value::String(REDACTED.to_string());
                    }
                    continue;
                }
                redact_secrets(field);
            }
        }
        Value::Array(items) => items.iter_mut().for_each(redact_secrets),
        _ => {}
    }
}

/// Retire des réponses ce qui ne doit jamais atteindre un appareil : la
/// catégorie « Privé » (le coffre n'est pas diffusé, la télé ne doit même pas
/// savoir qu'elle existe).
pub fn filter_response(cmd: &str, value: &mut Value) {
    if cmd == "list_categories" {
        if let Value::Array(items) = value {
            items.retain(|c| c.get("key").and_then(Value::as_str) != Some("private"));
        }
    }
}

/// Réponse JSON d'une commande prête à être envoyée à un appareil :
/// éléments interdits retirés, secrets masqués (texte → texte).
pub fn sanitize_json_text(cmd: &str, text: &str) -> String {
    match serde_json::from_str::<Value>(text) {
        Ok(mut value) => {
            filter_response(cmd, &mut value);
            redact_secrets(&mut value);
            value.to_string()
        }
        // Pas du JSON : on ne transmet rien plutôt que de risquer une fuite.
        Err(_) => "null".to_string(),
    }
}

/// Rejoue une commande Tauri avec ses arguments JSON (déjà validés comme
/// objet). Renvoie le corps de la réponse, ou l'erreur renvoyée par la commande.
pub async fn invoke(app: &AppHandle, cmd: &str, args: Value) -> Result<InvokeResponseBody, Value> {
    let window = app
        .get_webview_window("main")
        .ok_or_else(|| json!("Fenêtre principale indisponible."))?;
    let url = window.url().map_err(|e| json!(e.to_string()))?;
    let request = InvokeRequest {
        cmd: cmd.to_string(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url,
        body: InvokeBody::Json(args),
        headers: HeaderMap::new(),
        invoke_key: app.invoke_key().to_string(),
    };
    let (tx, rx) = tokio::sync::oneshot::channel::<InvokeResponse>();
    window.on_message(
        request,
        Box::new(move |_webview, _cmd, response, _callback, _error| {
            let _ = tx.send(response);
        }),
    );
    match rx.await {
        Ok(InvokeResponse::Ok(body)) => Ok(body),
        Ok(InvokeResponse::Err(InvokeError(value))) => Err(value),
        Err(_) => Err(json!("Commande interrompue.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Chaque nom de la liste blanche doit être une vraie commande enregistrée.
    #[test]
    fn every_allowed_command_is_registered_in_lib_rs() {
        let lib = include_str!("../lib.rs");
        for name in ALLOWED_COMMANDS {
            assert!(
                lib.contains(&format!("::{name},")),
                "commande « {name} » absente de generate_handler! dans lib.rs"
            );
        }
    }

    #[test]
    fn allowlist_has_no_duplicates() {
        let mut seen = std::collections::HashSet::new();
        for name in ALLOWED_COMMANDS {
            assert!(seen.insert(*name), "doublon : {name}");
        }
    }

    /// Garde-fou : aucune commande d'administration, de coffre privé, de
    /// fichier ou de fenêtre ne doit jamais entrer dans la liste blanche.
    #[test]
    fn allowlist_never_contains_admin_or_private_commands() {
        const FORBIDDEN_PREFIXES: &[&str] = &[
            "private_", "security_", "pick_", "create_", "delete_", "remove_",
            "add_", "scan_", "login_", "quick_login", "logout_", "setup_", "recover_",
            "admin_", "switch_", "rename_", "update_", "clear_", "save_", "remote_",
            "diffuser_", "share_", "nas_", "window_", "visualizer_",
            "detect_", "rematch_", "match_", "generate_", "change_",
            "reading_add_", "reading_remove_", "reading_create_", "reading_rename_", "reading_delete_",
            "tv_add_", "tv_remove_", "tv_import_",
            "vaulttube_add_", "vaulttube_remove_", "vaulttube_create_", "vaulttube_delete_",
            "vaulttube_download_", "vaulttube_auto_sync_", "vaulttube_sync_", "vaulttube_set_",
        ];
        // Commandes du lecteur autorisées (non destructives, sans contrôle de fenêtre PC).
        const ALLOWED_PLAYER_CMDS: &[&str] = &[
            "player_find_trailer",
            "player_search_trailers",
            "player_list_qualities",
            "player_set_preferred_quality",
        ];
        // Écritures légitimes d'un spectateur sur SES propres données de lecture/visionnage.
        const VIEWER_WRITES: &[&str] = &[
            "save_playback_progress",
            "reading_save_progress",
            "reading_save_settings",
            "reading_save_book_meta",
        ];
        for name in ALLOWED_COMMANDS {
            if VIEWER_WRITES.contains(name) {
                continue;
            }
            if name.starts_with("player_") {
                assert!(
                    ALLOWED_PLAYER_CMDS.contains(name),
                    "« {name} » ne devrait pas exposer de contrôle libmpv/PC sur Diffuser"
                );
                continue;
            }
            for prefix in FORBIDDEN_PREFIXES {
                assert!(
                    !name.starts_with(prefix),
                    "« {name} » ressemble à une commande sensible (préfixe {prefix})"
                );
            }
            assert!(!name.contains("private"), "« {name} » touche au coffre privé");
            assert!(!name.contains("_vault") && !name.starts_with("vault_"), "« {name} » touche au coffre");
        }
    }

    #[test]
    fn profile_hashes_never_reach_the_device() {
        let mut v = json!([{
            "id": 1, "name": "Admin", "auth_kind": "pin",
            "password_hash": "$argon2id$v=19$m=19456,t=2,p=1$abc$def",
            "recovery_code_hash": "$argon2id$v=19$x",
            "nested": { "api_key": "k-123", "session_token": "t", "title": "Dune" },
            "no_password": null
        }]);
        redact_secrets(&mut v);
        let text = v.to_string();
        assert!(!text.contains("argon2id"), "{text}");
        assert!(!text.contains("k-123") && !text.contains("\"t\""));
        assert_eq!(v[0]["password_hash"], REDACTED);
        assert_eq!(v[0]["no_password"], Value::Null, "l'absence de secret reste visible");
        assert_eq!(v[0]["auth_kind"], "pin");
        assert_eq!(v[0]["nested"]["title"], "Dune");
        assert_eq!(sanitize_json_text("x", "pas du json"), "null");
        assert!(!sanitize_json_text("x", r#"{"password_hash":"$argon2id$x"}"#).contains("argon2"));
    }

    #[test]
    fn private_category_is_hidden_from_devices() {
        let raw = r#"[{"id":1,"key":"movies","name":"Films"},{"id":9,"key":"private","name":"Privé"},{"id":2,"key":"series","name":"Séries"}]"#;
        let out: Value = serde_json::from_str(&sanitize_json_text("list_categories", raw)).unwrap();
        let keys: Vec<&str> = out.as_array().unwrap().iter().map(|c| c["key"].as_str().unwrap()).collect();
        assert_eq!(keys, vec!["movies", "series"]);
        // les autres commandes ne sont pas touchées par ce filtre
        let other: Value = serde_json::from_str(&sanitize_json_text("search_titles", raw)).unwrap();
        assert_eq!(other.as_array().unwrap().len(), 3);
    }

    #[test]
    fn is_allowed_matches_the_list() {
        assert!(is_allowed("list_libraries"));
        assert!(!is_allowed("delete_title"));
        assert!(!is_allowed("plugin:dialog|open"));
        assert!(!is_allowed(""));
    }
}
