//! Fournisseur en ligne TMDB (Étape 7) : enrichit les Titres (synopsis,
//! genres, studios, casting, réalisateurs, affiche/bannière, tmdb_id/
//! imdb_id) par recherche nom+année+nature puis fiche détaillée — même
//! modèle que Jellyfin (TMDB ID + IMDb ID).
//!
//! Choix d'architecture (validé) : l'enrichissement est une PASSE dédiée
//! (`enrich_library`) chaînée après l'appariement local, plutôt qu'un
//! second fournisseur dans `MetadataService::new` — elle couvre d'un seul
//! mécanisme les fichiers nouvellement appariés ET le catalogue existant,
//! sans toucher au trait `MetadataProvider` ni à `match_library`.
//!
//! Images téléchargées dans `<data_dir>/metadata/tmdb/` (chemins locaux
//! stockés en base — jamais d'URL morte hors-ligne, cohérent doc §9).
//! Best-effort + throttle 250 ms/titre : une erreur réseau ou un titre
//! introuvable ne bloque jamais la chaîne de scan.
//!
//! 0.5.4 : correctif « TMDB injoignable sans VPN » — résolveur IPv4
//! strict + agent HTTP partagé (timeout de connexion court). Sur certaines
//! box/FAI, la route IPv6 vers les API TMDB est un trou noir : chaque
//! requête attendait son timeout puis échouait ; en VPN (tunnel IPv4)
//! tout passait. Forcer IPv4 au niveau du résolveur règle le problème
//! sans toucher au reste de la pile.
//!
//! 0.8.1 (patch 62) : VIGNETTES D'ÉPISODES EN LIGNE. L'appel saison
//! (`/tv/{id}/season/{n}`) renvoie TOUS les épisodes avec leur `still_path`
//! — une requête HTTP par saison au lieu d'une instance mpv par épisode,
//! et ZÉRO octet lu sur le disque des médias (le HDD externe ne travaille
//! plus du tout pour les vignettes). Bonus dans la même requête : vrai
//! titre, synopsis et durée de chaque épisode (`fill_tmdb_details` ne
//! remplit que ce qui est encore vide).
//!
//! Les épisodes que TMDB n'illustre pas (couverture inégale, animes dont
//! le découpage en saisons diffère du nommage des fichiers, films
//! compilations) sont laissés au secours local PARESSEUX, déclenché à
//! l'ouverture de la page de la Saison — jamais en lot au scan.

use crate::db::repositories::{
    episode_repository, library_repository, settings_repository, title_repository,
};
use crate::db::DbPool;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::net::{SocketAddr, ToSocketAddrs};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};
use ureq::{Agent, AgentBuilder, Resolver};

const API_BASE: &str = "https://api.themoviedb.org/3";
const IMG_BASE: &str = "https://image.tmdb.org/t/p";

/// Intervalle minimal entre deux titres — respecte la limite de débit
/// TMDB sans nécessiter de file complexe.
const THROTTLE: Duration = Duration::from_millis(250);

/// 0.5.4 : résolveur IPv4 strict. `netloc` arrive au format `host:port`
/// (ex. `api.themoviedb.org:443`) ; on ne garde que les adresses A (IPv4),
/// jamais les AAAA (IPv6) qui pendent sur les routes cassées de certaines
/// box.
struct Ipv4OnlyResolver;

impl Resolver for Ipv4OnlyResolver {
    fn resolve(&self, netloc: &str) -> std::io::Result<Vec<SocketAddr>> {
        let addrs: Vec<SocketAddr> = netloc
            .to_socket_addrs()?
            .filter(|a: &SocketAddr| a.is_ipv4())
            .collect();
        if addrs.is_empty() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::AddrNotAvailable,
                format!("aucune adresse IPv4 pour {netloc}"),
            ));
        }
        log::debug!("[tmdb] résolution IPv4 : {netloc} -> {} adresse(s)", addrs.len());
        Ok(addrs)
    }
}

/// 0.5.4 : agent HTTP partagé — résolveur IPv4 + timeout de connexion
/// court (8 s) pour échouer vite au lieu de pendre sur une route morte.
fn http_agent() -> &'static Agent {
    static AGENT: OnceLock<Agent> = OnceLock::new();
    AGENT.get_or_init(|| {
        AgentBuilder::new()
            .resolver(Ipv4OnlyResolver)
            .timeout_connect(Duration::from_secs(8))
            .build()
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetadataSettings {
    pub api_key: String,
    pub language: String,
    pub auto_enrich: bool,
}

pub fn load_settings(conn: &rusqlite::Connection) -> MetadataSettings {
    MetadataSettings {
        api_key: settings_repository::get(conn, "tmdb_api_key")
            .ok()
            .flatten()
            .unwrap_or_default(),
        language: settings_repository::get(conn, "tmdb_language")
            .ok()
            .flatten()
            .unwrap_or_else(|| "fr-FR".to_string()),
        auto_enrich: settings_repository::get(conn, "tmdb_auto_enrich")
            .ok()
            .flatten()
            .map(|v| v == "1")
            .unwrap_or(true),
    }
}

pub fn save_settings(
    conn: &rusqlite::Connection,
    settings: &MetadataSettings,
) -> Result<(), String> {
    settings_repository::set(conn, "tmdb_api_key", &settings.api_key).map_err(|e| e.to_string())?;
    settings_repository::set(conn, "tmdb_language", &settings.language)
        .map_err(|e| e.to_string())?;
    settings_repository::set(
        conn,
        "tmdb_auto_enrich",
        if settings.auto_enrich { "1" } else { "0" },
    )
    .map_err(|e| e.to_string())
}

/// Encodage percent minimal (requêtes de recherche) — évite d'ajouter un
/// crate `urlencoding` pour dix lignes.
fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            b' ' => out.push('+'),
            other => out.push_str(&format!("%{other:02X}")),
        }
    }
    out
}

