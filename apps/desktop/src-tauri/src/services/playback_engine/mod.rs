//! Playback Engine Bridge (doc §4.2) — Étape 3b, puis migration Étape 3c
//! (abandon du rendu Win32/OpenGL natif au profit du rendu logiciel +
//! `<canvas>`, voir le rapport de transmission "écran noir" et la
//! discussion qui a suivi).
pub mod display_mode;
pub(crate) mod mpv_ffi;
mod sw_render;
pub use sw_render::set_render_scale;

#[cfg(windows)]
use std::os::windows::process::CommandExt;

use mpv_ffi::MpvFormat;
pub use mpv_ffi::MpvFunctions;
use std::collections::{HashMap, HashSet};
use std::ffi::{c_void, CStr, CString};
use std::os::raw::{c_char, c_int};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter};

#[derive(Clone, Default, serde::Serialize)]
pub struct PlayerStateEvent {
    pub position_seconds: Option<f64>,
    pub duration_seconds: Option<f64>,
    pub playing: Option<bool>,
    pub ended: bool,
    pub error: Option<String>,
    /// 0.4.0 : fin du préchargement (timestamp absolu) pour la barre verte.
    pub buffered_seconds: Option<f64>,
    /// `paused-for-cache` de mpv : vrai SEULEMENT quand la lecture est
    /// réellement suspendue faute de données (et non quand le tampon est
    /// simplement court). Pilote l'indicateur « Mise en mémoire tampon… ».
    pub buffering: Option<bool>,
}

#[derive(Clone, serde::Serialize)]
pub struct PlayerTrack {
    pub id: i64,
    pub lang: Option<String>,
    pub title: Option<String>,
    pub selected: bool,
}

#[derive(Clone, Default, serde::Serialize)]
pub struct TrackList {
    pub audio: Vec<PlayerTrack>,
    pub subtitles: Vec<PlayerTrack>,
}

/// 0.4.0 (lecteur hybride) : extraction SANS lecture. Renvoie un flux
/// fusionné (lisible par <video> HTML5) ou séparé (mpv uniquement).
#[derive(Clone, serde::Serialize)]
pub struct ExtractedMedia {
    pub kind: String, // "merged" | "split"
    pub url: String,
    pub audio_url: Option<String>,
}

/// 0.5.0 : option de qualité proposée au sélecteur AetherFy.
#[derive(Clone, serde::Serialize)]
pub struct QualityOption {
    pub height: i64,
    pub label: String,
    pub has_audio: bool,
}

#[derive(Clone, Copy)]
struct MpvHandlePtr(*mut c_void);
unsafe impl Send for MpvHandlePtr {}
unsafe impl Sync for MpvHandlePtr {}

struct SurfaceState {
    stop_flag: Arc<AtomicBool>,
    render_thread: Option<std::thread::JoinHandle<()>>,
    size: Arc<(AtomicI32, AtomicI32)>,
    in_flight_frames: Arc<AtomicI32>,
}

/// 0.5.3 : « start gate » — pour les flux réseau, la lecture reste en
/// pause jusqu'à ce que le tampon ait `gate_target_secs()` secondes
/// d'AVANCE sur la tête de lecture (`demuxer-cache-duration`), ou
/// `gate_timeout()` d'attente max (timeout de sécurité).
///
/// Avant 0.9.x la cible était 30 % de la durée (jusqu'à 240 s de tampon,
/// timeout 45 s) et comparée à `demuxer-cache-time`, qui est un TIMESTAMP
/// ABSOLU (fin du tampon) et non une avance : une vidéo de 10 min devait
/// charger 3 min avant de démarrer, et une reprise à t = 20 min levait la
/// gate instantanément. Le cache mpv (`cache-pause`) absorbe ensuite les
/// à-coups réseau.
/// Avance de tampon (secondes) à atteindre avant de lancer la lecture.
/// Surchargeable SANS recompiler, pour les essais : variable d'environnement
/// `AVM_GATE_SECS` (0 = démarrage immédiat).
const GATE_DEFAULT_TARGET_SECS: f64 = 2.0;
/// Attente maximale avant de lancer la lecture quoi qu'il arrive.
/// Surchargeable : `AVM_GATE_TIMEOUT_SECS`.
const GATE_DEFAULT_TIMEOUT_SECS: u64 = 12;

fn gate_target_secs() -> f64 {
    static V: OnceLock<f64> = OnceLock::new();
    *V.get_or_init(|| {
        std::env::var("AVM_GATE_SECS")
            .ok()
            .and_then(|s| s.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(GATE_DEFAULT_TARGET_SECS)
    })
}

fn gate_timeout() -> Duration {
    static V: OnceLock<u64> = OnceLock::new();
    Duration::from_secs(*V.get_or_init(|| {
        std::env::var("AVM_GATE_TIMEOUT_SECS")
            .ok()
            .and_then(|s| s.trim().parse::<u64>().ok())
            .filter(|v| *v > 0)
            .unwrap_or(GATE_DEFAULT_TIMEOUT_SECS)
    }))
}

struct StartGate {
    armed: AtomicBool,
    armed_at: Mutex<Instant>,
    /// (durée_seconds, avance_de_tampon_seconds) — dernières valeurs observées.
    latest: Mutex<(f64, f64)>,
}

impl StartGate {
    fn new() -> Self {
        Self {
            armed: AtomicBool::new(false),
            armed_at: Mutex::new(Instant::now()),
            latest: Mutex::new((0.0, 0.0)),
        }
    }
    fn arm(&self) {
        *self.latest.lock().unwrap_or_else(|p| p.into_inner()) = (0.0, 0.0);
        *self.armed_at.lock().unwrap_or_else(|p| p.into_inner()) = Instant::now();
        self.armed.store(true, Ordering::Relaxed);
    }
    fn disarm(&self) {
        self.armed.store(false, Ordering::Relaxed);
    }
}

/// Depuis le thread d'événements mpv : libère la gate quand l'avance de
/// tampon atteint `gate_target_secs()` (ou timeout) → `set pause no`.
/// `buffered` = `demuxer-cache-duration` (secondes d'avance), PAS
/// `demuxer-cache-time` (timestamp absolu).
fn maybe_release_gate(
    gate: &StartGate,
    functions: &MpvFunctions,
    mpv: MpvHandlePtr,
    duration: Option<f64>,
    buffered: Option<f64>,
) {
    if !gate.armed.load(Ordering::Relaxed) {
        return;
    }
    {
        let mut latest = gate.latest.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(d) = duration {
            latest.0 = d;
        }
        if let Some(c) = buffered {
            latest.1 = c;
        }
    }
    let (dur, cache) = *gate.latest.lock().unwrap_or_else(|p| p.into_inner());
    let mut target = gate_target_secs();
    if dur > 1.0 {
        // Média très court : ne pas exiger plus de la moitié de sa durée.
        target = target.min(dur * 0.5);
    }
    let waited = gate.armed_at.lock().unwrap_or_else(|p| p.into_inner()).elapsed();
    let timed_out = waited > gate_timeout();
    if cache >= target || timed_out {
        gate.disarm();
        let c_args = vec![
            CString::new("set").unwrap_or_default(),
            CString::new("pause").unwrap_or_default(),
            CString::new("no").unwrap_or_default(),
        ];
        let mut ptrs: Vec<*const c_char> = c_args.iter().map(|a| a.as_ptr()).collect();
        ptrs.push(std::ptr::null());
        unsafe {
            (functions.command)(mpv.0, ptrs.as_ptr());
        }
        log::info!(
            "[playback] start gate : lecture lancée après {} ms (avance {:.1}s / cible {:.1}s{})",
            waited.as_millis(),
            cache,
            target,
            if timed_out { ", TIMEOUT" } else { "" }
        );
    }
}

/// Profil de cache démuxeur appliqué uniquement pendant la lecture active (libéré dans `stop()`).
pub(crate) fn demuxer_cache_profile(
    target: &str,
    audio_only: bool,
) -> (&'static str, &'static str, &'static str) {
    let lower = target.to_ascii_lowercase();
    let is_network = lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("rtmp://")
        || lower.starts_with("rtsp://");
    if audio_only {
        ("32MiB", "8MiB", "60")
    } else if is_network {
        ("160MiB", "32MiB", "120")
    } else {
        ("128MiB", "32MiB", "90")
    }
}

#[cfg(test)]
mod cache_profile_tests {
    use super::demuxer_cache_profile;

    #[test]
    fn scales_readahead_by_media_kind() {
        assert_eq!(
            demuxer_cache_profile("https://cdn.example.com/stream.m3u8", false),
            ("160MiB", "32MiB", "120")
        );
        assert_eq!(
            demuxer_cache_profile("D:\\Films\\film.mkv", false),
            ("128MiB", "32MiB", "90")
        );
        assert_eq!(
            demuxer_cache_profile("https://cdn.example.com/audio.webm", true),
            ("32MiB", "8MiB", "60")
        );
    }
}

/// Niveau de spatialisation audio (virtualisation casque) — réglage global.
///
/// Les filtres ont été mesurés dans mpv 0.37 (signal décorrélé gauche/droite,
/// source S/M = −5,0 dB) : « léger » = crossfeed seul, plus étroit que la
/// source (S/M −8,6 dB) mais naturel ; « moyen » élargit un peu avant le
/// crossfeed (S/M −6,8 dB) ; « fort » élargit franchement (S/M −4,2 dB).
/// Réponse centrée plate à ±0,5 dB (pas de creux dans les médiums, contrairement
/// à `earwax` : −13 à −18 dB sur les voix centrées). `alimiter … level=disabled`
/// = simple limiteur de crêtes (sans normalisation de volume).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SpatialLevel {
    Off,
    Light,
    Medium,
    Strong,
}

/// Valeur « inconnue » de `spatial_applied` : force la prochaine application.
const SPATIAL_UNKNOWN: u8 = u8::MAX;

impl SpatialLevel {
    /// Clé stockée en base et échangée avec le frontend.
    pub fn key(self) -> &'static str {
        match self {
            SpatialLevel::Off => "off",
            SpatialLevel::Light => "light",
            SpatialLevel::Medium => "medium",
            SpatialLevel::Strong => "strong",
        }
    }

    pub fn parse(key: &str) -> Option<Self> {
        match key.trim() {
            "off" => Some(SpatialLevel::Off),
            "light" => Some(SpatialLevel::Light),
            "medium" => Some(SpatialLevel::Medium),
            "strong" => Some(SpatialLevel::Strong),
            _ => None,
        }
    }

    fn as_u8(self) -> u8 {
        self as u8
    }

    fn from_u8(v: u8) -> Self {
        match v {
            1 => SpatialLevel::Light,
            2 => SpatialLevel::Medium,
            3 => SpatialLevel::Strong,
            _ => SpatialLevel::Off,
        }
    }

    /// Filtres libavfilter de ce niveau (liste séparée par des virgules, sans
    /// enveloppe `lavfi=[…]` ni limiteur : voir `build_audio_filter`).
    fn graph(self) -> &'static str {
        match self {
            SpatialLevel::Off => "",
            SpatialLevel::Light => "crossfeed=strength=0.20:range=0.50",
            SpatialLevel::Medium => "extrastereo=m=1.4,crossfeed=strength=0.30:range=0.60",
            SpatialLevel::Strong => "extrastereo=m=2.0,crossfeed=strength=0.40:range=0.70",
        }
    }
}

/// Ambiance cinéma — réglage global, indépendant de la spatialisation et
/// combinable avec elle. Chaque niveau ajoute : des graves plus profonds
/// (étagère à 100 Hz), un léger gain de présence (3 kHz) et une réverbération
/// de salle simulée par des réflexions précoces (`aecho`, 24 à 111 ms). Un
/// `volume` négatif compense l'essentiel du gain ajouté, pour que la
/// comparaison A/B ne soit pas faussée par « plus fort = meilleur ».
///
/// Mesures (bruit rose, mpv 0.37) — graves 40–120 Hz : +0,8 / +2,6 / +4,0 dB ;
/// médiums à ±0,8 dB ; réflexions au-delà de 20 ms à −16,8 / −11,7 / −8,3 dB
/// sous le son direct. Ce sont des mesures objectives : le rendu « salle de
/// cinéma » se juge à l'oreille, d'où la comparaison A/B des Paramètres.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CinemaLevel {
    Off,
    Light,
    Medium,
    Strong,
}

impl CinemaLevel {
    pub fn key(self) -> &'static str {
        match self {
            CinemaLevel::Off => "off",
            CinemaLevel::Light => "light",
            CinemaLevel::Medium => "medium",
            CinemaLevel::Strong => "strong",
        }
    }

    pub fn parse(key: &str) -> Option<Self> {
        match key.trim() {
            "off" => Some(CinemaLevel::Off),
            "light" => Some(CinemaLevel::Light),
            "medium" => Some(CinemaLevel::Medium),
            "strong" => Some(CinemaLevel::Strong),
            _ => None,
        }
    }

    fn as_u8(self) -> u8 {
        self as u8
    }

    fn from_u8(v: u8) -> Self {
        match v {
            1 => CinemaLevel::Light,
            2 => CinemaLevel::Medium,
            3 => CinemaLevel::Strong,
            _ => CinemaLevel::Off,
        }
    }

    fn graph(self) -> &'static str {
        match self {
            CinemaLevel::Off => "",
            CinemaLevel::Light => {
                "bass=g=2:f=100:w=0.7,equalizer=f=3000:t=q:w=0.8:g=1,\
                 aecho=in_gain=1:out_gain=0.92:delays=32|58:decays=0.12|0.08,volume=-1.0dB"
            }
            CinemaLevel::Medium => {
                "bass=g=3.5:f=100:w=0.7,equalizer=f=3000:t=q:w=0.8:g=1.5,\
                 aecho=in_gain=1:out_gain=0.9:delays=28|47|71:decays=0.2|0.14|0.09,volume=-2.0dB"
            }
            CinemaLevel::Strong => {
                "bass=g=5:f=100:w=0.7,equalizer=f=3000:t=q:w=0.8:g=2,\
                 aecho=in_gain=1:out_gain=0.86:delays=24|41|63|97:decays=0.28|0.2|0.14|0.1,volume=-3.0dB"
            }
        }
    }
}

/// Fréquences des 10 bandes de l'égaliseur graphique (Hz).
pub const EQ_BAND_FREQUENCIES: [u32; 10] = [62, 115, 250, 450, 630, 1250, 2700, 5300, 7500, 13000];

/// Paramètres de l'égaliseur 10 bandes + effets DSP complémentaires.
#[derive(Clone, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct EqualizerFilterConfig {
    pub enabled: bool,
    pub bands: [f32; 10],
    pub clarity: u8,
    pub ambience: u8,
    pub surround: u8,
    pub dynamic_boost: u8,
    pub bass_boost: u8,
}

impl Default for EqualizerFilterConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            bands: [0.0; 10],
            clarity: 0,
            ambience: 0,
            surround: 0,
            dynamic_boost: 0,
            bass_boost: 0,
        }
    }
}

impl EqualizerFilterConfig {
    pub fn sanitized(mut self) -> Self {
        for g in &mut self.bands {
            *g = if g.is_finite() { g.clamp(-12.0, 12.0) } else { 0.0 };
        }
        self.clarity = self.clarity.min(10);
        self.ambience = self.ambience.min(10);
        self.surround = self.surround.min(10);
        self.dynamic_boost = self.dynamic_boost.min(10);
        self.bass_boost = self.bass_boost.min(10);
        self
    }

    pub fn is_active(&self) -> bool {
        if !self.enabled {
            return false;
        }
        self.bands.iter().any(|g| g.abs() >= 0.05)
            || self.clarity > 0
            || self.ambience > 0
            || self.surround > 0
            || self.dynamic_boost > 0
            || self.bass_boost > 0
    }

    fn append_parts(&self, out: &mut Vec<String>, spatial: SpatialLevel) {
        if !self.is_active() {
            return;
        }
        if self.bass_boost > 0 {
            let g = f32::from(self.bass_boost) * 0.7;
            out.push(format!("bass=g={g:.1}:f=85:w=0.65"));
        }
        for (idx, freq) in EQ_BAND_FREQUENCIES.iter().enumerate() {
            let g = self.bands[idx];
            if g.abs() >= 0.05 {
                out.push(format!("equalizer=f={freq}:t=q:w=1.41:g={g:.1}"));
            }
        }
        if self.clarity > 0 {
            let g_mid = f32::from(self.clarity) * 0.55;
            let g_air = f32::from(self.clarity) * 0.45;
            out.push(format!("equalizer=f=3200:t=q:w=1.2:g={g_mid:.1}"));
            out.push(format!("equalizer=f=9500:t=q:w=1.2:g={g_air:.1}"));
        }
        if self.surround > 0 && matches!(spatial, SpatialLevel::Off | SpatialLevel::Light) {
            let m = 1.0 + f32::from(self.surround) * 0.09;
            out.push(format!("extrastereo=m={m:.2}"));
        }
        if self.ambience > 0 {
            let d1 = f32::from(self.ambience) * 0.028;
            let d2 = f32::from(self.ambience) * 0.018;
            out.push(format!(
                "aecho=in_gain=1:out_gain=0.94:delays=24|48:decays={d1:.2}|{d2:.2}"
            ));
        }
        if self.dynamic_boost > 0 {
            let makeup = f32::from(self.dynamic_boost) * 0.45;
            out.push(format!(
                "acompressor=threshold=-20dB:ratio=2.2:attack=15:release=180:makeup={makeup:.1}dB"
            ));
        }
    }
}

/// Valeur de la propriété mpv `af` pour spatialisation + cinéma + égaliseur.
fn build_audio_filter_with_eq(
    spatial: SpatialLevel,
    cinema: CinemaLevel,
    eq: &EqualizerFilterConfig,
) -> String {
    let mut parts: Vec<String> = Vec::new();
    if spatial != SpatialLevel::Off {
        parts.push(spatial.graph().to_string());
    }
    if cinema != CinemaLevel::Off {
        parts.push(cinema.graph().to_string());
    }
    let eq_active = eq.is_active();
    eq.append_parts(&mut parts, spatial);
    if parts.is_empty() {
        return String::new();
    }
    let needs_limiter = matches!(spatial, SpatialLevel::Medium | SpatialLevel::Strong)
        || cinema != CinemaLevel::Off
        || eq_active;
    if needs_limiter {
        parts.push("alimiter=limit=0.97:level=disabled".to_string());
    }
    format!("lavfi=[{}]", parts.join(","))
}

#[cfg(test)]
fn build_audio_filter(spatial: SpatialLevel, cinema: CinemaLevel) -> String {
    build_audio_filter_with_eq(spatial, cinema, &EqualizerFilterConfig::default())
}

