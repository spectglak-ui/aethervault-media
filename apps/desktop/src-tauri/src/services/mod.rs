//! Services techniques utilisés par la couche métier : accès au système de
//! fichiers, moteur de lecture, etc. — tout ce qui dépasse une simple
//! lecture/écriture en base.

pub mod image_store;
pub mod music;
pub mod youtube_music;
pub mod metadata;
pub mod playback_engine;
pub mod local_media_server;
pub mod mdns;
pub mod private_image_scanner;
pub mod private_video_scanner;
pub mod auto_scan;
pub mod scanner;
pub mod watcher;
pub mod episode_thumbnails;
pub mod media_probe;
pub mod share;
pub mod intro_detector;
pub mod vaulttube;
pub mod friends_net;
pub mod platform;
pub mod visualizer;
pub mod reading_scanner;
pub mod tv;
pub mod tunnel;
pub mod torrent_providers;
pub mod runtime_updater;
