//! « Diffuser » — lecture des informations d'un fichier média avec `ffprobe`
//! (conteneur, codecs, profondeur de couleur, HDR, pistes audio et sous-titres).
//! C'est ce qui permet de décider, fichier par fichier, s'il passe tel quel dans
//! le navigateur de la télé, ou s'il faut en convertir une partie.
use std::path::Path;
use std::process::{Command, Stdio};

use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct VideoInfo {
    /// Index du flux dans le fichier (pour `-map 0:N`).
    pub index: u32,
    pub codec: String,
    pub profile: Option<String>,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub bit_depth: u8,
    pub pix_fmt: String,
    /// `"hdr10"`, `"hlg"` ou `"dv"` (Dolby Vision) ; `None` = SDR.
    pub hdr: Option<String>,
    pub interlaced: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct AudioInfo {
    pub index: u32,
    pub codec: String,
    pub profile: Option<String>,
    pub channels: u32,
    pub lang: Option<String>,
    pub title: Option<String>,
    pub default: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SubtitleInfo {
    pub index: u32,
    pub codec: String,
    pub lang: Option<String>,
    pub title: Option<String>,
    pub forced: bool,
    pub default: bool,
    /// Sous-titres texte (SRT, ASS…) ; faux pour les images (PGS, VobSub).
    pub text: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct MediaInfo {
    /// Noms de conteneur ffprobe (`"matroska,webm"`, `"mov,mp4,m4a,3gp,3g2,mj2"`…).
    pub container: String,
    pub duration: f64,
    pub size: u64,
    pub video: Option<VideoInfo>,
    pub audio: Vec<AudioInfo>,
    pub subtitles: Vec<SubtitleInfo>,
}

fn s(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_string)
}

fn num(v: &Value, key: &str) -> Option<f64> {
    match v.get(key)? {
        Value::String(t) => t.parse().ok(),
        Value::Number(n) => n.as_f64(),
        _ => None,
    }
}

fn tag(stream: &Value, name: &str) -> Option<String> {
    let tags = stream.get("tags")?;
    // ffprobe écrit les étiquettes en minuscules ou en majuscules selon le conteneur.
    tags.as_object()?
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .and_then(|(_, v)| v.as_str())
        .map(str::to_string)
        .filter(|t| !t.is_empty())
}

fn disposition(stream: &Value, name: &str) -> bool {
    stream
        .get("disposition")
        .and_then(|d| d.get(name))
        .and_then(Value::as_i64)
        .map(|n| n != 0)
        .unwrap_or(false)
}

fn frame_rate(raw: &str) -> f64 {
    match raw.split_once('/') {
        Some((a, b)) => match (a.parse::<f64>(), b.parse::<f64>()) {
            (Ok(a), Ok(b)) if b > 0.0 => a / b,
            _ => 0.0,
        },
        None => raw.parse().unwrap_or(0.0),
    }
}

fn bit_depth(stream: &Value, pix_fmt: &str) -> u8 {
    if let Some(bits) = num(stream, "bits_per_raw_sample") {
        if bits >= 8.0 {
            return bits as u8;
        }
    }
    if pix_fmt.contains("12le") || pix_fmt.contains("12be") {
        12
    } else if pix_fmt.contains("10le") || pix_fmt.contains("10be") {
        10
    } else {
        8
    }
}

fn hdr_kind(stream: &Value) -> Option<String> {
    match stream.get("color_transfer").and_then(Value::as_str) {
        Some("smpte2084") => return Some("hdr10".into()),
        Some("arib-std-b67") => return Some("hlg".into()),
        _ => {}
    }
    let has_dovi = stream
        .get("side_data_list")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter().any(|d| {
                d.get("side_data_type")
                    .and_then(Value::as_str)
                    .map(|t| t.contains("DOVI"))
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);
    if has_dovi { Some("dv".into()) } else { None }
}

const TEXT_SUBTITLES: &[&str] = &["subrip", "srt", "ass", "ssa", "mov_text", "webvtt", "text", "microdvd"];

/// Interprète la sortie JSON de
/// `ffprobe -print_format json -show_format -show_streams`.
pub fn parse_ffprobe(json: &str) -> Result<MediaInfo, String> {
    let root: Value = serde_json::from_str(json).map_err(|e| format!("ffprobe : JSON invalide ({e})"))?;
    let format = root.get("format").ok_or("ffprobe : section « format » absente")?;
    let streams = root
        .get("streams")
        .and_then(Value::as_array)
        .ok_or("ffprobe : aucun flux")?;

    let mut video = None;
    let mut audio = Vec::new();
    let mut subtitles = Vec::new();
    let mut stream_duration: f64 = 0.0;
    for st in streams {
        let index = num(st, "index").unwrap_or(0.0) as u32;
        let codec = s(st, "codec_name").unwrap_or_default();
        stream_duration = stream_duration.max(num(st, "duration").unwrap_or(0.0));
        match st.get("codec_type").and_then(Value::as_str) {
            Some("video") => {
                // Les pochettes (image fixe attachée) ne sont pas la vidéo.
                if disposition(st, "attached_pic") || video.is_some() {
                    continue;
                }
                let pix_fmt = s(st, "pix_fmt").unwrap_or_default();
                let field_order = s(st, "field_order").unwrap_or_default();
                video = Some(VideoInfo {
                    index,
                    codec,
                    profile: s(st, "profile"),
                    width: num(st, "width").unwrap_or(0.0) as u32,
                    height: num(st, "height").unwrap_or(0.0) as u32,
                    fps: s(st, "avg_frame_rate").map(|r| frame_rate(&r)).unwrap_or(0.0),
                    bit_depth: bit_depth(st, &pix_fmt),
                    hdr: hdr_kind(st),
                    interlaced: !field_order.is_empty()
                        && field_order != "progressive"
                        && field_order != "unknown",
                    pix_fmt,
                });
            }
            Some("audio") => audio.push(AudioInfo {
                index,
                codec,
                profile: s(st, "profile"),
                channels: num(st, "channels").unwrap_or(2.0) as u32,
                lang: tag(st, "language").filter(|l| l != "und"),
                title: tag(st, "title"),
                default: disposition(st, "default"),
            }),
            Some("subtitle") => subtitles.push(SubtitleInfo {
                index,
                text: TEXT_SUBTITLES.contains(&codec.as_str()),
                codec,
                lang: tag(st, "language").filter(|l| l != "und"),
                title: tag(st, "title"),
                forced: disposition(st, "forced"),
                default: disposition(st, "default"),
            }),
            _ => {}
        }
    }
    Ok(MediaInfo {
        container: s(format, "format_name").unwrap_or_default(),
        duration: num(format, "duration").filter(|d| *d > 0.0).unwrap_or(stream_duration),
        size: num(format, "size").unwrap_or(0.0) as u64,
        video,
        audio,
        subtitles,
    })
}

/// Certains conteneurs (MKV) n'exposent pas `color_transfer` / DOVI dans l'en-tête de flux :
/// on inspecte la première image vidéo si le flux est 10+ bits et semble SDR dans l'en-tête.
fn probe_first_frame_hdr(ffprobe: &Path, file: &Path) -> Option<String> {
    let mut cmd = Command::new(ffprobe);
    cmd.args([
        "-v", "error",
        "-select_streams", "v:0",
        "-read_intervals", "%+#1",
        "-print_format", "json",
        "-show_entries", "frame=color_transfer,side_data_list",
    ])
    .arg(file)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null());
    super::ffmpeg::hide_window(&mut cmd);
    let child = cmd.spawn().ok()?;
    let output = super::ffmpeg::wait_with_timeout(child, std::time::Duration::from_secs(10)).ok()?;
    if !output.status.success() {
        return None;
    }
    let root: Value = serde_json::from_slice(&output.stdout).ok()?;
    let frame = root.get("frames")?.as_array()?.first()?;
    hdr_kind(frame)
}

/// Lance `ffprobe` sur un fichier (délai de sécurité de 30 s).
pub fn run_ffprobe(ffprobe: &Path, file: &Path) -> Result<MediaInfo, String> {
    let mut cmd = Command::new(ffprobe);
    cmd.args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams"])
        .arg(file)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    super::ffmpeg::hide_window(&mut cmd);
    let child = cmd.spawn().map_err(|e| format!("ffprobe introuvable : {e}"))?;
    let output = super::ffmpeg::wait_with_timeout(child, std::time::Duration::from_secs(30))
        .map_err(|e| format!("ffprobe : {e}"))?;
    if !output.status.success() {
        return Err(format!(
            "ffprobe a échoué : {}",
            String::from_utf8_lossy(&output.stderr).lines().next().unwrap_or("erreur inconnue")
        ));
    }
    let mut info = parse_ffprobe(&String::from_utf8_lossy(&output.stdout))?;
    if let Some(video) = info.video.as_mut() {
        if video.hdr.is_none() && video.bit_depth >= 10 {
            video.hdr = probe_first_frame_hdr(ffprobe, file);
        }
    }
    Ok(info)
}

/// Dernière image clé (I-frame) située au plus tard à `t` secondes. Pour recopier la
/// vidéo sans la ré-encoder, un démarrage ne peut se faire que sur une image clé.
pub fn keyframe_before(ffprobe: &Path, file: &Path, t: f64) -> f64 {
    if t <= 0.5 {
        return 0.0;
    }
    for window in [20.0_f64, 60.0, 180.0] {
        let from = (t - window).max(0.0);
        let mut cmd = Command::new(ffprobe);
        cmd.args([
            "-v", "error", "-select_streams", "v:0", "-skip_frame", "nokey",
            "-show_entries", "frame=pts_time", "-of", "csv=p=0",
            "-read_intervals",
        ])
        .arg(format!("{from:.3}%{:.3}", t + 0.5))
        .arg(file)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
        super::ffmpeg::hide_window(&mut cmd);
        let Ok(child) = cmd.spawn() else { return t };
        let Ok(output) = super::ffmpeg::wait_with_timeout(child, std::time::Duration::from_secs(20)) else {
            return t;
        };
        let best = pick_keyframe(&String::from_utf8_lossy(&output.stdout), t);
        if let Some(k) = best {
            return k;
        }
    }
    0.0
}

/// Parmi les temps d'images clés (une valeur par ligne), la plus tardive ≤ `t`.
pub(crate) fn pick_keyframe(csv: &str, t: f64) -> Option<f64> {
    csv.lines()
        .filter_map(|l| l.trim().trim_end_matches(',').parse::<f64>().ok())
        .filter(|k| *k <= t + 0.001)
        .fold(None, |acc: Option<f64>, k| Some(acc.map_or(k, |a| a.max(k))))
}

#[cfg(test)]
mod tests {
    use super::*;

    const H264_AC3_MKV: &str = include_str!("testdata/probe_h264_ac3_mkv.json");
    const HEVC10_HDR_MKV: &str = include_str!("testdata/probe_hevc10_hdr_mkv.json");
    const H264_AAC_MP4: &str = include_str!("testdata/probe_h264_aac_mp4.json");
    const VP9_OPUS_WEBM: &str = include_str!("testdata/probe_vp9_opus_webm.json");

    #[test]
    fn parses_a_mkv_with_ac3_and_two_audio_tracks() {
        let info = parse_ffprobe(H264_AC3_MKV).unwrap();
        assert_eq!(info.container, "matroska,webm");
        assert!((info.duration - 6.0).abs() < 0.2);
        let v = info.video.as_ref().unwrap();
        assert_eq!((v.codec.as_str(), v.width, v.height, v.bit_depth), ("h264", 1280, 720, 8));
        assert!(v.hdr.is_none() && !v.interlaced);
        assert_eq!(info.audio.len(), 2);
        assert_eq!(info.audio[0].codec, "ac3");
        assert_eq!(info.audio[0].channels, 6);
        assert_eq!(info.audio[0].lang.as_deref(), Some("fra"));
        assert!(info.audio[0].default && !info.audio[1].default);
        assert_eq!(info.audio[1].codec, "aac");
        assert_eq!(info.audio[1].lang.as_deref(), Some("eng"));
    }

    #[test]
    fn detects_hdr10_and_ten_bit_hevc() {
        let v = parse_ffprobe(HEVC10_HDR_MKV).unwrap().video.unwrap();
        assert_eq!(v.codec, "hevc");
        assert_eq!(v.bit_depth, 10);
        assert_eq!(v.hdr.as_deref(), Some("hdr10"));
        assert_eq!(v.pix_fmt, "yuv420p10le");
    }

    #[test]
    fn parses_mp4_and_webm() {
        let mp4 = parse_ffprobe(H264_AAC_MP4).unwrap();
        assert!(mp4.container.contains("mp4"));
        assert_eq!(mp4.video.unwrap().codec, "h264");
        assert_eq!(mp4.audio[0].codec, "aac");
        let webm = parse_ffprobe(VP9_OPUS_WEBM).unwrap();
        assert_eq!(webm.video.unwrap().codec, "vp9");
        assert_eq!(webm.audio[0].codec, "opus");
    }

    #[test]
    fn rejects_garbage_and_handles_empty_files() {
        assert!(parse_ffprobe("pas du json").is_err());
        assert!(parse_ffprobe("{}").is_err());
        let empty = parse_ffprobe(r#"{"format":{"format_name":"x"},"streams":[]}"#).unwrap();
        assert!(empty.video.is_none() && empty.audio.is_empty() && empty.duration == 0.0);
    }

    #[test]
    fn text_and_image_subtitles_are_told_apart() {
        let json = r#"{"format":{"format_name":"matroska,webm","duration":"10.0"},"streams":[
          {"index":0,"codec_type":"video","codec_name":"h264","width":1920,"height":1080,"pix_fmt":"yuv420p","avg_frame_rate":"24000/1001"},
          {"index":1,"codec_type":"subtitle","codec_name":"subrip","tags":{"language":"fra","title":"Français"},"disposition":{"forced":0,"default":1}},
          {"index":2,"codec_type":"subtitle","codec_name":"hdmv_pgs_subtitle","tags":{"LANGUAGE":"eng"},"disposition":{"forced":1}},
          {"index":3,"codec_type":"video","codec_name":"mjpeg","disposition":{"attached_pic":1}}]}"#;
        let info = parse_ffprobe(json).unwrap();
        assert_eq!(info.video.as_ref().unwrap().index, 0, "la pochette n'est pas la vidéo");
        assert!((info.video.as_ref().unwrap().fps - 23.976).abs() < 0.01);
        assert!(info.subtitles[0].text && info.subtitles[0].default);
        assert!(!info.subtitles[1].text && info.subtitles[1].forced);
        assert_eq!(info.subtitles[1].lang.as_deref(), Some("eng"), "étiquettes en majuscules");
    }

    #[test]
    fn keyframe_choice_is_the_latest_one_before_the_target() {
        assert_eq!(pick_keyframe("10.000000\n14.014000\n18.018000\n", 17.0), Some(14.014));
        assert_eq!(pick_keyframe("10.0,\n14.0,\n", 14.0), Some(14.0));
        assert_eq!(pick_keyframe("20.0\n", 17.0), None);
        assert_eq!(pick_keyframe("", 17.0), None);
    }
}
