//! « Diffuser » — séances de lecture : analyse du fichier, décision (lecture directe,
//! remux ou transcodage), puis production d'un flux HLS (segments fMP4) par ffmpeg.
//!
//! Ce module ne dépend pas de Tauri : le serveur lui passe seulement « ce chemin
//! appartient-il à la bibliothèque ? ». Il est donc testé avec le vrai ffmpeg.
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Bytes;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::ffmpeg::{self, Encoder, FfmpegPaths, HwInfo};
use super::plan::{self, ClientCaps, EncodeContext, Force, Plan, VideoAction};
use super::probe::{self, MediaInfo};

/// Une séance sans activité depuis ce délai est arrêtée (le navigateur a fermé la page).
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(120);

pub struct FfmpegCtx {
    pub paths: FfmpegPaths,
    pub version: String,
    pub hw: HwInfo,
}

#[derive(Debug, Deserialize)]
pub struct PlayRequest {
    pub path: String,
    #[serde(default)]
    pub caps: ClientCaps,
    #[serde(default)]
    pub start: Option<f64>,
    /// Rang de la piste audio souhaitée (celui de la liste renvoyée).
    #[serde(default)]
    pub audio: Option<usize>,
    #[serde(default)]
    pub force: Option<String>,
    /// Séance précédente à arrêter (reprise après un saut dans la vidéo, changement de piste).
    #[serde(default)]
    pub session: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct AudioTrack {
    pub id: usize,
    pub lang: Option<String>,
    pub title: Option<String>,
    pub codec: String,
    pub channels: u32,
    pub selected: bool,
}

#[derive(Debug, Serialize)]
pub struct SubtitleTrack {
    pub id: usize,
    pub stream_index: u32,
    pub lang: Option<String>,
    pub title: Option<String>,
    pub codec: String,
    pub text: bool,
    pub forced: bool,
    pub default: bool,
}

#[derive(Debug, Serialize)]
pub struct PlayResponse {
    /// `"direct"` (fichier tel quel) ou `"hls"` (flux produit par ffmpeg).
    pub mode: &'static str,
    pub url: String,
    pub session: Option<String>,
    /// Instant du film (en s) où commence le flux : l'image 0 du flux = `offset`.
    pub offset: f64,
    pub duration: f64,
    pub transcode: bool,
    pub audio: Vec<AudioTrack>,
    pub subtitles: Vec<SubtitleTrack>,
    pub reasons: Vec<String>,
    /// Pourquoi on se rabat sur la lecture directe sans conversion (`ffmpeg-missing`…).
    pub degraded: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PlayError {
    Forbidden,
    Busy(String),
    Failed(String),
}

#[derive(Debug, PartialEq, Eq)]
pub enum HlsError {
    BadRequest,
    NotFound,
    Timeout,
    Failed(String),
}

pub struct Session {
    pub id: String,
    pub dir: PathBuf,
    pub transcode: bool,
    child: Mutex<Option<Child>>,
    last_access_ms: AtomicU64,
}

impl Session {
    fn running(&self) -> bool {
        match self.child.lock().unwrap_or_else(|p| p.into_inner()).as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        }
    }
    fn kill(&self) {
        if let Some(mut child) = self.child.lock().unwrap_or_else(|p| p.into_inner()).take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
    fn log_tail(&self) -> String {
        let text = fs::read_to_string(self.dir.join("ffmpeg.log")).unwrap_or_default();
        let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
        lines[lines.len().saturating_sub(3)..].join(" | ")
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.kill();
        let _ = fs::remove_dir_all(&self.dir);
    }
}

pub struct PlayCtx {
    data_dir: PathBuf,
    tmp_root: PathBuf,
    is_allowed: Box<dyn Fn(&str) -> bool + Send + Sync>,
    ffmpeg: Mutex<(Option<Arc<FfmpegCtx>>, Option<Instant>)>,
    probes: Mutex<HashMap<String, (u64, u64, Arc<MediaInfo>)>>,
    subtitles: Mutex<HashMap<(String, u32), Vec<u8>>>,
    sessions: Mutex<HashMap<String, Arc<Session>>>,
    epoch: Instant,
    /// Transcodages vidéo simultanés autorisés (les remux ne comptent pas).
    pub max_transcodes: usize,
    pub max_sessions: usize,
}

fn hex_id() -> String {
    let mut buf = [0u8; 16];
    if getrandom::getrandom(&mut buf).is_err() {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        buf.copy_from_slice(&nanos.to_le_bytes());
    }
    super::auth::hex(&buf)
}

/// Encodage d'un composant d'URL (chemins de fichiers : espaces, accents, `&`, `#`…).
pub fn encode_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn mtime_secs(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

impl PlayCtx {
    pub fn new(data_dir: PathBuf, tmp_root: PathBuf, is_allowed: Box<dyn Fn(&str) -> bool + Send + Sync>) -> PlayCtx {
        // Les séances ne survivent pas à un redémarrage : on repart d'un dossier vide.
        let _ = fs::remove_dir_all(&tmp_root);
        let _ = fs::create_dir_all(&tmp_root);
        PlayCtx {
            data_dir,
            tmp_root,
            is_allowed,
            ffmpeg: Mutex::new((None, None)),
            probes: Mutex::new(HashMap::new()),
            subtitles: Mutex::new(HashMap::new()),
            sessions: Mutex::new(HashMap::new()),
            epoch: Instant::now(),
            max_transcodes: 2,
            max_sessions: 8,
        }
    }

    /// ffmpeg détecté (mis en cache). Si absent, on ne re-cherche qu'au plus toutes les 20 s.
    pub fn ffmpeg(&self) -> Option<Arc<FfmpegCtx>> {
        let mut guard = self.ffmpeg.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(ctx) = guard.0.as_ref() {
            return Some(ctx.clone());
        }
        if guard.1.map(|t| t.elapsed() < Duration::from_secs(20)).unwrap_or(false) {
            return None;
        }
        guard.1 = Some(Instant::now());
        let paths = ffmpeg::locate(&self.data_dir)?;
        let version = ffmpeg::version(&paths).unwrap_or_else(|| "inconnue".into());
        let hw = ffmpeg::detect(&paths);
        let ctx = Arc::new(FfmpegCtx { paths, version, hw });
        log::info!(
            "[diffuser] ffmpeg détecté (version {}, encodeurs : {:?}).",
            ctx.version,
            ctx.hw.encoders
        );
        guard.0 = Some(ctx.clone());
        Some(ctx)
    }

    /// Oublie l'état mémorisé (après une installation de ffmpeg).
    pub fn refresh_ffmpeg(&self) {
        *self.ffmpeg.lock().unwrap_or_else(|p| p.into_inner()) = (None, None);
    }

    pub fn probe_cached(&self, ff: &FfmpegCtx, path: &str) -> Result<Arc<MediaInfo>, String> {
        self.probe(ff, path)
    }

    pub fn extract_subtitle_vtt(&self, path: &str, stream_index: u32) -> Result<Vec<u8>, String> {
        if !(self.is_allowed)(path) {
            return Err("Accès refusé à ce média.".into());
        }
        let key = (path.to_string(), stream_index);
        if let Some(cached) = self.subtitles.lock().unwrap_or_else(|p| p.into_inner()).get(&key).cloned() {
            return Ok(cached);
        }
        let ff = self
            .ffmpeg()
            .ok_or_else(|| "ffmpeg indisponible pour extraire les sous-titres.".to_string())?;
        let mut cmd = Command::new(&ff.paths.ffmpeg);
        cmd.args([
            "-hide_banner",
            "-loglevel",
            "error",
            "-nostdin",
            "-i",
            path,
            "-map",
            &format!("0:{stream_index}"),
            "-f",
            "webvtt",
            "pipe:1",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
        ffmpeg::hide_window(&mut cmd);
        let child = cmd
            .spawn()
            .map_err(|e| format!("Échec lancement ffmpeg (sous-titres) : {e}"))?;
        let out = ffmpeg::wait_with_timeout(child, Duration::from_secs(20))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr);
            return Err(format!("Extraction sous-titres échouée : {}", err.trim()));
        }
        let mut cache = self.subtitles.lock().unwrap_or_else(|p| p.into_inner());
        if cache.len() >= 24 {
            cache.clear();
        }
        cache.insert(key, out.stdout.clone());
        Ok(out.stdout)
    }

    pub fn extract_subtitle_vtt_offset(
        &self,
        path: &str,
        stream_index: u32,
        offset_secs: f64,
    ) -> Result<Vec<u8>, String> {
        let raw = self.extract_subtitle_vtt(path, stream_index)?;
        if offset_secs <= 0.1 {
            return Ok(raw);
        }
        Ok(shift_vtt_bytes(&raw, offset_secs))
    }

    fn probe(&self, ff: &FfmpegCtx, path: &str) -> Result<Arc<MediaInfo>, String> {
        let meta = fs::metadata(path).map_err(|e| format!("fichier introuvable : {e}"))?;
        let (mtime, size) = (mtime_secs(&meta), meta.len());
        if let Some((m, s, info)) = self.probes.lock().unwrap_or_else(|p| p.into_inner()).get(path) {
            if *m == mtime && *s == size {
                return Ok(info.clone());
            }
        }
        let info = Arc::new(probe::run_ffprobe(&ff.paths.ffprobe, Path::new(path))?);
        self.probes
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .insert(path.to_string(), (mtime, size, info.clone()));
        Ok(info)
    }

    fn active_transcodes(&self) -> usize {
        self.sessions
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .values()
            .filter(|s| s.transcode && s.running())
            .count()
    }

    pub fn stop(&self, id: &str) {
        // Le retrait de la table déclenche `Drop` : processus tué, dossier supprimé.
        let removed = self.sessions.lock().unwrap_or_else(|p| p.into_inner()).remove(id);
        drop(removed);
    }

    pub fn stop_all(&self) {
        let all: Vec<Arc<Session>> = self
            .sessions
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .drain()
            .map(|(_, s)| s)
            .collect();
        drop(all);
    }

    pub fn session_count(&self) -> usize {
        self.sessions.lock().unwrap_or_else(|p| p.into_inner()).len()
    }

    /// Arrête les séances restées sans activité.
    pub fn reap_idle(&self, max_idle: Duration) {
        let now = self.epoch.elapsed().as_millis() as u64;
        let idle: Vec<String> = self
            .sessions
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .iter()
            .filter(|(_, s)| now.saturating_sub(s.last_access_ms.load(Ordering::Relaxed)) > max_idle.as_millis() as u64)
            .map(|(id, _)| id.clone())
            .collect();
        for id in idle {
            log::info!("[diffuser] séance {id} arrêtée (inactive)");
            self.stop(&id);
        }
    }

    fn tracks(info: &MediaInfo, selected: Option<usize>) -> Vec<AudioTrack> {
        info.audio
            .iter()
            .enumerate()
            .map(|(rank, a)| AudioTrack {
                id: rank,
                lang: a.lang.clone(),
                title: a.title.clone(),
                codec: a.codec.clone(),
                channels: a.channels,
                selected: Some(rank) == selected,
            })
            .collect()
    }

    fn subtitle_tracks(info: &MediaInfo) -> Vec<SubtitleTrack> {
        info.subtitles
            .iter()
            .enumerate()
            .filter(|(_, s)| s.text)
            .map(|(rank, s)| SubtitleTrack {
                id: rank,
                stream_index: s.index,
                lang: s.lang.clone(),
                title: s.title.clone(),
                codec: s.codec.clone(),
                text: s.text,
                forced: s.forced,
                default: s.default,
            })
            .collect()
    }

    fn direct_response(
        path: &str,
        duration: f64,
        audio: Vec<AudioTrack>,
        subtitles: Vec<SubtitleTrack>,
        reasons: Vec<String>,
        degraded: Option<String>,
    ) -> PlayResponse {
        PlayResponse {
            mode: "direct",
            url: format!("/_diffuser/media?p={}", encode_component(path)),
            session: None,
            offset: 0.0,
            duration,
            transcode: false,
            audio,
            subtitles,
            reasons,
            degraded,
        }
    }

    pub fn play(&self, req: &PlayRequest) -> Result<PlayResponse, PlayError> {
        self.play_with_remote_cap(req, None)
    }

    pub fn play_with_remote_cap(
        &self,
        req: &PlayRequest,
        remote_max_height: Option<u32>,
    ) -> Result<PlayResponse, PlayError> {
        if let Some(old) = req.session.as_deref() {
            self.stop(old);
        }
        if !(self.is_allowed)(&req.path) {
            return Err(PlayError::Forbidden);
        }
        let ext = Path::new(&req.path).extension().and_then(|e| e.to_str()).unwrap_or("").to_string();
        // Musique lue nativement par le navigateur : envoi direct sans ffmpeg.
        // Les formats non-web (WMA, DTS, AC3, MKA, AIFF, WavPack…) continuent vers le remux AAC.
        if plan::direct_audio_container(&ext) {
            return Ok(Self::direct_response(&req.path, 0.0, vec![], vec![], vec![], None));
        }
        let Some(ff) = self.ffmpeg() else {
            return Ok(Self::direct_response(&req.path, 0.0, vec![], vec![], vec![], Some("ffmpeg-missing".into())));
        };
        let info = match self.probe(&ff, &req.path) {
            Ok(i) => i,
            Err(e) => {
                log::warn!("[diffuser] analyse impossible ({e}) : lecture directe");
                return Ok(Self::direct_response(&req.path, 0.0, vec![], vec![], vec![], Some("probe-failed".into())));
            }
        };
        let force = Force::parse(req.force.as_deref());
        let audio_rank = plan::pick_audio(&info, req.audio);
        let plan = plan::apply_remote_cap(
            plan::decide(&info, &req.caps, &ext, req.audio, force),
            &info,
            &req.caps,
            remote_max_height,
        );
        let tracks = Self::tracks(&info, audio_rank);
        let subtitles = Self::subtitle_tracks(&info);
        if plan.direct {
            return Ok(Self::direct_response(&req.path, info.duration, tracks, subtitles, plan.reasons, None));
        }
        self.start_session(&ff, &info, &plan, req, audio_rank, tracks, subtitles)
    }

    pub fn decide_direct_container(ext: &str) -> bool {
        plan::direct_container(ext)
    }

    fn start_session(
        &self,
        ff: &Arc<FfmpegCtx>,
        info: &Arc<MediaInfo>,
        plan: &Plan,
        req: &PlayRequest,
        audio_rank: Option<usize>,
        tracks: Vec<AudioTrack>,
        subtitles: Vec<SubtitleTrack>,
    ) -> Result<PlayResponse, PlayError> {
        let transcode = plan.video == VideoAction::Transcode;
        if transcode && self.active_transcodes() >= self.max_transcodes {
            return Err(PlayError::Busy(format!(
                "{} transcodages sont déjà en cours : attendez la fin d'une lecture.",
                self.max_transcodes
            )));
        }
        if self.session_count() >= self.max_sessions {
            return Err(PlayError::Busy("Trop de lectures simultanées.".into()));
        }
        let input = Path::new(&req.path);
        let abs_input;
        let input = if input.is_absolute() {
            input
        } else {
            abs_input = std::fs::canonicalize(input).unwrap_or_else(|_| input.to_path_buf());
            &abs_input
        };
        let wanted = req.start.unwrap_or(0.0).clamp(0.0, (info.duration - 1.0).max(0.0));
        // Recopier la vidéo impose de démarrer sur une image clé ; transcoder permet un départ exact.
        let offset = if transcode || wanted <= 0.5 {
            wanted
        } else {
            probe::keyframe_before(&ff.paths.ffprobe, input, wanted)
        };

        let id = hex_id();
        let dir = self.tmp_root.join(&id);
        fs::create_dir_all(&dir).map_err(|e| PlayError::Failed(format!("dossier temporaire : {e}")))?;
        let encoder = ff.hw.best_encoder().unwrap_or(Encoder::X264);
        let cx = EncodeContext { input, out_dir: &dir, start: offset, encoder, has_tonemap: ff.hw.has_tonemap };
        let args = plan::ffmpeg_args(plan, info, audio_rank, &cx);

        let log = fs::File::create(dir.join("ffmpeg.log")).map_err(|e| PlayError::Failed(e.to_string()))?;
        let mut cmd = Command::new(&ff.paths.ffmpeg);
        // Répertoire de travail = dossier de séance : empêche ffmpeg d'écrire `init.mp4`
        // dans le répertoire courant du logiciel (qui déclencherait un redémarrage en mode dev).
        cmd.current_dir(&dir)
            .args(&args)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::from(log));
        ffmpeg::hide_window(&mut cmd);
        let child = cmd.spawn().map_err(|e| {
            let _ = fs::remove_dir_all(&dir);
            PlayError::Failed(format!("ffmpeg n'a pas démarré : {e}"))
        })?;
        log::info!(
            "[diffuser] séance {id} : {} · vidéo {:?} · audio {:?} · départ {:.1}s · {}",
            Path::new(&req.path).file_name().and_then(|n| n.to_str()).unwrap_or("?"),
            plan.video, plan.audio, offset, encoder.ffmpeg_name()
        );
        let session = Arc::new(Session {
            id,
            dir,
            transcode,
            child: Mutex::new(Some(child)),
            last_access_ms: AtomicU64::new(self.epoch.elapsed().as_millis() as u64),
        });
        let session_id = session.id.clone();
        self.sessions.lock().unwrap_or_else(|p| p.into_inner()).insert(session_id.clone(), session);
        Ok(PlayResponse {
            mode: "hls",
            url: format!("/_diffuser/hls/{session_id}/index.m3u8"),
            session: Some(session_id),
            offset,
            duration: info.duration,
            transcode,
            audio: tracks,
            subtitles,
            reasons: plan.reasons.clone(),
            degraded: None,
        })
    }

    /// Fichier d'une séance (liste de lecture, segment d'initialisation, segment vidéo).
    /// Attend que ffmpeg l'ait produit (délai raisonnable).
    pub fn file(&self, id: &str, name: &str) -> Result<(Vec<u8>, &'static str), HlsError> {
        if id.len() != 32 || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(HlsError::BadRequest);
        }
        let (mime, is_playlist) = match name {
            "index.m3u8" => ("application/vnd.apple.mpegurl", true),
            "init.mp4" => ("video/mp4", false),
            n if n.len() == 13 && n.starts_with("seg_") && n.ends_with(".m4s") && n[4..9].bytes().all(|b| b.is_ascii_digit()) => {
                ("video/mp4", false)
            }
            _ => return Err(HlsError::BadRequest),
        };
        let session = self
            .sessions
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(id)
            .cloned()
            .ok_or(HlsError::NotFound)?;
        session.last_access_ms.store(self.epoch.elapsed().as_millis() as u64, Ordering::Relaxed);
        let path = session.dir.join(name);
        let deadline = Instant::now() + Duration::from_secs(if is_playlist { 40 } else { 30 });
        let mut polls = 0u32;
        loop {
            let running = session.running();
            if let Ok(bytes) = fs::read(&path) {
                if !bytes.is_empty() {
                    // Liste de lecture : on attend qu'elle annonce au moins un segment.
                    let ready = !is_playlist || !running || String::from_utf8_lossy(&bytes).contains("#EXTINF");
                    if ready {
                        return Ok((bytes, mime));
                    }
                }
            }
            if !running && !path.exists() {
                let tail = session.log_tail();
                return Err(if tail.is_empty() { HlsError::NotFound } else { HlsError::Failed(tail) });
            }
            if Instant::now() > deadline {
                return Err(HlsError::Timeout);
            }
            let sleep_ms = if polls < 30 { 12 } else { 28 };
            polls = polls.saturating_add(1);
            std::thread::sleep(Duration::from_millis(sleep_ms));
        }
    }
}

fn parse_vtt_secs(ts: &str) -> Option<f64> {
    let trimmed = ts.trim().replace(',', ".");
    let parts: Vec<&str> = trimmed.split(':').collect();
    match parts.as_slice() {
        [mm, ss] => {
            let m: f64 = mm.parse().ok()?;
            let s: f64 = ss.parse().ok()?;
            Some(m * 60.0 + s)
        }
        [hh, mm, ss] => {
            let h: f64 = hh.parse().ok()?;
            let m: f64 = mm.parse().ok()?;
            let s: f64 = ss.parse().ok()?;
            Some(h * 3600.0 + m * 60.0 + s)
        }
        _ => None,
    }
}

fn format_vtt_secs(secs: f64) -> String {
    let clamped = secs.max(0.0);
    let total_ms = (clamped * 1000.0).round() as u64;
    let ms = total_ms % 1000;
    let s_tot = total_ms / 1000;
    let s = s_tot % 60;
    let m_tot = s_tot / 60;
    let m = m_tot % 60;
    let h = m_tot / 60;
    format!("{h:02}:{m:02}:{s:02}.{ms:03}")
}

fn shift_vtt_bytes(raw: &[u8], offset_secs: f64) -> Vec<u8> {
    let text = String::from_utf8_lossy(raw);
    let mut out = String::from("WEBVTT\n\n");
    let blocks = text.replace("\r\n", "\n");
    for block in blocks.split("\n\n") {
        let mut lines = block.lines();
        let Some(first) = lines.next() else { continue };
        if first.trim().starts_with("WEBVTT") || first.trim().starts_with("NOTE") {
            continue;
        }
        let (cue_id, time_line) = if first.contains("-->") {
            (None, first)
        } else if let Some(second) = lines.next() {
            if second.contains("-->") {
                (Some(first), second)
            } else {
                continue;
            }
        } else {
            continue;
        };
        let Some((start_raw, rest)) = time_line.split_once("-->") else { continue };
        let mut end_parts = rest.trim().splitn(2, ' ');
        let Some(end_raw) = end_parts.next() else { continue };
        let cue_settings = end_parts.next().unwrap_or("");
        let (Some(start), Some(end)) = (parse_vtt_secs(start_raw), parse_vtt_secs(end_raw)) else {
            continue;
        };
        if end <= offset_secs {
            continue;
        }
        let s_adj = (start - offset_secs).max(0.0);
        let e_adj = (end - offset_secs).max(0.05);
        if let Some(id) = cue_id {
            out.push_str(id);
            out.push('\n');
        }
        out.push_str(&format_vtt_secs(s_adj));
        out.push_str(" --> ");
        out.push_str(&format_vtt_secs(e_adj));
        if !cue_settings.is_empty() {
            out.push(' ');
            out.push_str(cue_settings);
        }
        out.push('\n');
        for body_line in lines {
            out.push_str(body_line);
            out.push('\n');
        }
        out.push('\n');
    }
    out.into_bytes()
}

// ------------------------------------------------------------ gestionnaires HTTP

fn json_response(status: StatusCode, value: serde_json::Value) -> Response {
    (status, [(header::CONTENT_TYPE, "application/json")], value.to_string()).into_response()
}

#[cfg(test)]
pub async fn handle_play(ctx: Arc<PlayCtx>, body: Bytes) -> Response {
    handle_play_with_remote_cap(ctx, body, None).await
}

pub async fn handle_play_with_remote_cap(
    ctx: Arc<PlayCtx>,
    body: Bytes,
    remote_max_height: Option<u32>,
) -> Response {
    let req: PlayRequest = match serde_json::from_slice(&body) {
        Ok(r) => r,
        Err(e) => return json_response(StatusCode::BAD_REQUEST, json!({ "error": "bad-json", "message": e.to_string() })),
    };
    match tauri::async_runtime::spawn_blocking(move || ctx.play_with_remote_cap(&req, remote_max_height)).await {
        Ok(Ok(resp)) => json_response(StatusCode::OK, serde_json::to_value(resp).unwrap_or_default()),
        Ok(Err(PlayError::Forbidden)) => json_response(StatusCode::FORBIDDEN, json!({ "error": "forbidden" })),
        Ok(Err(PlayError::Busy(m))) => json_response(StatusCode::SERVICE_UNAVAILABLE, json!({ "error": "busy", "message": m })),
        Ok(Err(PlayError::Failed(m))) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "failed", "message": m })),
        Err(e) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "failed", "message": e.to_string() })),
    }
}

