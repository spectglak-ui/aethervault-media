/**
 * 0.8.0 — collections locales AetherFy (historique, à regarder plus
 * tard, vidéos aimées) en localStorage : zéro backend, zéro migration.
 * Limite connue : non scopé par profil (comme les réglages player).
 */
export interface AfySavedVideo {
  youtube_id: string;
  source: string;
  title: string;
  thumbnail_url: string | null;
  channel: string | null;
  duration_seconds: number | null;
  added_at: number; // epoch secondes
  plays?: number;   // 0.8.1 : nombre de visionnages (pour la page Tendances)
}

export const AFY_LIBRARY_EVENT = "avm:afy-library-changed";

const K_HISTORY = "afy_history_v1";
const K_LATER = "afy_watchlater_v1";
const K_LIKED = "afy_liked_v1";
const K_ACCOUNT = "afy_account_v1";

let activeProfileScope = "default";

export function setAfyLibraryProfile(profileId: string | number | null | undefined): void {
  const next = profileId != null && profileId !== "" ? String(profileId) : "default";
  if (next === activeProfileScope) return;
  activeProfileScope = next;
  window.dispatchEvent(new Event(AFY_LIBRARY_EVENT));
}

export function getAfyAccountStorageKey(): string {
  return `${K_ACCOUNT}.${activeProfileScope}`;
}

function scopedKey(base: string): string {
  return `${base}.${activeProfileScope}`;
}

function read(base: string): AfySavedVideo[] {
  const key = scopedKey(base);
  try {
    const raw = localStorage.getItem(key);
    if (raw !== null) return JSON.parse(raw) as AfySavedVideo[];
    // Migration douce depuis la clé globale historique si présente.
    const legacy = localStorage.getItem(base);
    if (legacy !== null) {
      localStorage.setItem(key, legacy);
      return JSON.parse(legacy) as AfySavedVideo[];
    }
    return [];
  } catch {
    return [];
  }
}

function write(base: string, list: AfySavedVideo[]) {
  try {
    localStorage.setItem(scopedKey(base), JSON.stringify(list));
  } catch {
    /* best-effort */
  }
  window.dispatchEvent(new Event(AFY_LIBRARY_EVENT));
}

/* ----- Historique ----- */
export function listHistory(): AfySavedVideo[] {
  return read(K_HISTORY);
}
export function addToHistory(v: AfySavedVideo) {
  const list = read(K_HISTORY);
  const existing = list.find((x) => x.youtube_id === v.youtube_id);
  const entry: AfySavedVideo = {
    ...v,
    added_at: Math.floor(Date.now() / 1000),
    plays: (existing?.plays ?? 0) + 1,
  };
  write(
    K_HISTORY,
    [entry, ...list.filter((x) => x.youtube_id !== v.youtube_id)].slice(0, 300)
  );
}
export function removeFromHistory(youtubeId: string) {
  write(K_HISTORY, read(K_HISTORY).filter((x) => x.youtube_id !== youtubeId));
}
export function clearHistory() {
  write(K_HISTORY, []);
}

/* ----- À regarder plus tard ----- */
export function listWatchLater(): AfySavedVideo[] {
  return read(K_LATER);
}
export function isInWatchLater(youtubeId: string): boolean {
  return read(K_LATER).some((x) => x.youtube_id === youtubeId);
}
export function toggleWatchLater(v: AfySavedVideo): boolean {
  const list = read(K_LATER);
  const has = list.some((x) => x.youtube_id === v.youtube_id);
  write(K_LATER, has ? list.filter((x) => x.youtube_id !== v.youtube_id) : [{ ...v, added_at: Math.floor(Date.now() / 1000) }, ...list]);
  return !has;
}

/* ----- Vidéos aimées ----- */
export function listLiked(): AfySavedVideo[] {
  return read(K_LIKED);
}
export function isInLiked(youtubeId: string): boolean {
  return read(K_LIKED).some((x) => x.youtube_id === youtubeId);
}
export function toggleLiked(v: AfySavedVideo): boolean {
  const list = read(K_LIKED);
  const has = list.some((x) => x.youtube_id === v.youtube_id);
  write(K_LIKED, has ? list.filter((x) => x.youtube_id !== v.youtube_id) : [{ ...v, added_at: Math.floor(Date.now() / 1000) }, ...list]);
  return !has;
}