fn get_json(url: &str) -> Option<serde_json::Value> {
    log::debug!("[tmdb] GET {url}");
    // 0.5.4 : agent IPv4 + User-Agent explicite (certaines box/proxies
    // filtrent les requêtes sans UA identifiable).
    let resp = match http_agent()
        .get(url)
        .set("User-Agent", "AetherVaultMedia/0.5 (+tmdb)")
        .timeout(Duration::from_secs(10))
        .call()
    {
        Ok(r) => r,
        Err(e) => {
            log::warn!("[tmdb] erreur réseau pour {url} : {e:?}");
            return None;
        }
    };
    if resp.status() != 200 {
        log::warn!("[tmdb] statut HTTP {} pour {url}", resp.status());
        return None;
    }
    let mut body = String::new();
    if let Err(e) = resp.into_reader().read_to_string(&mut body) {
        log::warn!("[tmdb] lecture corps impossible pour {url} : {e:?}");
        return None;
    }
    match serde_json::from_str(&body) {
        Ok(v) => Some(v),
        Err(e) => {
            log::warn!(
                "[tmdb] JSON invalide pour {url} : {e:?} — corps : {}",
                &body[..body.len().min(200)]
            );
            None
        }
    }
}

pub fn download_image_overwrite(url: &str, dest: &std::path::Path) -> Result<(), String> {
    let resp = http_agent()
        .get(url)
        .set("User-Agent", "AetherVaultMedia/0.5 (+tmdb)")
        .timeout(Duration::from_secs(15))
        .call()
        .map_err(|e| format!("Téléchargement image TMDB impossible : {e}"))?;
    if resp.status() != 200 {
        return Err(format!("Statut HTTP {} lors du téléchargement de l'image.", resp.status()));
    }
    let mut bytes = Vec::new();
    resp.into_reader()
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Lecture de l'image impossible : {e}"))?;
    if bytes.is_empty() {
        return Err("L'image renvoyée par TMDB est vide.".to_string());
    }
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Création du dossier d'images impossible : {e}"))?;
    }
    std::fs::write(dest, bytes).map_err(|e| format!("Écriture de l'image impossible : {e}"))
}

fn download_image(url: &str, dest: &std::path::Path) -> Option<()> {
    if dest.exists() {
        return Some(());
    }
    download_image_overwrite(url, dest).ok()
}

pub struct TmdbClient {
    pub api_key: String,
    pub lang: String,
}

/// FONCTIONNALITÉ (correction manuelle de correspondance TMDB) : un
/// candidat de résultat de recherche, pour affichage dans un sélecteur
/// visuel — l'affiche pointe vers TMDB directement (pas de
/// téléchargement local tant que l'utilisateur n'a pas choisi ce
/// candidat ; voir `apply_match`, qui rapatrie l'image en local via
/// `fetch_details` une fois la correspondance confirmée).
#[derive(Debug, Clone, Serialize)]
pub struct TmdbSearchCandidate {
    pub tmdb_id: i64,
    pub name: String,
    pub year: Option<i32>,
    pub overview: Option<String>,
    pub poster_url: Option<String>,
}

pub struct TmdbDetails {
    pub description: Option<String>,
    pub rating: Option<f64>,
    pub genres: Vec<String>,
    pub studios: Vec<String>,
    pub cast: Vec<(String, Option<String>)>,
    pub directors: Vec<String>,
    pub poster_path: Option<String>,
    pub banner_path: Option<String>,
    pub imdb_id: Option<String>,
    /// Saga TMDB du film (`belongs_to_collection`) : (id, nom). Toujours
    /// `None` pour une série.
    pub saga: Option<(i64, String)>,
}

/// Extrait `belongs_to_collection` d'une fiche film TMDB.
fn parse_saga(v: &serde_json::Value) -> Option<(i64, String)> {
    let collection = v.get("belongs_to_collection")?;
    if collection.is_null() {
        return None;
    }
    let id = collection.get("id")?.as_i64()?;
    let name = collection.get("name")?.as_str()?.trim().to_string();
    if name.is_empty() {
        return None;
    }
    Some((id, name))
}

impl TmdbClient {
    fn url(&self, path: &str, extra: &str, lang: &str) -> String {
        format!("{API_BASE}{path}?api_key={}&language={lang}{extra}", self.api_key)
    }

    /// Recherche par nom (+ année si connue) ; renvoie le TMDB ID du
    /// meilleur candidat (nom exact insensible à la casse sinon premier
    /// résultat).
    pub fn search_title(&self, kind: &str, query: &str, year: Option<i32>) -> Option<i64> {
        let path = if kind == "movie" {
            "/search/movie"
        } else {
            "/search/tv"
        };
        let year_param = match year {
            Some(y) => {
                if kind == "movie" {
                    format!("&year={y}")
                } else {
                    format!("&first_air_date_year={y}")
                }
            }
            None => String::new(),
        };
        let v = get_json(&self.url(
            path,
            &format!("&query={}{}", url_encode(query), year_param),
            &self.lang,
        ))?;
        let results = v.get("results")?.as_array()?;
        let pick = results
            .iter()
            .find(|r| {
                let rn = r
                    .get("title")
                    .or_else(|| r.get("name"))
                    .and_then(|n| n.as_str())
                    .unwrap_or_default();
                rn.eq_ignore_ascii_case(query)
            })
            .or_else(|| results.first());
        pick.and_then(|r| r.get("id").and_then(|i| i.as_i64()))
    }

