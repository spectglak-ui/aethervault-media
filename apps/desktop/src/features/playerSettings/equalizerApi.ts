import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { TranslationKey } from "../../i18n";

export const EQ_BAND_LABELS = [
  "62 Hz",
  "115 Hz",
  "250 Hz",
  "450 Hz",
  "630 Hz",
  "1.25 kHz",
  "2.70 kHz",
  "5.30 kHz",
  "7.50 kHz",
  "13.00 kHz",
] as const;

export interface EqualizerFilterConfig {
  enabled: boolean;
  bands: number[];
  clarity: number;
  ambience: number;
  surround: number;
  dynamic_boost: number;
  bass_boost: number;
}

export interface EqualizerProfile {
  id: string;
  name: string;
  builtin: boolean;
  config: EqualizerFilterConfig;
}

export interface EqualizerStatePayload {
  active_profile_id: string;
  config: EqualizerFilterConfig;
  builtin_presets: EqualizerProfile[];
  custom_profiles: EqualizerProfile[];
}

export const equalizerApi = {
  getState: () => invoke<EqualizerStatePayload>("get_audio_equalizer_state"),
  apply: (activeProfileId: string, config: EqualizerFilterConfig) =>
    invoke<EqualizerStatePayload>("apply_audio_equalizer", {
      activeProfileId,
      config,
    }),
  selectProfile: (profileId: string) =>
    invoke<EqualizerStatePayload>("select_audio_equalizer_profile", { profileId }),
  saveProfile: (name: string, config: EqualizerFilterConfig, overwriteId?: string | null) =>
    invoke<EqualizerStatePayload>("save_audio_equalizer_profile", {
      name,
      config,
      overwriteId: overwriteId ?? null,
    }),
  deleteProfile: (profileId: string) =>
    invoke<EqualizerStatePayload>("delete_audio_equalizer_profile", { profileId }),
};

export function subscribeEqualizerState(
  onChange: (payload: EqualizerStatePayload) => void,
): () => void {
  let cancelled = false;
  let unlisten: (() => void) | null = null;
  void listen<EqualizerStatePayload>("audio:equalizer-changed", (e) => {
    if (!cancelled && e.payload) onChange(e.payload);
  }).then((stop) => {
    if (cancelled) stop();
    else unlisten = stop;
  });
  return () => {
    cancelled = true;
    unlisten?.();
  };
}

export function getPresetDisplayName(
  profile: EqualizerProfile,
  t: (key: TranslationKey) => string,
): string {
  if (!profile.builtin) return profile.name;
  switch (profile.id) {
    case "off":
      return t("settingsFull.equalizer.presetOff");
    case "general":
      return t("settingsFull.equalizer.presetGeneral");
    case "music":
      return t("settingsFull.equalizer.presetMusic");
    case "cinema":
      return t("settingsFull.equalizer.presetCinema");
    case "voice":
      return t("settingsFull.equalizer.presetVoice");
    case "bass":
      return t("settingsFull.equalizer.presetBass");
    default:
      return profile.name;
  }
}