pub struct PlaybackEngineHandle {
    functions: Arc<MpvFunctions>,
    mpv: MpvHandlePtr,
    surface: Mutex<Option<SurfaceState>>,
    /// 0.5.0 : dernière source chargée (vidéo, audio séparé éventuel).
    /// `Arc` : le rechargement correctif de `attach_surface` la relit APRÈS son délai.
    last_source: Arc<Mutex<Option<(String, Option<String>)>>>,
    /// En-têtes HTTP du flux audio direct, conservés pour le rechargement de surface.
    last_source_headers: Arc<Mutex<Vec<String>>>,
    /// Incrémenté à CHAQUE chargement de média (fichier local, flux, audio seul) : permet à
    /// `attach_surface` de savoir qu'un chargement plus récent a eu lieu pendant son délai.
    load_epoch: Arc<AtomicU64>,
    /// Génération de requête de chargement : incrémentée à chaque appel à
    /// `load` / `load_with_mode` / `load_url_quality` / `stop` pour annuler
    /// les extractions yt-dlp obsolètes lors d'un zapping rapide.
    request_epoch: Arc<AtomicU64>,
    /// Flux résolus à l'avance pour le média SUIVANT (voir `prefetch`).
    stream_cache: Arc<StreamCache>,
    /// 0.6.0 (visualiseur) : URL d'origine demandée par le frontend
    /// (page YouTube, fichier local…) — permet au visualiseur de faire
    /// correspondre la source réellement chargée (flux extrait) au média
    /// affiché, malgré le délai d'extraction yt-dlp.
    audio_origin: Mutex<Option<String>>,
    /// 0.6.1 : session audio explicite (mode transmis par le frontend via
    /// `player_load_mode`) — désactive la « start gate ».
    audio_session: AtomicBool,
    /// 0.5.0 : qualité préférée (bouton AetherFy). `None` = auto.
    preferred_quality: Mutex<Option<i64>>,
    /// 0.5.2 : cache du PO Token YouTube — (visitor_data, po_token, instant).
    pot_cache: Mutex<Option<(String, String, Instant)>>,
    /// Sérialise la génération bgutil-pot pour éviter des lancements doubles au démarrage.
    pot_lock: Mutex<()>,
    /// Cache TTL des résolutions disponibles par URL (évite de relancer `yt-dlp -J` au clic).
    qualities_cache: Mutex<HashMap<String, (Vec<QualityOption>, Instant)>>,
    /// 0.5.3 : start gate (buffer 30 % → lecture).
    gate: Arc<StartGate>,
    /// Génération d'« arrêt » : incrémentée par `stop()`. Le rechargement
    /// correctif différé d'`attach_surface` (300 ms) mémorise la valeur au
    /// moment de son lancement et s'annule si elle a changé — sinon il
    /// relançait le flux (et le son) APRÈS le stop, sans image visible.
    stop_epoch: Arc<AtomicU64>,
    /// Niveau de spatialisation VOULU (`SpatialLevel as u8`) — source de
    /// vérité côté moteur : appliqué avant CHAQUE `loadfile`, quel que soit
    /// le chemin de chargement (fichier, AetherFy, TV, changement de qualité).
    spatial_level: AtomicU8,
    /// Niveau d'ambiance cinéma VOULU (`CinemaLevel as u8`), appliqué avec la
    /// spatialisation dans une seule chaîne `af`.
    cinema_level: AtomicU8,
    /// Combinaison (spatialisation × 4 + cinéma) réellement présente dans la
    /// chaîne mpv (`SPATIAL_UNKNOWN` si inconnue) : évite de reconstruire la
    /// chaîne audio à chaque morceau.
    audio_applied: AtomicU8,
    /// Configuration de l'égaliseur graphique 10 bandes + effets DSP,
    /// ré-appliquée avec la spatialisation/cinéma à chaque chargement.
    equalizer: Mutex<EqualizerFilterConfig>,
    equalizer_rev: AtomicU64,
    audio_applied_eq_rev: AtomicU64,
}

pub enum PlaybackEngineState {
    Ready(Arc<PlaybackEngineHandle>),
    Unavailable(String),
}

/// 0.9.2 — détecte une URL de flux direct (HLS/HTTP) que mpv peut lire
/// immédiatement sans extraction (pas de Cobalt, pas de yt-dlp).
/// Extensions reconnues : .m3u8, .m3u, .ts, .mp4, .mkv, .webm
/// Protocoles : http://, https://
fn is_direct_stream(url: &str) -> bool {
    let u = url.to_lowercase();
    if !u.starts_with("http://") && !u.starts_with("https://") {
        return false;
    }
    let path = u.split('?').next().unwrap_or(&u);
    path.ends_with(".m3u8")
        || path.ends_with(".m3u")
        || path.ends_with(".ts")
        || path.ends_with(".mp4")
        || path.ends_with(".mkv")
        || path.ends_with(".webm")
        || path.ends_with(".aac")
        || path.ends_with(".mpd")
        || u.contains("format=m3u8")
}

impl PlaybackEngineState {
    pub fn handle(&self) -> Result<&Arc<PlaybackEngineHandle>, String> {
        match self {
            Self::Ready(handle) => Ok(handle),
            Self::Unavailable(reason) => {
                Err(format!("Moteur de lecture natif indisponible : {reason}"))
            }
        }
    }
}

impl PlaybackEngineHandle {
    /// Étape 6d : expose les fonctions libmpv chargées pour qu'un service
    /// externe (vignettes d'épisodes) crée ses PROPRES handles mpv
    /// indépendants — jamais le handle de lecture lui-même.
    pub fn mpv_functions(&self) -> Arc<MpvFunctions> {
        self.functions.clone()
    }

    pub fn library_version(&self) -> Option<String> {
        self.get_property_string_opt("mpv-version")
    }

    pub fn start(app_handle: AppHandle) -> Result<Arc<Self>, String> {
        let library_path = locate_library()?;
        if let Some(ytdlp) = locate_ytdlp() {
            if let Some(dir) = ytdlp.parent() {
                let old_path = std::env::var("PATH").unwrap_or_default();
                let sep = if cfg!(windows) { ";" } else { ":" };
                let dir_str = dir.to_string_lossy();
                if !old_path.split(sep).any(|p| p == dir_str.as_ref()) {
                    std::env::set_var("PATH", format!("{dir_str}{sep}{old_path}"));
                }
                log::info!("[playback] yt-dlp disponible : {}", ytdlp.display());
            }
        } else {
            log::info!("[playback] yt-dlp introuvable — lecture d'URLs désactivée");
        }
        // 0.5.2 : détection du sidecar PO Token (bgutil-pot-server Rust).
        if let Some(pot) = locate_bgutil_pot() {
            log::info!("[playback] PO Token sidecar disponible : {}", pot.display());
        } else {
            log::info!(
                "[playback] PO Token sidecar introuvable — repli sur clients tv/android/web"
            );
        }
        let functions =
            Arc::new(MpvFunctions::load(&library_path).map_err(|err| err.to_string())?);
        let mpv_ptr = unsafe { (functions.create)() };
        if mpv_ptr.is_null() {
            return Err("mpv_create a échoué".to_string());
        }
        let mpv = MpvHandlePtr(mpv_ptr);
        set_option(&functions, mpv, "vo", "libmpv")?;
        // `AVM_HWDEC` : `auto-copy-safe` active le décodage matériel GPU avec
        // recopie système, compatible avec le chemin de secours `sw_render`
        // (`auto-safe` ne sait pas rendre des surfaces GPU via SW et retombait
        // sur le décodage CPU).
        let hwdec = std::env::var("AVM_HWDEC")
            .ok()
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| "auto-copy-safe".to_string());
        log::info!("[playback] hwdec demandé : {hwdec}");
        set_option(&functions, mpv, "hwdec", &hwdec)?;
        // 0.5.3 : SUPPRIMÉ `video-timing-offset=0.150` (décalait la vidéo
        // de 150 ms par rapport à l'audio).
        set_option(&functions, mpv, "keep-open", "yes")?;
        let _ = set_option(&functions, mpv, "ytdl", "yes");
        let _ = set_option(
            &functions,
            mpv,
            "ytdl-format",
            "bv*[height=1080]+ba/bv*[height=720]+ba/bv*[height<=1080]+ba/b[height<=1080]",
        );
        // 0.5.4 : anti-grésillement — buffer de sortie audio plus généreux
        // (500 ms au lieu des 250 ms par défaut).
        let _ = set_option(&functions, mpv, "audio-buffer", "0.5");
        // 0.5.3 : le cache DEVANCE la lecture mais on NE L'ATTEND PAS via
        // mpv (plus de `demuxer-cache-wait`) : c'est la « start gate » Rust
        // qui démarre la lecture à 30 % de buffer (timeout 45 s).
        let _ = set_option(&functions, mpv, "cache", "yes");
        let _ = set_option(&functions, mpv, "demuxer-max-bytes", "48MiB");
        let _ = set_option(&functions, mpv, "demuxer-max-back-bytes", "16MiB");
        // 20 s (et non 60) : une connexion googlevideo muette depuis 20 s est
        // morte ; 60 s figeait l'UI en « chargement » pendant une minute.
        let _ = set_option(&functions, mpv, "network-timeout", "20");
        // Après une panne de tampon, mpv ne reprend qu'avec `cache-pause-wait`
        // secondes d'avance (1 s par défaut). Avec un débit voisin de la
        // vitesse de lecture, 1 s fait alterner lecture / « mise en mémoire
        // tampon » toutes les secondes ; 6 s donne des pauses plus rares.
        // Surchargeable : `AVM_CACHE_PAUSE_WAIT` (secondes).
        let cache_pause_wait = std::env::var("AVM_CACHE_PAUSE_WAIT")
            .ok()
            .and_then(|v| v.trim().parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v >= 0.0)
            .unwrap_or(6.0);
        let _ = set_option(
            &functions,
            mpv,
            "cache-pause-wait",
            &format!("{cache_pause_wait}"),
        );
        let _ = set_option(&functions, mpv, "hr-seek", "yes");
        // 0.5.3 : horloge AUDIO maître (`display-resample` dérivait sur
        // notre rendu logiciel sans vsync fiable).
        let _ = set_option(&functions, mpv, "video-sync", "audio");
        // 0.5.3 : sauter les trames en retard plutôt que les présenter en
        // retard → vidéo calée sur l'audio.
        let _ = set_option(&functions, mpv, "framedrop", "yes");
        let _ = set_option(&functions, mpv, "hr-seek-framedrop", "no");
        let _ = set_option(&functions, mpv, "video-sync-max-video-change", "5");
        let _ = set_option(&functions, mpv, "video-sync-max-audio-change", "0.1");
        // 0.5.6 : rendu logiciel plus rapide (render.h recommande explicitement
        // sw-fast + zimg ; l'OSD mpv est inutile car l'UI est dessinée par
        // l'app — le rendu OSD CPU est un coût pur à 1080p).
        let _ = set_option(&functions, mpv, "sws-fast", "yes");
        let _ = set_option(&functions, mpv, "sw-fast", "yes"); // alias selon versions
        let _ = set_option(&functions, mpv, "sws-allow-zimg", "yes");
        let _ = set_option(&functions, mpv, "osd-level", "0");
        let _ = set_option(&functions, mpv, "video-osd", "no");
        // Diagnostic temporaire : journal mpv détaillé activé uniquement si
        // AVM_MPV_LOG_FILE est défini dans l'environnement du processus.
        // Le fichier peut contenir des URL de flux temporaires : ne pas le
        // publier sans en retirer les paramètres de signature / jetons.
        if let Ok(log_path) = std::env::var("AVM_MPV_LOG_FILE") {
            match set_option(&functions, mpv, "log-file", &log_path) {
                Ok(()) => match set_option(&functions, mpv, "msg-level", "all=debug") {
                    Ok(()) => log::info!(
                        "[playback] journal MPV détaillé activé : {}",
                        log_path
                    ),
                    Err(err) => log::warn!(
                        "[playback] impossible de régler msg-level MPV : {}",
                        err
                    ),
                },
                Err(err) => log::warn!(
                    "[playback] impossible d'activer le fichier journal MPV : {}",
                    err
                ),
            }
        }

