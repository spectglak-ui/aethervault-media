//! Fournisseur YouTube Music natif pour AetherFy.
//!
//! Le client est initialisé paresseusement puis réutilisé : YtMusic conserve
//! son pool HTTP interne, ce qui évite de reconstruire une connexion à chaque
//! recherche. Ce module ne résout PAS les URL de flux audio ; cette responsabilité
//! reste dans le moteur de lecture et son mécanisme de secours yt-dlp.

use std::time::Duration;

use tokio::sync::OnceCell;
use ytmapi_rs::auth::noauth::NoAuthToken;
use ytmapi_rs::common::YoutubeID;
use ytmapi_rs::YtMusic;

use crate::services::music::resolver::{self, Candidate};

const SEARCH_TIMEOUT: Duration = Duration::from_secs(10);

static CLIENT: OnceCell<YtMusic<NoAuthToken>> = OnceCell::const_new();

/// Recherche uniquement des chansons via YouTube Music InnerTube.
/// Les résultats sont convertis vers le modèle déjà utilisé par le résolveur AetherFy.
pub async fn search_songs(query: &str) -> Result<Vec<Candidate>, String> {
    let query = query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }

    tokio::time::timeout(SEARCH_TIMEOUT, async {
        let client = CLIENT
            .get_or_try_init(|| async {
                YtMusic::<NoAuthToken>::new_unauthenticated()
                    .await
                    .map_err(|error| format!("Initialisation de YouTube Music impossible : {error}"))
            })
            .await?;

        let songs = client
            .search_songs(query)
            .await
            .map_err(|error| format!("Recherche YouTube Music impossible : {error}"))?;

        let mut candidates = Vec::with_capacity(songs.len());
        for song in songs {
            let video_id = song.video_id.get_raw().to_string();
            if !resolver::is_youtube_id(&video_id) || song.title.trim().is_empty() {
                continue;
            }

            candidates.push(Candidate {
                video_id,
                title: song.title,
                // La recherche musicale fournit le nom de l'artiste, pas toujours
                // le nom de la chaîne YouTube. Il sert de signal de classement.
                channel: song.artist,
                duration_s: parse_duration_seconds(&song.duration),
            });
        }

        Ok::<Vec<Candidate>, String>(candidates)
    })
    .await
    .map_err(|_| "La recherche YouTube Music a dépassé le délai de 10 secondes.".to_string())?
}

/// Convertit les durées YouTube Music (`m:ss` ou `h:mm:ss`) en secondes.
fn parse_duration_seconds(value: &str) -> Option<i64> {
    let parts: Vec<&str> = value.trim().split(':').collect();
    if !(2..=3).contains(&parts.len()) {
        return None;
    }

    let mut total = 0_i64;
    for (index, part) in parts.iter().enumerate() {
        let component = part.parse::<i64>().ok()?;
        if component < 0 || (index > 0 && component > 59) {
            return None;
        }
        total = total.checked_mul(60)?.checked_add(component)?;
    }
    Some(total)
}

#[cfg(test)]
mod tests {
    use super::parse_duration_seconds;

    #[test]
    fn parse_durees_youtube_music() {
        assert_eq!(parse_duration_seconds("3:45"), Some(225));
        assert_eq!(parse_duration_seconds("1:02:03"), Some(3723));
        assert_eq!(parse_duration_seconds("0:09"), Some(9));
        assert_eq!(parse_duration_seconds("live"), None);
        assert_eq!(parse_duration_seconds("1:75"), None);
    }
}
