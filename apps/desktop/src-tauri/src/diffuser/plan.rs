//! « Diffuser » — décision de lecture : pour un fichier et un navigateur donnés,
//! que faut-il faire ? Trois niveaux, comme un serveur média :
//! 1. lecture directe (le fichier tel quel) ;
//! 2. remux (vidéo recopiée, audio converti en AAC si besoin) → quasi aucun coût ;
//! 3. transcodage vidéo en H.264 (matériel si possible), avec conversion HDR → SDR.
//!
//! Le navigateur annonce lui-même ce qu'il sait décoder (`ClientCaps`) : aucune liste
//! de modèles de télé à maintenir.
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::ffmpeg::Encoder;
use super::probe::{AudioInfo, MediaInfo, VideoInfo};

fn yes() -> bool {
    true
}

/// Ce que le navigateur sait lire (mesuré par la page avec `canPlayType` / MSE).
#[derive(Debug, Clone, Deserialize)]
#[serde(default)]
pub struct ClientCaps {
    #[serde(default = "yes")]
    pub h264: bool,
    pub hevc: bool,
    pub hevc10: bool,
    pub av1: bool,
    pub vp9: bool,
    #[serde(default = "yes")]
    pub aac: bool,
    pub ac3: bool,
    pub eac3: bool,
    pub opus: bool,
    pub mp3: bool,
    pub flac: bool,
    pub alac: bool,
    /// L'écran sait afficher du HDR : sinon on convertit en SDR.
    pub hdr: bool,
    /// Hauteur utile de l'écran en pixels (limite le transcodage).
    pub max_height: Option<u32>,
}

