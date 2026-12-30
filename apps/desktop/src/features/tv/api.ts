import { invoke } from "@tauri-apps/api/core";

export interface TvChannel {
  id: number;
  name: string;
  url: string;
  logo_url: string | null;
  group_name: string | null;
  country: string | null;
  added_at: number;
  http_user_agent: string | null;
  http_referrer: string | null;
  is_favorite: boolean;
}

export interface TvSource {
  id: number;
  name: string;
  source: string;
  country: string | null;
  channel_count: number;
  auto_update: boolean;
  last_checked_at: number;
  last_updated_at: number;
}

export interface TvSyncReport {
  sources_checked: number;
  channels_added: number;
  channels_updated: number;
  failed_sources: string[];
}

export interface TvHealthReport {
  checked: number;
  alive_ids: number[];
  dead_ids: number[];
}

export const tvApi = {
  listChannels: () => invoke<TvChannel[]>("tv_list_channels"),
  addChannel: (p: { name: string; url: string; logoUrl?: string | null; groupName?: string | null }) =>
    invoke<number>("tv_add_channel", {
      name: p.name,
      url: p.url,
      logoUrl: p.logoUrl ?? null,
      groupName: p.groupName ?? null,
    }),
  removeChannel: (id: number) => invoke<void>("tv_remove_channel", { id }),
  toggleFavorite: (id: number) => invoke<boolean>("tv_toggle_favorite", { id }),
  importM3u: (source: string, country?: string) =>
    invoke<number>("tv_import_m3u", { source, country: country ?? null }),
  listSources: () => invoke<TvSource[]>("tv_list_sources"),
  removeSource: (id: number) => invoke<void>("tv_remove_source", { id }),
  syncSources: (sourceId?: number) =>
    invoke<TvSyncReport>("tv_sync_sources", { sourceId: sourceId ?? null }),
  checkChannels: (channelIds?: number[]) =>
    invoke<TvHealthReport>("tv_check_channels", { channelIds: channelIds ?? null }),
  pruneChannels: (ids: number[]) => invoke<number>("tv_prune_channels", { ids }),
};

/** Playlist publique de référence : flux officiels/gratuits agrégés
    par le projet iptv-org (mis à jour en continu, sans DRM). */
export const IPTV_FR_URL = "https://iptv-org.github.io/iptv/countries/fr.m3u";
