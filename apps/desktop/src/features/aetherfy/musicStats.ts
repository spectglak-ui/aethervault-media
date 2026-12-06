export interface MusicPlayEntry {
  id: string;
  title: string;
  artist: string;
  cover?: string | null;
  durationSec: number;
  playedAt: number;
}

export interface LikedMusicTrack {
  id: string;
  title: string;
  artist: string;
  cover?: string | null;
  duration?: number | null;
  likedAt: number;
}

export type StatsRange = "today" | "week" | "month" | "all";

export interface TopTrackStat {
  id: string;
  title: string;
  artist: string;
  cover?: string | null;
  plays: number;
  seconds: number;
}

export interface TopArtistStat {
  artist: string;
  plays: number;
  seconds: number;
  cover?: string | null;
}

export interface DayBarStat {
  dayKey: string;
  dateMs: number;
  plays: number;
  seconds: number;
}

export interface ComputedMusicStats {
  totalPlays: number;
  totalSeconds: number;
  uniqueTracks: number;
  uniqueArtists: number;
  avgPerDaySeconds: number;
  hourlyBuckets: number[]; // 24 cases : secondes écoutées par heure (0..23)
  weekdayBars: DayBarStat[]; // 7 derniers jours
  topTracks: TopTrackStat[];
  topArtists: TopArtistStat[];
}

export const MUSIC_STATS_EVENT = "avm:music-stats-changed";
export const MUSIC_LIKES_EVENT = "avm:music-likes-changed";

export type ProfileKey = string | number | null | undefined;

const MAX_PLAYS = 600;
const DEDUP_WINDOW_MS = 90_000;

function playsKey(profileId?: ProfileKey): string {
  return `avm.music.plays.v1.${profileId ?? "default"}`;
}

function likesKey(profileId?: ProfileKey): string {
  return `avm.music.likes.v1.${profileId ?? "default"}`;
}

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Quota localStorage plein ou désactivé : on ignore silencieusement.
  }
}

export function listMusicPlays(profileId?: ProfileKey): MusicPlayEntry[] {
  const list = safeReadJson<unknown>(playsKey(profileId), []);
  if (!Array.isArray(list)) return [];
  return list.filter(
    (item): item is MusicPlayEntry =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as MusicPlayEntry).id === "string" &&
      typeof (item as MusicPlayEntry).playedAt === "number",
  );
}

export function recordMusicPlay(
  profileId: ProfileKey,
  track: {
    id: string;
    title: string;
    artist: string;
    cover?: string | null;
    durationSec?: number | null;
  },
): void {
  if (!track.id) return;
  const now = Date.now();
  const entries = listMusicPlays(profileId);
  const latest = entries[0];
  if (latest && latest.id === track.id && now - latest.playedAt < DEDUP_WINDOW_MS) {
    // Met juste à jour la durée si elle vient d'être connue
    if ((track.durationSec ?? 0) > latest.durationSec) {
      latest.durationSec = Math.max(0, Math.round(track.durationSec ?? 0));
      safeWriteJson(playsKey(profileId), entries);
      window.dispatchEvent(new Event(MUSIC_STATS_EVENT));
    }
    return;
  }

  const next: MusicPlayEntry = {
    id: track.id,
    title: track.title || "Sans titre",
    artist: track.artist || "Artiste",
    cover: track.cover ?? null,
    durationSec: Math.max(30, Math.round(track.durationSec && track.durationSec > 0 ? track.durationSec : 180)),
    playedAt: now,
  };

  const updated = [next, ...entries].slice(0, MAX_PLAYS);
  safeWriteJson(playsKey(profileId), updated);
  window.dispatchEvent(new Event(MUSIC_STATS_EVENT));
}

export function getTodayListeningSeconds(profileId?: ProfileKey): number {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const startMs = start.getTime();
  return listMusicPlays(profileId).reduce(
    (acc, entry) => (entry.playedAt >= startMs ? acc + entry.durationSec : acc),
    0,
  );
}

export function filterPlaysByRange(entries: MusicPlayEntry[], range: StatsRange): MusicPlayEntry[] {
  if (range === "all") return entries;
  const now = Date.now();
  let cutoff = 0;
  if (range === "today") {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    cutoff = d.getTime();
  } else if (range === "week") {
    cutoff = now - 7 * 24 * 60 * 60 * 1000;
  } else if (range === "month") {
    cutoff = now - 30 * 24 * 60 * 60 * 1000;
  }
  return entries.filter((e) => e.playedAt >= cutoff);
}

