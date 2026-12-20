import type { SearchResult, UserPlaylist, VaultTubeSubscription, VaultTubeVideo } from "../vaulttube/api";
import { vaultTubeApi } from "../vaulttube/api";

/**
 * Cache SWR en mémoire pour AetherFy Vidéo :
 *  - restitution instantanée (0 ms) lors des retours depuis le lecteur ou les onglets ;
 *  - pré-remplissage des vidéos d'abonnements pour `AetherFyWatchPage` (évite les boucles N+1) ;
 *  - cache LRU (15 entrées) pour la recherche vidéo en ligne.
 */

export type EnrichedVideo = VaultTubeVideo & {
  channel?: string | null;
  views?: number | null;
  channelAvatar?: string | null;
  subId?: number;
};

interface VideoFeedCache {
  subscriptions: VaultTubeSubscription[];
  videos: EnrichedVideo[];
  countsBySub: Record<number, number>;
  fetchedAt: number;
}

let feedCache: VideoFeedCache | null = null;
let feedPromise: Promise<VideoFeedCache> | null = null;

let userPlaylistsCache: UserPlaylist[] | null = null;
let userPlaylistsAt = 0;

const SEARCH_CACHE_MAX = 15;
const searchCache = new Map<string, SearchResult[]>();

const CACHE_TTL_MS = 60_000;
const LIVE_CACHE_TTL_MS = 180_000;

export const AFY_DATA_EVENT = "avm:afy-data-changed";

export function emitAfyDataChanged(): void {
  window.dispatchEvent(new Event(AFY_DATA_EVENT));
}

export function getCachedVideoFeed(): VideoFeedCache | null {
  return feedCache;
}

export function invalidateVideoFeedCache(): void {
  feedCache = null;
  feedPromise = null;
  userPlaylistsCache = null;
  userPlaylistsAt = 0;
  emitAfyDataChanged();
}

export async function loadVideoFeed(force = false): Promise<VideoFeedCache> {
  const now = Date.now();
  if (!force && feedCache && now - feedCache.fetchedAt < CACHE_TTL_MS) {
    return feedCache;
  }
  if (!force && feedPromise) {
    return feedPromise;
  }

  feedPromise = (async () => {
    const subs = await vaultTubeApi.listSubscriptions("video");
    const countsBySub: Record<number, number> = {};
    // Chargement parallèle léger par lots pour couvrir toutes les chaînes suivies.
    const allChunks: EnrichedVideo[][] = [];
    const batchSize = 8;
    for (let i = 0; i < subs.length; i += batchSize) {
      const slice = subs.slice(i, i + batchSize);
      const batch = await Promise.all(
        slice.map(async (sub) => {
          try {
            const list = await vaultTubeApi.listVideos(sub.id);
            countsBySub[sub.id] = list.length;
            return list.map(
              (v): EnrichedVideo => ({
                ...v,
                channel: sub.name,
                channelAvatar: sub.thumbnail_url ?? null,
                subId: sub.id,
              })
            );
          } catch {
            countsBySub[sub.id] = 0;
            return [] as EnrichedVideo[];
          }
        })
      );
      allChunks.push(...batch);
    }

    const next: VideoFeedCache = {
      subscriptions: subs,
      videos: allChunks.flat(),
      countsBySub,
      fetchedAt: Date.now(),
    };
    feedCache = next;
    return next;
  })().finally(() => {
    feedPromise = null;
  });

  return feedPromise;
}

export async function loadVideoUserPlaylists(force = false): Promise<UserPlaylist[]> {
  if (!force && userPlaylistsCache && Date.now() - userPlaylistsAt < CACHE_TTL_MS) {
    return userPlaylistsCache;
  }
  const list = await vaultTubeApi.listUserPlaylists("video");
  userPlaylistsCache = list;
  userPlaylistsAt = Date.now();
  return list;
}

let liveCache: { items: EnrichedVideo[]; fetchedAt: number } | null = null;
let livePromise: Promise<EnrichedVideo[]> | null = null;

export function getCachedLiveStreams(): EnrichedVideo[] | null {
  return liveCache && Date.now() - liveCache.fetchedAt < LIVE_CACHE_TTL_MS ? liveCache.items : null;
}

export async function loadLiveStreams(force = false): Promise<EnrichedVideo[]> {
  if (!force && liveCache && Date.now() - liveCache.fetchedAt < LIVE_CACHE_TTL_MS) {
    return liveCache.items;
  }
  if (!force && livePromise) {
    return livePromise;
  }

  livePromise = (async () => {
    const subs = await vaultTubeApi.listSubscriptions("video");
    const channels = subs.filter((s) => s.kind === "channel").slice(0, 12);
    const items: EnrichedVideo[] = [];
    const batchSize = 4;
    for (let i = 0; i < channels.length; i += batchSize) {
      const slice = channels.slice(i, i + batchSize);
      const chunks = await Promise.all(
        slice.map(async (sub) => {
          try {
            const target = sub.source === "youtube" ? `${sub.url.replace(/\/$/, "")}/streams` : sub.url;
            const vids = await vaultTubeApi.previewVideos(target);
            return vids
              .filter((v) => v.duration_seconds == null || v.duration_seconds <= 0)
              .map(
                (v): EnrichedVideo => ({
                  ...v,
                  channel: v.channel ?? sub.name,
                  channelAvatar: sub.thumbnail_url ?? null,
                  subId: sub.id,
                })
              );
          } catch {
            return [] as EnrichedVideo[];
          }
        })
      );
      items.push(...chunks.flat());
    }
    liveCache = { items, fetchedAt: Date.now() };
    return items;
  })().finally(() => {
    livePromise = null;
  });

  return livePromise;
}

export function getCachedVideoSearch(query: string): SearchResult[] | undefined {
  return searchCache.get(query.trim().toLowerCase());
}

export function setCachedVideoSearch(query: string, results: SearchResult[]): void {
  const key = query.trim().toLowerCase();
  if (!key) return;
  if (searchCache.size >= SEARCH_CACHE_MAX) {
    const oldest = searchCache.keys().next().value;
    if (oldest !== undefined) searchCache.delete(oldest);
  }
  searchCache.set(key, results);
}
