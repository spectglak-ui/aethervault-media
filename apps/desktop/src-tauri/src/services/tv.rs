//! Catégorie TV (0.9.x) : chaînes de télévision via flux HLS/IPTV publics.
//! Aucun tuner, aucune clé API : des URLs de flux que libmpv (et Diffuser) lisent.

use std::io::Read;
use std::time::Duration;

use serde::{Deserialize, Serialize};

const USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36";
const MAX_M3U_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvChannel {
    pub id: i64,
    pub name: String,
    pub url: String,
    pub logo_url: Option<String>,
    pub group_name: Option<String>,
    pub country: Option<String>,
    pub added_at: i64,
    pub http_user_agent: Option<String>,
    pub http_referrer: Option<String>,
    pub is_favorite: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TvSource {
    pub id: i64,
    pub name: String,
    pub source: String,
    pub country: Option<String>,
    pub channel_count: i64,
    pub auto_update: bool,
    pub last_checked_at: i64,
    pub last_updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedChannel {
    pub name: String,
    pub url: String,
    pub logo_url: Option<String>,
    pub group_name: Option<String>,
    pub http_user_agent: Option<String>,
    pub http_referrer: Option<String>,
}

pub fn is_valid_stream_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 || trimmed.chars().any(char::is_control) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("rtmp://")
        || lower.starts_with("rtsp://")
}

/// Extrait un attribut `key="value"` ou `key='value'` d'une ligne `#EXTINF`
/// de manière insensible à la casse.
fn attr(line: &str, key: &str) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    let needle = key.to_ascii_lowercase();
    let mut search_from = 0;
    while let Some(pos) = lower[search_from..].find(&needle) {
        let abs = search_from + pos;
        let before_ok = abs == 0
            || lower.as_bytes()[abs - 1].is_ascii_whitespace()
            || lower.as_bytes()[abs - 1] == b',';
        if !before_ok {
            search_from = abs + needle.len();
            continue;
        }
        let after = &line[abs + needle.len()..];
        let trimmed = after.trim_start();
        let Some(eq_rest) = trimmed.strip_prefix('=') else {
            search_from = abs + needle.len();
            continue;
        };
        let eq_rest = eq_rest.trim_start();
        let quote = eq_rest.as_bytes().first().copied()?;
        if quote == b'"' || quote == b'\'' {
            let inner = &eq_rest[1..];
            let end = inner.find(quote as char)?;
            let v = inner[..end].trim();
            return if v.is_empty() {
                None
            } else {
                Some(v.to_string())
            };
        }
        search_from = abs + needle.len();
    }
    None
}

/// Nom dérivé d'une URL brute (liste sans `#EXTINF`).
fn derive_name(url: &str) -> String {
    let no_query = url.split(['?', '#']).next().unwrap_or(url);
    let trimmed = no_query.trim_end_matches('/');
    let after_scheme = trimmed
        .split_once("://")
        .map(|(_, rest)| rest)
        .unwrap_or(trimmed);
    let last_seg = after_scheme
        .split_once('/')
        .and_then(|(_, path)| path.rsplit('/').find(|s| !s.is_empty()))
        .unwrap_or("");
    let stem = last_seg.rsplit_once('.').map(|(s, _)| s).unwrap_or(last_seg);
    if stem.is_empty() {
        after_scheme
            .split('/')
            .next()
            .filter(|h| !h.is_empty())
            .unwrap_or("Chaîne")
            .to_string()
    } else {
        stem.to_string()
    }
}

pub fn derive_source_name(source: &str, country: Option<&str>) -> String {
    let trimmed = source.trim();
    if trimmed.contains("iptv-org.github.io/iptv/countries/fr.m3u") {
        return "IPTV France (iptv-org)".to_string();
    }
    if let Some(c) = country.filter(|s| !s.trim().is_empty()) {
        return format!("IPTV {}", c.trim().to_ascii_uppercase());
    }
    let no_q = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
    no_q.rsplit(['/', '\\'])
        .find(|s| !s.is_empty())
        .unwrap_or("Playlist M3U")
        .to_string()
}

