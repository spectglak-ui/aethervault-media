//! « Diffuser » — lecture directe : envoi des fichiers de la bibliothèque avec
//! requêtes partielles (`Range`), ce qui permet au navigateur d'avancer dans la
//! vidéo sans tout télécharger.
//!
//! Sécurité : le navigateur ne peut demander QUE un fichier que le scan de la
//! bibliothèque a enregistré (`media_files.path`), jamais un chemin arbitraire ;
//! le coffre privé a ses propres tables et n'est donc jamais joignable ici.
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use tauri::{AppHandle, Manager};

use crate::state::AppState;

/// Taille maximale d'une réponse partielle. Un navigateur redemande la suite
/// tout seul : 4 Mo accélère le premier octet (surtout via Tunnel HTTPS / Wi-Fi)
/// tout en gardant un surcoût HTTP négligeable.
pub const MAX_CHUNK: u64 = 4 * 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum RangeSpec {
    /// Octets `start..=end` (déjà bornés à la taille du fichier et à `MAX_CHUNK`).
    Partial { start: u64, end: u64 },
    /// Début demandé au-delà de la fin du fichier (réponse 416).
    Unsatisfiable,
}

/// Interprète l'en-tête `Range` (une seule plage : `a-b`, `a-` ou `-n`) avec
/// une taille de tranche maximale configurable.
pub fn parse_range_with_max(header: Option<&str>, total: u64, max_chunk: u64) -> RangeSpec {
    if total == 0 {
        return RangeSpec::Unsatisfiable;
    }
    let chunk = max_chunk.max(1);
    let last = total - 1;
    let clamp = |start: u64, end: u64| RangeSpec::Partial {
        start,
        end: end.min(last).min(start.saturating_add(chunk - 1)),
    };
    let Some(raw) = header else { return clamp(0, last) };
    let Some(spec) = raw.trim().strip_prefix("bytes=") else { return clamp(0, last) };
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((a, b)) = first.split_once('-') else { return clamp(0, last) };
    match (a.trim(), b.trim()) {
        // « -n » : les n derniers octets
        ("", n) => match n.parse::<u64>() {
            Ok(n) if n > 0 => clamp(total.saturating_sub(n), last),
            _ => RangeSpec::Unsatisfiable,
        },
        (a, "") => match a.parse::<u64>() {
            Ok(start) if start <= last => clamp(start, last),
            _ => RangeSpec::Unsatisfiable,
        },
        (a, b) => match (a.parse::<u64>(), b.parse::<u64>()) {
            (Ok(start), Ok(end)) if start <= last && end >= start => clamp(start, end),
            (Ok(start), Ok(_)) if start <= last => RangeSpec::Unsatisfiable,
            _ => RangeSpec::Unsatisfiable,
        },
    }
}

/// Interprète l'en-tête `Range` (une seule plage : `a-b`, `a-` ou `-n`).
/// Sans en-tête, on sert le début du fichier : un lecteur vidéo enchaîne ensuite
/// avec ses propres requêtes partielles.
pub fn parse_range(header: Option<&str>, total: u64) -> RangeSpec {
    parse_range_with_max(header, total, MAX_CHUNK)
}

pub fn media_mime(ext: &str) -> Option<&'static str> {
    match ext.to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => Some("video/mp4"),
        "webm" => Some("video/webm"),
        "mkv" => Some("video/x-matroska"),
        "mov" => Some("video/quicktime"),
        "avi" => Some("video/x-msvideo"),
        "ts" | "m2ts" | "mts" => Some("video/mp2t"),
        "mpg" | "mpeg" => Some("video/mpeg"),
        "ogv" => Some("video/ogg"),
        "mp3" | "mp2" => Some("audio/mpeg"),
        "flac" => Some("audio/flac"),
        "m4a" | "m4b" | "m4p" => Some("audio/mp4"),
        "aac" => Some("audio/aac"),
        "ogg" | "oga" | "opus" => Some("audio/ogg"),
        "weba" => Some("audio/webm"),
        "wav" => Some("audio/wav"),
        "wma" => Some("audio/x-ms-wma"),
        "mka" => Some("audio/x-matroska"),
        "aif" | "aiff" => Some("audio/aiff"),
        "ac3" => Some("audio/ac3"),
        "dts" => Some("audio/vnd.dts"),
        "wv" => Some("audio/x-wavpack"),
        _ => None,
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum MediaError {
    BadRequest,
    /// Chemin inconnu de la bibliothèque, ou type de fichier non multimédia.
    Forbidden,
    NotFound,
    RangeNotSatisfiable { total: u64 },
}

pub struct MediaChunk {
    pub bytes: Vec<u8>,
    pub start: u64,
    pub end: u64,
    pub total: u64,
    pub mime: &'static str,
}

/// Lit `len` octets à partir de `start`.
pub fn read_range(path: &Path, start: u64, len: u64) -> std::io::Result<Vec<u8>> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::with_capacity(len as usize);
    file.take(len).read_to_end(&mut buf)?;
    Ok(buf)
}

/// Le chemin est-il un fichier enregistré par le scan d'une bibliothèque ?
pub(crate) fn is_library_file(app: &AppHandle, path: &str) -> bool {
    let state = app.state::<AppState>();
    let Ok(conn) = state.get_conn() else { return false };
    conn.query_row(
        "SELECT 1 FROM media_files WHERE path = ?1 LIMIT 1",
        [path],
        |_| Ok(()),
    )
    .is_ok()
}