    /// FONCTIONNALITÉ (correction manuelle) : jusqu'à 6 candidats pour un
    /// ré-appariement manuel — contrairement à `search_title` (qui ne
    /// renvoie qu'un seul ID "meilleure estimation", utilisé par
    /// l'enrichissement automatique), celle-ci renvoie plusieurs
    /// résultats pour que l'utilisateur choisisse visuellement le bon
    /// (cas d'une mauvaise source obtenue durant le scan).
    pub fn search_candidates(&self, kind: &str, query: &str) -> Vec<TmdbSearchCandidate> {
        let path = if kind == "movie" {
            "/search/movie"
        } else {
            "/search/tv"
        };
        let Some(v) = get_json(&self.url(path, &format!("&query={}", url_encode(query)), &self.lang))
        else {
            return Vec::new();
        };
        let Some(results) = v.get("results").and_then(|r| r.as_array()) else {
            return Vec::new();
        };
        results
            .iter()
            .take(6)
            .filter_map(|r| {
                let tmdb_id = r.get("id")?.as_i64()?;
                let name = r
                    .get("title")
                    .or_else(|| r.get("name"))
                    .and_then(|n| n.as_str())?
                    .to_string();
                let date = r
                    .get("release_date")
                    .or_else(|| r.get("first_air_date"))
                    .and_then(|d| d.as_str())
                    .unwrap_or_default();
                let year = date.get(0..4).and_then(|y| y.parse::<i32>().ok());
                let overview = r
                    .get("overview")
                    .and_then(|o| o.as_str())
                    .filter(|s| !s.is_empty())
                    .map(String::from);
                let poster_url = r
                    .get("poster_path")
                    .and_then(|p| p.as_str())
                    .map(|p| format!("{IMG_BASE}/w200{p}"));
                Some(TmdbSearchCandidate { tmdb_id, name, year, overview, poster_url })
            })
            .collect()
    }

    /// FONCTIONNALITÉ (correction manuelle) : applique une correspondance
    /// TMDB — recherche automatique (`enrich_library`) OU choix manuel
    /// (`commands::title::rematch_title_tmdb`) — à un Titre : télécharge
    /// la fiche détaillée, réinitialise les associations précédentes
    /// (genres/studios/casting — voir
    /// `title_repository::clear_provider_associations`) puis les
    /// reconstruit, et enregistre `tmdb_id`/`imdb_id`. Factorisée hors de
    /// la boucle `enrich_library` pour n'avoir qu'un seul endroit où
    /// cette séquence est écrite.
    pub fn apply_match(
        &self,
        conn: &rusqlite::Connection,
        title_id: i64,
        kind: &str,
        tmdb_id: i64,
        data_dir: &str,
    ) -> Result<(), String> {
        let details = self
            .fetch_details(kind, tmdb_id, data_dir)
            .ok_or_else(|| "Fiche TMDB introuvable ou inaccessible.".to_string())?;
        title_repository::clear_provider_associations(conn, title_id).map_err(|e| e.to_string())?;
        title_repository::apply_metadata(
            conn,
            title_id,
            details.description.as_deref(),
            None,
            details.rating,
            details.poster_path.as_deref(),
            details.banner_path.as_deref(),
            "tmdb",
        )
        .map_err(|e| e.to_string())?;
        for genre in &details.genres {
            title_repository::attach_genre(conn, title_id, genre).map_err(|e| e.to_string())?;
        }
        for studio in &details.studios {
            title_repository::attach_studio(conn, title_id, studio).map_err(|e| e.to_string())?;
        }
        for (index, (name, character)) in details.cast.iter().enumerate() {
            title_repository::attach_credit(conn, title_id, name, "actor", character.as_deref(), index as i64)
                .map_err(|e| e.to_string())?;
        }
        for (index, name) in details.directors.iter().enumerate() {
            title_repository::attach_credit(conn, title_id, name, "director", None, index as i64)
                .map_err(|e| e.to_string())?;
        }
        title_repository::set_saga(
            conn,
            title_id,
            details.saga.as_ref().map(|(id, name)| (*id, name.as_str())),
        )
        .map_err(|e| e.to_string())?;
        title_repository::set_online_ids(conn, title_id, tmdb_id, details.imdb_id.as_deref())
            .map_err(|e| e.to_string())
    }

    /// Saga d'un film déjà enrichi, SANS retélécharger fiche ni images.
    /// `None` = échec réseau (on réessaiera) ; `Some(None)` = le film
    /// n'appartient à aucune saga.
    pub fn fetch_saga(&self, tmdb_id: i64) -> Option<Option<(i64, String)>> {
        let v = get_json(&self.url(&format!("/movie/{tmdb_id}"), "", &self.lang))?;
        Some(parse_saga(&v))
    }