impl Default for ClientCaps {
    fn default() -> Self {
        ClientCaps {
            h264: true, hevc: false, hevc10: false, av1: false, vp9: false, aac: true, ac3: false,
            eac3: false, opus: false, mp3: false, flac: false, alac: false, hdr: false, max_height: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Force {
    #[default]
    Auto,
    /// Passer par le remux même si la lecture directe serait possible.
    Hls,
    /// Forcer le transcodage vidéo (essais, ou fichier qui saccade en recopie).
    Transcode,
}

impl Force {
    pub fn parse(raw: Option<&str>) -> Force {
        match raw {
            Some("hls") => Force::Hls,
            Some("transcode") => Force::Transcode,
            _ => Force::Auto,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum VideoAction {
    Copy,
    Transcode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum AudioAction {
    Copy,
    Aac,
}

#[derive(Debug, Clone, Serialize)]
pub struct Plan {
    pub direct: bool,
    pub video: VideoAction,
    pub audio: AudioAction,
    /// Convertir le HDR en SDR (seulement en transcodage).
    pub tonemap: bool,
    /// Réduire la hauteur de l'image (seulement en transcodage).
    pub scale_height: Option<u32>,
    /// Plafond de débit vidéo (kbit/s) en streaming à distance.
    pub max_bitrate_kbps: Option<u32>,
    pub reasons: Vec<String>,
}

fn is_hevc(codec: &str) -> bool {
    codec == "hevc" || codec == "h265"
}

/// La vidéo peut-elle être recopiée telle quelle dans un flux HLS pour ce navigateur ?
fn video_copy_issue(v: &VideoInfo, caps: &ClientCaps) -> Option<String> {
    if v.interlaced {
        return Some("vidéo entrelacée → ré-encodage".into());
    }
    let hdr_unsupported = v.hdr.is_some() && !caps.hdr;
    match v.codec.as_str() {
        "h264" => {
            if !caps.h264 {
                Some("H.264 non lu par ce navigateur".into())
            } else if v.bit_depth > 8 {
                Some(format!("H.264 {} bits non lu par la plupart des navigateurs", v.bit_depth))
            } else if !v.pix_fmt.is_empty()
                && !matches!(v.pix_fmt.as_str(), "yuv420p" | "yuvj420p" | "nv12")
            {
                Some(format!("format pixel {} non lu par ce navigateur → H.264", v.pix_fmt))
            } else if hdr_unsupported {
                Some("HDR sur un écran SDR → conversion des couleurs".into())
            } else {
                None
            }
        }
        c if is_hevc(c) => {
            if !caps.hevc {
                Some("H.265 non décodé par ce navigateur → H.264".into())
            } else if v.bit_depth > 8 && !caps.hevc10 {
                Some("H.265 10 bits non décodé par ce navigateur → H.264".into())
            } else if !v.pix_fmt.is_empty()
                && !matches!(
                    v.pix_fmt.as_str(),
                    "yuv420p" | "yuvj420p" | "nv12" | "yuv420p10le" | "p010le"
                )
            {
                Some(format!("format pixel {} non lu par ce navigateur → H.264", v.pix_fmt))
            } else if hdr_unsupported {
                Some("HDR sur un écran SDR → conversion des couleurs".into())
            } else {
                None
            }
        }
        "vp9" if caps.vp9 && !hdr_unsupported => None,
        "av1" if caps.av1 && !hdr_unsupported => None,
        other => Some(format!("codec vidéo « {other} » non pris en charge → H.264")),
    }
}

fn audio_copy_ok(a: &AudioInfo, caps: &ClientCaps) -> bool {
    match a.codec.as_str() {
        "aac" => caps.aac,
        "mp3" => caps.mp3,
        "ac3" => caps.ac3,
        "eac3" => caps.eac3,
        "opus" => caps.opus,
        "flac" => caps.flac,
        "alac" => caps.alac,
        _ => false,
    }
}

/// Extensions audio lues directement par les navigateurs modernes.
pub fn direct_audio_container(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp3" | "m4a" | "m4b" | "m4p" | "aac" | "flac" | "ogg" | "oga" | "opus" | "wav" | "weba"
    )
}

/// Extensions que le navigateur peut ouvrir directement (conteneurs web).
pub fn direct_container(ext: &str) -> bool {
    matches!(ext.to_ascii_lowercase().as_str(), "mp4" | "m4v" | "mov" | "webm")
}

/// Choisit la piste audio : celle demandée (rang dans la liste), sinon la piste par
/// défaut du fichier, sinon la première.
pub fn pick_audio(info: &MediaInfo, requested: Option<usize>) -> Option<usize> {
    if info.audio.is_empty() {
        return None;
    }
    match requested {
        Some(r) if r < info.audio.len() => Some(r),
        _ => Some(info.audio.iter().position(|a| a.default).unwrap_or(0)),
    }
}

pub fn decide(info: &MediaInfo, caps: &ClientCaps, ext: &str, audio_rank: Option<usize>, force: Force) -> Plan {
    let mut reasons = Vec::new();
    let Some(video) = info.video.as_ref() else {
        // Fichier audio seul : lecture directe si le conteneur/codec passe dans le navigateur,
        // sinon conversion HLS AAC via ffmpeg (WMA, DTS, AC3, AIFF, MKA, WavPack…).
        let chosen = pick_audio(info, audio_rank).map(|r| &info.audio[r]);
        let need_aac = !direct_audio_container(ext)
            || chosen.is_some_and(|a| !audio_copy_ok(a, caps));
        if need_aac {
            if let Some(a) = chosen {
                reasons.push(format!("audio {} (.{}) → AAC", a.codec, ext.to_ascii_lowercase()));
            } else {
                reasons.push(format!("conteneur audio .{} → AAC", ext.to_ascii_lowercase()));
            }
            return Plan {
                direct: false,
                video: VideoAction::Copy,
                audio: AudioAction::Aac,
                tonemap: false,
                scale_height: None,
                max_bitrate_kbps: None,
                reasons,
            };
        }
        return Plan {
            direct: true,
            video: VideoAction::Copy,
            audio: AudioAction::Copy,
            tonemap: false,
            scale_height: None,
            max_bitrate_kbps: None,
            reasons,
        };
    };

    // --- vidéo
    let mut video_action = VideoAction::Copy;
    if force == Force::Transcode {
        video_action = VideoAction::Transcode;
        reasons.push("transcodage demandé".into());
    } else if let Some(issue) = video_copy_issue(video, caps) {
        video_action = VideoAction::Transcode;
        reasons.push(issue);
    }

    // --- audio (piste choisie)
    let chosen = pick_audio(info, audio_rank).map(|r| &info.audio[r]);
    let mut audio_action = AudioAction::Copy;
    if let Some(a) = chosen {
        if !audio_copy_ok(a, caps) {
            audio_action = AudioAction::Aac;
            reasons.push(format!("audio {} non lu par ce navigateur → AAC", a.codec));
        }
    }

    // --- lecture directe possible ?
    let direct = force == Force::Auto
        && video_action == VideoAction::Copy
        && audio_action == AudioAction::Copy
        && direct_container(ext)
        && info.audio.len() <= 1 // plusieurs pistes audio : le choix de langue passe par le remux
        && (ext.eq_ignore_ascii_case("webm") || !matches!(video.codec.as_str(), "vp9" | "av1") || caps.vp9);
    if !direct && video_action == VideoAction::Copy && audio_action == AudioAction::Copy {
        if !direct_container(ext) {
            reasons.push(format!("conteneur .{} → remux", ext.to_ascii_lowercase()));
        } else if info.audio.len() > 1 {
            reasons.push("plusieurs pistes audio → remux (choix de la langue)".into());
        } else if force == Force::Hls {
            reasons.push("remux demandé".into());
        }
    }

    // --- transcodage : réglages
    let tonemap = video_action == VideoAction::Transcode && video.hdr.is_some() && !caps.hdr;
    let scale_height = match (video_action, caps.max_height) {
        (VideoAction::Transcode, Some(max)) if max >= 480 && video.height > max => Some(max),
        _ => None,
    };
    Plan {
        direct,
        video: video_action,
        audio: audio_action,
        tonemap,
        scale_height,
        max_bitrate_kbps: None,
        reasons,
    }
}

/// Adapte un plan existant lorsqu'un appareil lit à distance (via tunnel ou hors LAN)
/// avec un plafond de résolution optionnel (`remote_max_height`).
pub fn apply_remote_cap(
    mut plan: Plan,
    info: &MediaInfo,
    caps: &ClientCaps,
    remote_max_height: Option<u32>,
) -> Plan {
    let (Some(cap), Some(video)) = (remote_max_height.filter(|&h| h >= 480), info.video.as_ref()) else {
        return plan;
    };
    let target_kbps = match cap {
        0..=480 => 2200,
        481..=720 => 4500,
        _ => 8000,
    };
    if video.height > cap {
        plan.direct = false;
        plan.video = VideoAction::Transcode;
        plan.scale_height = Some(plan.scale_height.map_or(cap, |h| h.min(cap)));
        plan.tonemap = video.hdr.is_some() && !caps.hdr;
        plan.max_bitrate_kbps = Some(target_kbps);
        let msg = format!("streaming à distance limité à {cap}p");
        if !plan.reasons.iter().any(|r| r == &msg) {
            plan.reasons.push(msg);
        }
    } else if plan.video == VideoAction::Transcode {
        plan.max_bitrate_kbps = Some(target_kbps);
    }
    plan
}

// ---------------------------------------------------------- ligne de commande

pub struct EncodeContext<'a> {
    pub input: &'a Path,
    pub out_dir: &'a Path,
    /// Début de lecture en secondes (déjà ramené sur une image clé si la vidéo est recopiée).
    pub start: f64,
    pub encoder: Encoder,
    pub has_tonemap: bool,
}

pub const HLS_SEGMENT_SECONDS: u32 = 2;

pub fn tonemap_filter() -> &'static str {
    "zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv"
}

fn slash_join(dir: &Path, name: &str) -> String {
    let base = dir.display().to_string().replace('\\', "/");
    let trimmed = base.trim_end_matches('/');
    if trimmed.is_empty() {
        format!("/{name}")
    } else {
        format!("{trimmed}/{name}")
    }
}

fn video_filters(plan: &Plan, cx: &EncodeContext) -> String {
    let mut chain: Vec<String> = Vec::new();
    if plan.tonemap && cx.has_tonemap {
        chain.push(tonemap_filter().to_string());
    }
    if let Some(h) = plan.scale_height {
        chain.push(format!("scale=-2:{h}"));
    } else {
        // Les dimensions impaires (rares mais possibles) font échouer yuv420p / NVENC.
        chain.push("scale=trunc(iw/2)*2:trunc(ih/2)*2".into());
    }
    chain.push("format=yuv420p".into());
    chain.join(",")
}

fn encoder_args(encoder: Encoder, gop: u32, max_bitrate_kbps: Option<u32>) -> Vec<String> {
    let mut a: Vec<String> = vec!["-c:v".into(), encoder.ffmpeg_name().into()];
    let extra: &[&str] = match encoder {
        Encoder::X264 => &[
            "-preset", "veryfast",
            "-crf", "21",
            "-profile:v", "high",
            "-sc_threshold", "0",
            "-rc-lookahead", "12",
        ],
        Encoder::Nvenc => &["-preset", "p4", "-rc", "vbr", "-cq", "23", "-b:v", "0", "-profile:v", "high"],
        Encoder::Qsv => &["-preset", "medium", "-global_quality", "23", "-profile:v", "high"],
        Encoder::Amf => &["-quality", "balanced", "-rc", "cqp", "-qp_i", "22", "-qp_p", "24"],
        Encoder::VideoToolbox => &["-b:v", "10M", "-profile:v", "high"],
    };
    a.extend(extra.iter().map(|s| s.to_string()));
    if let Some(kbps) = max_bitrate_kbps {
        a.extend([
            "-maxrate".into(),
            format!("{kbps}k"),
            "-bufsize".into(),
            format!("{}k", kbps.saturating_mul(2)),
        ]);
    } else if encoder == Encoder::Nvenc {
        a.extend(["-maxrate".into(), "25M".into(), "-bufsize".into(), "50M".into()]);
    }
    a.extend(["-g".into(), gop.to_string()]);
    a
}

/// Arguments complets de ffmpeg pour produire un flux HLS (fMP4) dans `out_dir`.
pub fn ffmpeg_args(plan: &Plan, info: &MediaInfo, audio_rank: Option<usize>, cx: &EncodeContext) -> Vec<String> {
    let mut a: Vec<String> = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y"].map(String::from).to_vec();
    let video = info.video.as_ref();
    let transcode = video.is_some() && plan.video == VideoAction::Transcode;
    if transcode {
        a.extend(["-hwaccel".into(), "auto".into(), "-threads".into(), "0".into()]);
    } else {
        // Assainit les horodatages manquants/irréguliers de certains MKV avant fragmentation fMP4.
        a.extend(["-fflags".into(), "+genpts".into()]);
        if cx.start > 0.05 {
            // En recopie vidéo (`-c:v copy`), `-accurate_seek` découperait l'audio ré-encodé à `start`
            // tandis que la vidéo repart à l'image clé précédente → décalage A/V immédiat.
            a.push("-noaccurate_seek".into());
        }
    }
    if cx.start > 0.05 {
        a.extend(["-ss".into(), format!("{:.3}", cx.start)]);
    }
    a.extend(["-i".into(), cx.input.display().to_string()]);

    // --- flux retenus (jamais de sous-titres ni de données ici : patch suivant)
    if let Some(v) = video {
        a.extend(["-map".into(), format!("0:{}", v.index)]);
    }
    let audio = pick_audio(info, audio_rank).map(|r| &info.audio[r]);
    if let Some(au) = audio {
        a.extend(["-map".into(), format!("0:{}", au.index)]);
    }
    a.extend(["-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1"].map(String::from));

    // --- vidéo
    if video.is_none() {
        a.push("-vn".into());
    } else if transcode {
        let fps = video.map(|v| v.fps).filter(|f| *f > 1.0 && *f < 240.0).unwrap_or(24.0);
        let gop = (fps * HLS_SEGMENT_SECONDS as f64).round() as u32;
        a.extend(encoder_args(cx.encoder, gop.max(1), plan.max_bitrate_kbps));
        a.extend(["-vf".into(), video_filters(plan, cx)]);
        if plan.tonemap && cx.has_tonemap {
            // Certains encodeurs matériels (NVENC) conservent les balises HDR de la source sans ceci.
            a.extend([
                "-color_primaries".into(), "bt709".into(),
                "-color_trc".into(), "bt709".into(),
                "-colorspace".into(), "bt709".into(),
            ]);
        }
        a.extend(["-force_key_frames".into(), format!("expr:gte(t,n_forced*{HLS_SEGMENT_SECONDS})")]);
    } else {
        a.extend(["-c:v".into(), "copy".into()]);
        if video.map(|v| super::plan::is_hevc(&v.codec)).unwrap_or(false) {
            a.extend(["-tag:v".into(), "hvc1".into()]);
        }
    }

    // --- audio
    match plan.audio {
        AudioAction::Copy => a.extend(["-c:a".into(), "copy".into()]),
        AudioAction::Aac => {
            let bitrate = if audio.is_some_and(|au| au.channels >= 6) {
                "256k"
            } else {
                "192k"
            };
            a.extend(
                [
                    "-af",
                    "aresample=async=1",
                    "-c:a",
                    "aac",
                    "-b:a",
                    bitrate,
                    "-ac",
                    "2",
                    "-ar",
                    "48000",
                ]
                .map(String::from),
            );
        }
    }

    // --- sortie HLS (segments fMP4, liste « event » qui grandit pendant la production)
    a.extend(["-avoid_negative_ts", "make_zero", "-max_muxing_queue_size", "1024"].map(String::from));
    a.extend([
        "-f".into(), "hls".into(),
        "-hls_time".into(), HLS_SEGMENT_SECONDS.to_string(),
        "-hls_playlist_type".into(), "event".into(),
        "-hls_segment_type".into(), "fmp4".into(),
        "-hls_fmp4_init_filename".into(), "init.mp4".into(),
        "-hls_flags".into(), "independent_segments+temp_file".into(),
        "-hls_list_size".into(), "0".into(),
        "-hls_segment_filename".into(), slash_join(cx.out_dir, "seg_%05d.m4s"),
        slash_join(cx.out_dir, "index.m3u8"),
    ]);
    a
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diffuser::probe::parse_ffprobe;

    const H264_AC3_MKV: &str = include_str!("testdata/probe_h264_ac3_mkv.json");
    const HEVC10_HDR_MKV: &str = include_str!("testdata/probe_hevc10_hdr_mkv.json");
    const H264_AAC_MP4: &str = include_str!("testdata/probe_h264_aac_mp4.json");
    const VP9_OPUS_WEBM: &str = include_str!("testdata/probe_vp9_opus_webm.json");

    fn caps() -> ClientCaps { ClientCaps::default() }

    #[test]
    fn plain_h264_aac_mp4_plays_directly() {
        let info = parse_ffprobe(H264_AAC_MP4).unwrap();
        let plan = decide(&info, &caps(), "mp4", None, Force::Auto);
        assert!(plan.direct && plan.reasons.is_empty(), "{:?}", plan.reasons);
    }

    #[test]
    fn mkv_with_ac3_is_remuxed_with_aac_audio_and_copied_video() {
        // Le cas d'un film classique : H.264 + AC3 dans un MKV, Chrome / Brave sans AC3.
        let mut info = parse_ffprobe(H264_AC3_MKV).unwrap();
        info.audio.truncate(1);
        let plan = decide(&info, &caps(), "mkv", None, Force::Auto);
        assert!(!plan.direct);
        assert_eq!(plan.video, VideoAction::Copy);
        assert_eq!(plan.audio, AudioAction::Aac);
        assert!(!plan.tonemap);
        assert!(plan.reasons.iter().any(|r| r.contains("ac3")), "{:?}", plan.reasons);
    }

    #[test]
    fn ac3_is_copied_when_the_browser_decodes_it() {
        let mut info = parse_ffprobe(H264_AC3_MKV).unwrap();
        info.audio.truncate(1);
        let tv = ClientCaps { ac3: true, ..caps() };
        let plan = decide(&info, &tv, "mkv", None, Force::Auto);
        assert_eq!((plan.video, plan.audio, plan.direct), (VideoAction::Copy, AudioAction::Copy, false));
    }

    #[test]
    fn several_audio_tracks_go_through_remux_so_the_language_can_be_chosen() {
        let info = parse_ffprobe(H264_AC3_MKV).unwrap();
        assert_eq!(info.audio.len(), 2);
        let mut tv = ClientCaps { ac3: true, ..caps() };
        let mp4_like = decide(&info, &tv, "mp4", None, Force::Auto);
        assert!(!mp4_like.direct);
        tv.ac3 = false;
        assert_eq!(decide(&info, &tv, "mkv", Some(1), Force::Auto).audio, AudioAction::Copy, "la piste AAC se recopie");
    }

    #[test]
    fn hevc_hdr10_is_transcoded_and_tonemapped_for_a_basic_browser() {
        let info = parse_ffprobe(HEVC10_HDR_MKV).unwrap();
        let plan = decide(&info, &caps(), "mkv", None, Force::Auto);
        assert_eq!(plan.video, VideoAction::Transcode);
        assert!(plan.tonemap);
        assert_eq!(plan.audio, AudioAction::Aac, "eac3 non lu");
    }

    #[test]
    fn hevc_is_copied_for_a_tv_that_decodes_it_with_hdr() {
        let info = parse_ffprobe(HEVC10_HDR_MKV).unwrap();
        let tv = ClientCaps { hevc: true, hevc10: true, hdr: true, eac3: true, ..caps() };
        let plan = decide(&info, &tv, "mkv", None, Force::Auto);
        assert_eq!((plan.video, plan.audio, plan.tonemap), (VideoAction::Copy, AudioAction::Copy, false));
        // HEVC 10 bits sans décodeur 10 bits : transcodage
        let tv8 = ClientCaps { hevc10: false, ..tv.clone() };
        assert_eq!(decide(&info, &tv8, "mkv", None, Force::Auto).video, VideoAction::Transcode);
        // HDR sur un écran SDR : on convertit même si le décodeur est là
        let sdr = ClientCaps { hdr: false, ..tv };
        let plan = decide(&info, &sdr, "mkv", None, Force::Auto);
        assert!(plan.video == VideoAction::Transcode && plan.tonemap);
    }

    #[test]
    fn webm_with_vp9_needs_the_browser_to_decode_vp9_only_outside_webm() {
        let info = parse_ffprobe(VP9_OPUS_WEBM).unwrap();
        let chrome = ClientCaps { vp9: true, opus: true, ..caps() };
        assert!(decide(&info, &chrome, "webm", None, Force::Auto).direct);
        assert!(!decide(&info, &caps(), "webm", None, Force::Auto).direct, "VP9 / Opus non annoncés");
    }

    #[test]
    fn forcing_modes_changes_the_plan() {
        let info = parse_ffprobe(H264_AAC_MP4).unwrap();
        assert!(!decide(&info, &caps(), "mp4", None, Force::Hls).direct);
        assert_eq!(decide(&info, &caps(), "mp4", None, Force::Transcode).video, VideoAction::Transcode);
        assert_eq!(Force::parse(Some("transcode")), Force::Transcode);
        assert_eq!(Force::parse(Some("hls")), Force::Hls);
        assert_eq!(Force::parse(None), Force::Auto);
    }

    #[test]
    fn image_height_is_limited_only_when_transcoding() {
        let mut info = parse_ffprobe(HEVC10_HDR_MKV).unwrap();
        info.video.as_mut().unwrap().height = 2160;
        let small = ClientCaps { max_height: Some(1080), ..caps() };
        assert_eq!(decide(&info, &small, "mkv", None, Force::Auto).scale_height, Some(1080));
        let big = ClientCaps { max_height: Some(2160), ..caps() };
        assert_eq!(decide(&info, &big, "mkv", None, Force::Auto).scale_height, None);
    }

    #[test]
    fn audio_choice_follows_the_request_then_the_default_flag() {
        let info = parse_ffprobe(H264_AC3_MKV).unwrap();
        assert_eq!(pick_audio(&info, None), Some(0));
        assert_eq!(pick_audio(&info, Some(1)), Some(1));
        assert_eq!(pick_audio(&info, Some(9)), Some(0), "rang inconnu : piste par défaut");
        let mut no_audio = info.clone();
        no_audio.audio.clear();
        assert_eq!(pick_audio(&no_audio, None), None);
    }

    fn args_for(json: &str, plan: &Plan, rank: Option<usize>, start: f64, enc: Encoder) -> Vec<String> {
        let info = parse_ffprobe(json).unwrap();
        let cx = EncodeContext { input: Path::new("/films/Mon film.mkv"), out_dir: Path::new("/tmp/s1"), start, encoder: enc, has_tonemap: true };
        ffmpeg_args(plan, &info, rank, &cx)
    }

    #[test]
    fn remux_command_copies_video_and_converts_audio() {
        let mut info = parse_ffprobe(H264_AC3_MKV).unwrap();
        info.audio.truncate(1);
        let plan = decide(&info, &caps(), "mkv", None, Force::Auto);
        let cx = EncodeContext { input: Path::new("/films/Mon film.mkv"), out_dir: Path::new("/tmp/s1"), start: 0.0, encoder: Encoder::X264, has_tonemap: false };
        let a = ffmpeg_args(&plan, &info, None, &cx).join(" ");
        assert!(a.contains("-i /films/Mon film.mkv"));
        assert!(a.contains("-map 0:0") && a.contains("-map 0:1"));
        assert!(a.contains("-c:v copy") && !a.contains("libx264"));
        assert!(a.contains("-c:a aac") && a.contains("-ac 2"));
        assert!(a.contains("-f hls") && a.contains("-hls_segment_type fmp4") && a.contains("-hls_playlist_type event"));
        assert!(!a.contains("-ss"), "pas de décalage au début");
        assert!(!a.contains("-hwaccel"), "pas de décodage matériel pour un simple remux");
        assert!(a.ends_with("/tmp/s1/index.m3u8"));
    }

    #[test]
    fn hdr_transcode_command_applies_tonemap_and_keyframes() {
        let info = parse_ffprobe(HEVC10_HDR_MKV).unwrap();
        let plan = decide(&info, &caps(), "mkv", None, Force::Auto);
        let a = args_for(HEVC10_HDR_MKV, &plan, None, 125.5, Encoder::X264).join(" ");
        assert!(a.contains("-ss 125.500"));
        assert!(a.contains("-hwaccel auto"));
        assert!(a.contains("-c:v libx264") && a.contains("-crf 21"));
        assert!(a.contains("zscale=t=linear") && a.contains("tonemap=tonemap=hable"));
        assert!(a.contains("format=yuv420p"));
        assert!(a.contains("-force_key_frames expr:gte(t,n_forced*2)"));
        let _ = info;
    }

    #[test]
    fn hardware_encoders_get_their_own_options() {
        let info = parse_ffprobe(HEVC10_HDR_MKV).unwrap();
        let plan = decide(&info, &caps(), "mkv", None, Force::Auto);
        assert!(args_for(HEVC10_HDR_MKV, &plan, None, 0.0, Encoder::Nvenc).join(" ").contains("-c:v h264_nvenc -preset p4"));
        assert!(args_for(HEVC10_HDR_MKV, &plan, None, 0.0, Encoder::Qsv).join(" ").contains("-c:v h264_qsv"));
        assert!(args_for(HEVC10_HDR_MKV, &plan, None, 0.0, Encoder::Amf).join(" ").contains("-c:v h264_amf"));
        assert!(!args_for(HEVC10_HDR_MKV, &plan, None, 0.0, Encoder::Nvenc).join(" ").contains("-sc_threshold"));
    }

    #[test]
    fn tonemap_is_skipped_when_the_build_lacks_the_filters() {
        let info = parse_ffprobe(HEVC10_HDR_MKV).unwrap();
        let plan = decide(&info, &caps(), "mkv", None, Force::Auto);
        let cx = EncodeContext { input: Path::new("/a.mkv"), out_dir: Path::new("/tmp/x"), start: 0.0, encoder: Encoder::X264, has_tonemap: false };
        let a = ffmpeg_args(&plan, &info, None, &cx).join(" ");
        assert!(!a.contains("zscale"));
        assert!(a.contains("format=yuv420p"));
    }

    #[test]
    fn hevc_copy_is_tagged_hvc1_for_browsers() {
        let info = parse_ffprobe(HEVC10_HDR_MKV).unwrap();
        let tv = ClientCaps { hevc: true, hevc10: true, hdr: true, eac3: true, ..caps() };
        let plan = decide(&info, &tv, "mkv", None, Force::Auto);
        let a = args_for(HEVC10_HDR_MKV, &plan, None, 0.0, Encoder::X264).join(" ");
        assert!(a.contains("-c:v copy") && a.contains("-tag:v hvc1"));
    }

    #[test]
    fn windows_backslashes_in_out_dir_are_normalized_for_ffmpeg() {
        let info = parse_ffprobe(H264_AC3_MKV).unwrap();
        let plan = decide(&info, &caps(), "mkv", None, Force::Auto);
        let cx = EncodeContext {
            input: Path::new(r"C:\Films\Mon film.mkv"),
            out_dir: Path::new(r"C:\Users\spect\AppData\Local\Temp\s1\"),
            start: 0.0,
            encoder: Encoder::X264,
            has_tonemap: false,
        };
        let a = ffmpeg_args(&plan, &info, None, &cx);
        assert!(a.iter().any(|x| x == "C:/Users/spect/AppData/Local/Temp/s1/seg_%05d.m4s"));
        assert_eq!(a.last().map(String::as_str), Some("C:/Users/spect/AppData/Local/Temp/s1/index.m3u8"));
    }

    #[test]
    fn second_audio_track_is_the_one_mapped_when_requested() {
        let info = parse_ffprobe(H264_AC3_MKV).unwrap();
        let plan = decide(&info, &caps(), "mkv", Some(1), Force::Auto);
        let a = args_for(H264_AC3_MKV, &plan, Some(1), 0.0, Encoder::X264).join(" ");
        assert!(a.contains("-map 0:2"), "flux 2 = piste AAC anglaise : {a}");
        assert!(a.contains("-fflags +genpts"));
        let _ = info;
    }

    #[test]
    fn remux_seek_uses_noaccurate_seek_and_async_audio_resync() {
        let mut info = parse_ffprobe(H264_AC3_MKV).unwrap();
        info.audio.truncate(1);
        let plan = decide(&info, &caps(), "mkv", None, Force::Auto);
        let a = args_for(H264_AC3_MKV, &plan, None, 120.0, Encoder::X264).join(" ");
        assert!(a.contains("-noaccurate_seek -ss 120.000"), "{a}");
        assert!(a.contains("-af aresample=async=1"), "{a}");
        assert!(a.contains("-b:a 256k"), "5.1 AC3 downmixé à 256k : {a}");
    }

    #[test]
    fn alac_and_exotic_audio_formats_are_handled_correctly() {
        let mut info = parse_ffprobe(H264_AAC_MP4).unwrap();
        info.audio[0].codec = "alac".into();
        let non_apple = decide(&info, &caps(), "mp4", None, Force::Auto);
        assert_eq!(non_apple.audio, AudioAction::Aac);
        let apple = decide(&info, &ClientCaps { alac: true, ..caps() }, "mp4", None, Force::Auto);
        assert_eq!(apple.audio, AudioAction::Copy);
    }

    #[test]
    fn h264_422_pix_fmt_triggers_transcode_to_yuv420p() {
        let mut info = parse_ffprobe(H264_AAC_MP4).unwrap();
        info.video.as_mut().unwrap().pix_fmt = "yuv422p".into();
        let plan = decide(&info, &caps(), "mp4", None, Force::Auto);
        assert_eq!(plan.video, VideoAction::Transcode);
        assert!(!plan.direct);
    }

    #[test]
    fn remote_cap_transcodes_and_limits_bitrate_when_source_exceeds_limit() {
        let mut info = parse_ffprobe(H264_AAC_MP4).unwrap();
        info.video.as_mut().unwrap().height = 1080;
        let base = decide(&info, &caps(), "mp4", None, Force::Auto);
        assert!(base.direct);
        let remote = apply_remote_cap(base, &info, &caps(), Some(720));
        assert!(!remote.direct);
        assert_eq!(remote.video, VideoAction::Transcode);
        assert_eq!(remote.scale_height, Some(720));
        assert_eq!(remote.max_bitrate_kbps, Some(4500));
        let args = args_for(H264_AAC_MP4, &remote, None, 0.0, Encoder::X264).join(" ");
        assert!(args.contains("-maxrate 4500k") && args.contains("-bufsize 9000k"));
    }
}
