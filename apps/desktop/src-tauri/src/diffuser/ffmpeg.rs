//! « Diffuser » — ffmpeg / ffprobe : repérage, installation (Windows) et détection
//! des encodeurs matériels (NVIDIA, Intel, AMD, Apple).
//!
//! ffmpeg est lancé comme programme séparé (jamais lié au logiciel) : on ne
//! redistribue rien, et chacun garde la version de son choix. Ordre de recherche :
//! dossier `bin` des données de l'app, dossier de l'exécutable, `PATH`, WinGet.
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

use serde::Serialize;

/// Construction GPL de référence (x264, x265, NVENC, QSV, AMF, tonemap…) pour Windows.
pub const WINDOWS_ZIP_URL: &str =
    "https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip";

#[derive(Debug, Clone, PartialEq)]
pub struct FfmpegPaths {
    pub ffmpeg: PathBuf,
    pub ffprobe: PathBuf,
}

/// Encodeurs H.264 utilisables, du plus rapide (matériel) au logiciel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum Encoder {
    Nvenc,
    Qsv,
    Amf,
    VideoToolbox,
    X264,
}

impl Encoder {
    pub fn ffmpeg_name(self) -> &'static str {
        match self {
            Encoder::Nvenc => "h264_nvenc",
            Encoder::Qsv => "h264_qsv",
            Encoder::Amf => "h264_amf",
            Encoder::VideoToolbox => "h264_videotoolbox",
            Encoder::X264 => "libx264",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Encoder::Nvenc => "NVIDIA (NVENC)",
            Encoder::Qsv => "Intel (Quick Sync)",
            Encoder::Amf => "AMD (AMF)",
            Encoder::VideoToolbox => "Apple (VideoToolbox)",
            Encoder::X264 => "Processeur (x264)",
        }
    }
    pub fn is_hardware(self) -> bool {
        !matches!(self, Encoder::X264)
    }
}

#[derive(Debug, Clone)]
pub struct HwInfo {
    /// Encodeurs qui fonctionnent réellement sur cette machine, par ordre de préférence.
    pub encoders: Vec<Encoder>,
    /// Filtres `zscale` + `tonemap` présents (conversion HDR → SDR).
    pub has_tonemap: bool,
}

impl HwInfo {
    pub fn best_encoder(&self) -> Option<Encoder> {
        self.encoders.first().copied()
    }
}

// ---------------------------------------------------------------- processus

pub fn hide_window(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// Attend la fin d'un processus (sorties lues en parallèle) ; le tue au-delà du délai.
pub fn wait_with_timeout(mut child: Child, timeout: Duration) -> Result<Output, String> {
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let out_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(s) = stdout.as_mut() {
            let _ = s.read_to_end(&mut buf);
        }
        buf
    });
    let err_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(s) = stderr.as_mut() {
            let _ = s.read_to_end(&mut buf);
        }
        buf
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if started.elapsed() > timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err("délai dépassé".into());
                }
                std::thread::sleep(Duration::from_millis(15));
            }
            Err(e) => return Err(e.to_string()),
        }
    };
    Ok(Output {
        status,
        stdout: out_thread.join().unwrap_or_default(),
        stderr: err_thread.join().unwrap_or_default(),
    })
}

fn run_capture(exe: &Path, args: &[&str], timeout: Duration) -> Result<Output, String> {
    let mut cmd = Command::new(exe);
    cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    hide_window(&mut cmd);
    let child = cmd.spawn().map_err(|e| e.to_string())?;
    wait_with_timeout(child, timeout)
}

// --------------------------------------------------------------- repérage

fn exe_names() -> (&'static str, &'static str) {
    if cfg!(windows) { ("ffmpeg.exe", "ffprobe.exe") } else { ("ffmpeg", "ffprobe") }
}

pub fn bin_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("bin")
}

fn candidate_dirs(data_dir: &Path) -> Vec<PathBuf> {
    let mut dirs = vec![bin_dir(data_dir)];
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            dirs.push(parent.to_path_buf());
            dirs.push(parent.join("bin"));
        }
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path));
    }
    #[cfg(windows)]
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(local).join("Microsoft").join("WinGet").join("Links"));
    }
    dirs
}

