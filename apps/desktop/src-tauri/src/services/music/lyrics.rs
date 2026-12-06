//! Récupération de paroles synchronisées (LRC) et brutes via l'API publique
//! LRCLIB (`https://lrclib.net`), sans clé API et avec cache borné en mémoire.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::text::{normalize, strip_decorations};

const LRCLIB_BASE: &str = "https://lrclib.net/api";
const HIT_TTL: Duration = Duration::from_secs(30 * 60);
const MISS_TTL: Duration = Duration::from_secs(5 * 60);
const CACHE_MAX: usize = 200;
const USER_AGENT: &str = concat!(
    "AetherVaultMedia/",
    env!("CARGO_PKG_VERSION"),
    " ( https://github.com/spectglak-ui/aethervault-media )"
);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MusicLyrics {
    pub synced_lyrics: Option<String>,
    pub plain_lyrics: Option<String>,
    pub track_name: Option<String>,
    pub artist_name: Option<String>,
    pub album_name: Option<String>,
    pub instrumental: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LrclibResponse {
    #[serde(default)]
    track_name: Option<String>,
    #[serde(default)]
    artist_name: Option<String>,
    #[serde(default)]
    album_name: Option<String>,
    #[serde(default)]
    duration: Option<f64>,
    #[serde(default)]
    instrumental: Option<bool>,
    #[serde(default)]
    plain_lyrics: Option<String>,
    #[serde(default)]
    synced_lyrics: Option<String>,
}

fn non_empty(value: Option<String>) -> Option<String> {
    value.and_then(|s| {
        let trimmed = s.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    })
}

fn clean_artist_channel(raw: &str) -> String {
    let stripped = strip_decorations(raw);
    let mut s = stripped.trim().to_string();
    for suffix in [" - Topic", " – Topic", " — Topic"] {
        if let Some(prefix) = s.strip_suffix(suffix) {
            s = prefix.trim().to_string();
            break;
        }
    }
    s
}

/// Nettoie un couple `(title, artist)` issu de YouTube ou MusicBrainz pour
/// maximiser la correspondance sur LRCLIB :
/// - retire « (Official Video) », « [Lyrics] », « - Topic », etc.
/// - extrait « Artiste - Titre » lorsque le titre contient le séparateur.
pub fn prepare_query(title: &str, artist: &str) -> (String, String) {
    let base_title = strip_decorations(title);
    let mut cleaned_artist = clean_artist_channel(artist);

    for sep in [" - ", " – ", " — "] {
        if let Some((left, right)) = base_title.split_once(sep) {
            let l = left.trim();
            let r = right.trim();
            if !l.is_empty() && !r.is_empty() {
                // Si le titre est de forme « Artiste - Morceau », on privilégie
                // ce découpage plus fiable que le nom de chaîne YouTube.
                if cleaned_artist.is_empty() || normalize(&cleaned_artist) != normalize(r) {
                    return (r.to_string(), l.to_string());
                }
            }
        }
    }

    if cleaned_artist.eq_ignore_ascii_case("Unknown")
        || cleaned_artist.eq_ignore_ascii_case("Inconnu")
    {
        cleaned_artist.clear();
    }

    (base_title.trim().to_string(), cleaned_artist)
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 3);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

fn cache() -> &'static Mutex<HashMap<String, (Instant, Option<MusicLyrics>)>> {
    static CACHE: OnceLock<Mutex<HashMap<String, (Instant, Option<MusicLyrics>)>>> =
        OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_get(key: &str) -> Option<Option<MusicLyrics>> {
    let Ok(guard) = cache().lock() else {
        return None;
    };
    let (ts, value) = guard.get(key)?;
    let ttl = if value.is_some() { HIT_TTL } else { MISS_TTL };
    if ts.elapsed() < ttl {
        Some(value.clone())
    } else {
        None
    }
}

fn cache_put(key: String, value: Option<MusicLyrics>) {
    let Ok(mut guard) = cache().lock() else {
        return;
    };
    if guard.len() >= CACHE_MAX {
        guard.retain(|_, (ts, v)| {
            let ttl = if v.is_some() { HIT_TTL } else { MISS_TTL };
            ts.elapsed() < ttl
        });
        if guard.len() >= CACHE_MAX {
            if let Some(oldest) = guard
                .iter()
                .min_by_key(|(_, (ts, _))| *ts)
                .map(|(k, _)| k.clone())
            {
                guard.remove(&oldest);
            }
        }
    }
    guard.insert(key, (Instant::now(), value));
}

fn to_music_lyrics(raw: LrclibResponse) -> Option<MusicLyrics> {
    let synced_lyrics = non_empty(raw.synced_lyrics);
    let plain_lyrics = non_empty(raw.plain_lyrics);
    let instrumental = raw.instrumental.unwrap_or(false);
    if synced_lyrics.is_none() && plain_lyrics.is_none() && !instrumental {
        return None;
    }
    Some(MusicLyrics {
        synced_lyrics,
        plain_lyrics,
        track_name: non_empty(raw.track_name),
        artist_name: non_empty(raw.artist_name),
        album_name: non_empty(raw.album_name),
        instrumental,
    })
}

fn pick_best_search_match(
    items: Vec<LrclibResponse>,
    target_secs: Option<f64>,
) -> Option<MusicLyrics> {
    let mut best: Option<(i32, MusicLyrics)> = None;
    for item in items {
        let duration = item.duration;
        let Some(lyrics) = to_music_lyrics(item) else {
            continue;
        };
        let mut score = 0i32;
        if lyrics.synced_lyrics.is_some() {
            score += 100;
        } else if lyrics.plain_lyrics.is_some() {
            score += 40;
        }
        if let (Some(target), Some(actual)) = (target_secs, duration) {
            let diff = (target - actual).abs();
            if diff <= 3.0 {
                score += 30;
            } else if diff <= 10.0 {
                score += 15;
            } else if diff > 35.0 {
                score -= 25;
            }
        }
        if best.as_ref().is_none_or(|(best_score, _)| score > *best_score) {
            best = Some((score, lyrics));
        }
    }
    best.map(|(_, lyrics)| lyrics)
}

fn http_agent() -> ureq::Agent {
    ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(8))
        .user_agent(USER_AGENT)
        .build()
}

