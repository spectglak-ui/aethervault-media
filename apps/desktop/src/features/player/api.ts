import { invoke } from "@tauri-apps/api/core";
import { Channel } from "@tauri-apps/api/core";
import type { PlayerTrack } from "@aethervault/shared-types";

/** Niveaux de spatialisation audio (miroir de `SpatialLevel::key()` côté Rust). */
export type SpatialLevel = "off" | "light" | "medium" | "strong";
/** Niveaux d'ambiance cinéma (mêmes clés que `CinemaLevel::key()` côté Rust). */
export type CinemaLevel = SpatialLevel;

export interface ExtractedMedia {
  kind: "merged" | "split";
  url: string;
  audio_url: string | null;
}

export interface ClientCaps {
  h264: boolean;
  hevc: boolean;
  hevc10: boolean;
  av1: boolean;
  vp9: boolean;
  aac: boolean;
  ac3: boolean;
  eac3: boolean;
  opus: boolean;
  mp3: boolean;
  flac: boolean;
  alac: boolean;
  hdr: boolean;
  max_height: number | null;
}

export interface LocalAudioTrack {
  id: number;
  lang: string | null;
  title: string | null;
  codec: string;
  channels: number;
  selected: boolean;
}

export interface LocalSubtitleTrack {
  id: number;
  lang: string | null;
  title: string | null;
  text: boolean;
  vttUrl: string | null;
}

export interface LocalPrepareResponse {
  engine: "native" | "mpv";
  mode: "direct" | "hls" | null;
  url: string | null;
  session: string | null;
  offset: number;
  duration: number;
  audio: LocalAudioTrack[];
  subtitles: LocalSubtitleTrack[];
  reasons: string[];
}

export const playerApi = {
  load: (path: string) => invoke<void>("player_load", { path }),
  loadMode: (path: string, mode: string) => invoke("player_load_mode", { path, mode }),
  loadUrl: (url: string) => invoke<void>("player_load_url", { url }),
  /** Précharge le média SUIVANT en arrière-plan : flux résolu (en ligne) ou fichier lu en partie
   * (local). `audio` : piste de Musique (audio seul). Ne bloque pas, n'affecte pas la lecture. */
  prefetch: (path: string, audio: boolean) => invoke<void>("player_prefetch", { path, audio }),
  extractMedia: (url: string) => invoke<ExtractedMedia>("player_extract_media", { url }),
  unload: () => invoke<void>("player_unload"),
  setPaused: (paused: boolean) => invoke<void>("player_set_paused", { paused }),
  seek: (seconds: number) => invoke<void>("player_seek", { seconds }),
  setVolume: (volume: number) => invoke<void>("player_set_volume", { volume }),
  setMuted: (muted: boolean) => invoke<void>("player_set_muted", { muted }),
  setRate: (rate: number) => invoke<void>("player_set_rate", { rate }),
  stop: () => invoke<void>("player_stop"),
  redraw: () => invoke<void>("player_redraw"),
  /** 0.7.9 : mode d'affichage (`contain` | `cover` | `stretch` | `original`), réglé
   * dans mpv. Géométrie : image rendue (canvas) et zone réelle en pixels physiques. */
  setDisplayMode: (
    mode: string,
    bufferWidth: number,
    bufferHeight: number,
    physicalWidth: number,
    physicalHeight: number
  ) =>
    invoke<void>("player_set_display_mode", {
      mode,
      bufferWidth,
      bufferHeight,
      physicalWidth,
      physicalHeight,
    }),
  captureScreenshot: () => invoke<string>("player_capture_screenshot"),
  saveScreenshotPng: (bytes: number[]) =>
    invoke<string>("player_save_screenshot_png", { bytes }),
  prepareLocal: (
    path: string,
    caps: ClientCaps,
    start?: number | null,
    audio?: number | null,
    session?: string | null
  ) =>
    invoke<LocalPrepareResponse>("player_prepare_local", {
      path,
      caps,
      start: start ?? null,
      audio: audio ?? null,
      session: session ?? null,
    }),
  stopLocalSession: (session: string) =>
    invoke<void>("player_stop_local_session", { session }),
  listTracks: () =>
    invoke<{ audio: PlayerTrack[]; subtitles: PlayerTrack[] }>("player_list_tracks"),
  setAudioTrack: (id: number) => invoke<void>("player_set_audio_track", { trackId: id }),
  setSubtitleTrack: (id: number | null) =>
    invoke<void>("player_set_subtitle_track", { trackId: id }),
  getProgress: (mediaFileId: number) =>
    invoke<{ position_seconds: number; duration_seconds: number } | null>(
      "get_playback_progress",
      { mediaFileId }
    ),
  // Les paramètres Rust s'appellent `position_seconds` / `duration_seconds` : côté JS,
  // Tauri attend donc `positionSeconds` / `durationSeconds`.
  saveProgress: (mediaFileId: number, position: number, duration: number) =>
    invoke<void>("save_playback_progress", {
      mediaFileId,
      positionSeconds: position,
      durationSeconds: duration,
    }),
  getPrivateProgress: (mediaFileId: number) =>
    invoke<{ position_seconds: number; duration_seconds: number } | null>(
      "get_private_playback_progress",
      { mediaFileId }
    ),
  savePrivateProgress: (mediaFileId: number, position: number, duration: number) =>
    invoke<void>("save_private_playback_progress", {
      mediaFileId,
      positionSeconds: position,
      durationSeconds: duration,
    }),
  attachSurface: (channel: Channel<ArrayBuffer | number[]>, width: number, height: number) =>
    invoke<void>("player_attach_surface", { channel, width, height }),
  ackFrame: () => invoke<void>("player_ack_frame"),
  pullFrame: () => invoke<ArrayBuffer | number[]>("player_pull_frame"),
  resizeSurface: (width: number, height: number) =>
    invoke<void>("player_resize_surface", { width, height }),
  getPostShader: () => invoke<string>("get_post_shader"),
    setPostShader: (preset: string) => invoke<void>("set_post_shader", { preset }),
	setRenderScale: (percent: number) => invoke<void>("player_set_render_scale", { percent }),
  // Effets audio — APERÇU (comparaison A/B de Paramètres → Audio) : applique
  // une combinaison spatialisation + ambiance cinéma au moteur SANS l'enregistrer.
  // Les réglages réels passent par `set_audio_spatialization_level` et
  // `set_audio_cinema_level` (commands::settings).
  previewAudioEffects: (spatial: SpatialLevel, cinema: CinemaLevel) =>
    invoke<void>("player_preview_audio_effects", { spatial, cinema }),
};