        let rc = unsafe { (functions.initialize)(mpv.0) };
        if rc < 0 {
            return Err(error_string(&functions, rc));
        }
        observe(&functions, mpv, "time-pos", MpvFormat::Double);
        observe(&functions, mpv, "duration", MpvFormat::Double);
        observe(&functions, mpv, "pause", MpvFormat::Flag);
        observe(&functions, mpv, "paused-for-cache", MpvFormat::Flag);
        observe(&functions, mpv, "demuxer-cache-time", MpvFormat::Double);
        // Avance de tampon en secondes : pilote la start gate.
        observe(&functions, mpv, "demuxer-cache-duration", MpvFormat::Double);
        let gate = Arc::new(StartGate::new());
        let handle = Arc::new(Self {
            functions: functions.clone(),
            mpv,
            surface: Mutex::new(None),
            last_source: Arc::new(Mutex::new(None)),
            last_source_headers: Arc::new(Mutex::new(Vec::new())),
            load_epoch: Arc::new(AtomicU64::new(0)),
            request_epoch: Arc::new(AtomicU64::new(0)),
            stream_cache: Arc::new(StreamCache::new(PREFETCH_TTL, PREFETCH_MAX_ENTRIES)),
            audio_origin: Mutex::new(None),
            audio_session: AtomicBool::new(false),
            preferred_quality: Mutex::new(None),
            pot_cache: Mutex::new(None),
            pot_lock: Mutex::new(()),
            qualities_cache: Mutex::new(HashMap::new()),
            gate: gate.clone(),
            stop_epoch: Arc::new(AtomicU64::new(0)),
            spatial_level: AtomicU8::new(SpatialLevel::Off.as_u8()),
            cinema_level: AtomicU8::new(CinemaLevel::Off.as_u8()),
            audio_applied: AtomicU8::new(SPATIAL_UNKNOWN),
            equalizer: Mutex::new(EqualizerFilterConfig::default()),
            equalizer_rev: AtomicU64::new(0),
            audio_applied_eq_rev: AtomicU64::new(0),
        });
        std::thread::spawn(move || run_event_thread(functions, mpv, app_handle, gate));
        spawn_pot_prewarm(handle.clone());
        spawn_playback_diagnostics(handle.clone());
        if let Some(ytdlp) = locate_ytdlp() {
            warn_if_no_js_runtime(&ytdlp);
        }
        log::info!(
            "Playback Engine Bridge démarré (libmpv chargée depuis {})",
            library_path.display()
        );
        Ok(handle)
    }

    /// Point d'entrée unique de chargement : les URLs http(s) passent par
    /// l'extraction Cobalt/yt-dlp (`load_url`), tout le reste (fichiers
    /// locaux, flux directs déjà extraits) passe par `load_direct`.
    pub fn load(&self, path: &str) -> Result<(), String> {
        let req_epoch = self.request_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        // 0.6.1 : sans mode explicite, comportement historique (gate
        // armée pour les flux réseau) — évite qu'une session audio
        // précédente ne « fuie » vers une session vidéo.
        self.audio_session.store(false, Ordering::Relaxed);
        self.load_inner(path, req_epoch, false)
    }

    /// 0.6.1 / 0.9.x : chargement avec mode explicite ("audio" | "video" | "tv")
    /// et en-têtes HTTP optionnels (IPTV).
    pub fn load_with_mode_and_headers(
        &self,
        path: &str,
        mode: Option<&str>,
        headers: &[String],
    ) -> Result<(), String> {
        let req_epoch = self.request_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        if mode == Some("tv") {
            self.audio_session.store(false, Ordering::Relaxed);
            return self.load_tv_stream(path, headers);
        }
        let audio_only = mode == Some("audio");
        self.audio_session.store(audio_only, Ordering::Relaxed);
        self.load_inner(path, req_epoch, audio_only)
    }

    /// Charge une chaîne TV en direct (HLS, MPEG-TS, RTSP, RTMP…) directement dans libmpv
    /// sans jamais passer par Cobalt ou yt-dlp, avec en-têtes HTTP de la chaîne.
    pub fn load_tv_stream(&self, url: &str, headers: &[String]) -> Result<(), String> {
        let trimmed = url.trim();
        if trimmed.is_empty() {
            return Err("URL de chaîne TV vide.".to_string());
        }
        self.apply_audio_filter();
        self.configure_demuxer_cache(trimmed, false);
        self.load_epoch.fetch_add(1, Ordering::SeqCst);
        *self.last_source.lock().unwrap_or_else(|p| p.into_inner()) =
            Some((trimmed.to_string(), None));
        *self
            .last_source_headers
            .lock()
            .unwrap_or_else(|p| p.into_inner()) = headers.to_vec();
        *self.audio_origin.lock().unwrap_or_else(|p| p.into_inner()) = Some(trimmed.to_string());
        log::info!(
            "[playback] TV direct : {}",
            describe_stream_url(trimmed)
        );
        self.gate.arm();
        let _ = self.command(&["set", "pause", "yes"]);
        let opts = mpv_direct_stream_options(headers, None);
        if self
            .command(&["loadfile", trimmed, "replace", "0", &opts])
            .is_err()
        {
            self.command(&["loadfile", trimmed, "replace", "0", "ytdl=no"])
                .or_else(|_| self.command(&["loadfile", trimmed, "replace"]))?;
        }
        Ok(())
    }

    fn load_inner(&self, path: &str, req_epoch: u64, audio_only: bool) -> Result<(), String> {
        if path.starts_with("http://") || path.starts_with("https://") {
            let pref = *self
                .preferred_quality
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            return self.load_url_quality_inner_with_epoch(path, pref, req_epoch, audio_only);
        }
        self.load_direct(path, audio_only)
    }

    fn configure_demuxer_cache(&self, target: &str, audio_only: bool) {
        let (max_fwd, max_back, readahead_secs) = demuxer_cache_profile(target, audio_only);
        let _ = self.command(&["set", "demuxer-max-bytes", max_fwd]);
        let _ = self.command(&["set", "demuxer-max-back-bytes", max_back]);
        let _ = self.command(&["set", "demuxer-readahead-secs", readahead_secs]);
    }

    fn load_direct(&self, path: &str, audio_only: bool) -> Result<(), String> {
        // Spatialisation : chaîne audio dans l'état voulu AVANT le loadfile.
        self.apply_audio_filter();
        self.configure_demuxer_cache(path, audio_only);
        self.load_epoch.fetch_add(1, Ordering::SeqCst);
        *self.last_source.lock().unwrap_or_else(|p| p.into_inner()) =
            Some((path.to_string(), None));
        self.last_source_headers.lock().unwrap_or_else(|p| p.into_inner()).clear();
        // 0.6.0 (visualiseur) : pour un fichier local, l'origine = le chemin lui-même.
        *self.audio_origin.lock().unwrap_or_else(|p| p.into_inner()) =
            Some(path.to_string());
        if path.starts_with("http://") || path.starts_with("https://") {
            // 0.5.3 : flux réseau → start gate (pause jusqu'à 30 % de buffer),
            // sauf en mode audio.
            if audio_only {
                self.gate.disarm();
                if self
                    .command(&["loadfile", path, "replace", "0", "ytdl=no,vid=no"])
                    .is_err()
                {
                    self.command(&["loadfile", path, "replace"])?;
                }
                self.set_paused(false)
            } else {
                self.gate.arm();
                self.command(&["set", "pause", "yes"])?;
                self.command(&["loadfile", path, "replace"])?;
                Ok(())
            }
        } else {
            // Fichier local : lecture immédiate, pas de gate.
            self.gate.disarm();
            if audio_only {
                if self
                    .command(&["loadfile", path, "replace", "0", "vid=no"])
                    .is_err()
                {
                    self.command(&["loadfile", path, "replace"])?;
                }
            } else {
                self.command(&["loadfile", path, "replace"])?;
            }
            self.set_paused(false)
        }
    }

    /// 0.5.0 : lit une URL en appliquant la qualité préférée mémorisée.
    pub fn load_url(&self, url: &str) -> Result<(), String> {
        let pref = *self
            .preferred_quality
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        self.load_url_quality(url, pref)
    }

    /// Préchargement du média SUIVANT, pendant la lecture du média courant : l'extraction du flux
    /// (yt-dlp, plusieurs secondes) est faite à l'avance et mise en cache ; `load_url_quality`
    /// la retrouve et démarre sans attendre. `audio` = piste de Musique (audio seul), sinon
    /// vidéo AetherFy. Un fichier local est seulement « réchauffé » (lu en partie pour le cache
    /// du système). Bloquant : à appeler depuis un fil de travail, jamais le fil principal.
    pub fn prefetch(&self, target: &str, audio: bool) {
        let lower = target.to_lowercase();
        if !(lower.starts_with("http://") || lower.starts_with("https://")) {
            if !audio {
                warm_local_file(target);
            }
            return;
        }
        // Flux direct (HLS/HTTP) : mpv le lit tel quel, il n'y a rien à résoudre.
        if is_direct_stream(target) {
            return;
        }
        let kind = if audio { PrefetchKind::Audio } else { PrefetchKind::Video };
        let pref_height = if kind == PrefetchKind::Video {
            *self.preferred_quality.lock().unwrap_or_else(|p| p.into_inner())
        } else {
            None
        };
        let cache_key = stream_cache_key(target, pref_height);
        let Some(ytdlp) = locate_ytdlp() else { return };
        if !self.stream_cache.begin(kind, &cache_key) {
            return; // déjà préchargé, ou en cours
        }
        let t0 = Instant::now();
        let pot = self.pot_extractor_args();
        let result = match kind {
            PrefetchKind::Audio => extract_verified_audio_url(&ytdlp, target, &pot)
                .map(|a| ResolvedStream { video: a.url, audio: None, http_headers: a.http_headers }),
            PrefetchKind::Video => match cobalt_extract(target, pref_height) {
                Some(c) => Ok(ResolvedStream { video: c, audio: None, http_headers: Vec::new() }),
                None => match pref_height {
                    Some(h) => resolve_video_exact(&ytdlp, target, h, &pot, prefer_avc()),
                    None => resolve_video_auto(&ytdlp, target, &pot, prefer_avc()),
                },
            },
        };
        match &result {
            Ok(_) => log::info!(
                "[playback] préchargement ({kind:?}, q={pref_height:?}) prêt en {} ms : {target}",
                t0.elapsed().as_millis()
            ),
            Err(why) => log::warn!("[playback] préchargement ({kind:?}) échoué : {why}"),
        }
        self.stream_cache.finish(kind, &cache_key, result.ok());
    }

    /// 0.5.2 : cascade d'extraction avec PO Token.
    /// 1. Cobalt (si dispo) — 1 requête HTTP, non-throtté
    /// 2. yt-dlp web + POT (si sidecar dispo) — 1080p/4K VP9 non-throtté
    /// 3. yt-dlp cascade tv/android/ios (fallback) — 720p H.264
    pub fn load_url_quality(&self, url: &str, height: Option<i64>) -> Result<(), String> {
        let req_epoch = self.request_epoch.fetch_add(1, Ordering::SeqCst) + 1;
        let audio_only = self.audio_session.load(Ordering::Relaxed);
        self.load_url_quality_inner_with_epoch(url, height, req_epoch, audio_only)
    }

    fn load_url_quality_inner_with_epoch(
        &self,
        url: &str,
        height: Option<i64>,
        req_epoch: u64,
        audio_only: bool,
    ) -> Result<(), String> {
        let t0 = Instant::now();
        let res = self.load_url_quality_inner(url, height, req_epoch, audio_only);
        log::info!(
            "[playback] load_url_quality terminé en {} ms (ok={}, thread={:?})",
            t0.elapsed().as_millis(),
            res.is_ok(),
            std::thread::current().name()
        );
        res
    }

    fn is_request_stale(&self, req_epoch: u64) -> bool {
        self.request_epoch.load(Ordering::SeqCst) != req_epoch
    }

    fn load_url_quality_inner(
        &self,
        url: &str,
        height: Option<i64>,
        req_epoch: u64,
        audio_only: bool,
    ) -> Result<(), String> {
        // 0.9.2 — flux direct (HLS/HTTP) : mpv lit l'URL telle quelle,
        // sans Cobalt ni yt-dlp (démarrage immédiat, aucun échec d'extraction).
        if is_direct_stream(url) {
            if self.is_request_stale(req_epoch) {
                return Ok(());
            }
            log::info!("[playback] flux direct détecté : {url} (lecture immédiate, pas d'extraction)");
            *self.audio_origin.lock().unwrap_or_else(|p| p.into_inner()) =
                Some(url.to_string());
            return self.load_split(url, None, audio_only);
        }
        log::info!(
            "[playback] extraction des flux : {url} (qualité : {:?}, audio_only={audio_only})",
            height
        );
        // 0.6.0 (visualiseur) : mémorise l'URL d'origine AVANT toute
        // extraction — `load_split` ne reçoit que les flux extraits, pas
        // l'URL demandée par le frontend.
        *self.audio_origin.lock().unwrap_or_else(|p| p.into_inner()) =
            Some(url.to_string());
        // Musique (session audio) : flux audio seul, jamais la cascade vidéo (qualités 1080p/720p).
        if audio_only {
            // Préchargé pendant la piste précédente ou lu récemment : démarrage sans extraction.
            if let Some(ready) = self.stream_cache.get(PrefetchKind::Audio, url) {
                if self.is_request_stale(req_epoch) {
                    return Ok(());
                }
                log::info!("[playback] piste préchargée utilisée : extraction évitée");
                return self.load_audio_stream(&ready.video, &ready.http_headers);
            }
            let ytdlp = locate_ytdlp().ok_or_else(|| "yt-dlp introuvable".to_string())?;
            log::info!("[playback] extraction AUDIO seul : {url}");
            let audio = extract_verified_audio_url(&ytdlp, url, &self.pot_extractor_args())?;
            self.stream_cache.put(
                PrefetchKind::Audio,
                url,
                ResolvedStream {
                    video: audio.url.clone(),
                    audio: None,
                    http_headers: audio.http_headers.clone(),
                },
            );
            if self.is_request_stale(req_epoch) {
                log::info!("[playback] piste audio obsolète ignorée après extraction");
                return Ok(());
            }
            return self.load_audio_stream(&audio.url, &audio.http_headers);
        }
        // Vidéo : flux préchargé ou récemment résolu pour la qualité demandée.
        let video_cache_key = stream_cache_key(url, height);
        if let Some(ready) = self.stream_cache.get(PrefetchKind::Video, &video_cache_key) {
            if self.is_request_stale(req_epoch) {
                return Ok(());
            }
            log::info!("[playback] vidéo en cache ({:?}) utilisée : extraction évitée", height);
            let resume = if height.is_some() {
                self.get_property_double("time-pos").unwrap_or(0.0)
            } else {
                0.0
            };
            self.load_split(&ready.video, ready.audio.as_deref(), false)?;
            if resume > 1.0 {
                let _ = self.command(&["seek", &format!("{resume:.3}"), "absolute"]);
            }
            return Ok(());
        }
        // 1. Cobalt d'abord (si dispo, le plus rapide).
        if let Some(cobalt_url) = cobalt_extract(url, height) {
            self.stream_cache.put(
                PrefetchKind::Video,
                &video_cache_key,
                ResolvedStream {
                    video: cobalt_url.clone(),
                    audio: None,
                    http_headers: Vec::new(),
                },
            );
            if self.is_request_stale(req_epoch) {
                return Ok(());
            }
            log::info!("[playback] lecture via Cobalt (qualité {:?})", height);
            return self.load_split(&cobalt_url, None, false);
        }
        log::info!("[playback] Cobalt indisponible — bascule yt-dlp");
        let ytdlp = locate_ytdlp().ok_or_else(|| "yt-dlp introuvable".to_string())?;
        // 2. Sélection exacte (bouton Qualité) — dernier client gagnant puis cascade.
        if let Some(h) = height {
            let resume = self.get_property_double("time-pos").unwrap_or(0.0);
            if let Ok(stream) = resolve_video_exact(&ytdlp, url, h, &self.pot_extractor_args(), prefer_avc()) {
                self.stream_cache.put(PrefetchKind::Video, &video_cache_key, stream.clone());
                if self.is_request_stale(req_epoch) {
                    return Ok(());
                }
                self.load_split(&stream.video, stream.audio.as_deref(), false)?;
                if resume > 1.0 {
                    let _ = self.command(&["seek", &format!("{resume:.3}"), "absolute"]);
                }
                return Ok(());
            }
            log::warn!("[playback] {h}p indisponible partout — fallback auto");
        }
        // 3. Auto : dernier client gagnant / web+POT d'abord, puis cascade.
        let stream = resolve_video_auto(&ytdlp, url, &self.pot_extractor_args(), prefer_avc())?;
        self.stream_cache.put(PrefetchKind::Video, &video_cache_key, stream.clone());
        if self.is_request_stale(req_epoch) {
            return Ok(());
        }
        self.load_split(&stream.video, stream.audio.as_deref(), false)
    }

    /// Charge un flux audio YouTube déjà résolu. Les en-têtes renvoyés par yt-dlp
    /// doivent accompagner l’URL signée Googlevideo, sinon le CDN peut répondre 403.
    fn load_audio_stream(&self, url: &str, headers: &[String]) -> Result<(), String> {
        self.apply_audio_filter();
        self.configure_demuxer_cache(url, true);
        self.load_epoch.fetch_add(1, Ordering::SeqCst);
        *self.last_source.lock().unwrap_or_else(|p| p.into_inner()) =
            Some((url.to_string(), None));
        *self.last_source_headers.lock().unwrap_or_else(|p| p.into_inner()) = headers.to_vec();
        self.gate.disarm();
        let opts = mpv_direct_stream_options(headers, Some("vid=no"));
        if self
            .command(&["loadfile", url, "replace", "0", &opts])
            .is_err()
        {
            log::warn!("[playback] loadfile audio avec options complètes refusé — repli allégé");
            if self
                .command(&["loadfile", url, "replace", "0", "ytdl=no,vid=no"])
                .is_err()
            {
                self.command(&["loadfile", url, "replace"])?;
            }
        }
        self.set_paused(false)
    }

    /// Charge un flux vidéo (+ piste audio séparée éventuelle).
    /// 0.5.3 : arme la start gate (pause jusqu'à 30 % de buffer) —
    /// 0.6.1 : SAUF en session audio explicite (lecture immédiate).
    fn load_split(&self, video: &str, audio: Option<&str>, audio_only: bool) -> Result<(), String> {
        // Spatialisation : chaîne audio dans l'état voulu AVANT le loadfile
        // (couvre AetherFy, TV/HLS, changement de qualité…).
        self.apply_audio_filter();
        self.configure_demuxer_cache(video, audio_only);
        self.load_epoch.fetch_add(1, Ordering::SeqCst);
        *self.last_source.lock().unwrap_or_else(|p| p.into_inner()) =
            Some((video.to_string(), audio.map(|s| s.to_string())));
        self.last_source_headers.lock().unwrap_or_else(|p| p.into_inner()).clear();
        // 0.6.0 (visualiseur) : on NE touche PLUS à `audio_origin` ici.
        log::info!(
            "[playback] flux : vidéo {} | audio {}",
            describe_stream_url(video),
            audio.map(describe_stream_url).unwrap_or_else(|| "(intégré)".into())
        );
        if audio_only {
            // 0.6.1 : flux audio → pas de gate, démarrage immédiat.
            self.gate.disarm();
        } else {
            self.gate.arm();
            self.command(&["set", "pause", "yes"])?;
        }
        let base_opts = if audio_only { "ytdl=no,vid=no" } else { "ytdl=no" };
        match audio {
            Some(a) => {
                // Syntaxe mpv « %longueur%valeur » : sans elle, une virgule dans
                // l'URL coupe la valeur et loadfile échoue (« invalid parameter »,
                // vérifié sur mpv 0.37) → repli silencieux en vidéo SANS son.
                let opts = format!("{base_opts},audio-file=%{}%{}", a.len(), a);
                if self
                    .command(&["loadfile", video, "replace", "0", &opts])
                    .is_err()
                {
                    log::warn!("[playback] options loadfile non supportées — vidéo seule");
                    self.command(&["loadfile", video, "replace", "0", base_opts])?;
                }
            }
            None => self.command(&["loadfile", video, "replace", "0", base_opts])?,
        }
        if audio_only {
            self.set_paused(false)?;
        }
        Ok(())
    }

    /// 0.5.4 : lecture AUDIO SEUL (mode musique d'AetherFy). Extrait
    /// uniquement la meilleure piste audio (opus de préférence), sans
    /// flux vidéo : zéro décodage vidéo, zéro rendu logiciel.
    pub fn load_url_audio(&self, url: &str) -> Result<(), String> {
        // 0.6.1 : idem load_split — pas de start gate en audio.
        self.audio_session.store(true, Ordering::Relaxed);
        *self.audio_origin.lock().unwrap_or_else(|p| p.into_inner()) =
            Some(url.to_string());
        if let Some(ready) = self.stream_cache.get(PrefetchKind::Audio, url) {
            log::info!("[playback] piste audio en cache utilisée : extraction évitée");
            return self.load_audio_stream(&ready.video, &ready.http_headers);
        }
        let ytdlp = locate_ytdlp().ok_or_else(|| "yt-dlp introuvable".to_string())?;
        log::info!("[playback] extraction AUDIO seul : {url}");
        let audio = extract_verified_audio_url(&ytdlp, url, &self.pot_extractor_args())?;
        self.stream_cache.put(
            PrefetchKind::Audio,
            url,
            ResolvedStream {
                video: audio.url.clone(),
                audio: None,
                http_headers: audio.http_headers.clone(),
            },
        );
        self.load_audio_stream(&audio.url, &audio.http_headers)?;
        Ok(())
    }

    /// 0.5.2 : liste les résolutions disponibles, en profitant du cache et du POT si dispo.
    pub fn list_qualities(&self, url: &str) -> Result<Vec<QualityOption>, String> {
        {
            let mut guard = self.qualities_cache.lock().unwrap_or_else(|p| p.into_inner());
            if let Some((opts, at)) = guard.get(url) {
                if at.elapsed() < Duration::from_secs(10 * 60) {
                    return Ok(opts.clone());
                }
            }
            guard.retain(|_, (_, at)| at.elapsed() < Duration::from_secs(10 * 60));
        }
        let ytdlp = locate_ytdlp().ok_or_else(|| "yt-dlp introuvable".to_string())?;
        let pot_args = self.pot_extractor_args();
        let mut cmd = std::process::Command::new(&ytdlp);
        cmd.args([
            "-J",
            "--no-playlist",
            "--skip-download",
            "--no-warnings",
            "--extractor-args",
            "youtube:player-client=web,default",
        ]);
        if !pot_args.is_empty() {
            cmd.args(&pot_args);
        }
        cmd.arg(url);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000);
        let output = match cmd.output() {
            Ok(o) if o.status.success() => o,
            _ => {
                let mut cmd2 = std::process::Command::new(&ytdlp);
                cmd2.args(["-J", "--no-playlist", "--skip-download", "--no-warnings", url]);
                #[cfg(windows)]
                cmd2.creation_flags(0x08000000);
                cmd2.output().map_err(|e| e.to_string())?
            }
        };
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr).trim().to_string());
        }
        let json: serde_json::Value =
            serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
        let mut seen: std::collections::BTreeSet<(i64, bool)> = std::collections::BTreeSet::new();
        if let Some(formats) = json.get("formats").and_then(|f| f.as_array()) {
            for f in formats {
                let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
                if vcodec == "none" {
                    continue;
                }
                let h = f.get("height").and_then(|v| v.as_i64()).unwrap_or(0);
                if h <= 0 || h > 2160 {
                    continue;
                }
                let has_audio = f
                    .get("acodec")
                    .and_then(|v| v.as_str())
                    .map(|a| a != "none")
                    .unwrap_or(false);
                seen.insert((h, has_audio));
            }
        }
        let mut heights: Vec<i64> = seen.iter().map(|(h, _)| *h).collect();
        heights.sort_unstable();
        heights.dedup();
        heights.reverse();
        let out: Vec<QualityOption> = heights
            .into_iter()
            .map(|h| QualityOption {
                has_audio: seen.contains(&(h, true)),
                label: format!("{h}p"),
                height: h,
            })
            .collect();
        let mut guard = self.qualities_cache.lock().unwrap_or_else(|p| p.into_inner());
        if guard.len() >= 32 {
            guard.clear();
        }
        guard.insert(url.to_string(), (out.clone(), Instant::now()));
        Ok(out)
    }

    /// 0.5.2 : extraction hybride avec POT.
    pub fn extract_media(&self, url: &str) -> Result<ExtractedMedia, String> {
        self.extract_media_with_options(url, None, false)
    }

    pub fn extract_media_with_options(
        &self,
        url: &str,
        height: Option<i64>,
        audio_only: bool,
    ) -> Result<ExtractedMedia, String> {
        let ytdlp = locate_ytdlp().ok_or_else(|| "yt-dlp introuvable".to_string())?;
        let pot_args = self.pot_extractor_args();
        if audio_only {
            log::info!("[playback] extraction AUDIO web (Diffuser) : {url}");
            let audio = extract_verified_audio_url(&ytdlp, url, &pot_args)?;
            return Ok(ExtractedMedia {
                kind: "merged".into(),
                url: audio.url,
                audio_url: None,
            });
        }
        let format_selector = match height {
            Some(h) if h > 0 => format!(
                "b[vcodec^=avc1][acodec!=none][height<={h}]/bv*[vcodec^=avc1][height<={h}]+ba/b[height<={h}]/b"
            ),
            _ => "b[vcodec^=avc1][acodec!=none][height<=720]/bv*[vcodec^=avc1][height<=1080]+ba/b"
                .to_string(),
        };
        log::info!("[playback] extraction hybride (HTML5/mpv, height={height:?}) : {url}");
        if !pot_args.is_empty() {
            let mut cmd = std::process::Command::new(&ytdlp);
            cmd.args([
                "-f",
                &format_selector,
                "-g",
                "--no-playlist",
                "--no-warnings",
                "--extractor-args",
                "youtube:player-client=web,default",
            ]);
            cmd.args(&pot_args);
            cmd.arg(url);
            #[cfg(windows)]
            cmd.creation_flags(0x08000000);
            if let Ok(output) = cmd.output() {
                if output.status.success() {
                    let urls: Vec<String> = String::from_utf8_lossy(&output.stdout)
                        .lines()
                        .map(str::trim)
                        .filter(|l| !l.is_empty())
                        .map(|s| s.to_string())
                        .collect();
                    if !urls.is_empty() {
                        return Ok(if urls.len() == 1 {
                            ExtractedMedia {
                                kind: "merged".into(),
                                url: urls[0].clone(),
                                audio_url: None,
                            }
                        } else {
                            ExtractedMedia {
                                kind: "split".into(),
                                url: urls[0].clone(),
                                audio_url: Some(urls[1].clone()),
                            }
                        });
                    }
                }
            }
        }
        let configs: &[&[&str]] = &[
            &[],
            &["--extractor-args", "youtube:player_client=android"],
            &["--extractor-args", "youtube:player_client=tv"],
        ];
        let mut last_err = String::new();
        for extra in configs {
            let mut cmd = std::process::Command::new(&ytdlp);
            cmd.args([
                "-f",
                &format_selector,
                "-g",
                "--no-playlist",
                "--no-warnings",
            ]);
            cmd.args(*extra);
            cmd.arg(url);
            #[cfg(windows)]
            cmd.creation_flags(0x08000000);
            match cmd.output() {
                Ok(output) if output.status.success() => {
                    let urls: Vec<String> = String::from_utf8_lossy(&output.stdout)
                        .lines()
                        .map(str::trim)
                        .filter(|l| !l.is_empty())
                        .map(|s| s.to_string())
                        .collect();
                    if urls.is_empty() {
                        last_err = "aucun flux extrait".to_string();
                        continue;
                    }
                    return Ok(if urls.len() == 1 {
                        ExtractedMedia {
                            kind: "merged".into(),
                            url: urls[0].clone(),
                            audio_url: None,
                        }
                    } else {
                        ExtractedMedia {
                            kind: "split".into(),
                            url: urls[0].clone(),
                            audio_url: Some(urls[1].clone()),
                        }
                    });
                }
                Ok(output) => {
                    last_err = String::from_utf8_lossy(&output.stderr).trim().to_string();
                }
                Err(e) => last_err = e.to_string(),
            }
        }
        Err(format!("yt-dlp en échec : {last_err}"))
    }

    /// 0.5.2 : renvoie les args yt-dlp pour utiliser le PO Token (vide si indisponible).
    fn pot_extractor_args(&self) -> Vec<String> {
        let Some((visitor, token)) = self.fetch_pot_token() else {
            return Vec::new();
        };
        vec![
            "--extractor-args".to_string(),
            format!("youtube:player_client=web,default;po_token=web.gvs+{token};po_token=web.player+{token};visitor_data={visitor}"),
        ]
    }

    /// 0.5.2 : récupère un PO Token (cache `CACHE_TTL_SECS`), ou None si sidecar absent/échec.
    /// Le token est pré-généré au démarrage et rafraîchi en tâche de fond
    /// (voir `spawn_pot_prewarm`) : un clic sur une vidéo ne paie normalement
    /// plus la génération (processus sidecar, plusieurs secondes à froid).
    fn fetch_pot_token(&self) -> Option<(String, String)> {
        {
            let guard = self.pot_cache.lock().unwrap_or_else(|p| p.into_inner());
            if let Some((v, t, instant)) = guard.as_ref() {
                if instant.elapsed() < Duration::from_secs(POT_CACHE_TTL_SECS) {
                    return Some((v.clone(), t.clone()));
                }
            }
        }
        let _gen_guard = self.pot_lock.lock().unwrap_or_else(|p| p.into_inner());
        {
            let guard = self.pot_cache.lock().unwrap_or_else(|p| p.into_inner());
            if let Some((v, t, instant)) = guard.as_ref() {
                if instant.elapsed() < Duration::from_secs(POT_CACHE_TTL_SECS) {
                    return Some((v.clone(), t.clone()));
                }
            }
        }
        self.generate_pot_token()
    }

    /// Lance le sidecar bgutil-pot et met le résultat en cache (sans
    /// consulter le cache — utilisé par le rafraîchissement anticipé).
    fn generate_pot_token(&self) -> Option<(String, String)> {
        let t_pot = Instant::now();
        let pot_bin = locate_bgutil_pot()?;
        let mut cmd = std::process::Command::new(&pot_bin);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        let output = match cmd.output() {
            Ok(o) if o.status.success() => o,
            Ok(o) => {
                log::warn!(
                    "[playback] bgutil-pot a échoué : {}",
                    String::from_utf8_lossy(&o.stderr).trim()
                );
                return None;
            }
            Err(e) => {
                log::warn!("[playback] impossible de lancer bgutil-pot : {e}");
                return None;
            }
        };
        let stdout = String::from_utf8_lossy(&output.stdout);
        let json: serde_json::Value = match serde_json::from_str(&stdout) {
            Ok(j) => j,
            Err(e) => {
                log::warn!("[playback] bgutil-pot JSON invalide : {e}");
                return None;
            }
        };
        let token = json.get("poToken").and_then(|v| v.as_str())?.to_string();
        let visitor = json.get("contentBinding").and_then(|v| v.as_str())?.to_string();
        if token.is_empty() || visitor.is_empty() {
            log::warn!("[playback] bgutil-pot : token ou visitor vide");
            return None;
        }
        log::info!(
            "[playback] PO Token généré en {} ms (visitor={}…, token={}…)",
            t_pot.elapsed().as_millis(),
            &visitor[..visitor.len().min(20)],
            &token[..token.len().min(20)]
        );
        *self.pot_cache.lock().unwrap_or_else(|p| p.into_inner()) =
            Some((visitor.clone(), token.clone(), Instant::now()));
        Some((visitor, token))
    }

    /// Stoppe mpv sans effet de bord — pour libérer la place quand le
    /// frontend bascule sur le lecteur HTML5.
    pub fn unload(&self) -> Result<(), String> {
        self.command(&["stop"])
    }

    /// 0.6.0 (visualiseur) : source réellement chargée dans mpv.
    pub fn current_source(&self) -> Option<(String, Option<String>)> {
        self.last_source
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    /// 0.6.0 (visualiseur) : URL d'origine demandée (page YouTube, fichier…).
    pub fn current_origin(&self) -> Option<String> {
        self.audio_origin
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone()
    }

    /// 0.6.0 (visualiseur) : position de lecture courante (resync).
    pub fn current_position(&self) -> f64 {
        self.get_property_double("time-pos").unwrap_or(0.0)
    }

    pub fn set_paused(&self, paused: bool) -> Result<(), String> {
        // 0.5.3 : action utilisateur explicite → priorité sur la start gate.
        self.gate.disarm();
        // 0.5.4 : pause/reprise repart sur une ardoise propre — les trames
        // encore « en vol » avant la pause sont abandonnées.
        if let Some(state) = self.surface.lock().unwrap_or_else(|p| p.into_inner()).as_ref() {
            state.in_flight_frames.store(0, Ordering::Relaxed);
        }
        self.set_property_flag("pause", paused)
    }

    pub fn seek_absolute(&self, seconds: f64) -> Result<(), String> {
        // 0.5.3 : un seek utilisateur prend la main immédiatement.
        self.gate.disarm();
        self.command(&["seek", &format!("{seconds:.3}"), "absolute"])
    }

    pub fn set_volume(&self, volume: f64) -> Result<(), String> {
        self.set_property_double("volume", volume.clamp(0.0, 1.0) * 100.0)
    }

    pub fn set_muted(&self, muted: bool) -> Result<(), String> {
        self.set_property_flag("mute", muted)
    }

    pub fn set_rate(&self, rate: f64) -> Result<(), String> {
        self.set_property_double("speed", rate.clamp(0.25, 4.0))
    }

    pub fn set_audio_track(&self, track_id: i64) -> Result<(), String> {
        self.command(&["set", "aid", &track_id.to_string()])
    }

    /// Spatialisation audio : fixe le niveau voulu et l'applique tout de suite
    /// au média en cours. Le niveau reste mémorisé dans le moteur et est
    /// ré-appliqué avant chaque chargement (`apply_audio_filter`).
    pub fn set_spatial_level(&self, level: SpatialLevel) -> Result<(), String> {
        self.spatial_level.store(level.as_u8(), Ordering::Relaxed);
        self.try_apply_audio_filter()
    }

    /// Ambiance cinéma : même principe que `set_spatial_level`.
    pub fn set_cinema_level(&self, level: CinemaLevel) -> Result<(), String> {
        self.cinema_level.store(level.as_u8(), Ordering::Relaxed);
        self.try_apply_audio_filter()
    }

    /// Applique les DEUX niveaux d'un coup (aperçu A/B des Paramètres : un seul
    /// changement de chaîne audio au lieu de deux).
    pub fn set_audio_effects(
        &self,
        spatial: SpatialLevel,
        cinema: CinemaLevel,
    ) -> Result<(), String> {
        self.spatial_level.store(spatial.as_u8(), Ordering::Relaxed);
        self.cinema_level.store(cinema.as_u8(), Ordering::Relaxed);
        self.try_apply_audio_filter()
    }

    /// Égaliseur 10 bandes + effets : met à jour la configuration et l'applique
    /// immédiatement au média en cours (ainsi qu'aux suivants).
    pub fn set_equalizer(&self, config: EqualizerFilterConfig) -> Result<(), String> {
        let clean = config.sanitized();
        {
            let mut guard = self.equalizer.lock().unwrap_or_else(|p| p.into_inner());
            *guard = clean;
        }
        self.equalizer_rev.fetch_add(1, Ordering::Relaxed);
        self.try_apply_audio_filter()
    }

    /// Place la chaîne `af` de mpv dans l'état voulu si elle ne l'y est pas déjà.
    fn try_apply_audio_filter(&self) -> Result<(), String> {
        let spatial = self.spatial_level.load(Ordering::Relaxed);
        let cinema = self.cinema_level.load(Ordering::Relaxed);
        let eq_rev = self.equalizer_rev.load(Ordering::Relaxed);
        let wanted = spatial * 4 + cinema;
        if self.audio_applied.load(Ordering::Relaxed) == wanted
            && self.audio_applied_eq_rev.load(Ordering::Relaxed) == eq_rev
        {
            return Ok(());
        }
        let eq = self
            .equalizer
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clone();
        let filter =
            build_audio_filter_with_eq(SpatialLevel::from_u8(spatial), CinemaLevel::from_u8(cinema), &eq);
        self.command(&["set", "af", &filter])?;
        self.audio_applied.store(wanted, Ordering::Relaxed);
        self.audio_applied_eq_rev.store(eq_rev, Ordering::Relaxed);
        Ok(())
    }

    /// Variante « au chargement » : ne doit JAMAIS empêcher la lecture.
    fn apply_audio_filter(&self) {
        if let Err(err) = self.try_apply_audio_filter() {
            log::warn!("[playback] effets audio non appliqués : {err}");
        }
    }

    pub fn set_subtitle_track(&self, track_id: Option<i64>) -> Result<(), String> {
        match track_id {
            Some(id) => self.command(&["set", "sid", &id.to_string()]),
            None => self.command(&["set", "sid", "no"]),
        }
    }

    pub fn list_tracks(&self) -> Result<TrackList, String> {
        let count = self
            .get_property_int64("track-list/count")
            .unwrap_or(0)
            .max(0);
        let mut list = TrackList::default();
        for index in 0..count {
            let Ok(id) = self.get_property_int64(&format!("track-list/{index}/id")) else {
                continue;
            };
            let Some(track_type) =
                self.get_property_string_opt(&format!("track-list/{index}/type"))
            else {
                continue;
            };
            let track = PlayerTrack {
                id,
                lang: self.get_property_string_opt(&format!("track-list/{index}/lang")),
                title: self.get_property_string_opt(&format!("track-list/{index}/title")),
                selected: self
                    .get_property_flag(&format!("track-list/{index}/selected"))
                    .unwrap_or(false),
            };
            match track_type.as_str() {
                "audio" => list.audio.push(track),
                "sub" => list.subtitles.push(track),
                _ => {}
            }
        }
        Ok(list)
    }

        /// 0.9.14 — Arrêt PROPRE + SILENCE IMMÉDIAT :
    /// 1) Pause mpv : coupe l'audio en < 50 ms, AVANT que le stop ne
    ///    purge le cache HLS (qui peut prendre plusieurs secondes sur
    ///    un flux live en buffer).
    /// 2) Stop : libère décodeurs, démuxeur, cache.
    /// 3) Détachement du thread de rendu (arrête sw_render).
    /// 4) Désarmement de la start gate.
    pub fn stop(&self) -> Result<(), String> {
        let t0 = Instant::now();
        // 0. Invalide tout rechargement correctif différé (attach_surface)
        //    et oublie la source : sans cela, un `attach_surface` tardif
        //    (ou déjà en attente) rechargeait `last_source` 300 ms plus
        //    tard et relançait l'audio après le stop.
        self.stop_epoch.fetch_add(1, Ordering::SeqCst);
        self.request_epoch.fetch_add(1, Ordering::SeqCst);
        *self.last_source.lock().unwrap_or_else(|p| p.into_inner()) = None;
        // 1. Pause immédiate : coupe l'audio avant même que le stop
        //    n'ait fini de démonter le démuxeur.
        let _ = self.set_property_flag("pause", true);
        let t_pause = t0.elapsed();
        // 2. Stop : arrête la lecture et libère les ressources.
        let result = self.command(&["stop"]);
        let t_stop = t0.elapsed();
        // 3. Détache la surface (arrête le thread sw_render) et réduit le cache mpv.
        self.detach_internal();
        sw_render::clear_latest_frame();
        let _ = self.command(&["set", "demuxer-max-bytes", "16MiB"]);
        let _ = self.command(&["set", "demuxer-max-back-bytes", "4MiB"]);
        let _ = self.command(&["set", "demuxer-readahead-secs", "0"]);
        let t_detach = t0.elapsed();
        // 4. Désarme la start gate (un load suivant repart propre).
        self.gate.disarm();
        log::info!(
            "[playback] stop() : pause {} ms, stop {} ms, détachement {} ms (cumulés)",
            t_pause.as_millis(),
            t_stop.as_millis(),
            t_detach.as_millis()
        );
        result
    }

    pub fn redraw(&self) -> Result<(), String> {
        self.command(&["seek", "0", "relative"])
    }

    pub fn capture_screenshot(&self, target_path: &str) -> Result<(), String> {
        self.command(&["screenshot-to-file", target_path, "video"])
    }

    pub fn attach_surface(
        &self,
        channel: Channel<InvokeResponseBody>,
        width: i32,
        height: i32,
    ) -> Result<(), String> {
        let mut guard = self.surface.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(mut previous) = guard.take() {
            previous.stop_flag.store(true, Ordering::Relaxed);
            if let Some(render_thread) = previous.render_thread.take() {
                let _ = render_thread.join();
            }
        }
        log::info!(
            "[playback] attach_surface {width}x{height} — la source sera RECHARGÉE dans 300 ms (cache perdu)"
        );
        let size = Arc::new((AtomicI32::new(width), AtomicI32::new(height)));
        let stop_flag = Arc::new(AtomicBool::new(false));
        let in_flight_frames = Arc::new(AtomicI32::new(0));
        let functions = self.functions.clone();
        let mpv = sw_render::MpvHandlePtr(self.mpv.0);
        let render_stop_flag = stop_flag.clone();
        let render_size = size.clone();
        let render_in_flight = in_flight_frames.clone();
        let render_thread = std::thread::spawn(move || {
            sw_render::run(
                functions,
                mpv,
                channel,
                render_stop_flag,
                render_size,
                render_in_flight,
            );
        });
        *guard = Some(SurfaceState {
            stop_flag,
            render_thread: Some(render_thread),
            size,
            in_flight_frames,
        });
        // 0.5.0 (correctif écran noir) : le VO libmpv de mpv a pu démarrer
        // AVANT que ce contexte de rendu existe → rechargement complet de
        // la source 300 ms plus tard pour réinitialiser le VO AVEC le
        // contexte présent. Configuration d'origine PROUVÉE (image OK sur
        // HLS TV) : ni skip « flux direct » (0.9.12 → plus aucun son),
        // ni wake seek (0.9.10 → image toujours noire).
        let last_source = self.last_source.clone();
        let last_source_headers = self.last_source_headers.clone();
        let load_epoch = self.load_epoch.clone();
        let load_epoch_at_attach = load_epoch.load(Ordering::SeqCst);
        let functions_for_reload = self.functions.clone();
        let mpv_addr = self.mpv.0 as usize;
        let gate = self.gate.clone();
        let stop_epoch = self.stop_epoch.clone();
        let epoch_at_attach = stop_epoch.load(Ordering::SeqCst);
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(300));
            // Un stop() est intervenu pendant les 300 ms d'attente : ne
            // surtout pas relancer le flux (audio fantôme sans image).
            if stop_epoch.load(Ordering::SeqCst) != epoch_at_attach {
                log::info!(
                    "[playback] rechargement correctif annulé : stop() intervenu depuis attach_surface"
                );
                return;
            }
            // La source est relue ICI, après l'attente — jamais à l'attache : changer d'épisode
            // rattache la surface AVANT que le nouvel épisode soit chargé, et l'ancienne source
            // revenait écraser le nouvel épisode (l'interface annonçait l'épisode 2, l'épisode 1
            // était relu). Si un chargement a eu lieu depuis l'attache, rien à corriger.
            let source_now = last_source.lock().unwrap_or_else(|p| p.into_inner()).clone();
            let (video, audio) = match corrective_reload_decision(
                load_epoch_at_attach,
                load_epoch.load(Ordering::SeqCst),
                source_now,
            ) {
                CorrectiveReload::Skip(why) => {
                    log::info!("[playback] rechargement correctif annulé : {why}");
                    return;
                }
                CorrectiveReload::Reload { video, audio } => (video, audio),
            };
            let mpv_ptr = mpv_addr as *mut c_void;
            // Reprend la position courante pour que le rechargement
            // correctif ne remette PAS la lecture à zéro.
            let resume_cname = CString::new("time-pos").unwrap_or_default();
            let mut resume_val: f64 = 0.0;
            let rc = unsafe {
                (functions_for_reload.get_property)(
                    mpv_ptr,
                    resume_cname.as_ptr(),
                    MpvFormat::Double as c_int,
                    &mut resume_val as *mut _ as *mut c_void,
                )
            };
            let resume = if rc < 0 { 0.0 } else { resume_val };
            let mut c_args = vec![
                CString::new("loadfile").unwrap_or_default(),
                CString::new(video.as_str()).unwrap_or_default(),
                CString::new("replace").unwrap_or_default(),
                CString::new("0").unwrap_or_default(),
            ];
            // Options du loadfile. Même quoting `%n%` que `load_split` (virgule
            // dans l'URL). La reprise passe par `start=` : un `seek` lancé
            // juste après `loadfile` échoue (« error running command », fichier
            // pas encore ouvert — vérifié sur mpv 0.37) et la lecture repartait
            // de 0:00, tampon vide, à chaque attache de surface (PiP, plein écran…).
            let headers = last_source_headers.lock().unwrap_or_else(|p| p.into_inner()).clone();
            let mut opts: Vec<String> = vec![mpv_direct_stream_options(&headers, None)];
            if let Some(a) = &audio {
                opts.push(format!("audio-file=%{}%{}", a.len(), a));
            }
            if resume > 1.0 {
                opts.push(format!("start={resume:.3}"));
            }
            log::info!(
                "[playback] rechargement correctif : reprise à {resume:.1}s, audio externe={}",
                audio.is_some()
            );
            if !opts.is_empty() {
                c_args.push(CString::new(opts.join(",")).unwrap_or_default());
            }
            let mut ptrs: Vec<*const c_char> = c_args.iter().map(|a| a.as_ptr()).collect();
            ptrs.push(std::ptr::null());
            unsafe {
                (functions_for_reload.command)(mpv_ptr, ptrs.as_ptr());
            }
            // 0.5.3 : après le reload correctif, on ne coupe PAS la start
            // gate si elle est armée. On ne dépause que si aucune gate
            // n'est active (fichiers locaux, re-mounts).
            if !gate.armed.load(Ordering::Relaxed) {
                let c_unpause = vec![
                    CString::new("set").unwrap_or_default(),
                    CString::new("pause").unwrap_or_default(),
                    CString::new("no").unwrap_or_default(),
                ];
                let mut uptrs: Vec<*const c_char> =
                    c_unpause.iter().map(|a| a.as_ptr()).collect();
                uptrs.push(std::ptr::null());
                unsafe {
                    (functions_for_reload.command)(mpv_ptr, uptrs.as_ptr());
                }
            }
            // Filet de sécurité : un stop() a pu s'intercaler entre le
            // contrôle ci-dessus et le loadfile (fenêtre de quelques µs).
            // Dans ce cas on coupe immédiatement ce qu'on vient de relancer.
            if stop_epoch.load(Ordering::SeqCst) != epoch_at_attach {
                log::warn!(
                    "[playback] rechargement correctif : stop() intervenu pendant le reload — arrêt immédiat"
                );
                let c_stop = vec![CString::new("stop").unwrap_or_default()];
                let mut stptrs: Vec<*const c_char> = c_stop.iter().map(|a| a.as_ptr()).collect();
                stptrs.push(std::ptr::null());
                unsafe {
                    (functions_for_reload.command)(mpv_ptr, stptrs.as_ptr());
                }
            }
        });
        Ok(())
    }

    pub fn ack_frame(&self) {
        let guard = self.surface.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(state) = guard.as_ref() {
            // 0.5.6 : borne basse STRICTE — un accusé ne doit JAMAIS faire
            // descendre in_flight sous 0 (double-ack frontend, ack d'une
            // trame tirée par le polling…).
            let _ = state.in_flight_frames.try_update(
                Ordering::Relaxed,
                Ordering::Relaxed,
                |v| if v > 0 { Some(v - 1) } else { None },
            );
        }
    }

    pub fn resize_surface(&self, width: i32, height: i32) {
        let guard = self.surface.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(state) = guard.as_ref() {
            state.size.0.store(width, Ordering::Relaxed);
            state.size.1.store(height, Ordering::Relaxed);
        }
    }

    fn detach_internal(&self) {
        let previous = self
            .surface
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .take();
        if let Some(mut state) = previous {
            state.stop_flag.store(true, Ordering::Relaxed);
            if let Some(render_thread) = state.render_thread.take() {
                let _ = render_thread.join();
            }
        }
    }

    fn command(&self, args: &[&str]) -> Result<(), String> {
        let c_args: Vec<CString> = args
            .iter()
            .map(|arg| CString::new(*arg).unwrap_or_default())
            .collect();
        let mut ptrs: Vec<*const std::os::raw::c_char> =
            c_args.iter().map(|arg| arg.as_ptr()).collect();
        ptrs.push(std::ptr::null());
        let rc = unsafe { (self.functions.command)(self.mpv.0, ptrs.as_ptr()) };
        if rc < 0 {
            Err(error_string(&self.functions, rc))
        } else {
            Ok(())
        }
    }

    fn set_property_flag(&self, name: &str, value: bool) -> Result<(), String> {
        let cname = CString::new(name).unwrap_or_default();
        let mut raw: c_int = if value { 1 } else { 0 };
        let rc = unsafe {
            (self.functions.set_property)(
                self.mpv.0,
                cname.as_ptr(),
                MpvFormat::Flag as c_int,
                &mut raw as *mut _ as *mut c_void,
            )
        };
        if rc < 0 {
            Err(error_string(&self.functions, rc))
        } else {
            Ok(())
        }
    }

    fn set_property_double(&self, name: &str, value: f64) -> Result<(), String> {
        let cname = CString::new(name).unwrap_or_default();
        let mut raw = value;
        let rc = unsafe {
            (self.functions.set_property)(
                self.mpv.0,
                cname.as_ptr(),
                MpvFormat::Double as c_int,
                &mut raw as *mut _ as *mut c_void,
            )
        };
        if rc < 0 {
            Err(error_string(&self.functions, rc))
        } else {
            Ok(())
        }
    }

    fn get_property_int64(&self, name: &str) -> Result<i64, String> {
        let cname = CString::new(name).unwrap_or_default();
        let mut value: i64 = 0;
        let rc = unsafe {
            (self.functions.get_property)(
                self.mpv.0,
                cname.as_ptr(),
                MpvFormat::Int64 as c_int,
                &mut value as *mut _ as *mut c_void,
            )
        };
        if rc < 0 {
            Err(error_string(&self.functions, rc))
        } else {
            Ok(value)
        }
    }

    /// Propriété mpv de type chaîne (ex. `video-format`, `hwdec-current`).
    fn get_property_string(&self, name: &str) -> Result<String, String> {
        let cname = CString::new(name).unwrap_or_default();
        let mut raw: *mut c_char = std::ptr::null_mut();
        let rc = unsafe {
            (self.functions.get_property)(
                self.mpv.0,
                cname.as_ptr(),
                MpvFormat::String as c_int,
                &mut raw as *mut _ as *mut c_void,
            )
        };
        if rc < 0 {
            return Err(error_string(&self.functions, rc));
        }
        if raw.is_null() {
            return Ok(String::new());
        }
        let value = unsafe { CStr::from_ptr(raw) }.to_string_lossy().into_owned();
        unsafe { (self.functions.free)(raw as *mut c_void) };
        Ok(value)
    }

    fn get_property_flag(&self, name: &str) -> Result<bool, String> {
        let cname = CString::new(name).unwrap_or_default();
        let mut value: c_int = 0;
        let rc = unsafe {
            (self.functions.get_property)(
                self.mpv.0,
                cname.as_ptr(),
                MpvFormat::Flag as c_int,
                &mut value as *mut _ as *mut c_void,
            )
        };
        if rc < 0 {
            Err(error_string(&self.functions, rc))
        } else {
            Ok(value != 0)
        }
    }

    fn get_property_double(&self, name: &str) -> Result<f64, String> {
        let cname = CString::new(name).unwrap_or_default();
        let mut value: f64 = 0.0;
        let rc = unsafe {
            (self.functions.get_property)(
                self.mpv.0,
                cname.as_ptr(),
                MpvFormat::Double as c_int,
                &mut value as *mut _ as *mut c_void,
            )
        };
        if rc < 0 {
            Err(error_string(&self.functions, rc))
        } else {
            Ok(value)
        }
    }

    fn get_property_string_opt(&self, name: &str) -> Option<String> {
        let cname = CString::new(name).ok()?;
        let mut ptr: *mut c_char = std::ptr::null_mut();
        let rc = unsafe {
            (self.functions.get_property)(
                self.mpv.0,
                cname.as_ptr(),
                MpvFormat::String as c_int,
                &mut ptr as *mut _ as *mut c_void,
            )
        };
        if rc < 0 || ptr.is_null() {
            return None;
        }
        let value = unsafe { CStr::from_ptr(ptr) }.to_string_lossy().to_string();
        unsafe { (self.functions.free)(ptr as *mut c_void) };
        Some(value)
    }
}