pub fn locate(data_dir: &Path) -> Option<FfmpegPaths> {
    locate_in(&candidate_dirs(data_dir))
}

pub(crate) fn locate_in(dirs: &[PathBuf]) -> Option<FfmpegPaths> {
    let (ff, fp) = exe_names();
    dirs.iter().find_map(|dir| {
        let ffmpeg = dir.join(ff);
        let ffprobe = dir.join(fp);
        (ffmpeg.is_file() && ffprobe.is_file()).then_some(FfmpegPaths { ffmpeg, ffprobe })
    })
}

pub fn version(paths: &FfmpegPaths) -> Option<String> {
    let out = run_capture(&paths.ffmpeg, &["-version"], Duration::from_secs(10)).ok()?;
    parse_version(&String::from_utf8_lossy(&out.stdout))
}

pub(crate) fn parse_version(text: &str) -> Option<String> {
    let line = text.lines().next()?;
    let rest = line.strip_prefix("ffmpeg version ")?;
    Some(rest.split_whitespace().next()?.to_string())
}

// ------------------------------------------------------------ encodeurs

/// Noms d'encodeurs matériels annoncés par `ffmpeg -encoders` (liste brute).
pub(crate) fn advertised_encoders(listing: &str) -> Vec<Encoder> {
    let has = |name: &str| listing.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
    let mut found = Vec::new();
    for e in [Encoder::Nvenc, Encoder::Qsv, Encoder::Amf, Encoder::VideoToolbox, Encoder::X264] {
        if has(e.ffmpeg_name()) {
            found.push(e);
        }
    }
    found
}

pub(crate) fn has_tonemap_filters(listing: &str) -> bool {
    let has = |name: &str| listing.lines().any(|l| l.split_whitespace().nth(1) == Some(name));
    has("zscale") && has("tonemap")
}

/// Un encodeur « annoncé » ne prouve pas que le matériel est là : on tente un encodage de test.
fn encoder_works(ffmpeg: &Path, encoder: Encoder) -> bool {
    let args = [
        "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "color=c=black:s=320x240:r=10:d=0.5",
        "-pix_fmt", "yuv420p", "-c:v", encoder.ffmpeg_name(), "-f", "null", "-",
    ];
    matches!(run_capture(ffmpeg, &args, Duration::from_secs(15)), Ok(out) if out.status.success())
}

pub fn detect(paths: &FfmpegPaths) -> HwInfo {
    let listing = run_capture(&paths.ffmpeg, &["-hide_banner", "-encoders"], Duration::from_secs(15))
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let filters = run_capture(&paths.ffmpeg, &["-hide_banner", "-filters"], Duration::from_secs(15))
        .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
        .unwrap_or_default();
    let encoders = advertised_encoders(&listing)
        .into_iter()
        .filter(|e| *e == Encoder::X264 || encoder_works(&paths.ffmpeg, *e))
        .collect();
    HwInfo { encoders, has_tonemap: has_tonemap_filters(&filters) }
}

// ---------------------------------------------------------- installation

#[derive(Debug, Clone, Serialize)]
pub struct FfmpegStatus {
    pub found: bool,
    pub path: Option<String>,
    pub version: Option<String>,
    /// Libellés des encodeurs utilisables (le premier sera utilisé).
    pub encoders: Vec<String>,
    pub hardware: bool,
    pub has_tonemap: bool,
    /// Vrai si le logiciel sait installer ffmpeg lui-même sur ce système.
    pub can_install: bool,
}

pub fn status(data_dir: &Path) -> (FfmpegStatus, Option<(FfmpegPaths, HwInfo)>) {
    let Some(paths) = locate(data_dir) else {
        return (
            FfmpegStatus {
                found: false, path: None, version: None, encoders: vec![], hardware: false,
                has_tonemap: false, can_install: cfg!(windows),
            },
            None,
        );
    };
    let hw = detect(&paths);
    let status = FfmpegStatus {
        found: true,
        path: paths.ffmpeg.parent().map(|p| p.display().to_string()),
        version: version(&paths),
        encoders: hw.encoders.iter().map(|e| e.label().to_string()).collect(),
        hardware: hw.encoders.iter().any(|e| e.is_hardware()),
        has_tonemap: hw.has_tonemap,
        can_install: cfg!(windows),
    };
    (status, Some((paths, hw)))
}