    /// Fiche détaillée + crédits + IDs externes ; images téléchargées en
    /// local. Repli `en-US` pour le synopsis si le français est vide.
    pub fn fetch_details(&self, kind: &str, tmdb_id: i64, data_dir: &str) -> Option<TmdbDetails> {
        let path = if kind == "movie" {
            format!("/movie/{tmdb_id}")
        } else {
            format!("/tv/{tmdb_id}")
        };
        let v = get_json(&self.url(
            &path,
            "&append_to_response=credits,external_ids",
            &self.lang,
        ))?;
        let mut overview = v
            .get("overview")
            .and_then(|x| x.as_str())
            .unwrap_or_default()
            .to_string();
        let rating = v.get("vote_average").and_then(|x| x.as_f64());
        if overview.is_empty() && self.lang != "en-US" {
            if let Some(en) = get_json(&self.url(&path, "", "en-US")) {
                overview = en
                    .get("overview")
                    .and_then(|x| x.as_str())
                    .unwrap_or_default()
                    .to_string();
            }
        }
        let names = |key: &str| -> Vec<String> {
            v.get(key)
                .and_then(|g| g.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|g| g.get("name").and_then(|n| n.as_str()).map(String::from))
                        .collect()
                })
                .unwrap_or_default()
        };
        let genres = names("genres");
        let studios = names(if kind == "movie" {
            "production_companies"
        } else {
            "networks"
        });
        let (cast, directors) = v
            .get("credits")
            .map(|credits| {
                let cast: Vec<(String, Option<String>)> = credits
                    .get("cast")
                    .and_then(|c| c.as_array())
                    .map(|arr| {
                        arr.iter()
                            .take(10)
                            .filter_map(|p| {
                                let n = p.get("name")?.as_str()?.to_string();
                                let c = p
                                    .get("character")
                                    .and_then(|c| c.as_str())
                                    .map(String::from);
                                Some((n, c))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let directors: Vec<String> = credits
                    .get("crew")
                    .and_then(|c| c.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter(|p| p.get("job").and_then(|j| j.as_str()) == Some("Director"))
                            .filter_map(|p| p.get("name").and_then(|n| n.as_str()).map(String::from))
                            .collect()
                    })
                    .unwrap_or_default();
                (cast, directors)
            })
            .unwrap_or_default();
        let saga = if kind == "movie" { parse_saga(&v) } else { None };
        let imdb_id = v
            .get("external_ids")
            .and_then(|e| e.get("imdb_id"))
            .and_then(|i| i.as_str())
            .map(String::from);
        let img_dir = std::path::Path::new(data_dir).join("metadata").join("tmdb");
        let poster_path = v.get("poster_path").and_then(|p| p.as_str()).and_then(|p| {
            let dest = img_dir.join(format!("{tmdb_id}_poster.jpg"));
            download_image(&format!("{IMG_BASE}/w500{p}"), &dest)
                .map(|()| dest.to_string_lossy().to_string())
        });
        let banner_path = v.get("backdrop_path").and_then(|p| p.as_str()).and_then(|p| {
            let dest = img_dir.join(format!("{tmdb_id}_backdrop.jpg"));
            download_image(&format!("{IMG_BASE}/w1280{p}"), &dest)
                .map(|()| dest.to_string_lossy().to_string())
        });
        Some(TmdbDetails {
            description: if overview.is_empty() {
                None
            } else {
                Some(overview)
            },
            rating,
            genres,
            studios,
            cast,
            directors,
            poster_path,
            banner_path,
            imdb_id,
            saga,
        })
    }

    /// 0.6.0 : crédits d'un titre (12 premiers acteurs) avec photos de
    /// profil téléchargées en local (cache naturel : `download_image`
    /// ignore les fichiers déjà présents).
    pub fn fetch_title_cast(&self, kind: &str, tmdb_id: i64, data_dir: &str) -> Vec<TmdbCreditPerson> {
        let path = if kind == "movie" {
            format!("/movie/{tmdb_id}/credits")
        } else {
            format!("/tv/{tmdb_id}/credits")
        };
        let Some(v) = get_json(&self.url(&path, "", &self.lang)) else {
            return Vec::new();
        };
        let Some(cast) = v.get("cast").and_then(|c| c.as_array()) else {
            return Vec::new();
        };
        let img_dir = std::path::Path::new(data_dir).join("metadata").join("tmdb");
        let mut out = Vec::new();
        for p in cast.iter().take(12) {
            let Some(id) = p.get("id").and_then(|i| i.as_i64()) else { continue };
            let name = p
                .get("name")
                .and_then(|n| n.as_str())
                .unwrap_or_default()
                .to_string();
            if name.is_empty() {
                continue;
            }
            let character = p.get("character").and_then(|c| c.as_str()).map(String::from);
            let profile_path = p.get("profile_path").and_then(|pp| pp.as_str()).and_then(|pp| {
                let dest = img_dir.join(format!("person_{id}.jpg"));
                download_image(&format!("{IMG_BASE}/w300{pp}"), &dest)
                    .map(|()| dest.to_string_lossy().to_string())
            });
            out.push(TmdbCreditPerson { person_id: id, name, character, profile_path });
        }
        out
    }

    /// 0.8.1 (patch 62) : TOUS les épisodes d'une Saison en UNE requête
    /// (`/tv/{id}/season/{n}`). C'est le cœur du gain : une requête HTTP par
    /// saison au lieu d'une instance mpv par épisode, et zéro octet lu sur
    /// le disque des médias.
    ///
    /// Repli `en-US` UNIQUEMENT si aucun synopsis n'est disponible dans la
    /// langue du profil (les synopsis d'épisodes sont souvent non traduits) :
    /// au plus une requête supplémentaire par saison, et les noms déjà
    /// obtenus en français sont conservés.
    pub fn fetch_season_episodes(&self, tmdb_id: i64, season_number: i64) -> Vec<TmdbEpisode> {
        let path = format!("/tv/{tmdb_id}/season/{season_number}");
        fn parse(v: &serde_json::Value) -> Vec<TmdbEpisode> {
            let Some(episodes) = v.get("episodes").and_then(|e| e.as_array()) else {
                return Vec::new();
            };
            episodes
                .iter()
                .filter_map(|e| {
                    let episode_number = e.get("episode_number")?.as_i64()?;
                    let text = |key: &str| -> Option<String> {
                        e.get(key)
                            .and_then(|v| v.as_str())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(String::from)
                    };
                    Some(TmdbEpisode {
                        episode_number,
                        name: text("name"),
                        overview: text("overview"),
                        runtime: e.get("runtime").and_then(|r| r.as_i64()).filter(|r| *r > 0),
                        still_path: text("still_path"),
                    })
                })
                .collect()
        }
        let Some(v) = get_json(&self.url(&path, "", &self.lang)) else {
            return Vec::new();
        };
        let mut out = parse(&v);
        if !out.is_empty() && self.lang != "en-US" && out.iter().all(|e| e.overview.is_none()) {
            if let Some(en) = get_json(&self.url(&path, "", "en-US")) {
                let english: std::collections::HashMap<i64, Option<String>> = parse(&en)
                    .into_iter()
                    .map(|e| (e.episode_number, e.overview))
                    .collect();
                for local in out.iter_mut() {
                    if let Some(Some(overview)) = english.get(&local.episode_number) {
                        local.overview = Some(overview.clone());
                    }
                }
            }
        }
        out
    }

    /// 0.6.0 : fiche personne (nom, biographie avec repli en-US, photo
    /// de profil locale).
    pub fn fetch_person(&self, person_id: i64, data_dir: &str) -> Option<TmdbPerson> {
        let path = format!("/person/{person_id}");
        let v = get_json(&self.url(&path, "", &self.lang))?;
        let name = v.get("name").and_then(|n| n.as_str())?.to_string();
        let bio = |lang: &str| -> Option<String> {
            get_json(&self.url(&path, "", lang))
                .and_then(|j| j.get("biography").and_then(|b| b.as_str()).map(String::from))
                .filter(|s| !s.trim().is_empty())
        };
        let biography = bio(&self.lang).or_else(|| {
            if self.lang != "en-US" {
                bio("en-US")
            } else {
                None
            }
        });
        let profile_path = v.get("profile_path").and_then(|pp| pp.as_str()).and_then(|pp| {
            let dest = std::path::Path::new(data_dir)
                .join("metadata")
                .join("tmdb")
                .join(format!("person_{person_id}.jpg"));
            download_image(&format!("{IMG_BASE}/w300{pp}"), &dest)
                .map(|()| dest.to_string_lossy().to_string())
        });
        Some(TmdbPerson { name, biography, profile_path })
    }

    /// 0.6.0 : filmographie TMDB (combined_credits) → (tmdb_id, media_type)
    /// dédupliquée, pour intersection avec les titres possédés.
    pub fn fetch_person_credits(&self, person_id: i64) -> Vec<(i64, String)> {
        let Some(v) = get_json(&self.url(
            &format!("/person/{person_id}/combined_credits"),
            "",
            &self.lang,
        )) else {
            return Vec::new();
        };
        let mut out: Vec<(i64, String)> = Vec::new();
        for key in ["cast", "crew"] {
            let Some(list) = v.get(key).and_then(|c| c.as_array()) else { continue };
            for c in list {
                let Some(id) = c.get("id").and_then(|i| i.as_i64()) else { continue };
                let media = c
                    .get("media_type")
                    .and_then(|m| m.as_str())
                    .unwrap_or("movie")
                    .to_string();
                if !out.iter().any(|(oid, _)| *oid == id) {
                    out.push((id, media));
                }
            }
        }
        out
    }

    /// Bande-annonce officielle (0.3.0) : endpoint TMDB « videos » —
    /// retourne TOUTES les vidéos YouTube disponibles (triées par priorité :
    /// Trailer officiel > Trailer > autres vidéos) — le frontend essaiera
    /// la première, puis la suivante en cas d'erreur (fallback automatique).
    /// ⚠️ L'endpoint « videos » FILTRE par langue : repli en-US si aucun
    /// résultat dans la langue du profil (catalogue le plus complet).
    pub fn fetch_trailer_keys(&self, kind: &str, tmdb_id: i64) -> Vec<String> {
        let path = if kind == "movie" {
            format!("/movie/{tmdb_id}/videos")
        } else {
            format!("/tv/{tmdb_id}/videos")
        };
        fn extract_keys(v: &serde_json::Value) -> Vec<String> {
            let Some(results) = v.get("results").and_then(|r| r.as_array()) else {
                return Vec::new();
            };
            let is_youtube =
                |r: &serde_json::Value| r.get("site").and_then(|s| s.as_str()) == Some("YouTube");
            let mut official_trailers = Vec::new();
            let mut trailers = Vec::new();
            let mut others = Vec::new();
            for r in results {
                if !is_youtube(r) {
                    continue;
                }
                let Some(key) = r.get("key").and_then(|k| k.as_str()).map(String::from) else {
                    continue;
                };
                let is_trailer = r.get("type").and_then(|t| t.as_str()) == Some("Trailer");
                let is_official = r.get("official").and_then(|o| o.as_bool()).unwrap_or(false);
                if is_trailer && is_official {
                    official_trailers.push(key);
                } else if is_trailer {
                    trailers.push(key);
                } else {
                    others.push(key);
                }
            }
            let mut keys = Vec::new();
            keys.extend(official_trailers);
            keys.extend(trailers);
            keys.extend(others);
            keys
        }
        let first = get_json(&self.url(&path, "", &self.lang));
        let keys = first.as_ref().map(extract_keys).unwrap_or_default();
        if !keys.is_empty() {
            return keys;
        }
        if self.lang != "en-US" {
            let fallback = get_json(&self.url(&path, "", "en-US"));
            return fallback.map(|v| extract_keys(&v)).unwrap_or_default();
        }
        Vec::new()
    }

    /// Liste les affiches disponibles sur TMDB pour ce média (`/images`),
    /// triées par langue du profil, puis sans texte (`null`), puis `en`.
    pub fn fetch_poster_options(&self, kind: &str, tmdb_id: i64) -> Vec<TmdbPosterOption> {
        let path = if kind == "movie" {
            format!("/movie/{tmdb_id}/images")
        } else {
            format!("/tv/{tmdb_id}/images")
        };
        let profile_short = self.lang.split('-').next().unwrap_or("fr");
        let mut langs = vec![profile_short, "fr", "en", "null"];
        langs.dedup();
        let include = langs.join(",");
        let url = format!(
            "{API_BASE}{path}?api_key={}&include_image_language={include}",
            self.api_key
        );
        let Some(v) = get_json(&url) else {
            return Vec::new();
        };
        let Some(posters) = v.get("posters").and_then(|p| p.as_array()) else {
            return Vec::new();
        };
        let mut seen = std::collections::HashSet::new();
        let mut items: Vec<(u8, f64, TmdbPosterOption)> = Vec::new();
        for p in posters {
            let Some(file_path) = p.get("file_path").and_then(|s| s.as_str()) else {
                continue;
            };
            if !file_path.starts_with('/') || !seen.insert(file_path.to_string()) {
                continue;
            }
            let lang = p
                .get("iso_639_1")
                .and_then(|s| s.as_str())
                .map(|s| s.to_string());
            let lang_rank = match lang.as_deref() {
                Some(l) if l.eq_ignore_ascii_case(profile_short) => 0,
                None => 1,
                Some("en") => 2,
                _ => 3,
            };
            let vote_average = p.get("vote_average").and_then(|n| n.as_f64());
            let vote_count = p.get("vote_count").and_then(|n| n.as_f64()).unwrap_or(0.0);
            let score = vote_average.unwrap_or(0.0) * 100.0 + vote_count.min(100.0);
            items.push((
                lang_rank,
                score,
                TmdbPosterOption {
                    file_path: file_path.to_string(),
                    thumb_url: format!("{IMG_BASE}/w342{file_path}"),
                    full_url: format!("{IMG_BASE}/w780{file_path}"),
                    lang,
                    width: p.get("width").and_then(|n| n.as_i64()),
                    height: p.get("height").and_then(|n| n.as_i64()),
                    vote_average,
                },
            ));
        }
        items.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| b.1.total_cmp(&a.1))
        });
        items.into_iter().take(36).map(|(_, _, opt)| opt).collect()
    }

    /// Liste toutes les vidéos YouTube TMDB (langue du profil + en-US) pour
    /// permettre à l'utilisateur de choisir sa bande-annonce préférée.
    pub fn fetch_trailer_options(&self, kind: &str, tmdb_id: i64) -> Vec<TmdbTrailerOption> {
        let path = if kind == "movie" {
            format!("/movie/{tmdb_id}/videos")
        } else {
            format!("/tv/{tmdb_id}/videos")
        };
        let mut req_langs = vec![self.lang.as_str()];
        if self.lang != "en-US" {
            req_langs.push("en-US");
        }
        let mut seen = std::collections::HashSet::new();
        let mut ranked: Vec<(u8, usize, TmdbTrailerOption)> = Vec::new();
        for (lang_idx, lang) in req_langs.iter().enumerate() {
            let Some(v) = get_json(&self.url(&path, "", lang)) else {
                continue;
            };
            let Some(results) = v.get("results").and_then(|r| r.as_array()) else {
                continue;
            };
            for r in results {
                if r.get("site").and_then(|s| s.as_str()) != Some("YouTube") {
                    continue;
                }
                let Some(key) = r.get("key").and_then(|k| k.as_str()) else {
                    continue;
                };
                if !seen.insert(key.to_string()) {
                    continue;
                }
                let video_type = r
                    .get("type")
                    .and_then(|t| t.as_str())
                    .unwrap_or("Video")
                    .to_string();
                let official = r.get("official").and_then(|o| o.as_bool()).unwrap_or(false);
                let name = r
                    .get("name")
                    .and_then(|n| n.as_str())
                    .unwrap_or(&video_type)
                    .to_string();
                let vid_lang = r
                    .get("iso_639_1")
                    .and_then(|l| l.as_str())
                    .map(|l| l.to_string());
                let type_rank = match (video_type.as_str(), official) {
                    ("Trailer", true) => 0,
                    ("Trailer", false) => 1,
                    ("Teaser", true) => 2,
                    ("Teaser", false) => 3,
                    _ => 4,
                };
                ranked.push((
                    type_rank,
                    lang_idx,
                    TmdbTrailerOption {
                        key: key.to_string(),
                        name,
                        video_type,
                        official,
                        lang: vid_lang,
                    },
                ));
            }
        }
        ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        ranked.into_iter().map(|(_, _, opt)| opt).collect()
    }
}