fn set_option(
    functions: &MpvFunctions,
    mpv: MpvHandlePtr,
    name: &str,
    value: &str,
) -> Result<(), String> {
    let cname = CString::new(name).unwrap_or_default();
    let cvalue = CString::new(value).unwrap_or_default();
    let rc = unsafe { (functions.set_option_string)(mpv.0, cname.as_ptr(), cvalue.as_ptr()) };
    if rc < 0 {
        Err(error_string(functions, rc))
    } else {
        Ok(())
    }
}

fn observe(functions: &MpvFunctions, mpv: MpvHandlePtr, name: &str, format: MpvFormat) {
    let cname = CString::new(name).unwrap_or_default();
    unsafe {
        (functions.observe_property)(mpv.0, 0, cname.as_ptr(), format as c_int);
    }
}

fn error_string(functions: &MpvFunctions, code: c_int) -> String {
    unsafe {
        let ptr = (functions.error_string)(code);
        if ptr.is_null() {
            format!("erreur mpv {code}")
        } else {
            CStr::from_ptr(ptr).to_string_lossy().to_string()
        }
    }
}

/// Résumé SANS JETON d'une URL de flux, pour les logs : hôte, `mime`, `itag`.
/// Permet de voir d'un coup d'œil si le flux vient de googlevideo ou d'un
/// serveur tiers (Cobalt), et quel codec a été retenu (`mime=video/webm` =
/// VP9/AV1, `video/mp4` = H.264/AV1 selon l'itag).
fn describe_stream_url(url: &str) -> String {
    let host = url
        .split("://")
        .nth(1)
        .and_then(|rest| rest.split('/').next())
        .unwrap_or("?");
    let param = |key: &str| -> Option<&str> {
        let query = url.split_once('?')?.1;
        query
            .split('&')
            .find_map(|kv| kv.strip_prefix(key).and_then(|v| v.strip_prefix('=')))
    };
    format!(
        "{host} (mime={}, itag={})",
        param("mime").unwrap_or("?"),
        param("itag").unwrap_or("?")
    )
}