/// Entrées utiles d'une archive ffmpeg : `…/bin/ffmpeg.exe` et `…/bin/ffprobe.exe`.
pub(crate) fn wanted_zip_entry(name: &str) -> Option<&'static str> {
    let lower = name.replace('\\', "/").to_ascii_lowercase();
    if !lower.contains("/bin/") {
        return None;
    }
    if lower.ends_with("/ffmpeg.exe") {
        Some("ffmpeg.exe")
    } else if lower.ends_with("/ffprobe.exe") {
        Some("ffprobe.exe")
    } else {
        None
    }
}

pub(crate) fn extract_binaries(zip_path: &Path, dest: &Path) -> Result<usize, String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("archive illisible : {e}"))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| format!("archive ffmpeg invalide : {e}"))?;
    let mut extracted = 0;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let Some(target) = wanted_zip_entry(entry.name()) else { continue };
        let tmp = dest.join(format!("{target}.part"));
        let mut out = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        std::io::copy(&mut entry, &mut out).map_err(|e| e.to_string())?;
        out.flush().map_err(|e| e.to_string())?;
        drop(out);
        std::fs::rename(&tmp, dest.join(target)).map_err(|e| e.to_string())?;
        extracted += 1;
    }
    Ok(extracted)
}

pub(crate) fn download(url: &str, dest: &Path, progress: &dyn Fn(u64, Option<u64>)) -> Result<(), String> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(15))
        .build();
    let response = agent
        .get(url)
        .call()
        .map_err(|e| format!("téléchargement impossible : {e}"))?;
    let total = response.header("content-length").and_then(|v| v.parse::<u64>().ok());
    let mut reader = response.into_reader();
    let mut file = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 256 * 1024];
    let mut done = 0u64;
    let mut reported = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|e| format!("téléchargement interrompu : {e}"))?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        done += n as u64;
        if done - reported >= 1_000_000 {
            reported = done;
            progress(done, total);
        }
    }
    progress(done, total);
    Ok(())
}