/// Option d'affiche TMDB sélectionnable manuellement sur une fiche Titre.
#[derive(Debug, Clone, serde::Serialize)]
pub struct TmdbPosterOption {
    pub file_path: String,
    pub thumb_url: String,
    pub full_url: String,
    pub lang: Option<String>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub vote_average: Option<f64>,
}

/// Option de bande-annonce YouTube renvoyée par TMDB pour sélection manuelle.
#[derive(Debug, Clone, serde::Serialize)]
pub struct TmdbTrailerOption {
    pub key: String,
    pub name: String,
    pub video_type: String,
    pub official: bool,
    pub lang: Option<String>,
}

/// 0.6.0 : personne TMDB (fiche + photo téléchargée en local).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct TmdbPerson {
    pub name: String,
    pub biography: Option<String>,
    pub profile_path: Option<String>,
}

/// 0.6.0 : acteur d'un titre (crédits TMDB) avec photo locale.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct TmdbCreditPerson {
    pub person_id: i64,
    pub name: String,
    pub character: Option<String>,
    pub profile_path: Option<String>,
}

/// 0.8.1 (patch 62) : taille des images d'épisodes demandées au CDN.
/// Tailles disponibles pour les « stills » : w92, w185, w300, original.
/// `w300` (~15-25 Ko) suffit aux miniatures de lignes d'épisodes ; passer à
/// `original` pour des vignettes plein écran (200 Ko à 2 Mo par image à
/// télécharger, puis redimensionnement à faire côté client).
const EPISODE_STILL_SIZE: &str = "w300";