/// Essai de fluidité : `AVM_PREFER_AVC=1` fait préférer le H.264 à AV1/VP9
/// (que yt-dlp classe en tête). Sur le rendu logiciel de l'app, le décodage
/// H.264 est nettement plus léger. Désactivé par défaut.
fn prefer_avc() -> bool {
    static V: OnceLock<bool> = OnceLock::new();
    *V.get_or_init(|| std::env::var("AVM_PREFER_AVC").as_deref() == Ok("1"))
}

/// Depuis yt-dlp 2025.11.12, un runtime JavaScript externe (Deno par défaut)
/// est requis pour résoudre les défis YouTube (signature, `n`). Sans lui :
/// formats manquants, flux bridés, erreurs 403 — et `--no-warnings` masque
/// l'avertissement de yt-dlp. On le signale donc une fois au démarrage.
fn warn_if_no_js_runtime(ytdlp: &std::path::Path) {
    let exe = if cfg!(windows) { "deno.exe" } else { "deno" };
    let beside_ytdlp = ytdlp.parent().map(|d| d.join(exe)).filter(|p| p.exists());
    let in_path = std::env::var_os("PATH").and_then(|paths| {
        std::env::split_paths(&paths)
            .map(|d| d.join(exe))
            .find(|p| p.exists())
    });
    match beside_ytdlp.or(in_path) {
        Some(found) => log::info!("[playback] runtime JS pour yt-dlp : {}", found.display()),
        None => log::warn!(
            "[playback] AUCUN runtime JavaScript (deno) trouvé pour yt-dlp : depuis yt-dlp \
             2025.11.12, YouTube sans lui peut renvoyer des formats manquants, bridés ou des \
             erreurs 403 (cause possible de « mise en mémoire tampon » fréquente). Placer \
             `{exe}` à côté de yt-dlp (ce dossier est ajouté au PATH par l'app)."
        ),
    }
}

/// Diagnostic de lecture : toutes les 5 s, tant qu'un média est chargé et
/// qu'il joue (ou attend son tampon), trace l'état du cache et du rendu.
/// Sert à départager « réseau trop lent » (avance ≈ 0, débit < débit du flux),
/// « décodage/rendu trop lent » (images perdues qui montent) et « source
/// rechargée » (compteurs remis à zéro).
fn spawn_playback_diagnostics(handle: Arc<PlaybackEngineHandle>) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(5));
        let Ok(pos) = handle.get_property_double("time-pos") else {
            continue;
        };
        let waiting = handle.get_property_flag("paused-for-cache").unwrap_or(false);
        let paused = handle.get_property_flag("pause").unwrap_or(false);
        if paused && !waiting {
            continue;
        }
        let ahead = handle.get_property_double("demuxer-cache-duration").unwrap_or(-1.0);
        let speed_kib = handle.get_property_int64("cache-speed").unwrap_or(-1) / 1024;
        let fps = handle.get_property_double("estimated-vf-fps").unwrap_or(-1.0);
        let src_fps = handle.get_property_double("container-fps").unwrap_or(-1.0);
        let vo_drops = handle.get_property_int64("frame-drop-count").unwrap_or(-1);
        let dec_drops = handle.get_property_int64("decoder-frame-drop-count").unwrap_or(-1);
        let delayed = handle.get_property_int64("vo-delayed-frame-count").unwrap_or(-1);
        let codec = handle.get_property_string("video-format").unwrap_or_default();
        let hwdec = handle.get_property_string("hwdec-current").unwrap_or_default();
        let size = format!(
            "{}x{}",
            handle.get_property_int64("width").unwrap_or(0),
            handle.get_property_int64("height").unwrap_or(0)
        );
        log::info!(
            "[playback-diag] t={pos:.0}s avance={ahead:.1}s débit={speed_kib}KiB/s \
             tampon_vide={waiting} fps={fps:.1}/{src_fps:.1} perdues(vo={vo_drops}, \
             décodeur={dec_drops}) en_retard={delayed} codec={codec} {size} hwdec={hwdec}"
        );
    });
}

/// Durée de validité d'un PO Token en cache.
const POT_CACHE_TTL_SECS: u64 = 20 * 60;
/// Rafraîchissement anticipé (strictement < TTL) : le cache ne tombe donc
/// jamais « à froid » sous les yeux de l'utilisateur.
const POT_REFRESH_EVERY_SECS: u64 = 15 * 60;

/// Pré-chauffe le PO Token au démarrage puis le renouvelle en tâche de fond.
/// Sans sidecar (`locate_bgutil_pot()` vide) : aucun thread n'est créé.
fn spawn_pot_prewarm(handle: Arc<PlaybackEngineHandle>) {
    if locate_bgutil_pot().is_none() {
        return;
    }
    std::thread::spawn(move || {
        let _ = handle.generate_pot_token();
        loop {
            std::thread::sleep(Duration::from_secs(POT_REFRESH_EVERY_SECS));
            let _ = handle.generate_pot_token();
        }
    });
}

/// 0.5.0 : extraction via Cobalt — flux muxés (vidéo+audio) en une seule
/// requête HTTP.
///
/// Instances interrogées : par défaut UNIQUEMENT l'instance locale
/// `127.0.0.1:9000` (échec immédiat si rien n'écoute). Les instances
/// publiques tierces ne sont plus jamais contactées par défaut : elles
/// recevaient l'URL de chaque vidéo regardée (contraire à « 100 % local »),
/// ajoutaient jusqu'à 2 × 6 s d'attente avant yt-dlp et faisaient passer le
/// flux par un serveur tiers (débit bridé → mise en mémoire tampon).
/// Réglages : `COBALT_API=<url>` pour sa propre instance ;
/// `AVM_COBALT_PUBLIC=1` pour réactiver les instances publiques.
static COBALT_LOCAL_DOWN_UNTIL: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();

fn cobalt_local_in_cooldown() -> bool {
    let lock = COBALT_LOCAL_DOWN_UNTIL.get_or_init(|| Mutex::new(None));
    let guard = lock.lock().unwrap_or_else(|p| p.into_inner());
    guard.is_some_and(|until| Instant::now() < until)
}

fn mark_cobalt_local_down() {
    let lock = COBALT_LOCAL_DOWN_UNTIL.get_or_init(|| Mutex::new(None));
    *lock.lock().unwrap_or_else(|p| p.into_inner()) =
        Some(Instant::now() + Duration::from_secs(120));
}

fn cobalt_extract(url: &str, height: Option<i64>) -> Option<String> {
    let explicit_api = std::env::var("COBALT_API")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(|s| vec![s.trim().trim_end_matches('/').to_string()]);
    let instances: Vec<String> = match explicit_api {
        Some(list) => list,
        None => {
            let public_on = std::env::var("AVM_COBALT_PUBLIC").as_deref() == Ok("1");
            if !public_on && cobalt_local_in_cooldown() {
                return None;
            }
            let mut list: Vec<String> = Vec::new();
            if !cobalt_local_in_cooldown() {
                list.push("http://127.0.0.1:9000".into());
            }
            if public_on {
                list.push("https://cobalt-api.meow.lol".into());
                list.push("https://api.cobalt.tools".into());
            }
            list
        }
    };
    let quality = match height {
        Some(h) => h.to_string(),
        None => "1080".to_string(),
    };
    for base in instances {
        let is_local = base.contains("127.0.0.1") || base.contains("localhost");
        let body = ureq::json!({
            "url": url,
            "videoQuality": quality,
            "downloadMode": "auto",
            "filenameStyle": "basic",
        });
        let t_cobalt = Instant::now();
        let res = ureq::post(&format!("{base}/"))
            .set("Accept", "application/json")
            .set("Content-Type", "application/json")
            .timeout(std::time::Duration::from_secs(if is_local { 2 } else { 5 }))
            .send_json(body);
        match res {
            Ok(resp) => {
                if let Ok(json) = resp.into_json::<serde_json::Value>() {
                    let status = json.get("status").and_then(|s| s.as_str()).unwrap_or("");
                    if (status == "tunnel" || status == "redirect")
                        && json.get("url").and_then(|u| u.as_str()).is_some()
                    {
                        if let Some(u) = json["url"].as_str() {
                            let url = u.to_string();
                            log::info!("[playback] cobalt OK via {base} ({status})");
                            return Some(url);
                        }
                    }
                    log::warn!("[playback] cobalt {base} : réponse sans URL");
                }
            }
            Err(e) => {
                if is_local {
                    mark_cobalt_local_down();
                }
                log::warn!(
                    "[playback] cobalt {base} en échec après {} ms : {e}",
                    t_cobalt.elapsed().as_millis()
                );
            }
        }
    }
    None
}

/// Exécute yt-dlp `-J -f <sel>` et renvoie le JSON décrit.
// ---- Rechargement correctif après attache de la surface (début) ----

/// Décision du « rechargement correctif » lancé 300 ms après `attach_surface`.
#[derive(Debug, PartialEq)]
enum CorrectiveReload {
    /// Rien à recharger (raison journalisée).
    Skip(&'static str),
    /// Recharger cette source (vidéo, audio séparé éventuel).
    Reload { video: String, audio: Option<String> },
}

/// Le rechargement sert au cas où mpv a démarré son VO AVANT l'existence du contexte de rendu
/// (écran noir). Il ne doit viser que la source COURANTE, et seulement si aucun chargement n'a
/// eu lieu depuis l'attache : un chargement postérieur démarre déjà avec le bon contexte, et
/// recharger une source plus ancienne l'écraserait (bug « suivant → relit l'épisode précédent »).
fn corrective_reload_decision(
    load_epoch_at_attach: u64,
    load_epoch_now: u64,
    source_now: Option<(String, Option<String>)>,
) -> CorrectiveReload {
    if load_epoch_now != load_epoch_at_attach {
        return CorrectiveReload::Skip("un nouveau média a été chargé depuis l'attache de la surface");
    }
    match source_now {
        None => CorrectiveReload::Skip("aucune source à recharger"),
        Some((video, audio)) => CorrectiveReload::Reload { video, audio },
    }
}

// ---- Rechargement correctif après attache de la surface (fin) ----

// ---- Préchargement du média suivant (début) ----

/// Durée de vie d'un flux résolu : les URL de lecture YouTube restent valables des heures,
/// 20 minutes laissent une large marge (un « suivant » après une longue pause réextrait).
const PREFETCH_TTL: Duration = Duration::from_secs(20 * 60);
/// Nombre maximal de flux gardés (suivants, précédents, retours en arrière).
const PREFETCH_MAX_ENTRIES: usize = 16;

fn stream_cache_key(url: &str, height: Option<i64>) -> String {
    match height {
        Some(h) => format!("{url}#h={h}"),
        None => url.to_string(),
    }
}

/// Flux prêt à être donné à mpv : vidéo (ou audio seul en session Musique) + audio séparé.
#[derive(Clone, Debug, PartialEq)]
struct ResolvedStream {
    video: String,
    audio: Option<String>,
    http_headers: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
struct ResolvedAudio {
    url: String,
    http_headers: Vec<String>,
}

/// Vidéo (AetherFy Vidéo : flux vidéo + audio) et Musique (audio seul) sont préchargées
/// séparément : deux extractions différentes, jamais mélangées dans le cache.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum PrefetchKind {
    Video,
    Audio,
}

struct CacheInner {
    entries: HashMap<(PrefetchKind, String), (ResolvedStream, Instant)>,
    in_flight: HashSet<(PrefetchKind, String)>,
}

/// Cache des flux résolus à l'avance. Sans lui, démarrer le média suivant paie l'extraction
/// yt-dlp (plusieurs secondes) au moment du clic ou de la fin du média courant.
struct StreamCache {
    ttl: Duration,
    max_entries: usize,
    inner: Mutex<CacheInner>,
}

impl StreamCache {
    fn new(ttl: Duration, max_entries: usize) -> Self {
        Self {
            ttl,
            max_entries,
            inner: Mutex::new(CacheInner { entries: HashMap::new(), in_flight: HashSet::new() }),
        }
    }

    /// Flux préchargé encore valable, sinon `None`.
    fn get(&self, kind: PrefetchKind, url: &str) -> Option<ResolvedStream> {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let key = (kind, url.to_string());
        match inner.entries.get(&key) {
            Some((stream, at)) if at.elapsed() < self.ttl => Some(stream.clone()),
            Some(_) => {
                inner.entries.remove(&key);
                None
            }
            None => None,
        }
    }

    /// Réserve la résolution de `url` : `false` si elle est déjà en cache ou en cours (rien à faire).
    fn begin(&self, kind: PrefetchKind, url: &str) -> bool {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let key = (kind, url.to_string());
        if inner.in_flight.contains(&key) {
            return false;
        }
        if let Some((_, at)) = inner.entries.get(&key) {
            if at.elapsed() < self.ttl {
                return false;
            }
        }
        inner.in_flight.insert(key);
        true
    }

    /// Fin de la résolution (`None` = échec : rien n'est gardé, une nouvelle tentative reste possible).
    fn finish(&self, kind: PrefetchKind, url: &str, stream: Option<ResolvedStream>) {
        let mut inner = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let key = (kind, url.to_string());
        inner.in_flight.remove(&key);
        let Some(stream) = stream else { return };
        inner.entries.insert(key, (stream, Instant::now()));
        let ttl = self.ttl;
        inner.entries.retain(|_, (_, at)| at.elapsed() < ttl);
        while inner.entries.len() > self.max_entries {
            let oldest = inner.entries.iter().min_by_key(|(_, (_, at))| *at).map(|(k, _)| k.clone());
            match oldest {
                Some(k) => {
                    inner.entries.remove(&k);
                }
                None => break,
            }
        }
    }