#[derive(Deserialize)]
pub struct StopRequest {
    pub session: String,
}

pub async fn handle_stop(ctx: Arc<PlayCtx>, body: Bytes) -> Response {
    if let Ok(req) = serde_json::from_slice::<StopRequest>(&body) {
        ctx.stop(&req.session);
    }
    json_response(StatusCode::OK, json!({ "ok": true }))
}

pub async fn handle_hls(ctx: Arc<PlayCtx>, id: String, name: String) -> Response {
    let result = tauri::async_runtime::spawn_blocking(move || ctx.file(&id, &name)).await;
    match result {
        Ok(Ok((bytes, mime))) => (
            [(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "no-store")],
            bytes,
        )
            .into_response(),
        Ok(Err(HlsError::BadRequest)) => StatusCode::BAD_REQUEST.into_response(),
        Ok(Err(HlsError::NotFound)) | Err(_) => StatusCode::NOT_FOUND.into_response(),
        Ok(Err(HlsError::Timeout)) => StatusCode::GATEWAY_TIMEOUT.into_response(),
        Ok(Err(HlsError::Failed(m))) => json_response(StatusCode::INTERNAL_SERVER_ERROR, json!({ "error": "ffmpeg", "message": m })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("avm-play-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn ffmpeg_here() -> bool {
        ffmpeg::locate(Path::new("/nonexistent")).is_some()
    }

    fn ctx(tag: &str, allow: bool) -> (Arc<PlayCtx>, PathBuf) {
        let root = tmp(tag);
        let c = PlayCtx::new(root.join("data"), root.join("sessions"), Box::new(move |_| allow));
        (Arc::new(c), root)
    }

    fn make(file: &Path, args: &[&str]) {
        let mut cmd = Command::new("ffmpeg");
        cmd.args(["-y", "-loglevel", "error"]).args(args).arg(file);
        assert!(cmd.status().unwrap().success(), "ffmpeg n'a pas pu créer {file:?}");
    }

    fn probe_bytes(dir: &Path, init: &[u8], seg: &[u8]) -> MediaInfo {
        let f = dir.join("check.mp4");
        let mut all = init.to_vec();
        all.extend_from_slice(seg);
        fs::write(&f, all).unwrap();
        let paths = ffmpeg::locate(Path::new("/nonexistent")).unwrap();
        probe::run_ffprobe(&paths.ffprobe, &f).unwrap()
    }

    #[test]
    fn url_components_are_percent_encoded() {
        assert_eq!(encode_component("/films/Mon film (2021) & co.mkv"), "%2Ffilms%2FMon%20film%20%282021%29%20%26%20co.mkv");
        assert_eq!(encode_component("a-b_c.d~e"), "a-b_c.d~e");
        assert_eq!(encode_component("é"), "%C3%A9");
    }

    #[test]
    fn hls_file_names_are_strictly_validated() {
        let (c, _) = ctx("names", true);
        let good_id = "0123456789abcdef0123456789abcdef";
        for bad in ["../etc/passwd", "seg_1.m4s", "seg_0000a.m4s", "index.m3u8/../x", "seg_00001.m4s.tmp", "ffmpeg.log", ""] {
            assert_eq!(c.file(good_id, bad), Err(HlsError::BadRequest), "{bad}");
        }
        assert_eq!(c.file("../..", "index.m3u8"), Err(HlsError::BadRequest));
        assert_eq!(c.file("zz", "index.m3u8"), Err(HlsError::BadRequest));
        assert_eq!(c.file(good_id, "index.m3u8"), Err(HlsError::NotFound), "séance inconnue");
    }

    #[test]
    fn paths_outside_the_library_are_refused() {
        let (c, _) = ctx("forbid", false);
        let req = PlayRequest { path: "/etc/passwd".into(), caps: ClientCaps::default(), start: None, audio: None, force: None, session: None };
        assert_eq!(c.play(&req).err(), Some(PlayError::Forbidden));
    }

    #[test]
    fn music_is_played_directly_without_ffmpeg() {
        let (c, _) = ctx("music", true);
        let req = PlayRequest { path: "/m/Mon titre.flac".into(), caps: ClientCaps::default(), start: None, audio: None, force: None, session: None };
        let r = c.play(&req).unwrap();
        assert_eq!(r.mode, "direct");
        assert_eq!(r.url, "/_diffuser/media?p=%2Fm%2FMon%20titre.flac");
    }

    #[test]
    fn mkv_with_ac3_is_remuxed_into_hls_with_aac_audio_and_copied_video() {
        if !ffmpeg_here() { return; }
        let (c, root) = ctx("remux", true);
        let mkv = root.join("Film test.mkv");
        make(&mkv, &["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=5", "-f", "lavfi", "-i", "sine=frequency=440:duration=5",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "ac3"]);
        let req = PlayRequest { path: mkv.display().to_string(), caps: ClientCaps::default(), start: None, audio: None, force: None, session: None };
        let r = c.play(&req).unwrap();
        assert_eq!(r.mode, "hls");
        assert!(!r.transcode, "la vidéo est recopiée : {:?}", r.reasons);
        assert!(r.reasons.iter().any(|x| x.contains("ac3")));
        assert!((r.duration - 5.0).abs() < 0.3 && r.offset == 0.0);
        let id = r.session.clone().unwrap();
        let (playlist, mime) = c.file(&id, "index.m3u8").unwrap();
        assert_eq!(mime, "application/vnd.apple.mpegurl");
        let text = String::from_utf8(playlist).unwrap();
        assert!(text.contains("#EXT-X-MAP:URI=\"init.mp4\"") && text.contains("seg_00000.m4s"), "{text}");
        let (init, _) = c.file(&id, "init.mp4").unwrap();
        let (seg, _) = c.file(&id, "seg_00000.m4s").unwrap();
        let check_path = root.join("check_dbg.mp4");
        let mut all_dbg = init.clone();
        all_dbg.extend_from_slice(&seg);
        fs::write(&check_path, &all_dbg).unwrap();
        let ff_dbg = c.ffmpeg().unwrap();
        let out_dbg = Command::new(&ff_dbg.paths.ffprobe).args(["-v", "error", "-print_format", "json", "-show_streams"]).arg(&check_path).output().unwrap();
        eprintln!("FFPROBE={}", String::from_utf8_lossy(&out_dbg.stdout));
        let info = probe_bytes(&root, &init, &seg);
        assert_eq!(info.video.as_ref().unwrap().codec, "h264", "vidéo recopiée");
        assert_eq!(info.audio[0].codec, "aac", "audio converti");
        assert_eq!(info.audio[0].channels, 2);
        c.stop(&id);
        assert!(!root.join("sessions").join(&id).exists(), "dossier de séance supprimé à l'arrêt");
    }

    #[test]
    fn hdr10_hevc_is_transcoded_to_8_bit_h264_for_a_basic_browser() {
        if !ffmpeg_here() { return; }
        let (c, root) = ctx("hdr", true);
        let mkv = root.join("Film hdr.mkv");
        make(&mkv, &["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=4", "-c:v", "libx265", "-preset", "ultrafast",
            "-pix_fmt", "yuv420p10le", "-x265-params", "colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc:hdr10=1:log-level=none",
            "-color_primaries", "bt2020", "-color_trc", "smpte2084", "-colorspace", "bt2020nc"]);
        let req = PlayRequest { path: mkv.display().to_string(), caps: ClientCaps::default(), start: None, audio: None, force: None, session: None };
        let r = c.play(&req).unwrap();
        assert!(r.transcode && r.mode == "hls", "{:?}", r.reasons);
        let id = r.session.unwrap();
        let (init, _) = c.file(&id, "init.mp4").unwrap();
        let (seg, _) = c.file(&id, "seg_00000.m4s").unwrap();
        let info = probe_bytes(&root, &init, &seg);
        let v = info.video.unwrap();
        assert_eq!(v.codec, "h264");
        assert_eq!((v.bit_depth, v.pix_fmt.as_str()), (8, "yuv420p"));
        assert!(v.hdr.is_none(), "plus de HDR en sortie : {v:?}");
        c.stop(&id);
    }

    #[test]
    fn starting_in_the_middle_of_a_copied_video_snaps_to_a_keyframe() {
        if !ffmpeg_here() { return; }
        let (c, root) = ctx("seek", true);
        let mkv = root.join("Film long.mkv");
        // une image clé toutes les 2 s (48 images à 24 i/s)
        make(&mkv, &["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=20", "-f", "lavfi", "-i", "sine=frequency=440:duration=20",
            "-c:v", "libx264", "-preset", "ultrafast", "-g", "48", "-keyint_min", "48", "-sc_threshold", "0", "-pix_fmt", "yuv420p", "-c:a", "ac3"]);
        let req = PlayRequest { path: mkv.display().to_string(), caps: ClientCaps::default(), start: Some(7.3), audio: None, force: None, session: None };
        let r = c.play(&req).unwrap();
        assert!(!r.transcode);
        assert!((r.offset - 6.0).abs() < 0.15, "départ sur la dernière image clé avant 7,3 s : {}", r.offset);
        let id = r.session.unwrap();
        let (playlist, _) = c.file(&id, "index.m3u8").unwrap();
        assert!(String::from_utf8_lossy(&playlist).contains("seg_00000.m4s"));
        c.stop(&id);
    }

    #[test]
    fn switching_audio_mid_playback_keeps_audio_and_video_synchronized() {
        if !ffmpeg_here() { return; }
        let (c, root) = ctx("avsync", true);
        let mkv = root.join("SyncTest.mkv");
        make(&mkv, &[
            "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=12",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=12",
            "-f", "lavfi", "-i", "sine=frequency=880:duration=12",
            "-map", "0:v", "-map", "1:a", "-map", "2:a",
            "-c:v", "libx264", "-preset", "ultrafast", "-g", "48", "-keyint_min", "48", "-sc_threshold", "0",
            "-pix_fmt", "yuv420p", "-c:a", "ac3",
        ]);
        // Simule un changement de piste audio en pleine lecture (t = 7.3s, entre deux keyframes 6.0s et 8.0s)
        let req = PlayRequest {
            path: mkv.display().to_string(),
            caps: ClientCaps::default(),
            start: Some(7.3),
            audio: Some(1),
            force: None,
            session: None,
        };
        let r = c.play(&req).unwrap();
        assert_eq!(r.mode, "hls");
        let id = r.session.unwrap();
        let (init, _) = c.file(&id, "init.mp4").unwrap();
        let (seg, _) = c.file(&id, "seg_00000.m4s").unwrap();
        let check = root.join("avsync_check.mp4");
        let mut combined = init;
        combined.extend_from_slice(&seg);
        fs::write(&check, combined).unwrap();
        let ff = c.ffmpeg().unwrap();
        let out = Command::new(&ff.paths.ffprobe)
            .args(["-v", "error", "-print_format", "json", "-show_entries", "stream=codec_type,start_time"])
            .arg(&check)
            .output()
            .unwrap();
        let parsed: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
        let streams = parsed["streams"].as_array().unwrap();
        let v_start: f64 = streams.iter().find(|s| s["codec_type"] == "video").unwrap()["start_time"].as_str().unwrap().parse().unwrap();
        let a_start: f64 = streams.iter().find(|s| s["codec_type"] == "audio").unwrap()["start_time"].as_str().unwrap().parse().unwrap();
        assert!((v_start - a_start).abs() < 0.25, "décalage A/V détecté : video={v_start}s audio={a_start}s");
        c.stop(&id);
    }

    #[test]
    fn second_audio_track_can_be_requested() {
        if !ffmpeg_here() { return; }
        let (c, root) = ctx("audio2", true);
        let mkv = root.join("Deux pistes.mkv");
        make(&mkv, &["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4",
            "-f", "lavfi", "-i", "sine=frequency=880:duration=4", "-map", "0:v", "-map", "1:a", "-map", "2:a", "-c:v", "libx264", "-preset", "ultrafast",
            "-pix_fmt", "yuv420p", "-c:a", "aac", "-metadata:s:a:0", "language=fra", "-metadata:s:a:1", "language=eng"]);
        let mut req = PlayRequest { path: mkv.display().to_string(), caps: ClientCaps::default(), start: None, audio: Some(1), force: None, session: None };
        let r = c.play(&req).unwrap();
        assert_eq!(r.mode, "hls", "plusieurs pistes : remux pour pouvoir choisir");
        assert_eq!(r.audio.len(), 2);
        assert!(r.audio[1].selected && !r.audio[0].selected);
        assert_eq!(r.audio[1].lang.as_deref(), Some("eng"));
        let id = r.session.unwrap();
        c.file(&id, "index.m3u8").unwrap();
        // changement de piste : l'ancienne séance est arrêtée dans le même appel
        req.audio = Some(0);
        req.session = Some(id.clone());
        let r2 = c.play(&req).unwrap();
        assert!(r2.audio[0].selected);
        assert_eq!(c.session_count(), 1, "l'ancienne séance a été arrêtée");
        assert!(c.file(&id, "index.m3u8").is_err());
        c.stop_all();
        assert_eq!(c.session_count(), 0);
    }

    #[test]
    fn plain_mp4_is_played_directly_and_ffmpeg_is_not_started() {
        if !ffmpeg_here() { return; }
        let (c, root) = ctx("direct", true);
        let mp4 = root.join("Simple.mp4");
        make(&mp4, &["-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart"]);
        let req = PlayRequest { path: mp4.display().to_string(), caps: ClientCaps::default(), start: None, audio: None, force: None, session: None };
        let r = c.play(&req).unwrap();
        assert_eq!(r.mode, "direct");
        assert_eq!(c.session_count(), 0);
        assert!((r.duration - 3.0).abs() < 0.3);
    }

    /// Serveur de test pour les essais dans un vrai navigateur (Selenium) : mêmes gestionnaires que
    /// l'application, sans Tauri. Lancé à la main :
    /// `cargo test --lib e2e_server_for_browser_tests -- --ignored` ; s'arrête quand /tmp/e2e_stop existe.
    #[test]
    #[ignore]
    fn e2e_server_for_browser_tests() {
        use axum::extract::{Path as AxPath, State};
        use axum::routing::{get, post};
        async fn h_play(State(c): State<Arc<PlayCtx>>, body: Bytes) -> Response { handle_play(c, body).await }
        async fn h_stop(State(c): State<Arc<PlayCtx>>, body: Bytes) -> Response { handle_stop(c, body).await }
        async fn h_hls(State(c): State<Arc<PlayCtx>>, AxPath((id, name)): AxPath<(String, String)>) -> Response { handle_hls(c, id, name).await }
        async fn h_count(State(c): State<Arc<PlayCtx>>) -> String { c.session_count().to_string() }
        let root = tmp("e2e-server");
        let ctx = Arc::new(PlayCtx::new(root.join("data"), root.join("sessions"), Box::new(|p| p.starts_with("/home/claude/e2e/"))));
        let app = axum::Router::new()
            .route("/_diffuser/play", post(h_play))
            .route("/_diffuser/play/stop", post(h_stop))
            .route("/_diffuser/hls/{id}/{name}", get(h_hls))
            .route("/_e2e/sessions", get(h_count))
            .with_state(ctx);
        let _ = fs::remove_file("/tmp/e2e_stop");
        std::thread::spawn(|| loop {
            if Path::new("/tmp/e2e_stop").exists() { std::process::exit(0); }
            std::thread::sleep(Duration::from_millis(300));
        });
        tauri::async_runtime::block_on(async move {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:8798").await.unwrap();
            println!("e2e server on 8798");
            let _ = axum::serve(listener, app).await;
        });
    }

    #[test]
    fn idle_sessions_are_reaped_and_active_ones_kept() {
        if !ffmpeg_here() || cfg!(windows) { return; }
        let (c, root) = ctx("reap", true);
        let dir = root.join("sessions").join("0123456789abcdef0123456789abcdef");
        fs::create_dir_all(&dir).unwrap();
        let child = Command::new("sleep").arg("30").stdin(Stdio::null()).spawn().unwrap();
        let s = Arc::new(Session { id: "0123456789abcdef0123456789abcdef".into(), dir: dir.clone(), transcode: true, child: Mutex::new(Some(child)), last_access_ms: AtomicU64::new(0) });
        c.sessions.lock().unwrap().insert(s.id.clone(), s);
        assert_eq!(c.active_transcodes(), 1);
        c.reap_idle(Duration::from_secs(3600));
        assert_eq!(c.session_count(), 1, "pas assez ancienne");
        std::thread::sleep(Duration::from_millis(30));
        c.reap_idle(Duration::from_millis(5));
        assert_eq!(c.session_count(), 0);
        assert!(!dir.exists());
    }
}