/// 0.8.1 (patch 62) : épisode d'une Saison TMDB. `still_path` est l'image
/// 16:9 de l'épisode (chemin relatif au CDN images) ; `None` = TMDB n'a pas
/// d'image pour cet épisode — couverture inégale, surtout sur les animes
/// dont le découpage en saisons diffère du nommage des fichiers. Ces
/// épisodes basculent sur le secours local à l'ouverture de la Saison.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TmdbEpisode {
    pub episode_number: i64,
    pub name: Option<String>,
    pub overview: Option<String>,
    pub runtime: Option<i64>,
    pub still_path: Option<String>,
}

/// Passe d'enrichissement TMDB d'une bibliothèque (Étape 7) : tous les
/// Titres de sa catégorie sans `tmdb_id`. Chaînée après l'appariement
/// (commands::library), best-effort, throttlée, avec progression
/// `library:scan-progress` phase "tmdb".
pub fn enrich_library(app: &AppHandle, pool: &DbPool, data_dir: &str, library_id: i64) {
    let Ok(conn) = pool.get() else { return };
    let settings = load_settings(&conn);
    if !settings.auto_enrich || settings.api_key.is_empty() {
        log::info!("[tmdb] enrichissement sauté (clé absente ou option désactivée).");
        return;
    }
    let category_id = match library_repository::get(&conn, library_id) {
        Ok(Some(library)) => match library.category_id {
            Some(id) => id,
            None => return,
        },
        _ => return,
    };
    let titles = match title_repository::list_missing_tmdb_by_category(&conn, category_id) {
        Ok(titles) => titles,
        Err(e) => {
            log::error!("[tmdb] lecture des titres à enrichir impossible : {e}");
            return;
        }
    };
    if titles.is_empty() {
        return;
    }
    log::info!(
        "[tmdb] bibliothèque {library_id} : {} titre(s) à enrichir.",
        titles.len()
    );
    let client = TmdbClient {
        api_key: settings.api_key,
        lang: settings.language,
    };
    let total = titles.len() as u64;
    let mut processed: u64 = 0;
    let mut enriched = 0u32;
    let mut failed = 0u32;
    let mut last_emit: Option<Instant> = None;
    for title in titles {
        let now = Instant::now();
        if last_emit
            .map(|previous| now.duration_since(previous) >= Duration::from_millis(150))
            .unwrap_or(true)
        {
            last_emit = Some(now);
            let _ = app.emit(
                "library:scan-progress",
                serde_json::json!({
                    "library_id": library_id,
                    "phase": "tmdb",
                    "processed": processed,
                    "total": total,
                    "current": title.name,
                }),
            );
        }
        // 0.6.1 : la séquence "télécharger la fiche + persister
        // genres/studios/casting/affiche + tmdb_id/imdb_id" est
        // désormais factorisée dans `TmdbClient::apply_match`, partagée
        // avec le ré-appariement manuel (correction d'une mauvaise
        // source — voir `commands::title::rematch_title_tmdb`).
        let result = client
            .search_title(&title.kind, &title.name, title.year.map(|y| y as i32))
            .and_then(|tmdb_id| {
                client
                    .apply_match(&conn, title.id, &title.kind, tmdb_id, data_dir)
                    .ok()
                    .map(|()| tmdb_id)
            });
        match result {
            Some(_) => enriched += 1,
            None => failed += 1,
        }
        processed += 1;
        std::thread::sleep(THROTTLE);
    }
    let _ = app.emit(
        "library:scan-progress",
        serde_json::json!({
            "library_id": library_id,
            "phase": "tmdb",
            "processed": processed,
            "total": total,
            "current": "",
        }),
    );
    log::info!(
        "[tmdb] bibliothèque {library_id} : {enriched} titre(s) enrichi(s), {failed} échec(s)."
    );
}