    /// Insère directement un flux résolu pour réutilisation lors des retours arrière.
    fn put(&self, kind: PrefetchKind, url: &str, stream: ResolvedStream) {
        self.finish(kind, url, Some(stream));
    }
}

static LAST_WINNING_VIDEO_CLIENT: OnceLock<Mutex<Option<&'static str>>> = OnceLock::new();
static LAST_WINNING_AUDIO_CLIENT: OnceLock<Mutex<Option<&'static str>>> = OnceLock::new();

fn get_last_winner(slot: &OnceLock<Mutex<Option<&'static str>>>) -> Option<&'static str> {
    *slot.get_or_init(|| Mutex::new(None)).lock().unwrap_or_else(|p| p.into_inner())
}

fn set_last_winner(slot: &OnceLock<Mutex<Option<&'static str>>>, name: &'static str) {
    *slot.get_or_init(|| Mutex::new(None)).lock().unwrap_or_else(|p| p.into_inner()) = Some(name);
}

fn video_client_args(tag: &str) -> &'static [&'static str] {
    match tag {
        "android" => &["--extractor-args", "youtube:player_client=android"],
        "tv" => &["--extractor-args", "youtube:player_client=tv"],
        "ios" => &["--extractor-args", "youtube:player_client=ios"],
        _ => &[],
    }
}

fn resolve_video_exact(
    ytdlp: &Path,
    url: &str,
    h: i64,
    pot_args: &[String],
    avc: bool,
) -> Result<ResolvedStream, String> {
    let avc_sel = if avc {
        format!("bv*[height={h}][vcodec^=avc1]+ba/")
    } else {
        String::new()
    };
    let sel = format!("{avc_sel}bv*[height={h}]+ba/b[height={h}][acodec!=none]");

    let winner = get_last_winner(&LAST_WINNING_VIDEO_CLIENT);
    let try_pot = |p_args: &[String]| -> Option<ResolvedStream> {
        if p_args.is_empty() {
            return None;
        }
        let json = ytdlp_json_owned(ytdlp, url, &sel, p_args)?;
        if json.get("height").and_then(|v| v.as_i64()) == Some(h) {
            let (video, audio) = urls_from_json(&json);
            if !video.is_empty() {
                set_last_winner(&LAST_WINNING_VIDEO_CLIENT, "web_pot");
                log::info!("[playback] {h}p exacte via web+POT");
                return Some(ResolvedStream { video, audio, http_headers: Vec::new() });
            }
        }
        None
    };

    if winner == Some("web_pot") {
        if let Some(s) = try_pot(pot_args) {
            return Ok(s);
        }
    }

    let mut order: Vec<&'static str> = Vec::with_capacity(4);
    if let Some(w) = winner {
        if w != "web_pot" {
            order.push(w);
        }
    }
    for c in ["tv", "android", "default", "ios"] {
        if !order.contains(&c) {
            order.push(c);
        }
    }

    for tag in &order {
        let extra = video_client_args(tag);
        if let Some(json) = ytdlp_json(ytdlp, url, &sel, extra) {
            if json.get("height").and_then(|v| v.as_i64()) == Some(h) {
                let (video, audio) = urls_from_json(&json);
                if !video.is_empty() {
                    set_last_winner(&LAST_WINNING_VIDEO_CLIENT, tag);
                    log::info!("[playback] {h}p exacte via client {tag}");
                    return Ok(ResolvedStream { video, audio, http_headers: Vec::new() });
                }
            }
        }
    }
    if winner != Some("web_pot") {
        if let Some(s) = try_pot(pot_args) {
            return Ok(s);
        }
    }
    Err(format!("{h}p indisponible"))
}

/// Résolution « auto » d'une vidéo en ligne : client gagnant en premier ou web+POT,
/// puis cascade de clients (≥ 720p préféré, repli basse résolution). Partagée par le
/// chargement normal et le préchargement.
fn resolve_video_auto(
    ytdlp: &Path,
    url: &str,
    pot_args: &[String],
    avc: bool,
) -> Result<ResolvedStream, String> {
    const BASE_FORMAT_SEL: &str =
        "bv*[height=1080]+ba/bv*[height=720]+ba/bv*[height<=1080]+ba/b[height<=1080][acodec!=none]";
    let format_owned = if avc {
        format!("bv*[height=1080][vcodec^=avc1]+ba/bv*[height=720][vcodec^=avc1]+ba/{BASE_FORMAT_SEL}")
    } else {
        BASE_FORMAT_SEL.to_string()
    };
    let format_sel = format_owned.as_str();
    let winner = get_last_winner(&LAST_WINNING_VIDEO_CLIENT);

    // Si le dernier gagnant n'était pas web_pot, on le teste tout de suite en `-g` ultra-rapide.
    if let Some(w) = winner {
        if w != "web_pot" {
            let extra = video_client_args(w);
            if let Ok(json) = ytdlp_json_reason(ytdlp, url, format_sel, extra) {
                let h = json.get("height").and_then(|v| v.as_i64()).unwrap_or(0);
                let urls = urls_from_json(&json);
                if !urls.0.is_empty() && h >= 720 {
                    log::info!("[playback] auto rapide : {}p via gagnant {w}", h);
                    return Ok(ResolvedStream { video: urls.0, audio: urls.1, http_headers: Vec::new() });
                }
            }
        }
    }

    // 3a. web + POT
    if !pot_args.is_empty() {
        if let Some((video, audio)) = ytdlp_urls_owned(ytdlp, url, format_sel, pot_args) {
            set_last_winner(&LAST_WINNING_VIDEO_CLIENT, "web_pot");
            log::info!("[playback] auto : flux via web+POT (haute résolution débloquée)");
            return Ok(ResolvedStream { video, audio, http_headers: Vec::new() });
        }
    }

    // 3b. Cascade classique
    let auto_tags = ["android", "tv", "default", "ios"];
    let mut last_err = String::from("aucun flux extrait");
    let mut fallback: Option<(String, Option<String>)> = None;
    for tag in auto_tags {
        if winner == Some(tag) {
            continue;
        }
        let extra = video_client_args(tag);
        match ytdlp_json_reason(ytdlp, url, format_sel, extra) {
            Ok(json) => {
                let h = json.get("height").and_then(|v| v.as_i64()).unwrap_or(0);
                let urls = urls_from_json(&json);
                if urls.0.is_empty() {
                    continue;
                }
                if h >= 720 {
                    set_last_winner(&LAST_WINNING_VIDEO_CLIENT, tag);
                    log::info!("[playback] auto : {}p via client {tag}", h);
                    return Ok(ResolvedStream { video: urls.0, audio: urls.1, http_headers: Vec::new() });
                }
                if fallback.is_none() {
                    fallback = Some(urls);
                }
            }
            Err(why) => {
                log::warn!("[playback] {} en échec : {why}", client_label(extra));
                last_err = format!("{} : {why}", client_label(extra));
            }
        }
    }
    if let Some((video, audio)) = fallback {
        log::info!("[playback] auto : repli basse résolution");
        return Ok(ResolvedStream { video, audio, http_headers: Vec::new() });
    }
    Err(format!("yt-dlp en échec : {last_err}"))
}

/// Fichier local : lit le début (en-têtes, premières secondes) et la fin (index mkv/mp4) pour que
/// le système les garde en cache — utile sur disque dur et réseau. Borné à ~10 Mo, silencieux.
fn warm_local_file(path: &str) {
    use std::io::{Read, Seek, SeekFrom};
    const HEAD: u64 = 8 << 20;
    const TAIL: u64 = 2 << 20;
    let Ok(mut file) = std::fs::File::open(path) else { return };
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    let mut buf = vec![0u8; 1 << 20];
    let mut left = HEAD;
    while left > 0 {
        match file.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => left = left.saturating_sub(n as u64),
        }
    }
    if len > HEAD + TAIL && file.seek(SeekFrom::Start(len - TAIL)).is_ok() {
        let mut left = TAIL;
        while left > 0 {
            match file.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => left = left.saturating_sub(n as u64),
            }
        }
    }
}

// ---- Préchargement du média suivant (fin) ----

// ---- yt-dlp : raisons d'échec et extraction audio seul (début) ----

/// Raison lisible de l'échec d'un yt-dlp : sa ligne `ERROR:` (sinon la dernière ligne de
/// stderr), tronquée. C'est elle qui dit POURQUOI (« Sign in to confirm you're not a bot »,
/// « Requested format is not available », « Video unavailable »…) — jetée, on ne voit qu'un
/// « extraction échouée » qui ne permet aucun diagnostic.
fn ytdlp_failure_reason(stderr: &[u8], code: Option<i32>) -> String {
    let text = String::from_utf8_lossy(stderr);
    let lines: Vec<&str> = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect();
    let line = lines
        .iter()
        .rev()
        .find(|l| l.starts_with("ERROR:"))
        .or_else(|| lines.last());
    match line {
        Some(l) => l.chars().take(300).collect(),
        None => match code {
            Some(c) => format!("yt-dlp a quitté avec le code {c} sans message"),
            None => "yt-dlp interrompu".to_string(),
        },
    }
}

/// Exécute yt-dlp `-J -f <sel>` : le JSON décrit, ou la raison de l'échec.
fn ytdlp_json_reason(
    ytdlp: &Path,
    url: &str,
    format_sel: &str,
    extra: &[&str],
) -> Result<serde_json::Value, String> {
    let mut cmd = std::process::Command::new(ytdlp);
    cmd.args(["-J", "--no-playlist", "--skip-download", "-f", format_sel, "--no-warnings"]);
    cmd.args(extra);
    cmd.arg(url);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = cmd
        .output()
        .map_err(|e| format!("yt-dlp n'a pas pu démarrer : {e}"))?;
    if !output.status.success() {
        return Err(ytdlp_failure_reason(&output.stderr, output.status.code()));
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "réponse de yt-dlp illisible".to_string())
}

/// Exécute yt-dlp `-J -f <sel>` et renvoie le JSON décrit.
fn ytdlp_json(
    ytdlp: &Path,
    url: &str,
    format_sel: &str,
    extra: &[&str],
) -> Option<serde_json::Value> {
    ytdlp_json_reason(ytdlp, url, format_sel, extra).ok()
}

/// Libellé du client YouTube d'une configuration de la cascade (pour les messages d'erreur).
fn client_label(extra: &[&str]) -> String {
    extra
        .get(1)
        .and_then(|a| a.strip_prefix("youtube:player_client="))
        .map(|c| format!("client {c}"))
        .unwrap_or_else(|| "client web".to_string())
}

/// Lecture AUDIO SEUL (AetherFy Musique) : meilleure piste audio, opus de préférence. Aucun
/// besoin de flux vidéo ni de hauteur d'image — le sélecteur vidéo (1080p/720p) échouait pour
/// une piste musicale sans format vidéo correspondant.
const AUDIO_ONLY_FORMAT: &str = "ba[acodec^=opus]/ba/bestaudio/b";

static WEB_AUDIO_403_UNTIL: OnceLock<Mutex<Option<Instant>>> = OnceLock::new();

fn web_audio_in_403_cooldown() -> bool {
    let lock = WEB_AUDIO_403_UNTIL.get_or_init(|| Mutex::new(None));
    let guard = lock.lock().unwrap_or_else(|p| p.into_inner());
    guard.is_some_and(|until| Instant::now() < until)
}

fn mark_web_audio_403_cooldown() {
    let lock = WEB_AUDIO_403_UNTIL.get_or_init(|| Mutex::new(None));
    *lock.lock().unwrap_or_else(|p| p.into_inner()) =
        Some(Instant::now() + Duration::from_secs(10 * 60));
}

/// Vérifie rapidement qu'une URL Googlevideo/CDN renvoyée par yt-dlp est réellement
/// lisible (ex. YouTube renvoie parfois un format `251` qui répond `HTTP 403` à `curl`/`mpv`).
fn check_stream_url_reachable(url: &str, headers: &[String]) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Ok(());
    }
    let mut req = ureq::get(url)
        .timeout(Duration::from_millis(2500))
        .set("Range", "bytes=0-0");
    for entry in headers {
        if let Some((name, val)) = split_header_entry(entry) {
            if name.eq_ignore_ascii_case("user-agent")
                || name.eq_ignore_ascii_case("referer")
                || name.eq_ignore_ascii_case("origin")
            {
                req = req.set(name, val);
            }
        }
    }
    match req.call() {
        Ok(_) => Ok(()),
        Err(ureq::Error::Status(code, _)) => Err(format!("flux refusé (HTTP {code})")),
        Err(ureq::Error::Transport(t)) => Err(format!("flux inaccessible ({t})")),
    }
}