/// Télécharge et installe ffmpeg + ffprobe dans le dossier `bin` des données de l'app
/// (Windows). Ailleurs, le gestionnaire de paquets du système est la bonne voie.
pub fn install(data_dir: &Path, progress: &dyn Fn(u64, Option<u64>)) -> Result<FfmpegPaths, String> {
    if !cfg!(windows) {
        return Err("Installez ffmpeg avec votre gestionnaire de paquets (apt install ffmpeg, brew install ffmpeg…), puis relancez le logiciel.".into());
    }
    let bin = bin_dir(data_dir);
    std::fs::create_dir_all(&bin).map_err(|e| e.to_string())?;
    let zip_path = bin.join("ffmpeg-download.zip");
    let result = download(WINDOWS_ZIP_URL, &zip_path, progress)
        .and_then(|_| extract_binaries(&zip_path, &bin));
    let _ = std::fs::remove_file(&zip_path);
    match result? {
        2 => {}
        n => return Err(format!("archive inattendue ({n} programme(s) trouvé(s) au lieu de 2)")),
    }
    locate(data_dir).ok_or_else(|| "ffmpeg installé mais introuvable".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_line_is_parsed() {
        assert_eq!(parse_version("ffmpeg version 6.1.1-3ubuntu5 Copyright (c) 2000-2023\nbuilt with gcc"), Some("6.1.1-3ubuntu5".into()));
        assert_eq!(parse_version("ffmpeg version N-117000-gabc Copyright"), Some("N-117000-gabc".into()));
        assert_eq!(parse_version("autre chose"), None);
        assert_eq!(parse_version(""), None);
    }

    const ENCODERS: &str = " V....D libx264              libx264 H.264 / AVC (codec h264)\n \
 V....D h264_nvenc           NVIDIA NVENC H.264 encoder (codec h264)\n \
 V....D h264_qsv             H.264 / AVC (Intel Quick Sync Video acceleration) (codec h264)\n \
 V....D libx265              libx265 H.265 / HEVC (codec hevc)\n \
 V....D h264_v4l2m2m         V4L2 mem2mem H.264 encoder wrapper (codec h264)\n";

    #[test]
    fn advertised_encoders_are_listed_in_preference_order() {
        assert_eq!(advertised_encoders(ENCODERS), vec![Encoder::Nvenc, Encoder::Qsv, Encoder::X264]);
        assert!(advertised_encoders("").is_empty());
    }

    #[test]
    fn tonemap_needs_both_filters() {
        let both = " ... zscale            V->V       Apply resizing, colorspace and bit depth conversions.\n ... tonemap           V->V       Conversion to/from different dynamic ranges with tone-mapping.\n";
        assert!(has_tonemap_filters(both));
        assert!(!has_tonemap_filters(" ... tonemap           V->V       x\n"));
        assert!(!has_tonemap_filters(""));
    }

    #[test]
    fn locate_requires_both_programs() {
        let dir = std::env::temp_dir().join(format!("avm-ffmpeg-locate-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (ff, fp) = exe_names();
        std::fs::write(dir.join(ff), b"x").unwrap();
        assert_eq!(locate_in(&[dir.clone()]), None, "ffprobe manquant");
        std::fs::write(dir.join(fp), b"x").unwrap();
        let found = locate_in(&[PathBuf::from("/inexistant"), dir.clone()]).unwrap();
        assert_eq!(found.ffmpeg, dir.join(ff));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_the_two_binaries_are_taken_from_the_archive() {
        assert_eq!(wanted_zip_entry("ffmpeg-master-latest-win64-gpl/bin/ffmpeg.exe"), Some("ffmpeg.exe"));
        assert_eq!(wanted_zip_entry("ffmpeg-master-latest-win64-gpl\\bin\\FFPROBE.EXE"), Some("ffprobe.exe"));
        assert_eq!(wanted_zip_entry("ffmpeg-master-latest-win64-gpl/bin/ffplay.exe"), None);
        assert_eq!(wanted_zip_entry("ffmpeg-master-latest-win64-gpl/doc/ffmpeg.exe"), None);
        assert_eq!(wanted_zip_entry("ffmpeg.exe"), None);
    }

    #[test]
    fn extraction_keeps_only_ffmpeg_and_ffprobe() {
        let dir = std::env::temp_dir().join(format!("avm-ffmpeg-zip-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let zip_path = dir.join("a.zip");
        {
            let mut zw = zip::ZipWriter::new(std::fs::File::create(&zip_path).unwrap());
            let opts = zip::write::SimpleFileOptions::default();
            for (name, body) in [
                ("pkg/bin/ffmpeg.exe", "FFMPEG"), ("pkg/bin/ffprobe.exe", "FFPROBE"),
                ("pkg/bin/ffplay.exe", "PLAY"), ("pkg/LICENSE.txt", "GPL"),
            ] {
                zw.start_file(name, opts).unwrap();
                zw.write_all(body.as_bytes()).unwrap();
            }
            zw.finish().unwrap();
        }
        let out = dir.join("bin");
        std::fs::create_dir_all(&out).unwrap();
        assert_eq!(extract_binaries(&zip_path, &out), Ok(2));
        assert_eq!(std::fs::read_to_string(out.join("ffmpeg.exe")).unwrap(), "FFMPEG");
        assert_eq!(std::fs::read_to_string(out.join("ffprobe.exe")).unwrap(), "FFPROBE");
        assert!(!out.join("ffplay.exe").exists());
        assert!(extract_binaries(&dir.join("absent.zip"), &out).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn timeout_kills_a_stuck_process() {
        if cfg!(windows) { return; }
        let mut cmd = Command::new("sleep");
        cmd.arg("5").stdout(Stdio::piped()).stderr(Stdio::piped());
        let child = cmd.spawn().unwrap();
        let started = Instant::now();
        assert!(wait_with_timeout(child, Duration::from_millis(200)).is_err());
        assert!(started.elapsed() < Duration::from_secs(3));
    }
}