/// 0.8.1 (patch 62) : illustre UNE Saison depuis TMDB. `targets` est la
/// liste `(episode_id, episode_number)` des épisodes encore sans vignette.
/// Une seule requête HTTP pour toute la saison, puis téléchargement des
/// images dans `dir` (créé par `download_image`).
///
/// Bonus dans la même requête : vrais titre, synopsis et durée des épisodes
/// (`fill_tmdb_details` ne remplit que ce qui est encore vide — une saisie
/// utilisateur ou un fournisseur local n'est jamais écrasé).
///
/// Partagée par la passe en lot (`enrich_episode_stills`) et par la passe
/// paresseuse d'une Saison (`commands::library::fetch_season_stills`).
/// Renvoie `(illustrés, sans image en ligne)`.
pub fn illustrate_season(
    conn: &rusqlite::Connection,
    client: &TmdbClient,
    dir: &std::path::Path,
    tmdb_id: i64,
    season_number: i64,
    targets: &[(i64, i64)],
) -> (u32, u32) {
    let online = client.fetch_season_episodes(tmdb_id, season_number);
    let mut illustrated = 0u32;
    let mut missing = 0u32;
    for &(episode_id, episode_number) in targets {
        let Some(episode) = online.iter().find(|e| e.episode_number == episode_number) else {
            missing += 1;
            continue;
        };
        let mut done = false;
        if let Some(still) = episode.still_path.as_deref() {
            let dest = dir.join(format!("episode_{episode_id}.jpg"));
            let url = format!("{IMG_BASE}/{EPISODE_STILL_SIZE}{still}");
            if download_image(&url, &dest).is_some() {
                let path = dest.to_string_lossy().to_string();
                if episode_repository::update_still_path(conn, episode_id, &path).is_ok() {
                    illustrated += 1;
                    done = true;
                }
            }
        }
        let _ = episode_repository::fill_tmdb_details(
            conn,
            episode_id,
            episode.name.as_deref(),
            episode.overview.as_deref(),
            episode.runtime.map(|minutes| minutes * 60),
        );
        if !done {
            missing += 1;
        }
    }
    (illustrated, missing)
}