/// Extraction audio avec vérification HTTP réelle et clients de secours (`tv_simply`,
/// `web_embedded`…) : évite de confier à `libmpv` une URL `251` en HTTP 403.
fn extract_verified_audio_url(
    ytdlp: &Path,
    url: &str,
    pot_args: &[String],
) -> Result<ResolvedAudio, String> {
    let pot: Vec<&str> = pot_args.iter().map(String::as_str).collect();
    let skip_web = web_audio_in_403_cooldown();
    let mut attempts: Vec<(&'static str, Vec<&str>, bool)> = Vec::new();
    if !skip_web {
        if !pot.is_empty() {
            attempts.push(("web + PO token", pot.clone(), true));
        }
        attempts.push(("web", vec![], true));
    }
    attempts.push(("tv_simply", vec!["--extractor-args", "youtube:player_client=tv_simply"], false));
    attempts.push(("web_embedded", vec!["--extractor-args", "youtube:player_client=web_embedded"], false));
    attempts.push(("tv", vec!["--extractor-args", "youtube:player_client=tv"], false));
    attempts.push(("android", vec!["--extractor-args", "youtube:player_client=android"], false));
    attempts.push(("ios", vec!["--extractor-args", "youtube:player_client=ios"], false));
    if skip_web && !pot.is_empty() {
        attempts.push(("web + PO token", pot, true));
    }
    if let Some(winner) = get_last_winner(&LAST_WINNING_AUDIO_CLIENT) {
        if let Some(pos) = attempts.iter().position(|(name, _, _)| *name == winner) {
            if pos > 0 {
                let item = attempts.remove(pos);
                attempts.insert(0, item);
            }
        }
    }

    let mut reasons: Vec<String> = Vec::new();
    for (name, extra, is_web) in &attempts {
        match ytdlp_json_reason(ytdlp, url, AUDIO_ONLY_FORMAT, extra) {
            Ok(json) => {
                let audio = audio_from_json(&json);
                if audio.url.is_empty() {
                    log::warn!("[playback] audio seul : {name} n'a renvoyé aucune URL audio exploitable");
                    reasons.push("aucune URL audio dans la réponse".to_string());
                    continue;
                }
                if let Err(why) = check_stream_url_reachable(&audio.url, &audio.http_headers) {
                    log::warn!("[playback] audio seul : flux {name} rejeté ({why}) — client suivant");
                    if *is_web && why.contains("HTTP 403") {
                        mark_web_audio_403_cooldown();
                    }
                    reasons.push(format!("{name} : {why}"));
                    continue;
                }
                set_last_winner(&LAST_WINNING_AUDIO_CLIENT, name);
                log::info!(
                    "[playback] audio seul : flux vérifié via {name} ({} en-têtes HTTP)",
                    audio.http_headers.len()
                );
                return Ok(audio);
            }
            Err(why) => {
                log::warn!("[playback] audio seul : {name} en échec : {why}");
                reasons.push(why);
            }
        }
    }
    if let Some(cobalt_url) = cobalt_extract(url, None) {
        log::info!("[playback] audio seul : repli Cobalt utilisé");
        return Ok(ResolvedAudio {
            url: cobalt_url,
            http_headers: Vec::new(),
        });
    }
    let mut unique: Vec<String> = Vec::new();
    for r in reasons {
        if !unique.contains(&r) {
            unique.push(r);
        }
    }
    Err(format!("yt-dlp en échec : {}", unique.join(" | ")))
}

/// URL du flux audio d'une piste (cascade unitaire sans sonde HTTP externe).
#[allow(dead_code)]
fn extract_audio_url(ytdlp: &Path, url: &str, pot_args: &[String]) -> Result<ResolvedAudio, String> {
    let pot: Vec<&str> = pot_args.iter().map(String::as_str).collect();
    let mut attempts: Vec<(&str, Vec<&str>)> = Vec::new();
    if !pot.is_empty() {
        attempts.push(("web + PO token", pot));
    }
    attempts.push(("web", vec![]));
    attempts.push(("tv", vec!["--extractor-args", "youtube:player_client=tv"]));
    attempts.push(("android", vec!["--extractor-args", "youtube:player_client=android"]));
    attempts.push(("ios", vec!["--extractor-args", "youtube:player_client=ios"]));

    let mut reasons: Vec<String> = Vec::new();
    for (name, extra) in &attempts {
        match ytdlp_json_reason(ytdlp, url, AUDIO_ONLY_FORMAT, extra) {
            Ok(json) => {
                let audio = audio_from_json(&json);
                if !audio.url.is_empty() {
                    log::info!("[playback] audio seul : flux obtenu via {name} ({} en-têtes HTTP)", audio.http_headers.len());
                    return Ok(audio);
                }
                log::warn!("[playback] audio seul : {name} n'a renvoyé aucune URL audio exploitable");
                reasons.push("aucune URL audio dans la réponse".to_string());
            }
            Err(why) => {
                log::warn!("[playback] audio seul : {name} en échec : {why}");
                reasons.push(why);
            }
        }
    }
    if let Some(cobalt_url) = cobalt_extract(url, None) {
        log::info!("[playback] audio seul : repli Cobalt utilisé");
        return Ok(ResolvedAudio {
            url: cobalt_url,
            http_headers: Vec::new(),
        });
    }
    let mut unique: Vec<String> = Vec::new();
    for r in reasons {
        if !unique.contains(&r) {
            unique.push(r);
        }
    }
    Err(format!("yt-dlp en échec : {}", unique.join(" | ")))
}

// ---- yt-dlp : raisons d'échec et extraction audio seul (fin) ----

/// 0.5.2 : variant owned pour les args POT (qui sont des String).
fn ytdlp_json_owned(
    ytdlp: &Path,
    url: &str,
    format_sel: &str,
    extra: &[String],
) -> Option<serde_json::Value> {
    let mut cmd = std::process::Command::new(ytdlp);
    cmd.args(["-J", "--no-playlist", "--skip-download", "-f", format_sel, "--no-warnings"]);
    cmd.args(extra);
    cmd.arg(url);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    serde_json::from_slice(&output.stdout).ok()
}

/// 0.5.2 : extraction des URLs (-g) avec args owned (POT).
fn ytdlp_urls_owned(
    ytdlp: &Path,
    url: &str,
    format_sel: &str,
    extra: &[String],
) -> Option<(String, Option<String>)> {
    let mut cmd = std::process::Command::new(ytdlp);
    cmd.args(["-f", format_sel, "-g", "--no-playlist", "--no-warnings"]);
    cmd.args(extra);
    cmd.arg(url);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let urls: Vec<String> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(|s| s.to_string())
        .collect();
    if urls.is_empty() {
        return None;
    }
    let video = urls[0].clone();
    let audio = urls.get(1).cloned();
    Some((video, audio))
}

/// Extrait (url vidéo, url audio) d'un JSON yt-dlp `-J`
/// (gère `requested_formats` pour les flux séparés).
fn urls_from_json(json: &serde_json::Value) -> (String, Option<String>) {
    if let Some(formats) = json.get("requested_formats").and_then(|f| f.as_array()) {
        let mut video: Option<String> = None;
        let mut audio: Option<String> = None;
        for f in formats {
            let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
            let u = f.get("url").and_then(|u| u.as_str()).map(|s| s.to_string());
            if vcodec != "none" {
                if video.is_none() {
                    video = u;
                }
            } else if audio.is_none() {
                audio = u;
            }
        }
        if let Some(v) = video {
            return (v, audio);
        }
    }
    (
        json.get("url")
            .and_then(|u| u.as_str())
            .unwrap_or_default()
            .to_string(),
        None,
    )
}

/// Récupère les en-têtes associés AU FORMAT audio choisi par yt-dlp.
/// Les champs sensibles ne sont jamais journalisés.
fn is_usable_audio_format(item: &serde_json::Value, url: &str) -> bool {
    if url.is_empty() {
        return false;
    }
    let ext = item.get("ext").and_then(|v| v.as_str()).unwrap_or("");
    let protocol = item.get("protocol").and_then(|v| v.as_str()).unwrap_or("");
    let acodec = item.get("acodec").and_then(|v| v.as_str()).unwrap_or("");
    let vcodec = item.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none");
    if ext.eq_ignore_ascii_case("mhtml") || protocol.eq_ignore_ascii_case("mhtml") {
        return false;
    }
    if url.contains("storyboard") || url.contains("i.ytimg.com/sb/") {
        return false;
    }
    if acodec.eq_ignore_ascii_case("none") && !vcodec.eq_ignore_ascii_case("none") {
        return false;
    }
    true
}

fn audio_from_json(json: &serde_json::Value) -> ResolvedAudio {
    let mut url = String::new();
    let mut headers = serde_json::Value::Null;
    if let Some(downloads) = json.get("requested_downloads").and_then(|v| v.as_array()) {
        if let Some(item) = downloads
            .iter()
            .find(|v| {
                v.get("vcodec").and_then(|x| x.as_str()).unwrap_or("none") == "none"
                    && is_usable_audio_format(v, v.get("url").and_then(|u| u.as_str()).unwrap_or(""))
            })
            .or_else(|| {
                downloads.iter().find(|v| {
                    is_usable_audio_format(v, v.get("url").and_then(|u| u.as_str()).unwrap_or(""))
                })
            })
        {
            url = item.get("url").and_then(|v| v.as_str()).unwrap_or_default().to_string();
            headers = item.get("http_headers").cloned().unwrap_or_else(|| {
                json.get("http_headers").cloned().unwrap_or(serde_json::Value::Null)
            });
        }
    }
    if url.is_empty() {
        let candidate = json.get("url").and_then(|v| v.as_str()).unwrap_or_default();
        if is_usable_audio_format(json, candidate) {
            url = candidate.to_string();
            headers = json.get("http_headers").cloned().unwrap_or(serde_json::Value::Null);
        }
    }
    let mut safe = Vec::new();
    if let Some(map) = headers.as_object() {
        for (name, value) in map {
            let allowed = matches!(
                name.to_ascii_lowercase().as_str(),
                "user-agent" | "referer" | "origin" | "accept" | "accept-language"
            );
            if allowed {
                if let Some(value) = value.as_str() {
                    let trimmed = value.trim();
                    if !trimmed.is_empty() {
                        safe.push(format!("{name}: {trimmed}"));
                    }
                }
            }
        }
    }
    ResolvedAudio { url, http_headers: safe }
}

/// Sépare un en-tête `"Nom: Valeur"` (ou `"Nom=Valeur"`) en `(nom, valeur)`.
fn split_header_entry(entry: &str) -> Option<(&str, &str)> {
    if let Some((k, v)) = entry.split_once(':') {
        return Some((k.trim(), v.trim()));
    }
    if let Some((k, v)) = entry.split_once('=') {
        return Some((k.trim(), v.trim()));
    }
    None
}

/// Options mpv appliquées uniquement à ce fichier : pas de second passage ytdl_hook
/// sur une URL googlevideo déjà résolue.
/// - `User-Agent` et `Referer` passent par les options dédiées `user-agent` / `referrer`
///   (insensibles aux virgules dans la valeur).
/// - Les autres en-têtes sans virgule passent via `http-header-fields` au format RFC `"Nom: Valeur"`.
fn mpv_direct_stream_options(headers: &[String], extra: Option<&str>) -> String {
    let mut options = vec!["ytdl=no".to_string()];
    let mut field_headers = Vec::new();
    for entry in headers {
        let Some((name, val)) = split_header_entry(entry) else { continue };
        if val.is_empty() {
            continue;
        }
        if name.eq_ignore_ascii_case("user-agent") {
            options.push(format!("user-agent=%{}%{}", val.len(), val));
        } else if name.eq_ignore_ascii_case("referer") {
            options.push(format!("referrer=%{}%{}", val.len(), val));
        } else if !val.contains(',') {
            field_headers.push(format!("{name}: {val}"));
        }
    }
    if !field_headers.is_empty() {
        let joined = field_headers.join(",");
        options.push(format!("http-header-fields=%{}%{}", joined.len(), joined));
    }
    if let Some(extra) = extra {
        options.push(extra.to_string());
    }
    options.join(",")
}

/// 0.5.2 : résolution du sidecar PO Token (multiplateforme).
fn locate_bgutil_pot() -> Option<PathBuf> {
    let exe_dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    let resources = exe_dir.join("resources");
    let candidates: Vec<PathBuf> = if cfg!(windows) {
        vec![
            exe_dir.join("bgutil-pot-windows-x86_64.exe"),
            exe_dir.join("bgutil-pot-server.exe"),
            resources.join("bgutil-pot-windows-x86_64.exe"),
            resources.join("bgutil-pot-server.exe"),
        ]
    } else if cfg!(target_os = "macos") {
        vec![
            exe_dir.join("bgutil-pot-macos"),
            exe_dir.join("bgutil-pot-server"),
            resources.join("bgutil-pot-macos"),
            resources.join("bgutil-pot-server"),
        ]
    } else {
        vec![
            exe_dir.join("bgutil-pot-linux-x86_64"),
            exe_dir.join("bgutil-pot-server"),
            resources.join("bgutil-pot-linux-x86_64"),
            resources.join("bgutil-pot-server"),
        ]
    };
    for c in candidates {
        if c.exists() {
            return Some(c);
        }
    }
    None
}

/// 0.5.0 (multiplateforme) : résolution de libmpv via le module platform.
fn locate_library() -> Result<PathBuf, String> {
    use crate::services::platform;
    let exe_dir = std::env::current_exe()
        .ok()
        .and_then(|path| path.parent().map(|p| p.to_path_buf()))
        .ok_or_else(|| "Impossible de déterminer le dossier de l'exécutable".to_string())?;
    let resolved = platform::resolve_mpv(&exe_dir, Some(&exe_dir.join("resources")));
    if resolved.exists() {
        return Ok(resolved);
    }
    Err(format!(
        "Aucune libmpv trouvée. {} (recherché dans : {}, ressources)",
        platform::mpv_install_hint(),
        exe_dir.display()
    ))
}

/// 0.5.0 (multiplateforme) : résolution de yt-dlp via le module platform.
fn locate_ytdlp() -> Option<PathBuf> {
    use crate::services::platform;
    let exe_dir = std::env::current_exe().ok()?.parent()?.to_path_buf();
    platform::locate_existing_yt_dlp(&exe_dir, Some(&exe_dir.join("resources")))
}

/// Limite par défaut à 5 Hz (200 ms) les événements de position envoyés
/// à l'interface (évite 30–60 re-rendus/s des composants abonnés).
/// `AVM_POS_HZ=0` désactive le bridage ; toute valeur positive le personnalise.
fn pos_emit_min_gap() -> Option<Duration> {
    static V: OnceLock<Option<Duration>> = OnceLock::new();
    *V.get_or_init(|| match std::env::var("AVM_POS_HZ") {
        Ok(raw) => {
            let trimmed = raw.trim();
            if trimmed == "0" || trimmed.eq_ignore_ascii_case("off") {
                None
            } else if let Ok(hz) = trimmed.parse::<f64>() {
                if hz.is_finite() && hz > 0.0 {
                    Some(Duration::from_secs_f64(1.0 / hz))
                } else {
                    Some(Duration::from_millis(200))
                }
            } else {
                Some(Duration::from_millis(200))
            }
        }
        Err(_) => Some(Duration::from_millis(200)),
    })
}

fn run_event_thread(
    functions: Arc<MpvFunctions>,
    mpv: MpvHandlePtr,
    app_handle: AppHandle,
    gate: Arc<StartGate>,
) {
    let mut last_pos_emit: Option<Instant> = None;
    loop {
        let event_ptr = unsafe { (functions.wait_event)(mpv.0, -1.0) };
        if event_ptr.is_null() {
            continue;
        }
        let event = unsafe { &*event_ptr };
        match event.event_id {
            id if id == mpv_ffi::event_id::SHUTDOWN => {
                log::info!("Playback Engine Bridge : arrêt du moteur mpv");
                break;
            }
            id if id == mpv_ffi::event_id::PROPERTY_CHANGE => {
                if event.data.is_null() {
                    continue;
                }
                let prop = unsafe { &*(event.data as *const mpv_ffi::mpv_event_property) };
                if prop.name.is_null() || prop.data.is_null() {
                    continue;
                }
                let name = unsafe { CStr::from_ptr(prop.name) }.to_string_lossy();
                let mut payload = PlayerStateEvent::default();
                match name.as_ref() {
                    "demuxer-cache-time" if prop.format == MpvFormat::Double as c_int => {
                        payload.buffered_seconds = Some(unsafe { *(prop.data as *const f64) });
                    }
                    "time-pos" if prop.format == MpvFormat::Double as c_int => {
                        let secs = unsafe { *(prop.data as *const f64) };
                        payload.position_seconds = Some(secs);
                        // 0.5.6 : publie le PTS pour le thread de rendu
                        // (sw_render::LAST_PTS_MS) — sans appeler libmpv
                        // depuis ce dernier.
                        sw_render::LAST_PTS_MS.store((secs * 1000.0) as i64, Ordering::Relaxed);
                        if let Some(gap) = pos_emit_min_gap() {
                            if last_pos_emit.is_some_and(|t| t.elapsed() < gap) {
                                continue;
                            }
                            last_pos_emit = Some(Instant::now());
                        }
                    }
                    "duration" if prop.format == MpvFormat::Double as c_int => {
                        payload.duration_seconds = Some(unsafe { *(prop.data as *const f64) });
                    }
                    "demuxer-cache-duration" if prop.format == MpvFormat::Double as c_int => {
                        // Avance de tampon : ne sert qu'à la start gate (la
                        // barre verte de l'UI reste pilotée par
                        // `demuxer-cache-time`) — aucun événement UI ici.
                        let ahead = unsafe { *(prop.data as *const f64) };
                        maybe_release_gate(&gate, &functions, mpv, None, Some(ahead));
                        continue;
                    }
                    "pause" if prop.format == MpvFormat::Flag as c_int => {
                        let flag = unsafe { *(prop.data as *const c_int) };
                        payload.playing = Some(flag == 0);
                    }
                    "paused-for-cache" if prop.format == MpvFormat::Flag as c_int => {
                        let flag = unsafe { *(prop.data as *const c_int) };
                        payload.buffering = Some(flag != 0);
                    }
                    _ => continue,
                }
                // 0.5.3 : start gate — libère la lecture dès que la durée est
                // connue et que l'avance de tampon suffit (voir plus haut).
                maybe_release_gate(&gate, &functions, mpv, payload.duration_seconds, None);
                let _ = app_handle.emit("player-state", payload);
            }
            id if id == mpv_ffi::event_id::END_FILE => {
                let end_file = if event.data.is_null() {
                    None
                } else {
                    Some(unsafe { &*(event.data as *const mpv_ffi::mpv_event_end_file) })
                };
                let reason = end_file.map(|ef| ef.reason);
                let is_real_end = matches!(
                    reason,
                    Some(mpv_ffi::end_file_reason::EOF) | Some(mpv_ffi::end_file_reason::ERROR)
                );
                log::info!("[playback] END_FILE reason={reason:?} is_real_end={is_real_end}");
                let error = match (reason, end_file) {
                    (Some(mpv_ffi::end_file_reason::ERROR), Some(ef)) => {
                        Some(error_string(&functions, ef.error))
                    }
                    _ => None,
                };
                // Logue le motif détaillé renvoyé par libmpv. Le simple
                // `reason=4` indique une erreur, mais ne permet pas de savoir
                // si elle vient du réseau, du format ou de l'ouverture du flux.
                if let Some(detail) = error.as_deref() {
                    let error_code = end_file.map(|ef| ef.error).unwrap_or_default();
                    log::error!(
                        "[playback] MPV_END_FILE_ERROR code={error_code} reason={reason:?} détail={detail}"
                    );
                }
                // `playing: Some(false)` UNIQUEMENT pour une vraie fin (EOF /
                // erreur). Un END_FILE de raison STOP/REDIRECT est émis par
                // mpv à chaque `loadfile … replace` (morceau suivant, changement
                // de qualité) ; or, en lecture audio (pas de start gate), la
                // propriété `pause` ne change alors pas → aucun événement
                // `pause` ne venait corriger le `false` : le bouton Lecture
                // restait « inactif » alors que le son jouait.
                let _ = app_handle.emit(
                    "player-state",
                    PlayerStateEvent {
                        ended: is_real_end,
                        playing: if is_real_end { Some(false) } else { None },
                        error,
                        ..Default::default()
                    },
                );
            }
            _ => {}
        }
    }
}

/// 0.5.1 : id YouTube d'une bande-annonce via recherche LOCALE (yt-dlp) —
/// repli quand TMDB est injoignable (box/FAI filtrant, IPv6 cassé, pas de VPN).
#[derive(Debug, Clone, serde::Serialize)]
pub struct YoutubeTrailerSearchResult {
    pub key: String,
    pub title: String,
    pub channel: Option<String>,
    pub duration_seconds: Option<i64>,
}

fn extract_entry_id(entry: &serde_json::Value) -> Option<String> {
    if let Some(id) = entry.get("id").and_then(|v| v.as_str()) {
        return Some(id.to_string());
    }
    entry
        .get("url")
        .and_then(|v| v.as_str())
        .and_then(|u| u.split("v=").last().map(|s| s.to_string()))
}

fn search_trailers_ytdlp(query: &str, limit: usize) -> Vec<YoutubeTrailerSearchResult> {
    let Some(ytdlp) = locate_ytdlp() else { return Vec::new() };
    let search_arg = format!("ytsearch{}:{query}", limit.clamp(1, 10));
    let mut cmd = std::process::Command::new(&ytdlp);
    cmd.args(["-J", "--flat-playlist", "--no-warnings", &search_arg]);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let Ok(output) = cmd.output() else { return Vec::new() };
    if !output.status.success() {
        return Vec::new();
    }
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&output.stdout) else {
        return Vec::new();
    };
    let Some(entries) = json.get("entries").and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    entries
        .iter()
        .filter_map(|entry| {
            let key = extract_entry_id(entry)?;
            let title = entry
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("YouTube")
                .to_string();
            let channel = entry
                .get("uploader")
                .or_else(|| entry.get("channel"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let duration_seconds = entry.get("duration").and_then(|v| v.as_f64()).map(|d| d.round() as i64);
            Some(YoutubeTrailerSearchResult {
                key,
                title,
                channel,
                duration_seconds,
            })
        })
        .collect()
}

fn find_trailer_ytdlp(title: &str) -> Option<String> {
    search_trailers_ytdlp(&format!("{title} official trailer"), 1)
        .into_iter()
        .next()
        .map(|r| r.key)
}

// ====================== Commandes Tauri ======================

/// 0.5.1 : commande frontend — id YouTube de bande-annonce via
/// repli YouTube local (yt-dlp), sans dépendre de TMDB.
#[tauri::command]
pub fn player_find_trailer(
    state: tauri::State<'_, crate::state::AppState>,
    title: String,
) -> Result<Option<String>, String> {
    let _ = state;
    Ok(find_trailer_ytdlp(&title))
}

/// Recherche plusieurs bandes-annonces YouTube via yt-dlp pour le sélecteur manuel.
#[tauri::command(async)]
pub fn player_search_trailers(query: String) -> Result<Vec<YoutubeTrailerSearchResult>, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    Ok(search_trailers_ytdlp(trimmed, 6))
}

/// ⚠️ Commande de repli PiP (canal Tauri muet dans les fenêtres
/// secondaires) : la fenêtre détachée « tire » la dernière image rendue.
#[tauri::command]
pub fn player_pull_frame(
    state: tauri::State<'_, crate::state::AppState>,
) -> tauri::ipc::Response {
    let _ = state;
    let bytes = sw_render::pull_latest_frame();
    tauri::ipc::Response::new(tauri::ipc::InvokeResponseBody::Raw(bytes))
}

/// 0.4.0 (VaultTube, jalon 1) : lit directement une URL (YouTube, etc.)
/// en extrayant les flux via Cobalt/yt-dlp (hors thread principal).
#[tauri::command]
pub async fn player_load_url(
    state: tauri::State<'_, crate::state::AppState>,
    url: String,
) -> Result<(), String> {
    let handle = state.playback_engine.handle()?.clone();
    tauri::async_runtime::spawn_blocking(move || handle.load_url(&url))
        .await
        .map_err(|e| format!("Chargement interrompu : {e}"))?
}

/// 0.5.4 : mode musique — audio seul, meilleure qualité disponible
/// (opus prioritaire), zéro décodage vidéo → zéro grésillement CPU.
#[tauri::command]
pub async fn player_load_url_audio(
    state: tauri::State<'_, crate::state::AppState>,
    url: String,
) -> Result<(), String> {
    let handle = state.playback_engine.handle()?.clone();
    tauri::async_runtime::spawn_blocking(move || handle.load_url_audio(&url))
        .await
        .map_err(|e| format!("Chargement interrompu : {e}"))?
}

/// 0.5.0 : mémorise la qualité préférée (appliquée à chaque load_url).
#[tauri::command]
pub fn player_set_preferred_quality(
    state: tauri::State<'_, crate::state::AppState>,
    height: Option<i64>,
) -> Result<(), String> {
    *state
        .playback_engine
        .handle()?
        .preferred_quality
        .lock()
        .unwrap_or_else(|p| p.into_inner()) = height;
    Ok(())
}

// `(async)` : exécutée dans le thread pool de Tauri et non sur le thread
// principal (une commande synchrone `#[tauri::command]` y tourne en ligne et
// bloquerait fenêtre + autres commandes pendant tout le yt-dlp). Lecture
// seule : aucun risque de course avec un chargement en cours.
#[tauri::command(async)]
pub fn player_extract_media(
    state: tauri::State<'_, crate::state::AppState>,
    url: String,
) -> Result<ExtractedMedia, String> {
    state.playback_engine.handle()?.extract_media(&url)
}

#[tauri::command]
pub fn player_unload(
    state: tauri::State<'_, crate::state::AppState>,
) -> Result<(), String> {
    state.playback_engine.handle()?.unload()
}

/// 0.5.0 : résolutions disponibles pour une URL AetherFy.
/// `(async)` : voir `player_extract_media` (yt-dlp -J hors du thread principal).
#[tauri::command(async)]
pub fn player_list_qualities(
    state: tauri::State<'_, crate::state::AppState>,
    url: String,
) -> Result<Vec<QualityOption>, String> {
    state.playback_engine.handle()?.list_qualities(&url)
}

/// 0.5.0 : (re)charge une URL AetherFy à la résolution demandée
/// (`height = null` → auto) hors du thread principal.
#[tauri::command]
pub async fn player_load_url_quality(
    state: tauri::State<'_, crate::state::AppState>,
    url: String,
    height: Option<i64>,
) -> Result<(), String> {
    let engine = state.playback_engine.handle()?.clone();
    tauri::async_runtime::spawn_blocking(move || engine.load_url_quality(&url, height))
        .await
        .map_err(|e| format!("Chargement interrompu : {e}"))?
}

/// Préchargement du média suivant (voir `PlaybackEngineHandle::prefetch`). Retourne tout de
/// suite : le travail se fait sur un fil de travail, sans geler la fenêtre ni la lecture en cours.
#[tauri::command]
pub async fn player_prefetch(
    state: tauri::State<'_, crate::state::AppState>,
    path: String,
    audio: bool,
) -> Result<(), String> {
    let engine = state.playback_engine.handle()?.clone();
    tauri::async_runtime::spawn_blocking(move || engine.prefetch(&path, audio))
        .await
        .map_err(|e| format!("Préchargement interrompu : {e}"))
}

#[cfg(test)]
mod tests {
    use super::{
        build_audio_filter, build_audio_filter_with_eq, CinemaLevel, EqualizerFilterConfig,
        SpatialLevel,
    };

    const ALL: [SpatialLevel; 4] = [
        SpatialLevel::Off,
        SpatialLevel::Light,
        SpatialLevel::Medium,
        SpatialLevel::Strong,
    ];

    #[test]
    fn spatial_level_keys_round_trip() {
        for level in ALL {
            assert_eq!(SpatialLevel::parse(level.key()), Some(level));
            assert_eq!(SpatialLevel::from_u8(level.as_u8()), level);
        }
        assert_eq!(SpatialLevel::parse("  medium "), Some(SpatialLevel::Medium));
        assert_eq!(SpatialLevel::parse("earwax"), None);
        assert_eq!(SpatialLevel::parse(""), None);
    }

    #[test]
    fn spatial_filters_are_well_formed() {
        // « off » partout = chaîne `af` vide ; sinon un graphe lavfi entre crochets.
        assert_eq!(build_audio_filter(SpatialLevel::Off, CinemaLevel::Off), "");
        for level in [SpatialLevel::Light, SpatialLevel::Medium, SpatialLevel::Strong] {
            let f = build_audio_filter(level, CinemaLevel::Off);
            assert!(f.starts_with("lavfi=[") && f.ends_with(']'), "{f}");
            assert!(f.contains("crossfeed="), "{f}");
        }
        // Les niveaux qui élargissent la scène doivent être protégés par un
        // limiteur de crêtes SANS normalisation de volume (`level=disabled`).
        for level in [SpatialLevel::Medium, SpatialLevel::Strong] {
            assert!(build_audio_filter(level, CinemaLevel::Off)
                .contains("alimiter=limit=0.97:level=disabled"));
        }
        // Le niveau « léger » seul ne dépasse pas : pas de limiteur ajouté.
        assert!(!build_audio_filter(SpatialLevel::Light, CinemaLevel::Off).contains("alimiter"));
    }

    #[test]
    fn cinema_levels_round_trip_and_combine() {
        for level in [CinemaLevel::Off, CinemaLevel::Light, CinemaLevel::Medium, CinemaLevel::Strong] {
            assert_eq!(CinemaLevel::parse(level.key()), Some(level));
            assert_eq!(CinemaLevel::from_u8(level.as_u8()), level);
        }
        assert_eq!(CinemaLevel::parse("imax"), None);
        // Cinéma seul : graves + réflexions + limiteur.
        let f = build_audio_filter(SpatialLevel::Off, CinemaLevel::Medium);
        assert!(f.contains("bass=") && f.contains("aecho=") && f.contains("alimiter="), "{f}");
        // Combinaison : la spatialisation passe AVANT le cinéma, le limiteur est en dernier.
        let both = build_audio_filter(SpatialLevel::Strong, CinemaLevel::Light);
        let (i_cross, i_bass, i_lim) = (
            both.find("crossfeed=").unwrap(),
            both.find("bass=").unwrap(),
            both.find("alimiter=").unwrap(),
        );
        assert!(i_cross < i_bass && i_bass < i_lim, "{both}");
        // Un seul limiteur, une seule enveloppe lavfi.
        assert_eq!(both.matches("alimiter=").count(), 1);
        assert_eq!(both.matches("lavfi=[").count(), 1);
    }

    #[test]
    fn equalizer_builds_clean_lavfi_chain() {
        let mut eq = EqualizerFilterConfig {
            enabled: true,
            bands: [3.0, 1.5, 0.0, 0.0, -1.0, 0.0, 2.0, 0.0, 0.0, 1.0],
            clarity: 6,
            ambience: 3,
            surround: 4,
            dynamic_boost: 5,
            bass_boost: 4,
        };
        let f = build_audio_filter_with_eq(SpatialLevel::Off, CinemaLevel::Off, &eq);
        assert!(f.starts_with("lavfi=[") && f.ends_with(']'), "{f}");
        assert!(f.contains("bass=g=2.8") && f.contains("equalizer=f=62:") && f.contains("acompressor="));
        assert_eq!(f.matches("alimiter=").count(), 1);
        eq.enabled = false;
        assert_eq!(build_audio_filter_with_eq(SpatialLevel::Off, CinemaLevel::Off, &eq), "");
    }
}

#[cfg(test)]
mod ytdlp_tests {
    use super::*;

    #[test]
    fn la_raison_est_la_ligne_error_de_yt_dlp() {
        let stderr = b"WARNING: [youtube] Zp-6RiFtW_0: no JS runtime\nERROR: [youtube] Zp-6RiFtW_0: Sign in to confirm you're not a bot\nHint: use cookies\n";
        assert_eq!(
            ytdlp_failure_reason(stderr, Some(1)),
            "ERROR: [youtube] Zp-6RiFtW_0: Sign in to confirm you're not a bot"
        );
    }

    #[test]
    fn sans_ligne_error_la_derniere_ligne_est_retenue() {
        assert_eq!(ytdlp_failure_reason(b"first\n\n  derniere ligne  \n", Some(2)), "derniere ligne");
    }

    #[test]
    fn sans_aucun_message_le_code_de_sortie_est_indique() {
        assert_eq!(ytdlp_failure_reason(b"", Some(1)), "yt-dlp a quitté avec le code 1 sans message");
        assert_eq!(ytdlp_failure_reason(b"  \n", None), "yt-dlp interrompu");
    }

    #[test]
    fn une_raison_trop_longue_est_tronquee() {
        let stderr = format!("ERROR: {}", "x".repeat(1000));
        assert_eq!(ytdlp_failure_reason(stderr.as_bytes(), Some(1)).chars().count(), 300);
    }

    #[test]
    fn le_libelle_du_client_vient_de_la_configuration() {
        assert_eq!(client_label(&["--extractor-args", "youtube:player_client=ios"]), "client ios");
        assert_eq!(client_label(&[]), "client web");
    }

    #[test]
    fn l_audio_seul_est_extrait_d_un_json_sans_flux_fusionnes() {
        let json: serde_json::Value =
            serde_json::from_str(r#"{"url":"https://rr1.example/audio.webm","vcodec":"none"}"#).unwrap();
        assert_eq!(urls_from_json(&json), ("https://rr1.example/audio.webm".to_string(), None));
    }

    /// Faux yt-dlp (script shell) : permet de tester la cascade sans réseau.
    #[cfg(unix)]
    mod faux_yt_dlp {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        struct Faux {
            script: std::path::PathBuf,
            journal: std::path::PathBuf,
        }

        impl Faux {
            /// `succes_si` : motif d'arguments pour lequel le script réussit (vide = jamais).
            fn new(nom: &str, succes_si: &str, sortie_json: &str) -> Faux {
                let dir = std::env::temp_dir().join(format!("avm-faux-ytdlp-{}-{nom}", std::process::id()));
                let _ = std::fs::remove_dir_all(&dir);
                std::fs::create_dir_all(&dir).unwrap();
                let script = dir.join("yt-dlp");
                let journal = dir.join("appels.log");
                let motif = if succes_si.is_empty() { "__jamais__".to_string() } else { succes_si.to_string() };
                let contenu = format!(
                    "#!/bin/sh\necho \"$*\" >> '{journal}'\ncase \"$*\" in\n  *{motif}*) echo '{sortie_json}'; exit 0;;\n  *) echo 'WARNING: bruit' >&2; echo \"ERROR: [youtube] abc: Sign in to confirm you're not a bot\" >&2; exit 1;;\nesac\n",
                    journal = journal.display()
                );
                std::fs::write(&script, contenu).unwrap();
                std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
                Faux { script, journal }
            }
            fn appels(&self) -> Vec<String> {
                std::fs::read_to_string(&self.journal).unwrap_or_default().lines().map(String::from).collect()
            }
        }

        const AUDIO: &str = r#"{"url":"https://rr1.example/audio.webm","vcodec":"none","acodec":"opus"}"#;

        #[test]
        fn audio_from_json_conserve_les_entetes_non_sensibles_du_format_audio() {
            let json = serde_json::json!({
                "url": "https://rr1.example/audio.webm",
                "http_headers": {
                    "User-Agent": "yt-dlp-test",
                    "Referer": "https://www.youtube.com/",
                    "Origin": "https://www.youtube.com",
                    "Cookie": "secret=do-not-forward"
                }
            });
            let audio = audio_from_json(&json);
            assert_eq!(audio.url, "https://rr1.example/audio.webm");
            assert!(audio.http_headers.iter().any(|h| h == "User-Agent: yt-dlp-test"));
            assert!(audio.http_headers.iter().any(|h| h == "Referer: https://www.youtube.com/"));
            assert!(audio.http_headers.iter().any(|h| h == "Origin: https://www.youtube.com"));
            assert!(!audio.http_headers.iter().any(|h| h.to_ascii_lowercase().starts_with("cookie")));
        }

        #[test]
        fn audio_from_json_ignore_les_storyboards_mhtml() {
            let json = serde_json::json!({
                "url": "https://i.ytimg.com/sb/abc/storyboard3_L2/M0.jpg",
                "ext": "mhtml",
                "protocol": "mhtml",
                "acodec": "none",
                "vcodec": "images"
            });
            let audio = audio_from_json(&json);
            assert!(audio.url.is_empty());
        }

        #[test]
        fn options_mpvs_desactivent_ytdl_et_incluent_les_entetes() {
            let opts = mpv_direct_stream_options(
                &[
                    "User-Agent: yt-dlp-test".to_string(),
                    "Referer: https://www.youtube.com/".to_string(),
                    "Origin: https://www.youtube.com".to_string(),
                    "Accept: text/html,application/xhtml+xml".to_string(),
                ],
                Some("vid=no"),
            );
            assert!(opts.starts_with("ytdl=no,"));
            assert!(opts.contains("user-agent=%11%yt-dlp-test"));
            assert!(opts.contains("referrer=%24%https://www.youtube.com/"));
            assert!(opts.contains("http-header-fields=%31%Origin: https://www.youtube.com"));
            assert!(!opts.contains("Accept:"), "les valeurs à virgules ne cassent pas http-header-fields");
            assert!(opts.ends_with(",vid=no"));
        }

        #[test]
        fn la_cascade_passe_au_client_suivant_et_demande_de_l_audio_seul() {
            let faux = Faux::new("cascade", "player_client=tv", AUDIO);
            let url = extract_audio_url(&faux.script, "https://www.youtube.com/watch?v=abc", &[]).unwrap();
            assert_eq!(url.url, "https://rr1.example/audio.webm");
            let appels = faux.appels();
            assert_eq!(appels.len(), 2, "web puis tv : {appels:?}");
            assert!(appels[0].contains("-f ba[acodec^=opus]/ba/bestaudio/b"), "{}", appels[0]);
            assert!(!appels[0].contains("player_client"), "web d'abord : {}", appels[0]);
            assert!(appels[1].contains("youtube:player_client=tv"), "{}", appels[1]);
            assert!(!appels.iter().any(|a| a.contains("height")), "aucun sélecteur vidéo");
        }

        #[test]
        fn le_premier_client_qui_reussit_arrete_la_cascade() {
            let faux = Faux::new("premier", "-J", AUDIO);
            extract_audio_url(&faux.script, "https://www.youtube.com/watch?v=abc", &[]).unwrap();
            assert_eq!(faux.appels().len(), 1);
        }

        #[test]
        fn le_po_token_est_essaye_en_premier_quand_il_est_disponible() {
            let faux = Faux::new("pot", "-J", AUDIO);
            let pot = vec!["--extractor-args".to_string(), "youtubepot-bgutilhttp:base_url=http://127.0.0.1:4416".to_string()];
            extract_audio_url(&faux.script, "https://www.youtube.com/watch?v=abc", &pot).unwrap();
            assert!(faux.appels()[0].contains("youtubepot-bgutilhttp"), "{:?}", faux.appels());
        }

        #[test]
        fn si_tout_echoue_l_erreur_donne_la_vraie_raison_une_seule_fois() {
            let faux = Faux::new("echec", "", AUDIO);
            let err = extract_audio_url(&faux.script, "https://www.youtube.com/watch?v=abc", &[]).unwrap_err();
            assert_eq!(
                err,
                "yt-dlp en échec : ERROR: [youtube] abc: Sign in to confirm you're not a bot"
            );
            assert_eq!(faux.appels().len(), 4, "web, tv, android, ios");
        }

        #[test]
        fn une_reponse_sans_url_est_signalee() {
            let faux = Faux::new("sans-url", "-J", r#"{"title":"x"}"#);
            let err = extract_audio_url(&faux.script, "https://www.youtube.com/watch?v=abc", &[]).unwrap_err();
            assert_eq!(err, "yt-dlp en échec : aucune URL audio dans la réponse");
        }

        #[test]
        fn un_yt_dlp_introuvable_donne_un_message_clair() {
            let err = extract_audio_url(std::path::Path::new("/nulle/part/yt-dlp"), "https://www.youtube.com/watch?v=abc", &[]).unwrap_err();
            assert!(err.starts_with("yt-dlp en échec : yt-dlp n'a pas pu démarrer"), "{err}");
        }
    }
}

#[cfg(test)]
mod reload_tests {
    use super::*;

    fn src(v: &str) -> Option<(String, Option<String>)> {
        Some((v.to_string(), None))
    }

    #[test]
    fn ecran_noir_d_origine_le_chargement_precede_l_attache_on_recharge_la_source_courante() {
        // Le média est chargé AVANT l'attache (epoch inchangé) : le VO a pu démarrer sans contexte.
        assert_eq!(
            corrective_reload_decision(4, 4, src("ep1.mkv")),
            CorrectiveReload::Reload { video: "ep1.mkv".into(), audio: None }
        );
    }

    #[test]
    fn episode_suivant_le_chargement_suit_l_attache_aucun_rechargement_de_l_ancienne_source() {
        // Scénario du bug : « suivant » → la surface se rattache (source encore = ép. 1) puis
        // l'ép. 2 est chargé (epoch + 1) pendant les 300 ms. L'ép. 1 ne doit PAS revenir.
        assert!(matches!(
            corrective_reload_decision(4, 5, src("ep2.mkv")),
            CorrectiveReload::Skip(_)
        ));
        // Même après plusieurs chargements successifs (suivant, suivant, précédent…).
        assert!(matches!(corrective_reload_decision(4, 7, src("ep2.mkv")), CorrectiveReload::Skip(_)));
    }

    #[test]
    fn la_source_rechargee_est_toujours_celle_d_apres_le_delai() {
        // Aucun nouveau chargement mais la source a changé (ex. flux extrait) : on prend la courante.
        let d = corrective_reload_decision(2, 2, Some(("video.m3u8".into(), Some("audio.m4a".into()))));
        assert_eq!(
            d,
            CorrectiveReload::Reload { video: "video.m3u8".into(), audio: Some("audio.m4a".into()) }
        );
    }

    #[test]
    fn sans_source_rien_n_est_recharge() {
        assert!(matches!(corrective_reload_decision(0, 0, None), CorrectiveReload::Skip(_)));
    }
}

#[cfg(test)]
mod prefetch_tests {
    use super::*;

    fn stream(v: &str) -> ResolvedStream {
        ResolvedStream { video: v.to_string(), audio: None, http_headers: Vec::new() }
    }

    #[test]
    fn un_flux_prefetche_est_retrouve_et_ne_est_pas_demande_deux_fois() {
        let cache = StreamCache::new(Duration::from_secs(60), 4);
        assert_eq!(cache.get(PrefetchKind::Video, "u"), None);
        assert!(cache.begin(PrefetchKind::Video, "u"), "première réservation");
        assert!(!cache.begin(PrefetchKind::Video, "u"), "déjà en cours : pas de seconde extraction");
        cache.finish(PrefetchKind::Video, "u", Some(stream("flux")));
        assert_eq!(cache.get(PrefetchKind::Video, "u"), Some(stream("flux")));
        assert!(!cache.begin(PrefetchKind::Video, "u"), "déjà en cache : rien à refaire");
        // Un flux n'est pas consommé : « précédent » puis « suivant » ne réextraient pas.
        assert_eq!(cache.get(PrefetchKind::Video, "u"), Some(stream("flux")));
    }

    #[test]
    fn un_echec_n_est_pas_garde_et_une_nouvelle_tentative_reste_possible() {
        let cache = StreamCache::new(Duration::from_secs(60), 4);
        assert!(cache.begin(PrefetchKind::Audio, "u"));
        cache.finish(PrefetchKind::Audio, "u", None);
        assert_eq!(cache.get(PrefetchKind::Audio, "u"), None);
        assert!(cache.begin(PrefetchKind::Audio, "u"), "l'échec ne bloque pas le prochain essai");
    }

    #[test]
    fn video_et_musique_sont_prechargees_separement() {
        let cache = StreamCache::new(Duration::from_secs(60), 4);
        cache.begin(PrefetchKind::Video, "u");
        cache.finish(PrefetchKind::Video, "u", Some(ResolvedStream { video: "v.mp4".into(), audio: Some("a.m4a".into()), http_headers: Vec::new() }));
        // La même adresse n'est PAS prête côté Musique : autre extraction (audio seul).
        assert_eq!(cache.get(PrefetchKind::Audio, "u"), None);
        assert!(cache.begin(PrefetchKind::Audio, "u"));
        cache.finish(PrefetchKind::Audio, "u", Some(stream("audio-seul")));
        assert_eq!(cache.get(PrefetchKind::Audio, "u"), Some(stream("audio-seul")));
        assert_eq!(cache.get(PrefetchKind::Video, "u").unwrap().audio.as_deref(), Some("a.m4a"));
    }

    #[test]
    fn un_flux_trop_ancien_expire() {
        let cache = StreamCache::new(Duration::from_millis(40), 4);
        cache.begin(PrefetchKind::Video, "u");
        cache.finish(PrefetchKind::Video, "u", Some(stream("flux")));
        assert!(cache.get(PrefetchKind::Video, "u").is_some());
        std::thread::sleep(Duration::from_millis(80));
        assert_eq!(cache.get(PrefetchKind::Video, "u"), None, "URL périmée : jamais servie");
        assert!(cache.begin(PrefetchKind::Video, "u"), "et une nouvelle résolution est permise");
    }

    #[test]
    fn le_cache_est_borne_le_plus_ancien_est_retire() {
        let cache = StreamCache::new(Duration::from_secs(60), 2);
        for u in ["a", "b", "c"] {
            cache.begin(PrefetchKind::Video, u);
            cache.finish(PrefetchKind::Video, u, Some(stream(u)));
            std::thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(cache.get(PrefetchKind::Video, "a"), None, "le plus ancien est évincé");
        assert!(cache.get(PrefetchKind::Video, "b").is_some());
        assert!(cache.get(PrefetchKind::Video, "c").is_some());
    }

    #[test]
    fn rechauffer_un_fichier_absent_ou_court_ne_plante_pas() {
        warm_local_file("/chemin/inexistant/video.mkv");
        let dir = std::env::temp_dir().join(format!("avm-warm-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let small = dir.join("petit.mkv");
        std::fs::write(&small, vec![7u8; 1000]).unwrap();
        warm_local_file(small.to_str().unwrap());
        let big = dir.join("gros.mkv");
        std::fs::write(&big, vec![1u8; 13 << 20]).unwrap();
        warm_local_file(big.to_str().unwrap());
        warm_local_file(dir.to_str().unwrap()); // un dossier : ignoré
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Faux yt-dlp (script shell) : réponses selon les arguments, journal des appels.
    #[cfg(unix)]
    mod faux_yt_dlp {
        use super::*;
        use std::os::unix::fs::PermissionsExt;

        enum Arm<'a> {
            Ok(&'a str, &'a str),   // motif d'arguments, sortie standard
            Fail(&'a str, &'a str), // motif d'arguments, message d'erreur
        }

        struct Faux {
            script: std::path::PathBuf,
            journal: std::path::PathBuf,
        }

        impl Faux {
            fn new(nom: &str, arms: &[Arm]) -> Faux {
                let dir = std::env::temp_dir().join(format!("avm-faux-resolve-{}-{nom}", std::process::id()));
                let _ = std::fs::remove_dir_all(&dir);
                std::fs::create_dir_all(&dir).unwrap();
                let script = dir.join("yt-dlp");
                let journal = dir.join("appels.log");
                let mut cas = String::new();
                for arm in arms {
                    match arm {
                        Arm::Ok(motif, sortie) => cas.push_str(&format!("  *{motif}*) printf '%s\\n' '{sortie}'; exit 0;;\n")),
                        Arm::Fail(motif, msg) => cas.push_str(&format!("  *{motif}*) echo 'ERROR: {msg}' >&2; exit 1;;\n")),
                    }
                }
                let contenu = format!(
                    "#!/bin/sh\necho \"$*\" >> '{j}'\ncase \"$*\" in\n{cas}  *) echo 'ERROR: rien de prévu' >&2; exit 1;;\nesac\n",
                    j = journal.display()
                );
                std::fs::write(&script, contenu).unwrap();
                std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
                Faux { script, journal }
            }
            fn appels(&self) -> Vec<String> {
                std::fs::read_to_string(&self.journal).unwrap_or_default().lines().map(String::from).collect()
            }
        }

        const POT: &str = "youtube:player-client=web,default;po_token=web.gvs+TOK";

        fn pot() -> Vec<String> {
            vec!["--extractor-args".to_string(), POT.to_string()]
        }

        const BAS: &str = r#"{"height":480,"url":"https://low/480.mp4"}"#;
        const HAUT: &str = r#"{"height":1080,"requested_formats":[{"url":"https://hi/v.mp4","vcodec":"avc1"},{"url":"https://hi/a.m4a","vcodec":"none"}]}"#;

        #[test]
        fn la_voie_po_token_est_prioritaire_et_evite_la_cascade() {
            let faux = Faux::new("pot", &[Arm::Ok("po_token", "https://pot/v.mp4\nhttps://pot/a.m4a")]);
            let r = resolve_video_auto(&faux.script, "https://youtu.be/x", &pot(), false).unwrap();
            assert_eq!(r, ResolvedStream { video: "https://pot/v.mp4".into(), audio: Some("https://pot/a.m4a".into()), http_headers: Vec::new() });
            assert_eq!(faux.appels().len(), 1, "un seul appel : {:?}", faux.appels());
        }

        #[test]
        fn la_cascade_prefere_720p_ou_plus_et_s_arrete_au_premier_client_qui_le_donne() {
            let faux = Faux::new(
                "cascade",
                &[Arm::Ok("player_client=android", BAS), Arm::Ok("player_client=tv", HAUT)],
            );
            let r = resolve_video_auto(&faux.script, "https://youtu.be/x", &[], false).unwrap();
            assert_eq!(r.video, "https://hi/v.mp4");
            assert_eq!(r.audio.as_deref(), Some("https://hi/a.m4a"));
            let appels = faux.appels();
            assert_eq!(appels.len(), 2, "android (480p) puis tv (1080p) : {appels:?}");
            assert!(appels[0].contains("player_client=android") && appels[1].contains("player_client=tv"));
        }

        #[test]
        fn repli_basse_resolution_quand_aucun_client_ne_depasse_480p() {
            let faux = Faux::new("repli", &[Arm::Ok("-J", BAS)]);
            let r = resolve_video_auto(&faux.script, "https://youtu.be/x", &[], false).unwrap();
            assert_eq!(r, ResolvedStream { video: "https://low/480.mp4".into(), audio: None, http_headers: Vec::new() });
            assert_eq!(faux.appels().len(), 4, "les 4 clients sont essayés avant le repli");
        }

        #[test]
        fn un_echec_general_donne_la_vraie_raison() {
            let faux = Faux::new("echec", &[Arm::Fail("-J", "[youtube] x: Sign in to confirm you are not a bot")]);
            let err = resolve_video_auto(&faux.script, "https://youtu.be/x", &[], false).unwrap_err();
            assert_eq!(err, "yt-dlp en échec : client ios : ERROR: [youtube] x: Sign in to confirm you are not a bot");
        }

        #[test]
        fn le_filtre_avc_est_demande_quand_il_est_active() {
            let faux = Faux::new("avc", &[Arm::Ok("-J", HAUT)]);
            resolve_video_auto(&faux.script, "https://youtu.be/x", &[], true).unwrap();
            assert!(faux.appels()[0].contains("vcodec^=avc1"), "{:?}", faux.appels());
            let faux2 = Faux::new("sans-avc", &[Arm::Ok("-J", HAUT)]);
            resolve_video_auto(&faux2.script, "https://youtu.be/x", &[], false).unwrap();
            assert!(!faux2.appels()[0].contains("avc1]+ba/bv*[height=720][vcodec"), "{:?}", faux2.appels());
        }
    }
}