export function computeMusicStats(
  entries: MusicPlayEntry[],
  range: StatsRange,
): ComputedMusicStats {
  const filtered = filterPlaysByRange(entries, range);
  const trackMap = new Map<string, TopTrackStat>();
  const artistMap = new Map<string, TopArtistStat>();
  const hourlyBuckets = new Array<number>(24).fill(0);

  let totalSeconds = 0;
  const uniqueArtistKeys = new Set<string>();

  for (const entry of filtered) {
    const dur = Math.max(0, entry.durationSec || 0);
    totalSeconds += dur;

    const hour = new Date(entry.playedAt).getHours();
    if (hour >= 0 && hour < 24) {
      hourlyBuckets[hour] += dur;
    }

    const prevTrack = trackMap.get(entry.id);
    if (prevTrack) {
      prevTrack.plays += 1;
      prevTrack.seconds += dur;
      if (!prevTrack.cover && entry.cover) prevTrack.cover = entry.cover;
    } else {
      trackMap.set(entry.id, {
        id: entry.id,
        title: entry.title,
        artist: entry.artist,
        cover: entry.cover ?? null,
        plays: 1,
        seconds: dur,
      });
    }

    const artistName = (entry.artist || "").trim();
    if (artistName) {
      const key = artistName.toLowerCase();
      uniqueArtistKeys.add(key);
      const prevArtist = artistMap.get(key);
      if (prevArtist) {
        prevArtist.plays += 1;
        prevArtist.seconds += dur;
        if (!prevArtist.cover && entry.cover) prevArtist.cover = entry.cover;
      } else {
        artistMap.set(key, {
          artist: artistName,
          plays: 1,
          seconds: dur,
          cover: entry.cover ?? null,
        });
      }
    }
  }

  // 7 derniers jours (y compris aujourd'hui)
  const weekdayBars: DayBarStat[] = [];
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const oneDayMs = 24 * 60 * 60 * 1000;
  for (let offset = 6; offset >= 0; offset -= 1) {
    const dayStart = todayStart.getTime() - offset * oneDayMs;
    const dayEnd = dayStart + oneDayMs;
    let plays = 0;
    let seconds = 0;
    for (const e of entries) {
      if (e.playedAt >= dayStart && e.playedAt < dayEnd) {
        plays += 1;
        seconds += Math.max(0, e.durationSec || 0);
      }
    }
    const d = new Date(dayStart);
    const dayKey = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    weekdayBars.push({ dayKey, dateMs: dayStart, plays, seconds });
  }

  let daySpan = 1;
  if (range === "week") daySpan = 7;
  else if (range === "month") daySpan = 30;
  else if (range === "all" && filtered.length > 1) {
    const minTs = filtered[filtered.length - 1].playedAt;
    const maxTs = filtered[0].playedAt;
    daySpan = Math.max(1, Math.ceil((maxTs - minTs) / oneDayMs));
  }

  const topTracks = [...trackMap.values()]
    .sort((a, b) => b.plays - a.plays || b.seconds - a.seconds)
    .slice(0, 8);
  const topArtists = [...artistMap.values()]
    .sort((a, b) => b.plays - a.plays || b.seconds - a.seconds)
    .slice(0, 6);

  return {
    totalPlays: filtered.length,
    totalSeconds,
    uniqueTracks: trackMap.size,
    uniqueArtists: uniqueArtistKeys.size,
    avgPerDaySeconds: Math.round(totalSeconds / daySpan),
    hourlyBuckets,
    weekdayBars,
    topTracks,
    topArtists,
  };
}

export function listMusicLikes(profileId?: ProfileKey): LikedMusicTrack[] {
  const list = safeReadJson<unknown>(likesKey(profileId), []);
  if (!Array.isArray(list)) return [];
  return list.filter(
    (item): item is LikedMusicTrack =>
      typeof item === "object" &&
      item !== null &&
      typeof (item as LikedMusicTrack).id === "string",
  );
}

export function getLikedIdSet(profileId?: ProfileKey): Set<string> {
  return new Set(listMusicLikes(profileId).map((t) => t.id));
}

export function isTrackLiked(
  likes: LikedMusicTrack[],
  id: string | null | undefined,
  title?: string | null,
): boolean {
  if (!id && !title) return false;
  const normTitle = title ? title.trim().toLowerCase() : "";
  return likes.some(
    (t) => (id && t.id === id) || (normTitle && t.title.trim().toLowerCase() === normTitle),
  );
}

export function isMusicLiked(
  profileId: ProfileKey,
  id: string | null | undefined,
  title?: string | null,
): boolean {
  return isTrackLiked(listMusicLikes(profileId), id, title);
}

export function toggleMusicLike(
  profileId: ProfileKey,
  track: {
    id: string;
    title: string;
    artist: string;
    cover?: string | null;
    duration?: number | null;
  },
): { liked: boolean; likes: LikedMusicTrack[] } {
  const existing = listMusicLikes(profileId);
  const normTitle = track.title.trim().toLowerCase();
  const idx = existing.findIndex(
    (t) => t.id === track.id || (normTitle && t.title.trim().toLowerCase() === normTitle),
  );
  let liked: boolean;
  let likes: LikedMusicTrack[];
  if (idx >= 0) {
    likes = [...existing.slice(0, idx), ...existing.slice(idx + 1)];
    liked = false;
  } else {
    likes = [
      {
        id: track.id,
        title: track.title,
        artist: track.artist,
        cover: track.cover ?? null,
        duration: track.duration ?? null,
        likedAt: Date.now(),
      },
      ...existing,
    ];
    liked = true;
  }
  safeWriteJson(likesKey(profileId), likes);
  window.dispatchEvent(new Event(MUSIC_LIKES_EVENT));
  return { liked, likes };
}
