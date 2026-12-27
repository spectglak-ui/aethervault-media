import { invoke } from "@tauri-apps/api/core";

export type TorrentApiKind = "decypharr" | "torznab" | "json_rest";

export interface TorrentApiConfig {
  id: string;
  name: string;
  kind: TorrentApiKind;
  base_url: string;
  api_key: string;
  username: string;
  password: string;
  category: string;
  webdav_url: string;
  docs_url: string;
  enabled: boolean;
  is_default: boolean;
}

export interface TorrentApiInput {
  id?: string | null;
  name: string;
  kind: TorrentApiKind;
  base_url: string;
  api_key: string;
  username: string;
  password: string;
  category: string;
  webdav_url: string;
  docs_url: string;
  enabled: boolean;
  is_default: boolean;
}

export interface TorrentApiTestResult {
  ok: boolean;
  status_code: number | null;
  message: string;
}

export interface TorrentSearchResult {
  id: string;
  api_id: string;
  api_name: string;
  api_kind: TorrentApiKind;
  title: string;
  size_bytes: number | null;
  seeders: number | null;
  leechers: number | null;
  category: string | null;
  source_status: string | null;
  info_hash: string | null;
  magnet_url: string | null;
  torrent_url: string | null;
  download_url: string | null;
  file_name: string | null;
  publish_date: string | null;
}

export type DownloadJobStatus =
  | "queued"
  | "resolving_decypharr"
  | "downloading"
  | "completed"
  | "cancelled"
  | "failed";

export interface TorrentDownloadJob {
  id: string;
  title: string;
  file_name: string;
  dest_dir: string;
  saved_paths: string[];
  status: DownloadJobStatus;
  downloaded_bytes: number;
  total_bytes: number | null;
  speed_bps: number;
  message: string | null;
  created_at: number;
}

export interface StartDownloadRequest {
  title: string;
  api_id: string | null;
  dest_dir: string;
  download_url: string | null;
  magnet_url: string | null;
  torrent_url: string | null;
  info_hash: string | null;
  file_name: string | null;
}

export const torrentProvidersApi = {
  listApis: () => invoke<TorrentApiConfig[]>("torrent_list_apis"),
  upsertApi: (input: TorrentApiInput) =>
    invoke<TorrentApiConfig[]>("torrent_upsert_api", { input }),
  deleteApi: (id: string) =>
    invoke<TorrentApiConfig[]>("torrent_delete_api", { id }),
  restoreDefaultDecypharr: () =>
    invoke<TorrentApiConfig[]>("torrent_restore_default_decypharr"),
  testApi: (id: string) =>
    invoke<TorrentApiTestResult>("torrent_test_api", { id }),
  search: (query: string, apiId?: string | null) =>
    invoke<TorrentSearchResult[]>("torrent_search", {
      query,
      apiId: apiId ?? null,
    }),
  getDownloadDir: () => invoke<string>("torrent_get_download_dir"),
  setDownloadDir: (dir: string) =>
    invoke<string>("torrent_set_download_dir", { dir }),
  startDownload: (request: StartDownloadRequest) =>
    invoke<TorrentDownloadJob>("torrent_start_download", { request }),
  listDownloads: () => invoke<TorrentDownloadJob[]>("torrent_list_downloads"),
  cancelDownload: (id: string) =>
    invoke<boolean>("torrent_cancel_download", { id }),
  clearFinishedDownloads: () =>
    invoke<void>("torrent_clear_finished_downloads"),
  openFolder: (path: string) => invoke<void>("torrent_open_folder", { path }),
};