pub fn serve(app: &AppHandle, raw_path: &str, range: Option<&str>) -> Result<MediaChunk, MediaError> {
    if raw_path.is_empty() || raw_path.len() > 4096 || raw_path.contains('\0') {
        return Err(MediaError::BadRequest);
    }
    let path = Path::new(raw_path);
    let mime = path
        .extension()
        .and_then(|e| e.to_str())
        .and_then(media_mime)
        .ok_or(MediaError::Forbidden)?;
    if !is_library_file(app, raw_path) {
        return Err(MediaError::Forbidden);
    }
    let total = std::fs::metadata(path).map_err(|_| MediaError::NotFound)?.len();
    match parse_range(range, total) {
        RangeSpec::Unsatisfiable if total == 0 => Ok(MediaChunk { bytes: Vec::new(), start: 0, end: 0, total: 0, mime }),
        RangeSpec::Unsatisfiable => Err(MediaError::RangeNotSatisfiable { total }),
        RangeSpec::Partial { start, end } => {
            let bytes = read_range(path, start, end - start + 1).map_err(|_| MediaError::NotFound)?;
            Ok(MediaChunk { bytes, start, end, total, mime })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MB: u64 = 1024 * 1024;

    #[test]
    fn open_ended_range_is_capped_to_one_chunk() {
        // « bytes=0- » est ce que demande un <video> : on répond par morceaux.
        assert_eq!(
            parse_range(Some("bytes=0-"), 100 * MB),
            RangeSpec::Partial { start: 0, end: MAX_CHUNK - 1 }
        );
        assert_eq!(
            parse_range(Some("bytes=50000000-"), 100 * MB),
            RangeSpec::Partial { start: 50_000_000, end: 50_000_000 + MAX_CHUNK - 1 }
        );
    }

    #[test]
    fn small_files_are_served_whole() {
        assert_eq!(parse_range(Some("bytes=0-"), 1000), RangeSpec::Partial { start: 0, end: 999 });
        assert_eq!(parse_range(None, 1000), RangeSpec::Partial { start: 0, end: 999 });
        assert_eq!(parse_range(Some("bytes=10-19"), 1000), RangeSpec::Partial { start: 10, end: 19 });
        // fin au-delà de la taille : bornée
        assert_eq!(parse_range(Some("bytes=990-5000"), 1000), RangeSpec::Partial { start: 990, end: 999 });
    }

    #[test]
    fn suffix_range_returns_the_tail() {
        // les lecteurs MP4 lisent souvent la fin du fichier (atome « moov »)
        assert_eq!(parse_range(Some("bytes=-100"), 1000), RangeSpec::Partial { start: 900, end: 999 });
        assert_eq!(parse_range(Some("bytes=-5000"), 1000), RangeSpec::Partial { start: 0, end: 999 });
        assert_eq!(parse_range(Some("bytes=-0"), 1000), RangeSpec::Unsatisfiable);
    }

    #[test]
    fn invalid_or_out_of_bounds_ranges_are_rejected() {
        assert_eq!(parse_range(Some("bytes=1000-"), 1000), RangeSpec::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=2000-3000"), 1000), RangeSpec::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=20-10"), 1000), RangeSpec::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=a-b"), 1000), RangeSpec::Unsatisfiable);
        assert_eq!(parse_range(Some("bytes=0-"), 0), RangeSpec::Unsatisfiable);
        // plusieurs plages : on ne sert que la première
        assert_eq!(parse_range(Some("bytes=0-9, 20-29"), 1000), RangeSpec::Partial { start: 0, end: 9 });
        // en-tête inconnu : début du fichier
        assert_eq!(parse_range(Some("items=0-9"), 1000), RangeSpec::Partial { start: 0, end: 999 });
    }

    #[test]
    fn read_range_reads_exactly_the_requested_bytes() {
        let dir = std::env::temp_dir().join(format!("avm-diffuser-media-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("clip.mp4");
        let data: Vec<u8> = (0..=255u8).cycle().take(5000).collect();
        std::fs::write(&file, &data).unwrap();
        assert_eq!(read_range(&file, 0, 4).unwrap(), vec![0, 1, 2, 3]);
        assert_eq!(read_range(&file, 250, 10).unwrap(), data[250..260].to_vec());
        assert_eq!(read_range(&file, 4990, 100).unwrap(), data[4990..5000].to_vec());
        assert!(read_range(&dir.join("absent.mp4"), 0, 1).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_media_extensions_have_a_mime() {
        assert_eq!(media_mime("MKV"), Some("video/x-matroska"));
        assert_eq!(media_mime("mp4"), Some("video/mp4"));
        assert_eq!(media_mime("flac"), Some("audio/flac"));
        assert_eq!(media_mime("db"), None);
        assert_eq!(media_mime("txt"), None);
        assert_eq!(media_mime("exe"), None);
        assert_eq!(media_mime(""), None);
    }

    #[test]
    fn parse_range_with_max_scales_for_local_loopback() {
        let local_max = 16 * MB;
        assert_eq!(
            parse_range_with_max(Some("bytes=4194304-"), 100 * MB, local_max),
            RangeSpec::Partial {
                start: 4_194_304,
                end: 4_194_304 + local_max - 1
            }
        );
    }
}
