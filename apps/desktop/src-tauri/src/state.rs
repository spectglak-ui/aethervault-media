//! État partagé de l'application (`tauri::State`).

use crate::db::DbPool;
use crate::security::vault::VaultState;
use crate::services::auto_scan::SharedScanActivity;
use crate::services::metadata::MetadataService;
use crate::services::playback_engine::PlaybackEngineState;
use crate::services::visualizer::VisualizerHandle;
use crate::services::watcher::{ScanningLibraries, WatcherHandle};
use std::sync::{Arc, Mutex};

/// Injecté dans les commandes Tauri.
pub struct AppState {
    pub db_pool: DbPool,
    pub database_path: String,
    pub log_directory: String,
    /// Répertoire de données de l'application (ex. `%APPDATA%\com.aethervault.media`
    /// sous Windows) — utilisé par `services::image_store` pour les images
    /// personnalisées (Étape 4, doc §6.6), et par `security::vault` pour
    /// localiser `vault.db` à côté de `aethervault.db` (Étape 6a).
    pub data_dir: String,
    /// Filesystem Watcher (Étape 2b) : permet d'ajouter/retirer des
    /// dossiers surveillés au fil de l'eau depuis les commandes.
    pub watcher: Arc<WatcherHandle>,
    /// Bibliothèques actuellement en cours de traitement (scan complet ou
    /// lot d'événements du watcher) — empêche deux opérations concurrentes
    /// sur la même bibliothèque.
    pub scanning_libraries: ScanningLibraries,
    /// 0.8.1 (patch 60) : registre des nouveautés en attente de scan.
    /// Le watcher y MARQUE les bibliothèques dont les fichiers sont stables ;
    /// les pages de catégorie CONSOMMENT ces drapeaux à l'ouverture. C'est
    /// lui qui remplace le scan global de démarrage : plus aucun parcours
    /// de disque tant que l'utilisateur ne regarde pas la catégorie.
    ///
    /// GARDE : même règle que `active_profile_id` — le Mutex ne protège que
    /// deux `HashSet` d'identifiants (opérations atomiques en pratique) ;
    /// jamais d'I/O ni d'attente sous ce verrou.
    pub scan_activity: SharedScanActivity,
    /// Playback Engine Bridge (Étape 3b) : moteur mpv unique de
    /// l'application, partagé entre la fenêtre principale et la future
    /// fenêtre détachée (voir doc §4.2). `Unavailable` si libmpv n'a pas
    /// pu être chargée — ne bloque pas le reste de l'application.
    pub playback_engine: PlaybackEngineState,
    /// Metadata Service (Étape 4, doc §3.4/§6.3) : orchestrateur de
    /// fournisseurs, partagé plutôt que reconstruit à chaque commande —
    /// un futur fournisseur en ligne y maintiendra probablement un état
    /// (client HTTP, cache de clé d'API) qu'il serait coûteux de recréer
    /// à chaque appel.
    pub metadata_service: Arc<MetadataService>,
    /// Profil actif (Profile Manager, Étape 6a, doc §6.5 ; Étape 6c :
    /// devient `Option<i64>`) : autorité exclusivement côté Rust — jamais
    /// un identifiant transmis librement par le frontend à chaque appel.
    /// `None` = aucun profil connecté (login requis). `domain::profile` est
    /// seul responsable d'y écrire.
    ///
    /// GARDE : Ce Mutex n'a pas de timeout. Les sections protégées ne
    /// doivent JAMAIS contenir d'opérations bloquantes longues (I/O réseau,
    /// attente utilisateur). En cas de panic d'un thread détenteur, utiliser
    /// `unwrap_or_else(|p| p.into_inner())` pour récupérer le verrou sans crash.
    pub active_profile_id: Mutex<Option<i64>>,
    /// État du coffre privé (Privacy/Security Manager, Étape 6a, doc
    /// §6.4/§6.4 bis) : `Locked` par défaut à chaque lancement, jamais
    /// persisté sur disque. `domain::privacy` est seul responsable d'y
    /// écrire.
    pub vault: Mutex<VaultState>,
    /// Visualiseur audio (AetherFy) : handle de la capture spectrale
    /// actuellement en cours, ou `None` si aucune lecture audio n'est
    /// analysée. Écrit uniquement par les commandes `visualizer_start` /
    /// `visualizer_stop` — jamais par le frontend directement.
    ///
    /// GARDE : même règle que `active_profile_id` — le Mutex ne protège
    /// que la prise/dépose de l'`Arc` (opération atomique en pratique) ;
    /// l'arrêt réel de la capture passe par le flag interne du handle
    /// (`VisualizerHandle::stop`), jamais sous ce verrou.
    pub visualizer: Mutex<Option<Arc<VisualizerHandle>>>,
    /// Synchronisation automatique VaultTube (0.6.1) : thread dédié qui
    /// sync tous les abonnements toutes les 6h. `None` si pas encore lancé.
    pub auto_sync_handle:
        std::sync::Mutex<Option<crate::services::vaulttube::auto_sync::AutoSyncHandle>>,
}

impl AppState {
    /// Lit le profil actif — factorisé ici (Étape 6b-i) plutôt que dupliqué
    /// dans chaque module de `commands/` (`profile.rs`, `security.rs`,
    /// `private_video.rs` en avaient chacun une copie identique).
    /// Étape 6c : renvoie une erreur explicite si aucun profil n'est
    /// actif (login requis), au lieu de lire un `i64` direct.
    pub fn read_active_profile_id(&self) -> Result<i64, String> {
        let guard = self
            .active_profile_id
            .lock()
            .map_err(|_| "État du profil actif inaccessible.".to_string())?;
        guard.ok_or_else(|| "Aucun profil actif — login requis.".to_string())
    }

    /// Persiste et verrouille le coffre privé s'il est actuellement déverrouillé
    /// (utilisé lors d'une déconnexion, d'un changement de profil ou à l'arrêt).
    pub fn persist_and_lock_vault(&self) {
        if let Ok(mut guard) = self.vault.lock() {
            if guard.is_unlocked() {
                if let Err(err) = guard.persist_if_unlocked() {
                    log::warn!("[vault] persistance avant verrouillage échouée : {err}");
                }
                *guard = VaultState::Locked;
            }
        }
    }
}

impl AppState {
    /// Raccourci pour obtenir une connexion DB avec gestion d'erreur uniforme.
    pub fn get_conn(
        &self,
    ) -> Result<r2d2::PooledConnection<r2d2_sqlite::SqliteConnectionManager>, String> {
        self.db_pool.get().map_err(|e| format!("DB pool error: {e}"))
    }
}

impl AppState {
    /// Helpers VaultTube (0.6.1) : créent des instances Arc-wrapped du
    /// repository et du service de sync à partir de l'état partagé.
    /// Utilisés par les commandes de synchronisation automatique.
    pub fn vaulttube_repository(
        &self,
    ) -> Result<std::sync::Arc<crate::services::vaulttube::VaultTubeRepository>, String> {
        Ok(std::sync::Arc::new(
            crate::services::vaulttube::VaultTubeRepository::new(self.db_pool.clone()),
        ))
    }

    pub fn vaulttube_sync(
        &self,
    ) -> Result<std::sync::Arc<crate::services::vaulttube::VaultTubeSync>, String> {
        let repo = crate::services::vaulttube::VaultTubeRepository::new(self.db_pool.clone());
        Ok(std::sync::Arc::new(
            crate::services::vaulttube::VaultTubeSync::new(repo),
        ))
    }
}