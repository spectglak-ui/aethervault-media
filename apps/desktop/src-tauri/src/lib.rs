//! AetherVault Media — bibliothèque applicative principale.
//!
//! Ce module assemble les différentes couches du socle (base de données,
//! journalisation, commandes exposées au frontend) et démarre l'application
//! Tauri. La logique métier détaillée (bibliothèques, lecteur, profils...)
//! sera ajoutée dans les étapes suivantes, dans des modules dédiés sous
//! `domain/` et `services/`, sans modifier la structure de ce point d'entrée.
mod commands;
mod db;
mod diffuser;
mod domain;
mod remote;
mod security;
mod services;
mod state;
mod updater;

use state::AppState;
use tauri::Manager;
use tauri_plugin_log::{Target, TargetKind};

/// Affiche une erreur de démarrage FATALE dans une boîte de dialogue (puis quitte
/// quand l'utilisateur la ferme) : sans cela, l'application — sans console en
/// version installée — se fermait sans le moindre message.
fn show_fatal_startup_error(handle: &tauri::AppHandle, what: &str, err: &dyn std::fmt::Display) {
    log::error!("Démarrage impossible — {what} : {err}");
    if let Some(window) = handle.get_webview_window("main") {
        let _ = window.hide();
    }
    let log_dir = handle
        .path()
        .app_log_dir()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "(introuvable)".to_string());
    let message = format!(
        "AetherVault Media ne peut pas démarrer.\n\n{what} a échoué :\n{err}\n\nLe détail est enregistré dans le dossier de journaux :\n{log_dir}"
    );
    let handle = handle.clone();
    // `blocking_show` ne doit pas tourner sur le fil principal (qui affiche la boîte).
    std::thread::spawn(move || {
        use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
        handle
            .dialog()
            .message(message)
            .title("AetherVault Media — démarrage impossible")
            .kind(MessageDialogKind::Error)
            .blocking_show();
        // Sortie immédiate : la base n'est pas prête, aucun gestionnaire d'arrêt
        // de l'application (qui consulterait l'état) ne doit s'exécuter.
        std::process::exit(1);
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // 0.7.9 : une panique au démarrage faisait disparaître l'application sans
    // aucune trace (pas de console en version installée). Elle est désormais
    // écrite dans le journal (dossier de journaux de l'application) avant que le
    // gestionnaire par défaut ne s'exécute.
    let default_panic_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("PANIQUE : {info}");
        default_panic_hook(info);
    }));

    tauri::Builder::default()
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir { file_name: None }),
                ])
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        // 0.8.x — télécommande mobile : manager du serveur local (axum + WS).
        .manage(remote::RemoteManager::default())
        // 0.8.x — Diffuser : manager du serveur web (interface vers télé / navigateur).
        .manage(diffuser::DiffuserManager::default())
        // Tunnels HTTPS intégrés (`cloudflared` Quick Tunnel) pour streaming à distance.
        .manage(services::tunnel::TunnelManager::default())
        // Gestionnaire des téléchargements sur disque pour Torrent fournisseurs.
        .manage(services::torrent_providers::TorrentDownloadManager::default())
        // Piste B — serveur loopback 127.0.0.1 pour lecture vidéo GPU <video> + remux HLS.
        .manage(services::local_media_server::LocalMediaManager::default())
        .on_window_event(|window, event| {
            // Fermer la fenêtre principale met fin à tout processus/WebView2 secondaire
            // afin qu'aucune instance fantôme ne reste résidente en mémoire.
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                if let Some(tunnel) = window.try_state::<services::tunnel::TunnelManager>() {
                    tunnel.stop_all();
                }
                if let Some(state) = window.try_state::<AppState>() {
                    state.persist_and_lock_vault();
                    if let Ok(engine) = state.playback_engine.handle() {
                        let _ = engine.stop();
                    }
                }
                if let Some(local) = window.try_state::<services::local_media_server::LocalMediaManager>() {
                    if let Ok(guard) = local.0.try_lock() {
                        if let Some(server) = guard.as_ref() {
                            server.shutdown();
                        }
                    }
                }
                window.app_handle().exit(0);
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            // Répertoire de données de l'application (ex. %APPDATA%\com.aethervault.media
            // sous Windows), fourni par Tauri de façon standard par OS.
            let data_dir = handle
                .path()
                .app_data_dir()
                .expect("impossible de résoudre le répertoire de données de l'application");
            std::fs::create_dir_all(&data_dir)
                .expect("impossible de créer le répertoire de données");
            // Applique les éventuelles mises à jour runtime en attente (ex. libmpv)
            // et enregistre `data_dir/bin` avant tout chargement FFI.
            services::platform::init(&data_dir);
            // Privacy/Security Manager (Étape 6a, architecture A2, doc §6.4
            // bis) : nettoie un éventuel fichier de travail resté sur disque
            // après un arrêt brutal pendant un déverrouillage/une
            // persistance du coffre privé.
            security::vault::cleanup_stale_temp_file(&data_dir);
            let database_path = data_dir.join("aethervault.db");
            let pool = db::init_pool(&database_path)
                .expect("impossible d'initialiser le pool de connexions SQLite");
            // 0.7.9 : toute la préparation de la base (tables VaultTube hors
            // migrations, tables Lecture, migrations, données par défaut,
            // catégorie Lecture) vit dans `db::startup::prepare_database`, testée
            // sur une base NEUVE. Avant, la catégorie Lecture était créée AVANT les
            // migrations alors qu'elle a besoin de la table `categories` : plantage
            // silencieux à la toute première installation (profil Windows neuf).
            if let Err(err) = db::startup::prepare_database(&pool) {
                show_fatal_startup_error(&handle, "La préparation de la base de données", &err);
                return Ok(());
            }
            let log_dir = handle
                .path()
                .app_log_dir()
                .expect("impossible de résoudre le répertoire de logs");
            log::info!(
                "AetherVault Media démarre — base de données : {:?}",
                database_path
            );
            // 0.3.0+ : fenêtre ajustée bord-à-bord à la zone de travail (bords de l'écran
            // + barre des tâches respectés au pixel près, sans état « maximisé » DWM).
            if let Some(window) = app.get_webview_window("main") {
                let _ = commands::window::snap_window_to_work_area(&window);
            }
                        let scanning_libraries = std::sync::Arc::new(std::sync::Mutex::new(
                std::collections::HashSet::new(),
            ));
            // 0.8.1 (patch 60) : registre des nouveautés en attente, partagé
            // entre le watcher (qui MARQUE) et les pages de catégorie (qui
            // DÉCLENCHENT). Plus aucun scan global au démarrage : les
            // fichiers ajoutés logiciel fermé sont rattrapés à la première
            // ouverture de la catégorie concernée dans la session.
            let scan_activity = services::auto_scan::new_activity();
            let watcher = services::watcher::start(
                pool.clone(),
                handle.clone(),
                scanning_libraries.clone(),
                scan_activity.clone(),
            )
            .expect("impossible de démarrer la surveillance des dossiers (Filesystem Watcher)");
            // Playback Engine Bridge (Étape 3b) : démarré une fois pour
            // toute la durée de vie de l'application, indépendamment de
            // toute fenêtre — voir `services::playback_engine`.
            let playback_engine =
                match services::playback_engine::PlaybackEngineHandle::start(handle.clone()) {
                    Ok(engine) => services::playback_engine::PlaybackEngineState::Ready(engine),
                    Err(err) => {
                        log::error!("Playback Engine Bridge indisponible : {err}");
                        services::playback_engine::PlaybackEngineState::Unavailable(err)
                    }
                };
            // Metadata Service (Étape 4, doc §3.4/§6.3).
            let metadata_service =
                std::sync::Arc::new(services::metadata::MetadataService::new());
            app.manage(AppState {
                db_pool: pool,
                database_path: database_path.to_string_lossy().to_string(),
                log_directory: log_dir.to_string_lossy().to_string(),
                data_dir: data_dir.to_string_lossy().to_string(),
                watcher,
                scanning_libraries,
                scan_activity,
                playback_engine,
                metadata_service,
                // Étape 6c-ii : plus d'admin auto-activé au démarrage — le frontend
                // passe par AuthGate (login / onboarding). `None` = aucun profil actif.
                active_profile_id: std::sync::Mutex::new(None),
                // INVARIANT SÉCURITÉ : Le coffre DOIT TOUJOURS démarrer verrouillé.
                vault: std::sync::Mutex::new(security::vault::VaultState::Locked),
                // Visualiseur audio (AetherFy, 0.6.0) : aucune capture au démarrage —
                // le handle sera créé par `visualizer_start` lorsqu'une session audio
                // débute, et déposé par `visualizer_stop` / au changement de média.
                visualizer: std::sync::Mutex::new(None),
                // 0.6.1 : synchronisation automatique VaultTube (toutes les 6h).
                auto_sync_handle: std::sync::Mutex::new(None),
            });
            // Spatialisation audio : le niveau persisté est poussé dans le moteur
            // dès le démarrage (puis ré-appliqué par le moteur à chaque chargement).
            {
                let state = app.state::<AppState>();
                if let (Ok(engine), Ok(conn)) = (state.playback_engine.handle(), state.get_conn()) {
                    let spatial = commands::settings::read_audio_spatialization_level(&conn);
                    let cinema = commands::settings::read_audio_cinema_level(&conn);
                    let eq = commands::settings::read_audio_equalizer_config(&conn);
                    if let Err(err) = engine.set_equalizer(eq) {
                        log::warn!("Égaliseur audio : réglage initial non appliqué : {err}");
                    }
                    if let Err(err) = engine.set_audio_effects(spatial, cinema) {
                        log::warn!("Effets audio : niveaux initiaux non appliqués : {err}");
                    }
                }
            }
            // 0.6.1 : lance la synchronisation automatique VaultTube (toutes les 6h)
            {
                let state = app.state::<AppState>();
                let mut guard = state
                    .auto_sync_handle
                    .lock()
                    .unwrap_or_else(|p| p.into_inner());
                if let (Ok(repo), Ok(sync)) = (state.vaulttube_repository(), state.vaulttube_sync()) {
                    let handle = crate::services::vaulttube::auto_sync::start(repo, sync);
                    *guard = Some(handle);
                    log::info!("[vaulttube] auto-sync démarré au lancement");
                }
            }
            // 0.8.x — Diffuser : démarrage automatique si l'option est cochée.
            diffuser::autostart_if_enabled(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::status::get_app_status,
            commands::profile::list_profiles,
            commands::profile::get_active_profile,
            commands::profile::switch_active_profile,
            commands::profile::create_profile,
            commands::profile::create_profile_with_secret,
            commands::profile::rename_profile,
            commands::profile::update_profile_permissions,
            commands::profile::delete_profile,
            commands::profile::set_profile_avatar,
            commands::profile::get_profile_avatar,
            commands::profile::clear_profile_avatar,
            commands::settings::set_home_backdrop,
            commands::settings::get_home_backdrop,
            commands::settings::clear_home_backdrop,
            commands::settings::set_home_backdrop_video,
            commands::settings::get_home_backdrop_video,
            commands::settings::clear_home_backdrop_video,
            commands::settings::get_backdrop_video_enabled,
            commands::settings::set_backdrop_video_enabled,
            commands::settings::get_title_trailer,
            commands::settings::get_typography_settings,
            commands::settings::save_typography_settings,
            commands::settings::get_audio_equalizer_state,
            commands::settings::apply_audio_equalizer,
            commands::settings::select_audio_equalizer_profile,
            commands::settings::save_audio_equalizer_profile,
            commands::settings::delete_audio_equalizer_profile,
            commands::segments::get_episode_segments,
            commands::segments::set_episode_segment,
            commands::segments::delete_episode_segment,
            commands::segments::detect_credits,
            commands::segments::get_media_segment_context,
            commands::vaulttube::vaulttube_add_subscription,
            commands::vaulttube::vaulttube_list_subscriptions,
            commands::vaulttube::vaulttube_list_videos,
            commands::vaulttube::vaulttube_refresh_subscription,
            commands::vaulttube::vaulttube_remove_subscription,
            commands::vaulttube::vaulttube_list_playlists,
            commands::vaulttube::vaulttube_sync_playlists,
            commands::vaulttube::vaulttube_preview_videos,
            commands::vaulttube::vaulttube_search,
            commands::music::music_search,
            commands::music::music_artist_albums,
            commands::music::music_album_tracks,
            commands::music::music_search_playlists,
            commands::music::music_search_audiobooks,
            commands::music::music_resolve_track,
            commands::music::music_set_match,
            commands::music::music_get_lyrics,
            commands::vaulttube::vaulttube_create_user_playlist,
            commands::vaulttube::vaulttube_list_user_playlists,
            commands::vaulttube::vaulttube_delete_user_playlist,
            commands::vaulttube::vaulttube_list_user_playlist_items,
            commands::vaulttube::vaulttube_add_to_user_playlist,
            commands::vaulttube::vaulttube_remove_from_user_playlist,
            commands::vaulttube::vaulttube_reorder_user_playlist,
            commands::vaulttube::vaulttube_set_user_playlist_mode,
            commands::vaulttube::vaulttube_set_user_playlist_cover,
            commands::vaulttube::vaulttube_set_subscription_mode,
            // 0.6.1 : synchronisation automatique VaultTube
            commands::vaulttube::vaulttube_sync_all_now,
            commands::vaulttube::vaulttube_auto_sync_start,
            commands::vaulttube::vaulttube_auto_sync_stop,
            commands::vaulttube::vaulttube_get_comments,
            commands::vaulttube::vaulttube_download_video,
            // Authentification des profils (Étape 6c)
            commands::auth::get_login_state,
            commands::auth::login_profile,
            commands::auth::quick_login_profile,
            commands::auth::logout_profile,
            commands::auth::setup_first_admin,
            commands::auth::change_own_password,
            commands::auth::admin_reset_password,
            commands::auth::recover_with_code,
            commands::settings::get_auto_scan_enabled,
            commands::settings::set_auto_scan_enabled,
            commands::settings::get_metadata_settings,
            commands::settings::save_metadata_settings,
            commands::settings::get_quick_access_enabled,
            commands::settings::set_quick_access_enabled,
            commands::settings::get_audio_spatialization_level,
            commands::settings::set_audio_spatialization_level,
            commands::user_lists::set_title_rating,
            commands::user_lists::get_title_user_state,
            commands::user_lists::list_title_user_states,
            commands::user_lists::watchlist_add,
            commands::user_lists::watchlist_remove,
            commands::user_lists::watchlist_set_status,
            commands::user_lists::watchlist_list,
            commands::watch_state::list_title_watch_states,
            commands::watch_state::list_media_watch_states,
            commands::watch_state::set_media_watch_status,
            commands::watch_state::set_title_watch_status,
            commands::watch_state::get_title_resume_target,
            commands::watch_state::get_watch_thresholds,
            commands::settings::get_audio_cinema_level,
            commands::settings::set_audio_cinema_level,
            commands::security::get_vault_status,
            commands::security::setup_vault,
            commands::security::unlock_vault,
            commands::security::lock_vault,
            commands::security::change_vault_secret,
            commands::security::list_private_libraries,
            commands::security::create_private_library,
            commands::security::rename_private_library,
            commands::security::delete_private_library,
            commands::private_video::list_private_video_folders,
            commands::private_video::private_video_thumbnail,
            commands::private_video::add_private_video_folder,
            commands::private_video::remove_private_video_folder,
            commands::private_video::rename_private_video_folder,
            commands::private_video::list_private_video_files,
            commands::private_video::scan_private_video_library,
            commands::private_video::regenerate_private_video_thumbnails,
            commands::private_video::get_private_playback_progress,
            commands::private_video::save_private_playback_progress,
            commands::private_image::list_private_image_folders,
            commands::private_image::add_private_image_folder,
            commands::private_image::remove_private_image_folder,
            commands::private_image::rename_private_image_folder,
            commands::private_image::scan_private_image_library,
            commands::private_image::list_private_image_files,
            commands::private_image::get_private_image_thumbnail,
            commands::private_image::get_private_album_cover,
            commands::private_image::set_private_album_cover,
            commands::private_tags::private_list_tags,
            commands::private_tags::private_tags_for_media,
            commands::private_tags::private_add_tag,
            commands::private_tags::private_remove_tag,
            commands::private_tags::private_delete_tag,
            commands::reading::reading_list_libraries,
            commands::reading::reading_create_library,
            commands::reading::reading_rename_library,
            commands::reading::reading_delete_library,
            commands::reading::reading_list_folders,
            commands::reading::reading_add_folder,
            commands::reading::reading_remove_folder,
            commands::reading::reading_scan_library,
            commands::reading::reading_list_books,
            commands::reading::reading_get_book,
            commands::reading::reading_get_page,
            commands::reading::reading_get_page_batch,
            commands::reading::reading_read_binary,
            commands::reading::reading_save_book_meta,
            commands::reading::reading_list_progress_by_library,
            commands::reading::reading_get_progress,
            commands::reading::reading_save_progress,
            commands::reading::reading_list_continue,
            commands::reading::reading_get_settings,
            commands::reading::reading_save_settings,
            commands::reading::reading_reset_progress,
            commands::reading::reading_reset_all_progress,
            commands::library::list_libraries,
            commands::library::generate_episode_thumbnails,
            commands::library::fetch_season_stills,
            commands::library::scan_category_pending,
            commands::library::create_library,
            commands::library::delete_library,
            commands::library::list_library_folders,
            commands::library::pick_folder,
            commands::library::add_library_folder,
            commands::library::remove_library_folder,
            commands::library::list_media_files,
            commands::library::get_media_file,
            commands::library::scan_library,
            commands::library::match_library_metadata_command,
            commands::nas::nas_test_connection,
            commands::nas::nas_connect,
            commands::category::list_categories,
            commands::category::pick_image,
            commands::category::set_category_banner,
            commands::title::list_recent_titles,
            commands::title::get_home_hero,
            commands::title::create_collection,
            commands::title::list_collections,
            commands::title::delete_collection,
            commands::title::add_to_collection,
            commands::title::remove_from_collection,
            commands::title::list_collections_for_title,
            commands::title::list_collection_titles,
            commands::title::search_titles,
            commands::title::search_facets,
            commands::title::search_facet_counts,
            commands::title::list_smart_collections,
            commands::title::list_smart_collection_titles,
            commands::title::get_saga_status,
            commands::title::detect_sagas,
            commands::title::list_titles_by_category,
            commands::title::get_title_details,
            commands::title::list_episodes,
            commands::title::set_title_poster,
            commands::title::set_title_banner,
            commands::title::delete_title,
            commands::title::get_title_cast,
            commands::title::get_person,
            commands::title::list_person_titles,
            commands::title::search_tmdb_matches,
            commands::title::rematch_title_tmdb,
            commands::title::list_title_tmdb_posters,
            commands::title::set_title_tmdb_poster,
            commands::title::list_title_trailer_options,
            commands::title::set_title_trailer,
            commands::playback::get_playback_progress,
            commands::playback::save_playback_progress,
            commands::playback::list_continue_watching,
            commands::playback::record_watch,
            commands::playback::get_watch_stats,
            commands::playback::get_top_genres,
            commands::playback::get_top_titles,
            commands::playback::get_watch_sessions,
            commands::playback::reset_watch_stats,
            commands::playback::list_similar_titles,
            commands::playback::player_load,
            commands::playback::player_load_mode,
            commands::playback::player_set_paused,
            commands::playback::player_seek,
            commands::playback::player_set_volume,
            commands::playback::player_set_muted,
            commands::playback::player_set_rate,
            commands::playback::player_preview_audio_effects,
            commands::playback::player_stop,
            commands::playback::player_attach_surface,
            commands::playback::player_resize_surface,
            commands::playback::player_ack_frame,
            commands::playback::player_capture_screenshot,
            commands::playback::player_save_screenshot_png,
            commands::playback::player_prepare_local,
            commands::playback::player_stop_local_session,
            commands::playback::player_list_tracks,
            commands::playback::player_set_audio_track,
            commands::playback::player_set_subtitle_track,
            commands::playback::player_redraw,
            commands::playback::player_set_render_scale,
            commands::player_display::player_set_display_mode,
            commands::playback::visualizer_start,
            commands::playback::visualizer_stop,
            commands::player_settings::get_player_settings,
            commands::player_settings::save_player_settings,
            commands::player_settings::get_post_shader,
            commands::player_settings::set_post_shader,
            commands::window::open_player_window,
            commands::window::toggle_floating_player,
            commands::window::mark_player_ready,
            commands::window::close_player_window,
            commands::window::fit_window_to_work_area,
            commands::window::is_window_work_area_fitted,
            commands::window::toggle_window_work_area,
            commands::share::share_start,
            commands::share::share_stop,
            commands::share::share_receive,
            commands::friends::add_friend,
            commands::friends::remove_friend,
            commands::friends::list_friends,
            commands::friends::get_friends_activity,
            commands::friends::update_activity,
            commands::friends::clear_activity,
            commands::friends::set_activity_visibility,
            commands::friends::get_activity_visibility,
            commands::tv::tv_list_channels,
            commands::tv::tv_add_channel,
            commands::tv::tv_remove_channel,
            commands::tv::tv_toggle_favorite,
            commands::tv::tv_import_m3u,
            commands::tv::tv_list_sources,
            commands::tv::tv_remove_source,
            commands::tv::tv_sync_sources,
            commands::tv::tv_check_channels,
            commands::tv::tv_prune_channels,
            commands::torrent_providers::torrent_list_apis,
            commands::torrent_providers::torrent_upsert_api,
            commands::torrent_providers::torrent_delete_api,
            commands::torrent_providers::torrent_restore_default_decypharr,
            commands::torrent_providers::torrent_test_api,
            commands::torrent_providers::torrent_search,
            commands::torrent_providers::torrent_get_download_dir,
            commands::torrent_providers::torrent_set_download_dir,
            commands::torrent_providers::torrent_start_download,
            commands::torrent_providers::torrent_list_downloads,
            commands::torrent_providers::torrent_cancel_download,
            commands::torrent_providers::torrent_clear_finished_downloads,
            commands::torrent_providers::torrent_open_folder,
            services::friends_net::friends_generate_code,
            services::friends_net::friends_add_by_code,
            services::friends_net::friends_list_remote,
            services::friends_net::friends_remove_remote,
            services::friends_net::friends_ping_all,
            services::friends_net::friends_fetch_catalog,
            services::friends_net::friends_send_request,
            services::friends_net::friends_list_requests,
            services::friends_net::friends_set_request_status,
            // Playback Engine Bridge (Étape 3b) + AetherFy 0.5.0
            services::playback_engine::player_find_trailer,
            services::playback_engine::player_search_trailers,
            services::playback_engine::player_pull_frame,
            services::playback_engine::player_load_url,
            // 0.5.4 : mode musique audio-seul (anti-grésillement).
            services::playback_engine::player_load_url_audio,
            services::playback_engine::player_list_qualities,
            services::playback_engine::player_load_url_quality,
            services::playback_engine::player_prefetch,
            services::playback_engine::player_set_preferred_quality,
            services::playback_engine::player_extract_media,
            services::playback_engine::player_unload,
            // 0.8.x — télécommande mobile (serveur local + appairage QR).
            remote::remote_network_check,
            remote::remote_fix_network,
            // 0.8.x — Diffuser (interface du logiciel sur télé / navigateur web).
            diffuser::diffuser_start,
            diffuser::diffuser_stop,
            diffuser::diffuser_status,
            diffuser::diffuser_new_code,
            diffuser::diffuser_list_devices,
            diffuser::diffuser_disconnect_device,
            diffuser::diffuser_get_autostart,
            diffuser::diffuser_set_autostart,
            diffuser::diffuser_get_custom_url,
            diffuser::diffuser_set_custom_url,
            diffuser::diffuser_get_cf_token_status,
            diffuser::diffuser_set_cf_token,
            diffuser::diffuser_get_remote_max_height,
            diffuser::diffuser_set_remote_max_height,
            diffuser::diffuser_tunnel_status,
            diffuser::diffuser_tunnel_start,
            diffuser::diffuser_tunnel_stop,
            diffuser::diffuser_sync_prefs,
            diffuser::diffuser_ffmpeg_status,
            diffuser::diffuser_ffmpeg_install,
            remote::remote_start,
            remote::remote_stop,
            remote::remote_status,
            remote::remote_get_custom_url,
            remote::remote_set_custom_url,
            remote::remote_get_targets,
            remote::remote_set_target,
            remote::remote_tunnel_status,
            remote::remote_tunnel_start,
            remote::remote_tunnel_stop,
            // 0.8.x — Vérification et installation des mises à jour (GitHub Releases).
            updater::app_check_update,
            updater::app_install_update,
            // 0.9.x — Vérification et mise à jour des dépendances vidéo (yt-dlp / libmpv).
            services::runtime_updater::runtime_check_updates,
            services::runtime_updater::runtime_update_tool,
            services::runtime_updater::runtime_restart_app,
        ])
        .run(tauri::generate_context!())
        .expect("erreur lors du lancement d'AetherVault Media");
}