struct PendingEntry {
    name: String,
    logo: Option<String>,
    group: Option<String>,
    ua: Option<String>,
    referrer: Option<String>,
}

/// Parse une playlist M3U/M3U8 (format IPTV standard + `#EXTVLCOPT`).
pub fn parse_m3u(text: &str) -> Vec<ParsedChannel> {
    let clean = text.trim_start_matches('\u{feff}');
    let mut out = Vec::new();
    let mut pending: Option<PendingEntry> = None;

    for raw_line in clean.lines() {
        let line = raw_line.trim().trim_start_matches('\u{feff}');
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix("#EXTINF:") {
            let logo = attr(rest, "tvg-logo");
            let group = attr(rest, "group-title");
            let ua = attr(rest, "http-user-agent");
            let referrer = attr(rest, "http-referrer");
            let title_part = rest.rsplit(',').next().unwrap_or("").trim();
            let name = if title_part.is_empty() {
                attr(rest, "tvg-name").unwrap_or_else(|| "Chaîne".to_string())
            } else {
                title_part.to_string()
            };
            pending = Some(PendingEntry {
                name,
                logo,
                group,
                ua,
                referrer,
            });
        } else if let Some(vlc_opt) = line
            .strip_prefix("#EXTVLCOPT:")
            .or_else(|| line.strip_prefix("#extvlcopt:"))
        {
            if let Some(entry) = pending.as_mut() {
                if let Some((k, v)) = vlc_opt.split_once('=') {
                    let key = k.trim().to_ascii_lowercase();
                    let val = v.trim();
                    if !val.is_empty() {
                        if key == "http-user-agent" {
                            entry.ua = Some(val.to_string());
                        } else if key == "http-referrer" || key == "http-referer" {
                            entry.referrer = Some(val.to_string());
                        }
                    }
                }
            }
        } else if !line.starts_with('#') {
            let meta = pending.take();
            if !is_valid_stream_url(line) {
                continue;
            }
            match meta {
                Some(entry) => out.push(ParsedChannel {
                    name: entry.name,
                    url: line.to_string(),
                    logo_url: entry.logo,
                    group_name: entry.group,
                    http_user_agent: entry.ua,
                    http_referrer: entry.referrer,
                }),
                None => out.push(ParsedChannel {
                    name: derive_name(line),
                    url: line.to_string(),
                    logo_url: None,
                    group_name: None,
                    http_user_agent: None,
                    http_referrer: None,
                }),
            }
        }
    }
    out
}

/// Télécharge un M3U distant (http/https) ou lit un fichier local (chemin).
pub fn load_m3u(source: &str) -> Result<String, String> {
    let s = source.trim();
    if s.is_empty() {
        return Err("Source M3U vide.".to_string());
    }
    let lower = s.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let agent = ureq::AgentBuilder::new()
            .timeout_connect(Duration::from_secs(10))
            .timeout_read(Duration::from_secs(20))
            .build();
        let resp = agent
            .get(s)
            .set("User-Agent", USER_AGENT)
            .set("Accept", "audio/x-mpegurl, application/vnd.apple.mpegurl, text/plain, */*")
            .call()
            .map_err(|e| format!("Téléchargement M3U impossible : {e}"))?;
        let mut buf = Vec::new();
        resp.into_reader()
            .take(MAX_M3U_BYTES)
            .read_to_end(&mut buf)
            .map_err(|e| format!("Lecture du flux M3U impossible : {e}"))?;
        Ok(String::from_utf8_lossy(&buf).into_owned())
    } else {
        std::fs::read_to_string(s).map_err(|e| format!("Lecture du fichier impossible : {e}"))
    }
}

