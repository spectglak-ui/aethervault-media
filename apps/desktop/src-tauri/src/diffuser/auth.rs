//! « Diffuser » — appairage par code et sessions des appareils (télé, navigateur).
//!
//! Le code à 6 chiffres s'affiche uniquement sur le PC (Paramètres → Diffuser).
//! Saisi sur la télé, il ouvre une session liée au profil actif du PC ; le
//! jeton de session n'est jamais stocké en clair (SHA-256), et les essais de
//! code sont limités par adresse IP puis globalement.
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const COOKIE_NAME: &str = "avm_diffuser";
/// Durée de vie d'une session sans activité (30 jours).
pub const SESSION_MAX_AGE_SECS: i64 = 30 * 24 * 3600;
const MAX_FAILS_PER_IP: u32 = 5;
const IP_WINDOW: Duration = Duration::from_secs(60);
const IP_LOCK: Duration = Duration::from_secs(300);
/// Au-delà, le code est renouvelé automatiquement (anti force brute multi-adresses).
const MAX_FAILS_TOTAL: u32 = 20;

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct Session {
    pub id: String,
    pub token_hash: String,
    pub profile_id: i64,
    pub name: String,
    pub ip: String,
    pub created_at: i64,
    pub last_seen: i64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum PairError {
    /// Adresse bloquée temporairement (secondes restantes).
    Locked(u64),
    /// Code incorrect ; `code_renewed` vrai si le code vient d'être changé.
    Invalid { code_renewed: bool },
}

struct Inner {
    code: String,
    sessions: Vec<Session>,
    fails: HashMap<IpAddr, (u32, Instant)>,
    locked: HashMap<IpAddr, Instant>,
    total_fails: u32,
}

pub struct AuthState {
    inner: Mutex<Inner>,
}

pub fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(DIGITS[(b >> 4) as usize] as char);
        out.push(DIGITS[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn random_hex(len_bytes: usize) -> String {
    let mut buf = vec![0u8; len_bytes];
    // `getrandom` ne devrait jamais échouer ; en repli on s'appuie sur `rand`.
    if getrandom::getrandom(&mut buf).is_err() {
        rand::thread_rng().fill(&mut buf[..]);
    }
    hex(&buf)
}

fn hash_token(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

fn new_code_string() -> String {
    format!("{:06}", rand::thread_rng().gen_range(0..1_000_000u32))
}

/// Comparaison en temps constant (les codes ont la même longueur).
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

impl AuthState {
    pub fn new(sessions: Vec<Session>) -> Self {
        let now = now_secs();
        let sessions = sessions
            .into_iter()
            .filter(|s| now - s.last_seen < SESSION_MAX_AGE_SECS)
            .collect();
        AuthState {
            inner: Mutex::new(Inner {
                code: new_code_string(),
                sessions,
                fails: HashMap::new(),
                locked: HashMap::new(),
                total_fails: 0,
            }),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn code(&self) -> String {
        self.lock().code.clone()
    }

    pub fn renew_code(&self) -> String {
        let mut g = self.lock();
        g.code = new_code_string();
        g.total_fails = 0;
        g.fails.clear();
        g.code.clone()
    }

    /// Tente un appairage. Succès : renvoie le jeton (à placer dans le cookie)
    /// et la session créée. Un appareil déjà appairé (même IP + même nom) voit
    /// son ancienne session remplacée.
    pub fn try_pair(
        &self,
        ip: IpAddr,
        submitted: &str,
        profile_id: i64,
        name: &str,
    ) -> Result<(String, Session), PairError> {
        let mut g = self.lock();
        let now = Instant::now();
        if let Some(until) = g.locked.get(&ip).copied() {
            if until > now {
                return Err(PairError::Locked(until.duration_since(now).as_secs() + 1));
            }
            g.locked.remove(&ip);
        }
        if ct_eq(submitted.trim().as_bytes(), g.code.as_bytes()) {
            g.fails.remove(&ip);
            let token = random_hex(32);
            let ts = now_secs();
            let session = Session {
                id: random_hex(6),
                token_hash: hash_token(&token),
                profile_id,
                name: name.to_string(),
                ip: ip.to_string(),
                created_at: ts,
                last_seen: ts,
            };
            let ip_s = ip.to_string();
            g.sessions.retain(|s| !(s.ip == ip_s && s.name == name));
            g.sessions.push(session.clone());
            return Ok((token, session));
        }
        // Échec : compteur par adresse, puis compteur global.
        let mut lock_ip = false;
        {
            let entry = g.fails.entry(ip).or_insert((0, now));
            if now.duration_since(entry.1) > IP_WINDOW {
                *entry = (0, now);
            }
            entry.0 += 1;
            if entry.0 >= MAX_FAILS_PER_IP {
                lock_ip = true;
            }
        }
        if lock_ip {
            g.fails.remove(&ip);
            g.locked.insert(ip, now + IP_LOCK);
        }
        g.total_fails += 1;
        let mut renewed = false;
        if g.total_fails >= MAX_FAILS_TOTAL {
            g.code = new_code_string();
            g.total_fails = 0;
            renewed = true;
        }
        Err(PairError::Invalid { code_renewed: renewed })
    }

    /// Retrouve la session d'un jeton et met à jour sa dernière activité.
    pub fn authenticate(&self, token: &str) -> Option<Session> {
        if token.is_empty() || token.len() > 128 {
            return None;
        }
        let wanted = hash_token(token);
        let now = now_secs();
        let mut g = self.lock();
        g.sessions.retain(|s| now - s.last_seen < SESSION_MAX_AGE_SECS);
        let found = g
            .sessions
            .iter_mut()
            .find(|s| ct_eq(s.token_hash.as_bytes(), wanted.as_bytes()))?;
        found.last_seen = now;
        Some(found.clone())
    }

    pub fn list(&self) -> Vec<Session> {
        let now = now_secs();
        let mut g = self.lock();
        g.sessions.retain(|s| now - s.last_seen < SESSION_MAX_AGE_SECS);
        g.sessions.clone()
    }

    pub fn remove(&self, id: &str) -> bool {
        let mut g = self.lock();
        let before = g.sessions.len();
        g.sessions.retain(|s| s.id != id);
        g.sessions.len() != before
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(n: u8) -> IpAddr {
        IpAddr::from([192, 168, 1, n])
    }

    #[test]
    fn code_has_six_digits() {
        let auth = AuthState::new(vec![]);
        let code = auth.code();
        assert_eq!(code.len(), 6);
        assert!(code.chars().all(|c| c.is_ascii_digit()));
    }

    #[test]
    fn pairing_with_right_code_creates_a_session_bound_to_the_profile() {
        let auth = AuthState::new(vec![]);
        let code = auth.code();
        let (token, session) = auth.try_pair(ip(10), &code, 7, "LG (webOS)").unwrap();
        assert_eq!(session.profile_id, 7);
        assert_ne!(session.token_hash, token, "le jeton ne doit pas être stocké en clair");
        let found = auth.authenticate(&token).expect("session retrouvée");
        assert_eq!(found.id, session.id);
        assert!(auth.authenticate("n'importe quoi").is_none());
        assert!(auth.authenticate("").is_none());
    }

    #[test]
    fn same_device_replaces_its_previous_session() {
        let auth = AuthState::new(vec![]);
        let code = auth.code();
        let (old_token, _) = auth.try_pair(ip(10), &code, 1, "Samsung (Tizen)").unwrap();
        let (new_token, _) = auth.try_pair(ip(10), &code, 1, "Samsung (Tizen)").unwrap();
        assert!(auth.authenticate(&old_token).is_none());
        assert!(auth.authenticate(&new_token).is_some());
        assert_eq!(auth.list().len(), 1);
    }

    #[test]
    fn wrong_codes_lock_the_address_after_five_tries() {
        let auth = AuthState::new(vec![]);
        let wrong = if auth.code() == "000000" { "111111" } else { "000000" };
        for _ in 0..4 {
            assert_eq!(
                auth.try_pair(ip(20), wrong, 1, "x").unwrap_err(),
                PairError::Invalid { code_renewed: false }
            );
        }
        // 5e échec : l'adresse est verrouillée…
        let _ = auth.try_pair(ip(20), wrong, 1, "x");
        // …même avec le bon code.
        let right = auth.code();
        assert!(matches!(auth.try_pair(ip(20), &right, 1, "x"), Err(PairError::Locked(_))));
        // Une autre adresse n'est pas touchée.
        assert!(auth.try_pair(ip(21), &right, 1, "x").is_ok());
    }

    #[test]
    fn code_is_renewed_after_too_many_global_failures() {
        let auth = AuthState::new(vec![]);
        let first = auth.code();
        let wrong = if first == "000000" { "111111" } else { "000000" };
        let mut renewed = false;
        for i in 0..40u32 {
            // adresses différentes pour ne pas se faire verrouiller
            let addr = IpAddr::from([10, 0, (i / 250) as u8, (i % 250) as u8 + 1]);
            if let Err(PairError::Invalid { code_renewed: true }) = auth.try_pair(addr, wrong, 1, "x") {
                renewed = true;
                break;
            }
        }
        assert!(renewed, "le code doit être renouvelé après trop d'échecs");
    }

    #[test]
    fn remove_revokes_the_session() {
        let auth = AuthState::new(vec![]);
        let code = auth.code();
        let (token, session) = auth.try_pair(ip(30), &code, 1, "x").unwrap();
        assert!(auth.remove(&session.id));
        assert!(auth.authenticate(&token).is_none());
        assert!(!auth.remove(&session.id));
    }

    #[test]
    fn expired_sessions_are_dropped_on_load() {
        let old = Session {
            id: "a".into(),
            token_hash: "h".into(),
            profile_id: 1,
            name: "x".into(),
            ip: "1.1.1.1".into(),
            created_at: 0,
            last_seen: now_secs() - SESSION_MAX_AGE_SECS - 10,
        };
        assert!(AuthState::new(vec![old]).list().is_empty());
    }

    #[test]
    fn hex_encodes_bytes() {
        assert_eq!(hex(&[0x00, 0xab, 0xff]), "00abff");
    }
}