fn fetch_exact(
    agent: &ureq::Agent,
    track: &str,
    artist: &str,
    duration_secs: Option<u64>,
) -> Result<Option<MusicLyrics>, String> {
    if track.is_empty() || artist.is_empty() {
        return Ok(None);
    }
    let mut url = format!(
        "{LRCLIB_BASE}/get?track_name={}&artist_name={}",
        percent_encode(track),
        percent_encode(artist),
    );
    if let Some(secs) = duration_secs.filter(|s| *s > 0) {
        url.push_str(&format!("&duration={secs}"));
    }
    match agent.get(&url).call() {
        Ok(resp) => {
            let parsed: LrclibResponse = resp
                .into_json()
                .map_err(|e| format!("Réponse LRCLIB invalide : {e}"))?;
            Ok(to_music_lyrics(parsed))
        }
        Err(ureq::Error::Status(404, _)) => Ok(None),
        Err(e) => Err(format!("LRCLIB indisponible : {e}")),
    }
}

fn fetch_search(
    agent: &ureq::Agent,
    track: &str,
    artist: &str,
    target_secs: Option<f64>,
) -> Result<Option<MusicLyrics>, String> {
    if track.is_empty() {
        return Ok(None);
    }
    let url = if artist.is_empty() {
        format!("{LRCLIB_BASE}/search?q={}", percent_encode(track))
    } else {
        format!(
            "{LRCLIB_BASE}/search?track_name={}&artist_name={}",
            percent_encode(track),
            percent_encode(artist),
        )
    };
    match agent.get(&url).call() {
        Ok(resp) => {
            let items: Vec<LrclibResponse> = resp
                .into_json()
                .map_err(|e| format!("Réponse de recherche LRCLIB invalide : {e}"))?;
            Ok(pick_best_search_match(items, target_secs))
        }
        Err(ureq::Error::Status(404, _)) => Ok(None),
        Err(e) => Err(format!("Recherche LRCLIB indisponible : {e}")),
    }
}

/// Recherche des paroles synchronisées (ou brutes) pour un titre.
pub fn get_lyrics(
    title: &str,
    artist: &str,
    duration_ms: Option<u64>,
) -> Result<Option<MusicLyrics>, String> {
    let (clean_title, clean_artist) = prepare_query(title, artist);
    if clean_title.is_empty() {
        return Ok(None);
    }

    let duration_secs = duration_ms.map(|ms| (ms + 500) / 1000).filter(|s| *s > 0);
    let cache_key = format!(
        "{}|{}|{}",
        normalize(&clean_title),
        normalize(&clean_artist),
        duration_secs.unwrap_or(0) / 5
    );

    if let Some(cached) = cache_get(&cache_key) {
        return Ok(cached);
    }

    let agent = http_agent();
    if let Some(exact) = fetch_exact(&agent, &clean_title, &clean_artist, duration_secs)? {
        cache_put(cache_key, Some(exact.clone()));
        return Ok(Some(exact));
    }

    let target_secs = duration_secs.map(|s| s as f64);
    if let Some(found) = fetch_search(&agent, &clean_title, &clean_artist, target_secs)? {
        cache_put(cache_key, Some(found.clone()));
        return Ok(Some(found));
    }

    // Dernier repli sans nom d'artiste (utile pour certains titres YouTube).
    if !clean_artist.is_empty() {
        if let Some(fallback) = fetch_search(&agent, &clean_title, "", target_secs)? {
            cache_put(cache_key, Some(fallback.clone()));
            return Ok(Some(fallback));
        }
    }

    cache_put(cache_key, None);
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepare_query_extracts_artist_from_youtube_title() {
        let (title, artist) = prepare_query(
            "Daft Punk - Instant Crush (Official Video) [HD]",
            "DaftPunkVEVO",
        );
        assert_eq!(title, "Instant Crush");
        assert_eq!(artist, "Daft Punk");
    }

    #[test]
    fn prepare_query_strips_topic_channel_suffix() {
        let (title, artist) = prepare_query("Midnight City (Remix)", "M83 - Topic");
        assert_eq!(title, "Midnight City");
        assert_eq!(artist, "M83");
    }

    #[test]
    fn pick_best_prefers_synced_and_matching_duration() {
        let items = vec![
            LrclibResponse {
                track_name: Some("Song".to_string()),
                artist_name: Some("Artist".to_string()),
                album_name: None,
                duration: Some(210.0),
                instrumental: Some(false),
                plain_lyrics: Some("Plain words".to_string()),
                synced_lyrics: None,
            },
            LrclibResponse {
                track_name: Some("Song".to_string()),
                artist_name: Some("Artist".to_string()),
                album_name: Some("Album".to_string()),
                duration: Some(205.0),
                instrumental: Some(false),
                plain_lyrics: Some("Plain words".to_string()),
                synced_lyrics: Some("[00:12.00] Synced words".to_string()),
            },
        ];
        let best = pick_best_search_match(items, Some(204.0)).expect("match");
        assert_eq!(best.synced_lyrics.as_deref(), Some("[00:12.00] Synced words"));
        assert_eq!(best.album_name.as_deref(), Some("Album"));
    }
}