/// Passe « vignettes d'épisodes en ligne » d'une bibliothèque (0.8.1,
/// patch 62) : remplace l'extraction mpv locale dans la chaîne de scan.
/// Aucune lecture du disque des médias — le HDD externe ne travaille plus
/// du tout pour les vignettes.
///
/// Images dans `<data_dir>/thumbnails/episodes_tmdb/`, dossier DISTINCT de
/// celui de l'extracteur local : `repair_dark_stills` ne touche jamais à une
/// image venue de TMDB (invariant déjà documenté dans episode_thumbnails).
///
/// Best-effort + throttlée, progression `library:scan-progress` phase
/// "thumbnails" (barre du frontend inchangée). Les épisodes sans image en
/// ligne sont laissés à la passe paresseuse de la page Saison (option B).
pub fn enrich_episode_stills(app: &AppHandle, pool: &DbPool, data_dir: &str, library_id: i64) {
    let Ok(conn) = pool.get() else { return };
    let settings = load_settings(&conn);
    if !settings.auto_enrich || settings.api_key.is_empty() {
        log::info!(
            "[tmdb] vignettes d'épisodes en ligne sautées (clé absente ou option désactivée)."
        );
        return;
    }
    let groups = match episode_repository::missing_stills_grouped(&conn, library_id) {
        Ok(groups) => groups,
        Err(e) => {
            log::error!("[tmdb] lecture des épisodes à illustrer impossible : {e}");
            return;
        }
    };
    if groups.is_empty() {
        return;
    }
    let client = TmdbClient {
        api_key: settings.api_key,
        lang: settings.language,
    };
    let dir = std::path::Path::new(data_dir)
        .join("thumbnails")
        .join("episodes_tmdb");
    if let Err(e) = std::fs::create_dir_all(&dir) {
        log::error!("[tmdb] impossible de créer {} : {e}", dir.display());
        return;
    }
    let total = groups.len() as u64;
    log::info!("[tmdb] bibliothèque {library_id} : {total} épisode(s) à illustrer depuis TMDB.");
    let _ = app.emit(
        "library:scan-progress",
        serde_json::json!({
            "library_id": library_id,
            "phase": "thumbnails",
            "processed": 0u64,
            "total": total,
            "current": "",
        }),
    );
    let mut processed = 0u64;
    let mut illustrated = 0u32;
    let mut missing = 0u32;
    let mut last_emit: Option<Instant> = None;
    // La requête SQL est triée par Titre/Saison : une saison = un run
    // contigu = UNE requête HTTP.
    let mut index = 0usize;
    while index < groups.len() {
        let season_id = groups[index].season_id;
        let title_id = groups[index].title_id;
        let season_number = groups[index].season_number;
        let mut end = index;
        while end < groups.len() && groups[end].season_id == season_id {
            end += 1;
        }
        let season = &groups[index..end];
        let now = Instant::now();
        if last_emit
            .map(|previous| now.duration_since(previous) >= Duration::from_millis(150))
            .unwrap_or(true)
        {
            last_emit = Some(now);
            let _ = app.emit(
                "library:scan-progress",
                serde_json::json!({
                    "library_id": library_id,
                    "phase": "thumbnails",
                    "processed": processed,
                    "total": total,
                    "current": format!("Saison {season_number}"),
                }),
            );
        }
        let targets: Vec<(i64, i64)> = season
            .iter()
            .map(|m| (m.episode_id, m.episode_number))
            .collect();
        let usable = match title_repository::get_tmdb_id(&conn, title_id) {
            Ok(Some((tmdb_id, kind))) if kind != "movie" => Some(tmdb_id),
            _ => None,
        };
        match usable {
            Some(tmdb_id) => {
                let (ok, ko) =
                    illustrate_season(&conn, &client, &dir, tmdb_id, season_number, &targets);
                illustrated += ok;
                missing += ko;
            }
            None => missing += targets.len() as u32,
        }
        processed += targets.len() as u64;
        index = end;
        std::thread::sleep(THROTTLE);
    }
    let _ = app.emit(
        "library:scan-progress",
        serde_json::json!({
            "library_id": library_id,
            "phase": "thumbnails",
            "processed": processed,
            "total": total,
            "current": "",
        }),
    );
    log::info!(
        "[tmdb] bibliothèque {library_id} : {illustrated} vignette(s) récupérée(s), {missing} sans image en ligne (secours à l'ouverture de la saison)."
    );
    // Même forme d'événement que l'extracteur local : le frontend ne change pas.
    let _ = app.emit(
        "library:episode-thumbnails",
        serde_json::json!({
            "library_id": library_id,
            "generated": illustrated,
            "failed": missing,
        }),
    );
}

/// Détection rétroactive des sagas (Collections intelligentes) : interroge
/// TMDB pour chaque film déjà enrichi dont la saga n'a jamais été vérifiée.
/// Best-effort, throttlée, n'écrit que `saga_*` ; un échec réseau laisse le
/// film « à vérifier » pour la prochaine fois.
fn detect_sagas(app: &AppHandle, pool: &DbPool) {
    let Ok(conn) = pool.get() else { return };
    let settings = load_settings(&conn);
    if settings.api_key.is_empty() {
        return;
    }
    let todo = match title_repository::list_titles_to_check_saga(&conn) {
        Ok(todo) => todo,
        Err(e) => {
            log::error!("[tmdb] lecture des films à vérifier (sagas) impossible : {e}");
            return;
        }
    };
    if todo.is_empty() {
        return;
    }
    log::info!("[tmdb] détection des sagas : {} film(s) à vérifier.", todo.len());
    let client = TmdbClient {
        api_key: settings.api_key,
        lang: settings.language,
    };
    let total = todo.len();
    let mut found = 0u32;
    for (index, (title_id, tmdb_id)) in todo.into_iter().enumerate() {
        if let Some(saga) = client.fetch_saga(tmdb_id) {
            if saga.is_some() {
                found += 1;
            }
            let _ = title_repository::set_saga(
                &conn,
                title_id,
                saga.as_ref().map(|(id, name)| (*id, name.as_str())),
            );
        }
        if (index + 1) % 10 == 0 {
            let _ = app.emit(
                "collections:sagas-progress",
                serde_json::json!({ "processed": index + 1, "total": total }),
            );
        }
        std::thread::sleep(THROTTLE);
    }
    let _ = app.emit(
        "collections:sagas-updated",
        serde_json::json!({ "checked": total, "found": found }),
    );
    log::info!("[tmdb] détection des sagas terminée : {found} film(s) rattaché(s) à une saga.");
}

static SAGA_DETECTION_RUNNING: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// Lance la détection des sagas dans un thread dédié (jamais deux en même
/// temps). Retourne `false` si une détection est déjà en cours.
pub fn spawn_saga_detection(app: AppHandle, pool: DbPool) -> bool {
    use std::sync::atomic::Ordering;
    if SAGA_DETECTION_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return false;
    }
    std::thread::spawn(move || {
        detect_sagas(&app, &pool);
        SAGA_DETECTION_RUNNING.store(false, Ordering::SeqCst);
    });
    true
}

pub fn saga_detection_running() -> bool {
    SAGA_DETECTION_RUNNING.load(std::sync::atomic::Ordering::SeqCst)
}