/// Vérifie rapidement si un flux IPTV HTTP/HLS répond correctement.
pub fn probe_stream_alive(
    url: &str,
    custom_ua: Option<&str>,
    custom_ref: Option<&str>,
) -> bool {
    let lower = url.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        // RTMP/RTSP ne sont pas testés par HTTP : on les suppose joignables.
        return lower.starts_with("rtmp://") || lower.starts_with("rtsp://");
    }
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(4))
        .timeout_read(Duration::from_secs(5))
        .build();
    let ua = custom_ua.filter(|s| !s.trim().is_empty()).unwrap_or(USER_AGENT);

    let mut req = agent
        .get(url)
        .set("User-Agent", ua)
        .set("Range", "bytes=0-2047");
    if let Some(ref_val) = custom_ref.filter(|s| !s.trim().is_empty()) {
        req = req.set("Referer", ref_val);
    }
    match req.call() {
        Ok(resp) => (200..400).contains(&resp.status()),
        Err(ureq::Error::Status(code, _)) if code == 405 || code == 416 => {
            let mut head = agent.head(url).set("User-Agent", ua);
            if let Some(ref_val) = custom_ref.filter(|s| !s.trim().is_empty()) {
                head = head.set("Referer", ref_val);
            }
            head.call().is_ok_and(|r| (200..400).contains(&r.status()))
        }
        Err(_) => false,
    }
}

/// Lit les en-têtes HTTP configurés pour une chaîne enregistrée dans `tv_channels`.
pub fn lookup_channel_headers(conn: &rusqlite::Connection, url: &str) -> Vec<String> {
    let row: Option<(Option<String>, Option<String>)> = conn
        .query_row(
            "SELECT http_user_agent, http_referrer FROM tv_channels WHERE url = ?1 LIMIT 1",
            [url],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    let mut headers = Vec::new();
    if let Some((ua, referrer)) = row {
        let agent = ua
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| USER_AGENT.to_string());
        headers.push(format!("User-Agent: {agent}"));
        if let Some(r) = referrer.filter(|s| !s.trim().is_empty()) {
            headers.push(format!("Referer: {r}"));
        }
    } else {
        headers.push(format!("User-Agent: {USER_AGENT}"));
    }
    headers
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_m3u_with_bom_extvlcopt_and_case_insensitive_attrs() {
        let m3u = "\u{feff}#EXTM3U\n\
            #EXTINF:-1 TVG-LOGO='https://img.example/tf1.png' group-title=\"Généraliste\" http-user-agent=\"CustomUA/1.0\",TF1 HD\n\
            #EXTVLCOPT:http-referrer=https://tv.example/\n\
            https://live.example/tf1/master.m3u8\n\
            #EXTINF:-1,\n\
            javascript:alert(1)\n\
            https://live.example/arte/index.m3u8?token=abc\n";

        let channels = parse_m3u(m3u);
        assert_eq!(channels.len(), 2);
        assert_eq!(channels[0].name, "TF1 HD");
        assert_eq!(channels[0].logo_url.as_deref(), Some("https://img.example/tf1.png"));
        assert_eq!(channels[0].group_name.as_deref(), Some("Généraliste"));
        assert_eq!(channels[0].http_user_agent.as_deref(), Some("CustomUA/1.0"));
        assert_eq!(channels[0].http_referrer.as_deref(), Some("https://tv.example/"));
        assert_eq!(channels[1].url, "https://live.example/arte/index.m3u8?token=abc");
    }

    #[test]
    fn rejects_invalid_stream_urls_and_derives_clean_names() {
        assert!(!is_valid_stream_url("file:///etc/passwd"));
        assert!(!is_valid_stream_url("not a url"));
        assert!(is_valid_stream_url("https://live.example/stream"));
        assert!(is_valid_stream_url("rtsp://cam.example/live"));
        assert_eq!(derive_name("https://live.example.com/france24/live.m3u8?q=1"), "live");
        assert_eq!(derive_name("https://live.example.com"), "live.example.com");
    }
}
