//! Serveur HTTP loopback (`127.0.0.1`) dédié à la lecture vidéo GPU native
//! dans WebView2 (`<video>` HTML5 + HLS.js), sans exposer aucun port sur le réseau.
//!
//! Réutilise le moteur d'analyse et de remuxage `diffuser::play::PlayCtx` :
//! - fichiers compatibles (`mp4`/`mov`/`webm`) → lecture directe en GPU via HTTP `Range` ;
//! - conteneurs MKV/TS/AC3/DTS avec codec vidéo compatible GPU → remuxage HLS à la
//!   volée sans ré-encodage vidéo (`VideoAction::Copy`) ;
//! - codecs nécessitant un transcodage complet ou sans ffmpeg sur conteneur non-web →
//!   repli automatique immédiat vers `libmpv` (`engine: "mpv"`).
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path as AxPath, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use serde::Serialize;
use tauri::{AppHandle, Manager};
use tokio::sync::{watch, Mutex as AsyncMutex};

use crate::diffuser::auth;
use crate::diffuser::media::{self, MediaChunk, MediaError, RangeSpec};
use crate::diffuser::plan::{self, ClientCaps, Force, VideoAction};
use crate::diffuser::play::{encode_component, AudioTrack, HlsError, PlayCtx, PlayError, PlayRequest, IDLE_TIMEOUT};
use crate::state::AppState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrackInfo {
    pub id: i64,
    pub lang: Option<String>,
    pub title: Option<String>,
    pub text: bool,
    pub vtt_url: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPrepareResponse {
    pub engine: &'static str,
    pub mode: Option<&'static str>,
    pub url: Option<String>,
    pub session: Option<String>,
    pub offset: f64,
    pub duration: f64,
    pub audio: Vec<AudioTrack>,
    pub subtitles: Vec<SubtitleTrackInfo>,
    pub reasons: Vec<String>,
}

pub struct LocalMediaServer {
    pub port: u16,
    pub token: String,
    pub play_ctx: Arc<PlayCtx>,
    stop_tx: watch::Sender<bool>,
    task: tauri::async_runtime::JoinHandle<()>,
}

#[derive(Default)]
pub struct LocalMediaManager(pub AsyncMutex<Option<Arc<LocalMediaServer>>>);

fn is_library_or_vault_video(app: &AppHandle, raw_path: &str) -> bool {
    if media::is_library_file(app, raw_path) {
        return true;
    }
    let state = app.state::<AppState>();
    let Ok(vault_guard) = state.vault.lock() else {
        return false;
    };
    let Some(conn) = vault_guard.connection() else {
        return false;
    };
    conn.query_row(
        "SELECT 1 FROM private_video_files WHERE path = ?1 LIMIT 1",
        [raw_path],
        |_| Ok(()),
    )
    .is_ok()
}

/// Premier fragment modéré (4 Mo) pour un démarrage immédiat, puis tranches
/// de 16 Mo sur loopback 127.0.0.1 pour accélérer le préchargement en lecture.
const LOCAL_INITIAL_CHUNK: u64 = 4 * 1024 * 1024;
const LOCAL_PRELOAD_CHUNK: u64 = 16 * 1024 * 1024;

pub(crate) fn select_local_chunk_limit(range: Option<&str>) -> u64 {
    let Some(raw) = range.map(str::trim) else {
        return LOCAL_INITIAL_CHUNK;
    };
    if let Some(spec) = raw.strip_prefix("bytes=") {
        let first = spec.split(',').next().unwrap_or("").trim();
        if first == "0-" {
            return LOCAL_INITIAL_CHUNK;
        }
    }
    LOCAL_PRELOAD_CHUNK
}

fn serve_desktop_media(app: &AppHandle, raw_path: &str, range: Option<&str>) -> Result<MediaChunk, MediaError> {
    if raw_path.is_empty() || raw_path.len() > 4096 || raw_path.contains('\0') {
        return Err(MediaError::BadRequest);
    }
    let path = Path::new(raw_path);
    let mime = path
        .extension()
        .and_then(|e| e.to_str())
        .and_then(media::media_mime)
        .ok_or(MediaError::Forbidden)?;
    if !is_library_or_vault_video(app, raw_path) {
        return Err(MediaError::Forbidden);
    }
    let total = std::fs::metadata(path).map_err(|_| MediaError::NotFound)?.len();
    let max_chunk = select_local_chunk_limit(range);
    match media::parse_range_with_max(range, total, max_chunk) {
        RangeSpec::Unsatisfiable if total == 0 => Ok(MediaChunk {
            bytes: Vec::new(),
            start: 0,
            end: 0,
            total: 0,
            mime,
        }),
        RangeSpec::Unsatisfiable => Err(MediaError::RangeNotSatisfiable { total }),
        RangeSpec::Partial { start, end } => {
            let bytes = media::read_range(path, start, end - start + 1)
                .map_err(|_| MediaError::NotFound)?;
            Ok(MediaChunk {
                bytes,
                start,
                end,
                total,
                mime,
            })
        }
    }
}

struct ServerShared {
    app: AppHandle,
    token: String,
    play_ctx: Arc<PlayCtx>,
}

fn apply_cors(headers: &mut HeaderMap) {
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, HeaderValue::from_static("*"));
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_METHODS,
        HeaderValue::from_static("GET, HEAD, OPTIONS"),
    );
    headers.insert(
        header::ACCESS_CONTROL_ALLOW_HEADERS,
        HeaderValue::from_static("Range, Content-Type"),
    );
    headers.insert(
        header::ACCESS_CONTROL_EXPOSE_HEADERS,
        HeaderValue::from_static("Content-Range, Accept-Ranges, Content-Length"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
}

async fn cors_middleware(req: axum::extract::Request, next: Next) -> Response {
    if req.method() == Method::OPTIONS {
        let mut res = StatusCode::NO_CONTENT.into_response();
        apply_cors(res.headers_mut());
        return res;
    }
    let mut res = next.run(req).await;
    apply_cors(res.headers_mut());
    res
}

fn token_valid(expected: &str, got: &str) -> bool {
    expected.len() == got.len()
        && expected
            .bytes()
            .zip(got.bytes())
            .fold(0u8, |acc, (a, b)| acc | (a ^ b))
            == 0
}

async fn media_route(
    State(shared): State<Arc<ServerShared>>,
    AxPath(token): AxPath<String>,
    headers: HeaderMap,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if !token_valid(&shared.token, &token) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let raw = query.get("p").cloned().unwrap_or_default();
    let range = headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let app = shared.app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        serve_desktop_media(&app, &raw, range.as_deref())
    })
    .await;
    match res {
        Ok(Ok(chunk)) => {
            let status = if chunk.total == 0 {
                StatusCode::OK
            } else {
                StatusCode::PARTIAL_CONTENT
            };
            let mut resp = (
                status,
                [
                    (header::CONTENT_TYPE, chunk.mime.to_string()),
                    (header::ACCEPT_RANGES, "bytes".to_string()),
                ],
                chunk.bytes,
            )
                .into_response();
            if chunk.total > 0 {
                if let Ok(val) = HeaderValue::from_str(&format!(
                    "bytes {}-{}/{}",
                    chunk.start, chunk.end, chunk.total
                )) {
                    resp.headers_mut().insert(header::CONTENT_RANGE, val);
                }
            }
            resp
        }
        Ok(Err(MediaError::BadRequest)) => StatusCode::BAD_REQUEST.into_response(),
        Ok(Err(MediaError::Forbidden)) => StatusCode::FORBIDDEN.into_response(),
        Ok(Err(MediaError::RangeNotSatisfiable { total })) => (
            StatusCode::RANGE_NOT_SATISFIABLE,
            [(header::CONTENT_RANGE, format!("bytes */{total}"))],
        )
            .into_response(),
        Ok(Err(MediaError::NotFound)) | Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn hls_route(
    State(shared): State<Arc<ServerShared>>,
    AxPath((token, id, name)): AxPath<(String, String, String)>,
) -> Response {
    if !token_valid(&shared.token, &token) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let ctx = shared.play_ctx.clone();
    match tauri::async_runtime::spawn_blocking(move || ctx.file(&id, &name)).await {
        Ok(Ok((bytes, mime))) => ([(header::CONTENT_TYPE, mime)], bytes).into_response(),
        Ok(Err(HlsError::BadRequest)) => StatusCode::BAD_REQUEST.into_response(),
        Ok(Err(HlsError::NotFound)) | Err(_) => StatusCode::NOT_FOUND.into_response(),
        Ok(Err(HlsError::Timeout)) => StatusCode::GATEWAY_TIMEOUT.into_response(),
        Ok(Err(HlsError::Failed(msg))) => {
            (StatusCode::INTERNAL_SERVER_ERROR, msg).into_response()
        }
    }
}

async fn subtitle_route(
    State(shared): State<Arc<ServerShared>>,
    AxPath((token, index)): AxPath<(String, u32)>,
    Query(query): Query<HashMap<String, String>>,
) -> Response {
    if !token_valid(&shared.token, &token) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let raw = query.get("p").cloned().unwrap_or_default();
    let ctx = shared.play_ctx.clone();
    match tauri::async_runtime::spawn_blocking(move || ctx.extract_subtitle_vtt(&raw, index)).await {
        Ok(Ok(vtt)) => (
            [(header::CONTENT_TYPE, "text/vtt; charset=utf-8")],
            vtt,
        )
            .into_response(),
        Ok(Err(msg)) => (StatusCode::BAD_REQUEST, msg).into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

impl LocalMediaServer {
    async fn start(app: AppHandle) -> Result<Arc<Self>, String> {
        let state = app.state::<AppState>();
        let data_dir = std::path::PathBuf::from(&state.data_dir);
        let tmp_root = data_dir.join("local-play-sessions");
        let app_for_allow = app.clone();
        let play_ctx = Arc::new(PlayCtx::new(
            data_dir,
            tmp_root,
            Box::new(move |p| is_library_or_vault_video(&app_for_allow, p)),
        ));
        let token = auth::random_hex(24);
        let shared = Arc::new(ServerShared {
            app,
            token: token.clone(),
            play_ctx: play_ctx.clone(),
        });

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Serveur média local impossible : {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| e.to_string())?
            .port();

        let (stop_tx, mut stop_rx) = watch::channel(false);
        let router = Router::new()
            .route("/local/media/{token}", get(media_route))
            .route("/local/hls/{token}/{id}/{name}", get(hls_route))
            .route("/local/sub/{token}/{index}", get(subtitle_route))
            .layer(middleware::from_fn(cors_middleware))
            .with_state(shared);

        let reap_ctx = play_ctx.clone();
        let mut reap_rx = stop_rx.clone();
        tauri::async_runtime::spawn(async move {
            let mut ticker = tokio::time::interval(Duration::from_secs(60));
            loop {
                tokio::select! {
                    _ = ticker.tick() => reap_ctx.reap_idle(IDLE_TIMEOUT),
                    _ = reap_rx.changed() => break,
                }
            }
        });

        let task = tauri::async_runtime::spawn(async move {
            let server = axum::serve(listener, router).with_graceful_shutdown(async move {
                let _ = stop_rx.changed().await;
            });
            let _ = server.await;
        });

        log::info!("[local-media] serveur loopback prêt sur http://127.0.0.1:{port}");
        Ok(Arc::new(Self {
            port,
            token,
            play_ctx,
            stop_tx,
            task,
        }))
    }

    pub fn shutdown(&self) {
        self.play_ctx.stop_all();
        let _ = self.stop_tx.send(true);
        self.task.abort();
    }

    pub fn prepare(
        &self,
        app: &AppHandle,
        path: &str,
        caps: ClientCaps,
        start: Option<f64>,
        audio: Option<usize>,
        previous_session: Option<String>,
    ) -> Result<LocalPrepareResponse, String> {
        if let Some(old) = previous_session.as_deref() {
            self.play_ctx.stop(old);
        }
        if !is_library_or_vault_video(app, path) {
            return Ok(LocalPrepareResponse {
                engine: "mpv",
                mode: None,
                url: None,
                session: None,
                offset: 0.0,
                duration: 0.0,
                audio: Vec::new(),
                subtitles: Vec::new(),
                reasons: vec!["chemin hors catalogue — repli libmpv".into()],
            });
        }

        let ext = Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_string();

        let encoded_path = encode_component(path);
        let direct_url = format!(
            "http://127.0.0.1:{}/local/media/{}?p={}",
            self.port, self.token, encoded_path
        );

        let Some(ff) = self.play_ctx.ffmpeg() else {
            if PlayCtx::decide_direct_container(&ext) {
                return Ok(LocalPrepareResponse {
                    engine: "native",
                    mode: Some("direct"),
                    url: Some(direct_url),
                    session: None,
                    offset: 0.0,
                    duration: 0.0,
                    audio: Vec::new(),
                    subtitles: Vec::new(),
                    reasons: vec!["lecture GPU directe (ffmpeg absent)".into()],
                });
            }
            return Ok(LocalPrepareResponse {
                engine: "mpv",
                mode: None,
                url: None,
                session: None,
                offset: 0.0,
                duration: 0.0,
                audio: Vec::new(),
                subtitles: Vec::new(),
                reasons: vec!["ffmpeg absent pour remuxer ce conteneur → repli libmpv".into()],
            });
        };

        let info = match self.play_ctx.probe_cached(&ff, path) {
            Ok(i) => i,
            Err(e) => {
                log::warn!("[local-media] ffprobe échoué ({e}) — repli libmpv");
                return Ok(LocalPrepareResponse {
                    engine: "mpv",
                    mode: None,
                    url: None,
                    session: None,
                    offset: 0.0,
                    duration: 0.0,
                    audio: Vec::new(),
                    subtitles: Vec::new(),
                    reasons: vec!["probe impossible → repli libmpv".into()],
                });
            }
        };

        let subtitles: Vec<SubtitleTrackInfo> = info
            .subtitles
            .iter()
            .map(|s| SubtitleTrackInfo {
                id: s.index as i64,
                lang: s.lang.clone(),
                title: s.title.clone(),
                text: s.text,
                vtt_url: if s.text {
                    Some(format!(
                        "http://127.0.0.1:{}/local/sub/{}/{}?p={}",
                        self.port, self.token, s.index, encoded_path
                    ))
                } else {
                    None
                },
            })
            .collect();

        let audio_rank = plan::pick_audio(&info, audio);
        let plan = plan::decide(&info, &caps, &ext, audio_rank, Force::Auto);

        // Sur PC bureau, si la vidéo devrait être ré-encodée, on préfère libmpv
        // (hwdec=auto-copy-safe) plutôt que de ré-encoder un film en H.264.
        if plan.video == VideoAction::Transcode {
            return Ok(LocalPrepareResponse {
                engine: "mpv",
                mode: None,
                url: None,
                session: None,
                offset: 0.0,
                duration: info.duration,
                audio: Vec::new(),
                subtitles: Vec::new(),
                reasons: plan.reasons,
            });
        }

        if plan.direct {
            let audio_tracks = info
                .audio
                .iter()
                .enumerate()
                .map(|(rank, a)| AudioTrack {
                    id: rank,
                    lang: a.lang.clone(),
                    title: a.title.clone(),
                    codec: a.codec.clone(),
                    channels: a.channels,
                    selected: Some(rank) == audio_rank,
                })
                .collect();
            return Ok(LocalPrepareResponse {
                engine: "native",
                mode: Some("direct"),
                url: Some(direct_url),
                session: None,
                offset: 0.0,
                duration: info.duration,
                audio: audio_tracks,
                subtitles,
                reasons: plan.reasons,
            });
        }

        let req = PlayRequest {
            path: path.to_string(),
            caps,
            start,
            audio: audio_rank,
            force: Some("hls".into()),
            session: None,
        };

        match self.play_ctx.play(&req) {
            Ok(resp) if resp.mode == "hls" => {
                let session_id = resp.session.clone();
                let hls_url = session_id.as_deref().map(|id| {
                    format!(
                        "http://127.0.0.1:{}/local/hls/{}/{}/index.m3u8",
                        self.port, self.token, id
                    )
                });
                Ok(LocalPrepareResponse {
                    engine: "native",
                    mode: Some("hls"),
                    url: hls_url,
                    session: session_id,
                    offset: resp.offset,
                    duration: resp.duration,
                    audio: resp.audio,
                    subtitles,
                    reasons: resp.reasons,
                })
            }
            Ok(_) => Ok(LocalPrepareResponse {
                engine: "native",
                mode: Some("direct"),
                url: Some(direct_url),
                session: None,
                offset: 0.0,
                duration: info.duration,
                audio: Vec::new(),
                subtitles,
                reasons: plan.reasons,
            }),
            Err(PlayError::Busy(msg)) | Err(PlayError::Failed(msg)) => {
                log::warn!("[local-media] remux HLS impossible ({msg}) — repli libmpv");
                Ok(LocalPrepareResponse {
                    engine: "mpv",
                    mode: None,
                    url: None,
                    session: None,
                    offset: 0.0,
                    duration: info.duration,
                    audio: Vec::new(),
                    subtitles: Vec::new(),
                    reasons: vec![msg],
                })
            }
            Err(PlayError::Forbidden) => Ok(LocalPrepareResponse {
                engine: "mpv",
                mode: None,
                url: None,
                session: None,
                offset: 0.0,
                duration: info.duration,
                audio: Vec::new(),
                subtitles: Vec::new(),
                reasons: vec!["accès refusé — repli libmpv".into()],
            }),
        }
    }
}

pub async fn get_or_start(
    app: &AppHandle,
    manager: &LocalMediaManager,
) -> Result<Arc<LocalMediaServer>, String> {
    let mut guard = manager.0.lock().await;
    if let Some(existing) = guard.as_ref() {
        return Ok(existing.clone());
    }
    let started = LocalMediaServer::start(app.clone()).await?;
    *guard = Some(started.clone());
    Ok(started)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_range_stays_light_and_subsequent_preloads_scale_up() {
        assert_eq!(select_local_chunk_limit(None), LOCAL_INITIAL_CHUNK);
        assert_eq!(select_local_chunk_limit(Some("bytes=0-")), LOCAL_INITIAL_CHUNK);
        assert_eq!(select_local_chunk_limit(Some("bytes=4194304-")), LOCAL_PRELOAD_CHUNK);
        assert_eq!(select_local_chunk_limit(Some("bytes=0-65535")), LOCAL_PRELOAD_CHUNK);
    }
}
