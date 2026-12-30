import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { AvmActivePill, AvmRevealStage } from "../components/motionTransitions";
import { convertFileSrc } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import type { AppStatus, VaultStatus } from "@aethervault/shared-types";
import { Button, IconButton, useTheme } from "@aethervault/ui-kit";
import { AccountSecuritySection } from "../features/profile/AccountSecuritySection";
import { RemoteControlSection } from "../features/remote/RemoteControlSection";
import { DiffuserSection } from "../features/diffuser/DiffuserSection";
import { reopenDiffuserModeGate } from "../features/diffuser/DiffuserEntryGate";
import {
  GITHUB_RELEASES_URL,
  OFFICIAL_WEBSITE_URL,
  openUpdateModal,
  type UpdateCheckResult,
} from "../features/updater/UpdateModal";
import { RuntimeUpdatesSection } from "../features/updater/RuntimeUpdatesSection";
import { SUPPORTED_LOCALES, useI18n } from "../i18n";
import {
  AnimatedBackdropLibrarySection,
  HeroTrailerSection,
  TransparentThemeSection,
  UiSoundsSection,
} from "./settings/NewSettingsSections";
import { ModernPageHeader, PAGE_TINTS } from "../components/ModernPageHeader";
import {
  Cast,
  FolderSync,
  Palette,
  PlayCircle,
  Search,
  Settings as SettingsIcon,
  ShieldCheck,
  UserCog,
  X,
} from "lucide-react";
import {
  BUILTIN_IMAGES,
  BUILTIN_VIDEOS,
  getBuiltinImage,
  getBuiltinVideo,
  setBuiltinImage,
  setBuiltinVideo,
} from "../lib/builtinBackdrops";
// 0.8.0 — bibliothèque personnelle de fonds animés (prioritaire sur tout).
import { getSelectedCustomPath } from "../lib/animatedBackdropLibrary";
import "../components/backdrop-presets.css";
import { useActiveProfile } from "../profile/ActiveProfileContext";
import { privacyApi } from "../features/privacy/api";
import "./pages.css";
import { autoScanApi, metadataApi } from "../features/settings/api";
import { isScanBoosterEnabled, setScanBoosterEnabled } from "../features/library/scanBooster";
import { playerApi, type CinemaLevel, type SpatialLevel } from "../features/player/api";
import { usePlayer } from "../player/PlayerContext";
import {
  readPersistedTheme,
  writePersistedTheme,
  TRANSPARENT_THEME_VARS,
} from "../theme/persistedCustomTheme";
import { RenderQualitySection } from "./RenderQualitySection";
import { EqualizerSettingsSection } from "../features/playerSettings/EqualizerSettingsSection";
import { readCategoryBackdropHidden, CATEGORY_BACKDROP_EVENT } from "../hooks/useCategoryBackdropHidden";
import {
  loadPrefetchSettings,
  savePrefetchSetting,
  type PrefetchKind,
  type PrefetchSettings,
} from "../player/prefetchPolicy";

type DiagnosticsState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; status: AppStatus };

/**
Sélection, import et export de thèmes. Le "partage communautaire" réel
(parcourir/télécharger les thèmes d'autres personnes en ligne) reste une
extension réseau future ; ce qui est implémenté ici — le format JSON
sérialisé et le bouton Import/Export — permet DÉJÀ à n'importe qui de
partager son thème (forums, Discord, Reddit...).
*/
const THEME_PRESETS: Record<string, Record<string, string>> = {
  dark: {
    "--color-bg": "#14161a",
    "--color-surface": "#1d2026",
    "--color-surface-hover": "#242830",
    "--color-border": "#2a2e37",
    "--color-accent": "#7c5cff",
    "--color-accent-hover": "#6a4de0",
    "--color-text": "#eef0f3",
    "--color-text-muted": "#9aa0ab",
    "--color-sidebar": "#101216",
    "--color-card": "#1d2026",
    "--color-danger": "#f28b82",
    "--color-success": "#6ee7a8",
    "--color-warning": "#f5c04e",
    "--sidebar-width": "260px",
    "--radius-sm": "6px",
    "--radius-md": "10px",
    "--radius-lg": "16px",
  },
  white: {
    "--color-bg": "#f5f6f8",
    "--color-surface": "#ffffff",
    "--color-surface-hover": "#eef0f4",
    "--color-border": "#e2e4e9",
    "--color-accent": "#7c5cff",
    "--color-accent-hover": "#6a4de0",
    "--color-text": "#14161a",
    "--color-text-muted": "#5b616c",
    "--color-sidebar": "#eceef2",
    "--color-card": "#ffffff",
    "--color-danger": "#c53d34",
    "--color-success": "#1f9d5c",
    "--color-warning": "#b97b12",
    "--sidebar-width": "260px",
    "--radius-sm": "6px",
    "--radius-md": "10px",
    "--radius-lg": "16px",
  },
  transparent: TRANSPARENT_THEME_VARS,
  ocean: {
    "--color-bg": "#0a1628",
    "--color-surface": "#0f2035",
    "--color-surface-hover": "#142d4a",
    "--color-border": "rgba(100,170,255,.10)",
    "--color-accent": "#1e80ef",
    "--color-accent-hover": "#1668c7",
    "--color-text": "#e2e8f0",
    "--color-text-muted": "#7b93a8",
    "--color-sidebar": "#0d1a2d",
    "--color-card": "#0f2035",
    "--color-danger": "#ef4444",
    "--color-success": "#22c55e",
    "--color-warning": "#f59e0b",
    "--sidebar-width": "260px",
    "--radius-sm": "6px",
    "--radius-md": "10px",
    "--radius-lg": "16px",
  },
  cherry: {
    "--color-bg": "#1a0a10",
    "--color-surface": "#2a1018",
    "--color-surface-hover": "#3a1825",
    "--color-border": "rgba(255,100,150,.10)",
    "--color-accent": "#e8365d",
    "--color-accent-hover": "#c72d4f",
    "--color-text": "#f0e2e6",
    "--color-text-muted": "#a87b8b",
    "--color-sidebar": "#1f0c14",
    "--color-card": "#2a1018",
    "--color-danger": "#ef4444",
    "--color-success": "#22c55e",
    "--color-warning": "#f59e0b",
    "--sidebar-width": "260px",
    "--radius-sm": "6px",
    "--radius-md": "10px",
    "--radius-lg": "16px",
  },
  forest: {
    "--color-bg": "#0a1a10",
    "--color-surface": "#102a18",
    "--color-surface-hover": "#183a25",
    "--color-border": "rgba(100,255,150,.10)",
    "--color-accent": "#36e86d",
    "--color-accent-hover": "#2dc75a",
    "--color-text": "#e2f0e6",
    "--color-text-muted": "#7ba88b",
    "--color-sidebar": "#0c1f12",
    "--color-card": "#102a18",
    "--color-danger": "#ef4444",
    "--color-success": "#22c55e",
    "--color-warning": "#f59e0b",
    "--sidebar-width": "260px",
    "--radius-sm": "6px",
    "--radius-md": "10px",
    "--radius-lg": "16px",
  },
  sunset: {
    "--color-bg": "#1a120a",
    "--color-surface": "#2a1a10",
    "--color-surface-hover": "#3a2518",
    "--color-border": "rgba(255,180,100,.10)",
    "--color-accent": "#e89036",
    "--color-accent-hover": "#c77a2d",
    "--color-text": "#f0e8e2",
    "--color-text-muted": "#a8937b",
    "--color-sidebar": "#1f160c",
    "--color-card": "#2a1a10",
    "--color-danger": "#ef4444",
    "--color-success": "#22c55e",
    "--color-warning": "#f59e0b",
    "--sidebar-width": "260px",
    "--radius-sm": "6px",
    "--radius-md": "10px",
    "--radius-lg": "16px",
  },
};

/* ------------------------------------------------------------------ */
/*  Sections individuelles                                            */
/* ------------------------------------------------------------------ */

function ProfileAvatarSection() {
  const { t } = useI18n();
  const { activeProfile } = useActiveProfile();
  const [avatar, setAvatar] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!activeProfile) return;
    invoke<string | null>("get_profile_avatar", { profileId: activeProfile.id })
      .then(setAvatar)
      .catch(() => setAvatar(null));
  }, [activeProfile]);
  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buffer));
      await invoke("set_profile_avatar", {
        profileId: activeProfile!.id,
        fileName: file.name,
        bytes,
      });
      const refreshed = await invoke<string | null>("get_profile_avatar", {
        profileId: activeProfile!.id,
      });
      setAvatar(refreshed);
      window.dispatchEvent(new Event("avm-avatar-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsFull.profileAvatar.saveErr"));
    } finally {
      setBusy(false);
    }
  };
  const handleClear = async () => {
    setBusy(true);
    setError(null);
    try {
      await invoke("clear_profile_avatar", { profileId: activeProfile!.id });
      setAvatar(null);
      window.dispatchEvent(new Event("avm-avatar-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsFull.profileAvatar.deleteErr"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.profileAvatar.title")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.profileAvatar.description")}
      </p>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        className="avm-visually-hidden"
        onChange={(e) => void handleFile(e)}
      />
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        {avatar && (
          <img
            src={convertFileSrc(avatar)}
            alt={t("settingsFull.profileAvatar.alt")}
            style={{ width: 56, height: 56, borderRadius: "50%", objectFit: "cover" }}
          />
        )}
        <Button variant="secondary" onClick={() => fileInputRef.current?.click()} disabled={busy}>
          {t("settingsFull.profileAvatar.choose")}
        </Button>
        {avatar && (
          <Button variant="ghost" onClick={() => void handleClear()} disabled={busy}>
            {t("settingsFull.profileAvatar.remove")}
          </Button>
        )}
      </div>
      {error && <p className="avm-settings-error">{error}</p>}
    </section>
  );
}

/**
FONCTIONNALITÉ (Accès rapide) : l'UI manquait — les commandes Rust
(`get_/set_quick_access_enabled`) et le flux de connexion en un clic
(`AuthGate.tsx`) existaient déjà, mais rien ne permettait de
l'activer. Placée juste après la section Profil, comme demandé.
*/
function QuickAccessSection() {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    invoke<boolean>("get_quick_access_enabled")
      .then((value) => {
        setEnabled(value);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);
  const toggle = async (value: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await invoke("set_quick_access_enabled", { enabled: value });
      setEnabled(value);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsFull.quickAccess.saveErr"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.quickAccess.title")}</h2>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="checkbox"
          checked={enabled}
          disabled={!loaded || busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        {t("settingsFull.quickAccess.label")}
      </label>
      <p className="avm-settings-muted">
        {t("settingsFull.quickAccess.description")}
      </p>
      {error && <p className="avm-settings-error">{error}</p>}
    </section>
  );
}

function HomeBackdropSection() {
  const { locale, t } = useI18n();
  const [backdrop, setBackdrop] = useState<string | null>(null);
  const [builtinId, setBuiltinId] = useState<string | null>(() => getBuiltinImage()?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    invoke<string | null>("get_home_backdrop")
      .then(setBackdrop)
      .catch(() => setBackdrop(null));
  }, []);
  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = Array.from(new Uint8Array(buffer));
      await invoke("set_home_backdrop", { fileName: file.name, bytes });
      const refreshed = await invoke<string | null>("get_home_backdrop");
      setBackdrop(refreshed);
      setBuiltinImage(null); // le fond personnel prend la place du fond intégré
      setBuiltinId(null);
      window.dispatchEvent(new Event("avm-home-backdrop-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsFull.homeBackdrop.saveErr"));
    } finally {
      setBusy(false);
    }
  };
  const handleClear = async () => {
    setBusy(true);
    setError(null);
    try {
      await invoke("clear_home_backdrop");
      setBackdrop(null);
      window.dispatchEvent(new Event("avm-home-backdrop-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsFull.homeBackdrop.deleteErr"));
    } finally {
      setBusy(false);
    }
  };
  /** Choisit un fond intégré (ou `null` = fond par défaut) : retire le fond personnel. */
  const selectBuiltin = async (id: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await invoke("clear_home_backdrop");
      setBackdrop(null);
      setBuiltinImage(id);
      setBuiltinId(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsFull.homeBackdrop.changeErr"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.homeBackdrop.title")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.homeBackdrop.description")}
      </p>
      <div className="avm-bd-presets" role="group" aria-label={t("settingsFull.homeBackdrop.builtinsAria")}>
        <button
          type="button"
          className={`avm-bd-preset${!backdrop && !builtinId ? " avm-bd-preset--active" : ""}`}
          onClick={() => void selectBuiltin(null)}
          disabled={busy}
        >
          <span className="avm-bd-preset__thumb avm-bd-preset__thumb--default" />
          <span className="avm-bd-preset__label">{t("settingsFull.homeBackdrop.defaultLabel")}</span>
        </button>
        {BUILTIN_IMAGES.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={`avm-bd-preset${!backdrop && builtinId === preset.id ? " avm-bd-preset--active" : ""}`}
            onClick={() => void selectBuiltin(preset.id)}
            disabled={busy}
          >
            <img className="avm-bd-preset__thumb" src={preset.src} alt="" />
            <span className="avm-bd-preset__label">{locale === "en" ? preset.labelEn : preset.label}</span>
          </button>
        ))}
      </div>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="avm-visually-hidden"
        onChange={(e) => void handleFile(e)}
      />
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        {backdrop && (
          <img
            src={convertFileSrc(backdrop)}
            alt={t("settingsFull.homeBackdrop.alt")}
            style={{ width: 96, height: 54, objectFit: "cover", borderRadius: 6 }}
          />
        )}
        <Button variant="secondary" onClick={() => fileInputRef.current?.click()} disabled={busy}>
          {t("settingsFull.homeBackdrop.choose")}
        </Button>
        {backdrop && (
          <Button variant="ghost" onClick={() => void handleClear()} disabled={busy}>
            {t("settingsFull.homeBackdrop.remove")}
          </Button>
        )}
      </div>
      {error && <p className="avm-settings-error">{error}</p>}
    </section>
  );
}

/**
FONCTIONNALITÉ (fond animé) : remplace le fond image par une vidéo en
boucle, appliquée globalement (voir components/AppBackdrop.tsx).
0.8.0 — PANNEAU FUSIONNÉ : fonds intégrés + case d'activation +
bibliothèque personnelle (composant de NewSettingsSections, rendu ici
sans section propre). Le sélecteur « Choisir une vidéo » (vidéo
personnelle unique) est retiré : la bibliothèque le remplace ; une
ligne « Retirer » reste proposée SEULEMENT si une ancienne vidéo
personnelle existe encore en base (legacy).
Priorité d'affichage (AppBackdrop) : bibliothèque personnelle >
vidéo personnelle legacy > fond intégré.
*/
function AnimatedBackdropSection() {
  const { locale, t } = useI18n();
  const [videoPath, setVideoPath] = useState<string | null>(null);
  const [builtinVideoId, setBuiltinVideoId] = useState<string | null>(() => getBuiltinVideo()?.id ?? null);
  const [enabled, setEnabled] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Vidéo active de la bibliothèque personnelle (localStorage).
  const [customPath, setCustomPath] = useState<string | null>(() => getSelectedCustomPath());
  useEffect(() => {
    const refreshCustom = () => setCustomPath(getSelectedCustomPath());
    window.addEventListener("avm-home-backdrop-changed", refreshCustom);
    return () => window.removeEventListener("avm-home-backdrop-changed", refreshCustom);
  }, []);
  useEffect(() => {
    Promise.all([
      invoke<string | null>("get_home_backdrop_video").catch(() => null),
      invoke<boolean>("get_backdrop_video_enabled").catch(() => false),
    ]).then(([path, isEnabled]) => {
      setVideoPath(path);
      setEnabled(isEnabled);
      setLoaded(true);
    });
  }, []);
  /** Legacy : retire l'ancienne vidéo personnelle unique (base Rust). */
  const handleClearLegacy = async () => {
    setBusy(true);
    setError(null);
    try {
      await invoke("clear_home_backdrop_video");
      setVideoPath(null);
      window.dispatchEvent(new Event("avm-home-backdrop-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsFull.animatedBackdrop.deleteErr"));
    } finally {
      setBusy(false);
    }
  };
  const toggleEnabled = async (value: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await invoke("set_backdrop_video_enabled", { enabled: value });
      setEnabled(value);
      window.dispatchEvent(new Event("avm-home-backdrop-changed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsFull.animatedBackdrop.saveErr"));
    } finally {
      setBusy(false);
    }
  };
  /** Choisit une vidéo intégrée : retire la vidéo legacy et active le fond animé. */
  const selectBuiltinVideo = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await invoke("clear_home_backdrop_video");
      await invoke("set_backdrop_video_enabled", { enabled: true });
      setVideoPath(null);
      setEnabled(true);
      setBuiltinVideo(id);
      setBuiltinVideoId(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsFull.animatedBackdrop.changeErr"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.animatedBackdrop.title")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.animatedBackdrop.description")}
      </p>
      <div className="avm-bd-presets" role="group" aria-label={t("settingsFull.animatedBackdrop.builtinsAria")}>
        {BUILTIN_VIDEOS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={`avm-bd-preset${!videoPath && !customPath && builtinVideoId === preset.id ? " avm-bd-preset--active" : ""}`}
            onClick={() => void selectBuiltinVideo(preset.id)}
            disabled={busy}
          >
            <video className="avm-bd-preset__thumb" src={preset.src} autoPlay loop muted playsInline />
            <span className="avm-bd-preset__label">{locale === "en" ? preset.labelEn : preset.label}</span>
          </button>
        ))}
        {builtinVideoId && !videoPath && !customPath && (
          <Button
            variant="ghost"
            onClick={() => {
              setBuiltinVideo(null);
              setBuiltinVideoId(null);
            }}
            disabled={busy}
          >
            {t("settingsFull.animatedBackdrop.remove")}
          </Button>
        )}
      </div>
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
        <input
          type="checkbox"
          checked={enabled}
          disabled={!loaded || busy || (!videoPath && !builtinVideoId && !customPath)}
          onChange={(e) => void toggleEnabled(e.target.checked)}
        />
        {t("settingsFull.animatedBackdrop.enableLabel")}
      </label>
      {customPath && (
        <p className="avm-settings-muted">
          {t("settingsFull.animatedBackdrop.customPriority")}
        </p>
      )}
      {videoPath && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 10, flexWrap: "wrap" }}>
          <video
            src={convertFileSrc(videoPath)}
            autoPlay
            loop
            muted
            playsInline
            style={{ width: 96, height: 54, objectFit: "cover", borderRadius: 6 }}
          />
          <span className="avm-settings-muted">
            {t("settingsFull.animatedBackdrop.legacyNote")}
          </span>
          <Button variant="ghost" onClick={() => void handleClearLegacy()} disabled={busy}>
            {t("settingsFull.animatedBackdrop.remove")}
          </Button>
        </div>
      )}
      {/* 0.8.0 — bibliothèque personnelle fusionnée dans ce panneau. */}
      <AnimatedBackdropLibrarySection />
      {error && <p className="avm-settings-error">{error}</p>}
    </section>
  );
}

/* Auto-skip des génériques (0.3.0) : désactivé par défaut — sinon un
bouton « Passer » s'affiche pendant chaque segment détecté/marqué. */
function SkipSettingsSection() {
  const { t } = useI18n();
  const [autoSkip, setAutoSkip] = useState(() => {
    try {
      return localStorage.getItem("avm-autoskip") === "1";
    } catch {
      return false;
    }
  });
  const toggle = (value: boolean) => {
    setAutoSkip(value);
    try {
      localStorage.setItem("avm-autoskip", value ? "1" : "0");
    } catch {
      // best-effort
    }
    window.dispatchEvent(new Event("avm-autoskip-changed"));
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.skip.title")}</h2>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input type="checkbox" checked={autoSkip} onChange={(e) => toggle(e.target.checked)} />
        {t("settingsFull.skip.label")}
      </label>
      <p className="avm-settings-muted">
        {t("settingsFull.skip.description")}
      </p>
    </section>
  );
}

/* Scan automatique des bibliothèques : quand de nouveaux fichiers apparaissent dans les dossiers
des Films, Séries, Anime et Documentaires (et au démarrage, pour ceux ajoutés logiciel fermé). */
function AutoScanSettingsSection() {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    autoScanApi
      .isEnabled()
      .then(setEnabled)
      .catch((e) => setError(String(e)));
  }, []);
  const toggle = async (next: boolean) => {
    setError(null);
    try {
      await autoScanApi.setEnabled(next);
      setEnabled(next);
    } catch (e) {
      setError(String(e));
    }
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.autoScan.title")}</h2>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="checkbox"
          checked={enabled ?? true}
          disabled={enabled === null}
          onChange={(e) => void toggle(e.target.checked)}
        />
        {t("settingsFull.autoScan.label")}
      </label>
      <p className="avm-settings-muted">
        {t("settingsFull.autoScan.description")}
      </p>
      {error && <p style={{ color: "var(--color-danger, #e5484d)" }}>{error}</p>}
    </section>
  );
}

/** Active ou désactive le booster de découvertes affiché en fin de scan avec nouveautés. */
function ScanBoosterSettingsSection() {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState<boolean>(() => isScanBoosterEnabled());
  const toggle = (next: boolean) => {
    setScanBoosterEnabled(next);
    setEnabled(next);
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.scanBooster.title")}</h2>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => toggle(e.target.checked)}
        />
        {t("settingsFull.scanBooster.label")}
      </label>
      <p className="avm-settings-muted">
        {t("settingsFull.scanBooster.description")}
      </p>
    </section>
  );
}

/* Préchargement du média suivant : Vidéo (films, séries, AetherFy Vidéo) et Musique (AetherFy
Musique) se règlent séparément ; activé par défaut. */
function PrefetchSettingsSection() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<PrefetchSettings>(() => loadPrefetchSettings());
  const toggle = (kind: PrefetchKind, enabled: boolean) => {
    savePrefetchSetting(kind, enabled);
    setSettings(loadPrefetchSettings());
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.prefetch.title")}</h2>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="checkbox"
          checked={settings.video}
          onChange={(e) => toggle("video", e.target.checked)}
        />
        {t("settingsFull.prefetch.videoLabel")}
      </label>
      <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 6 }}>
        <input
          type="checkbox"
          checked={settings.music}
          onChange={(e) => toggle("music", e.target.checked)}
        />
        {t("settingsFull.prefetch.musicLabel")}
      </label>
      <p className="avm-settings-muted">
        {t("settingsFull.prefetch.description")}
      </p>
    </section>
  );
}

type SecretKind = "pin" | "password";

/** Section « Sécurité — Coffre privé ». Réglages sensibles (mode opaque, WAL
sécurisé, etc.) : cette action affecte l'installation entière. */
function SecuritySection() {
  const { t } = useI18n();
  const { activeProfile } = useActiveProfile();
  const navigate = useNavigate();
  const [status, setStatus] = useState<VaultStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [secretKind, setSecretKind] = useState<SecretKind>("pin");
  const [newSecret, setNewSecret] = useState("");
  const [confirmSecret, setConfirmSecret] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const canManage = activeProfile?.can_manage_global_settings ?? false;
  useEffect(() => {
    if (!canManage) return;
    privacyApi
      .getVaultStatus()
      .then(setStatus)
      .catch((error) =>
        setLoadError(error instanceof Error ? error.message : t("settingsFull.security.loadErr"))
      );
  }, [canManage, t]);
  if (!canManage) {
    return (
      <section className="avm-settings-section">
        <h2>{t("settingsFull.security.title")}</h2>
        <p className="avm-settings-muted">
          {t("settingsFull.security.permissionNotice")}
        </p>
      </section>
    );
  }
  if (loadError) {
    return (
      <section className="avm-settings-section">
        <h2>{t("settingsFull.security.title")}</h2>
        <p className="avm-settings-error">{loadError}</p>
      </section>
    );
  }
  if (!status) {
    return (
      <section className="avm-settings-section">
        <h2>{t("settingsFull.security.title")}</h2>
        <p>{t("settingsFull.security.loading")}</p>
      </section>
    );
  }
  if (!status.initialized) {
    return (
      <section className="avm-settings-section">
        <h2>{t("settingsFull.security.title")}</h2>
        <p className="avm-settings-muted">
          {t("settingsFull.security.notInitialized")}
        </p>
        <Button variant="primary" onClick={() => navigate("/privacy")}>
          {t("settingsFull.security.configureVault")}
        </Button>
      </section>
    );
  }
  const handleChangeSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setSuccess(false);
    if (newSecret.length < 4) {
      setFormError(t("settingsFull.security.minLengthErr"));
      return;
    }
    if (newSecret !== confirmSecret) {
      setFormError(t("settingsFull.security.mismatchErr"));
      return;
    }
    setSubmitting(true);
    try {
      await invoke("change_vault_secret", { newSecret: newSecret });
      setNewSecret("");
      setConfirmSecret("");
      setSuccess(true);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : t("settingsFull.security.changeErr"));
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.security.vaultTitle")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.security.description")}
      </p>
      {!status.unlocked ? (
        <p className="avm-settings-muted">
          {t("settingsFull.security.lockedNotice")}
        </p>
      ) : (
        <form onSubmit={(e) => void handleChangeSecret(e)} className="avm-vault-form">
          <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input
                type="radio"
                name="secretKind"
                checked={secretKind === "pin"}
                onChange={() => setSecretKind("pin")}
              />
              {t("settingsFull.security.pin")}
            </label>
            <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input
                type="radio"
                name="secretKind"
                checked={secretKind === "password"}
                onChange={() => setSecretKind("password")}
              />
              {t("settingsFull.security.password")}
            </label>
          </div>
          <label className="avm-form-field">
            <span>
              {secretKind === "pin"
                ? t("settingsFull.security.newPin")
                : t("settingsFull.security.newPassword")}
            </span>
            <input
              type={secretKind === "pin" ? "tel" : "password"}
              value={newSecret}
              onChange={(e) => setNewSecret(e.target.value)}
              placeholder={secretKind === "pin" ? "1234" : "••••••••"}
              autoComplete="new-password"
            />
          </label>
          <label className="avm-form-field">
            <span>{t("settingsFull.security.confirm")}</span>
            <input
              type={secretKind === "pin" ? "tel" : "password"}
              value={confirmSecret}
              onChange={(e) => setConfirmSecret(e.target.value)}
              placeholder={t("settingsFull.security.confirmPlaceholder")}
              autoComplete="new-password"
            />
          </label>
          {formError && <p className="avm-settings-error">{formError}</p>}
          {success && <p className="avm-settings-success">{t("settingsFull.security.updated")}</p>}
          <div className="avm-form-actions">
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? t("settingsFull.security.saving") : t("settingsFull.security.submit")}
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

function LanguageSection() {
  const { locale, setLocale, t } = useI18n();
  const isDiffuser =
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-diffuser") === "1";
  return (
    <section className="avm-settings-section">
      <h2>{t("settings.language.title")}</h2>
      <p className="avm-settings-muted">{t("settings.language.description")}</p>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center", marginTop: 10 }}>
        <label style={{ fontWeight: 600 }} htmlFor="avm-settings-locale">
          {t("settings.language.label")} :
        </label>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }} id="avm-settings-locale">
          {SUPPORTED_LOCALES.map((item) => {
            const active = locale === item.code;
            return (
              <Button
                key={item.code}
                variant={active ? "primary" : "secondary"}
                onClick={() => setLocale(item.code)}
              >
                {item.nativeName}
              </Button>
            );
          })}
        </div>
      </div>
      <p className="avm-settings-muted" style={{ marginTop: 8 }}>
        {t("settings.language.appliedNote")}
      </p>
      {isDiffuser && (
        <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid var(--color-border, rgba(255,255,255,0.08))" }}>
          <Button variant="secondary" onClick={() => reopenDiffuserModeGate()}>
            {t("diffuser.mobileSwitchDisplayMode")}
          </Button>
        </div>
      )}
    </section>
  );
}

function SystemInfoSection() {
  const { t } = useI18n();
  const isDiffuser = document.documentElement.getAttribute("data-diffuser") === "1";
  const [state, setState] = useState<DiagnosticsState>({ kind: "loading" });
  const [checking, setChecking] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);

  useEffect(() => {
    invoke<AppStatus>("get_app_status")
      .then((status) => setState({ kind: "ready", status }))
      .catch((error) => setState({ kind: "error", message: String(error) }));
  }, []);

  const checkUpdates = async () => {
    setChecking(true);
    setUpdateError(null);
    try {
      const res = await invoke<UpdateCheckResult>("app_check_update");
      setUpdateResult(res);
      if (res.update_available) {
        openUpdateModal(res);
      }
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : String(err));
    } finally {
      setChecking(false);
    }
  };

  return (
    <section className="avm-settings-section">
      <h2>{t("settings.system.title")}</h2>
      {state.kind === "loading" && <p>{t("settings.system.loading")}</p>}
      {state.kind === "error" && <p className="avm-settings-error">{state.message}</p>}
      {state.kind === "ready" && (
        <dl className="avm-settings-diagnostics">
          <dt>{t("settings.system.version")}</dt>
          <dd>{state.status.version}</dd>
          <dt>{t("settings.system.dbPath")}</dt>
          <dd className="avm-mono">{state.status.database_path}</dd>
          <dt>{t("settings.system.logsDir")}</dt>
          <dd className="avm-mono">{state.status.log_directory}</dd>
          <dt>{t("settings.system.profilesCount")}</dt>
          <dd>{state.status.profile_count}</dd>
        </dl>
      )}
      {!isDiffuser && (
        <div
          style={{
            marginTop: 14,
            paddingTop: 12,
            borderTop: "1px solid var(--color-border, #2a2e3d)",
            display: "grid",
            gap: 8,
          }}
        >
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <Button variant="secondary" disabled={checking} onClick={() => void checkUpdates()}>
              {checking ? t("settings.system.checkingUpdates") : t("settings.system.checkUpdates")}
            </Button>
            {updateResult?.update_available && (
              <Button variant="primary" onClick={() => openUpdateModal(updateResult)}>
                {t("settings.system.updateBtn", { version: updateResult.latest_version })}
              </Button>
            )}
            <Button
              variant="ghost"
              onClick={() => void openUrl(updateResult?.release_url ?? GITHUB_RELEASES_URL)}
            >
              {t("settings.system.githubReleases")}
            </Button>
            <Button
              variant="ghost"
              onClick={() => void openUrl(updateResult?.website_url ?? OFFICIAL_WEBSITE_URL)}
            >
              {t("settings.system.officialSite")}
            </Button>
          </div>
          {updateResult && !updateResult.update_available && (
            <p className="avm-settings-success" style={{ margin: 0 }}>
              {t("settings.system.upToDate", { version: updateResult.current_version })}
            </p>
          )}
          {updateResult?.update_available && (
            <p className="avm-settings-muted" style={{ margin: 0 }}>
              {t("settings.system.updateAvailable", {
                latest: updateResult.latest_version,
                current: updateResult.current_version,
              })}
            </p>
          )}
          {updateError && (
            <p className="avm-settings-error" role="alert" style={{ margin: 0 }}>
              {updateError}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

interface LevelOption {
  key: SpatialLevel;
  label: string;
  hint: string;
}

const SPATIAL_LEVELS: LevelOption[] = [
  { key: "off", label: "Désactivée", hint: "Stéréo d'origine." },
  {
    key: "light",
    label: "Légère",
    hint: "Adoucit la séparation gauche/droite (crossfeed) : très naturel, sans coloration.",
  },
  {
    key: "medium",
    label: "Moyenne",
    hint: "Élargit un peu la scène, puis mélange naturellement les canaux.",
  },
  {
    key: "strong",
    label: "Forte",
    hint: "Scène large, effet le plus marqué — à essayer sur vos morceaux.",
  },
];

const CINEMA_LEVELS: LevelOption[] = [
  { key: "off", label: "Désactivée", hint: "Son d'origine." },
  {
    key: "light",
    label: "Légère",
    hint: "Graves un peu plus profonds et discrète réverbération de salle.",
  },
  {
    key: "medium",
    label: "Moyenne",
    hint: "Graves marqués, clarté des voix et réverbération de salle perceptible.",
  },
  {
    key: "strong",
    label: "Forte",
    hint: "Grande salle : graves puissants et réverbération prononcée.",
  },
];

function isLevel(value: string): value is SpatialLevel {
  return value === "off" || value === "light" || value === "medium" || value === "strong";
}

/** Durée de chaque phase (A puis B) de la comparaison. */
const AB_PHASE_MS = 3000;

/**
Effets audio : spatialisation (virtualisation casque) et ambiance cinéma —
deux réglages globaux à quatre niveaux, combinables. Le moteur (Rust)
applique la combinaison avant CHAQUE chargement, quel que soit le chemin de
lecture (fichier, AetherFy, TV) et dès le démarrage ; ici on enregistre les
choix et on propose une comparaison A/B (sans effet ↔ réglages actuels) sur
le média en cours.
*/
function AudioSection() {
  const { t } = useI18n();
  const { isPlaying } = usePlayer();
  const spatialLevels: LevelOption[] = [
    { key: "off", label: t("settingsFull.audio.off"), hint: t("settingsFull.audio.spatialOffHint") },
    { key: "light", label: t("settingsFull.audio.light"), hint: t("settingsFull.audio.spatialLightHint") },
    { key: "medium", label: t("settingsFull.audio.medium"), hint: t("settingsFull.audio.spatialMediumHint") },
    { key: "strong", label: t("settingsFull.audio.strong"), hint: t("settingsFull.audio.spatialStrongHint") },
  ];
  const cinemaLevels: LevelOption[] = [
    { key: "off", label: t("settingsFull.audio.off"), hint: t("settingsFull.audio.cinemaOffHint") },
    { key: "light", label: t("settingsFull.audio.light"), hint: t("settingsFull.audio.cinemaLightHint") },
    { key: "medium", label: t("settingsFull.audio.medium"), hint: t("settingsFull.audio.cinemaMediumHint") },
    { key: "strong", label: t("settingsFull.audio.strong"), hint: t("settingsFull.audio.cinemaStrongHint") },
  ];
  const [spatial, setSpatial] = useState<SpatialLevel>("off");
  const [cinema, setCinema] = useState<CinemaLevel>("off");
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [abPhase, setAbPhase] = useState<"A" | "B" | null>(null);
  // Niveaux ENREGISTRÉS (identiques à l'état : on enregistre à chaque choix).
  const spatialRef = useRef<SpatialLevel>("off");
  const cinemaRef = useRef<CinemaLevel>("off");
  spatialRef.current = spatial;
  cinemaRef.current = cinema;
  // `true` tant qu'un aperçu A/B a pu modifier le moteur sans être enregistré :
  // on ne restaure les niveaux enregistrés QUE dans ce cas (jamais à un simple
  // montage/démontage — notamment avant que les réglages aient été chargés).
  const previewDirtyRef = useRef(false);
  useEffect(() => {
    Promise.all([
      invoke<string>("get_audio_spatialization_level"),
      invoke<string>("get_audio_cinema_level"),
    ])
      .then(([sp, ci]) => {
        if (isLevel(sp)) setSpatial(sp);
        if (isLevel(ci)) setCinema(ci);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, []);
  const restoreSaved = () => {
    if (!previewDirtyRef.current) return;
    previewDirtyRef.current = false;
    void playerApi.previewAudioEffects(spatialRef.current, cinemaRef.current).catch(() => {});
  };
  // Comparaison A/B : alterne « sans effet » (A) et réglages actuels (B).
  useEffect(() => {
    if (abPhase === null) return;
    previewDirtyRef.current = true;
    void playerApi
      .previewAudioEffects(
        abPhase === "A" ? "off" : spatialRef.current,
        abPhase === "A" ? "off" : cinemaRef.current
      )
      .catch(() => {});
    const timer = window.setTimeout(
      () => setAbPhase((p) => (p === "A" ? "B" : "A")),
      AB_PHASE_MS
    );
    return () => window.clearTimeout(timer);
  }, [abPhase]);
  // Plus de lecture → on arrête la comparaison ; en quittant la page, on
  // restaure toujours les réglages enregistrés.
  useEffect(() => {
    if (!isPlaying && abPhase !== null) {
      setAbPhase(null);
      restoreSaved();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying]);
  useEffect(() => restoreSaved, []);
  const stopAb = () => {
    setAbPhase(null);
    restoreSaved();
  };
  const choose = async (kind: "spatial" | "cinema", next: SpatialLevel) => {
    if (abPhase !== null) stopAb();
    setBusy(true);
    setError(null);
    try {
      // Enregistre ET applique immédiatement au média en cours (côté Rust).
      if (kind === "spatial") {
        await invoke("set_audio_spatialization_level", { level: next });
        setSpatial(next);
        spatialRef.current = next;
      } else {
        await invoke("set_audio_cinema_level", { level: next });
        setCinema(next);
        cinemaRef.current = next;
      }
    } catch (err) {
      setError(
        typeof err === "string"
          ? err
          : err instanceof Error
            ? err.message
            : t("settingsFull.audio.saveErr")
      );
    } finally {
      setBusy(false);
    }
  };
  const describeCurrent = [
    spatial !== "off" &&
      t("settingsFull.audio.spatialDescPart", {
        level: (spatialLevels.find((l) => l.key === spatial)?.label ?? "").toLowerCase(),
      }),
    cinema !== "off" &&
      t("settingsFull.audio.cinemaDescPart", {
        level: (cinemaLevels.find((l) => l.key === cinema)?.label ?? "").toLowerCase(),
      }),
  ]
    .filter(Boolean)
    .join(" + ");
  const anyEffect = spatial !== "off" || cinema !== "off";
  const canCompare = loaded && !busy && anyEffect && isPlaying;
  const renderGroup = (
    kind: "spatial" | "cinema",
    legend: string,
    options: LevelOption[],
    value: SpatialLevel
  ) => (
    <fieldset
      style={{ border: "none", padding: 0, margin: "0 0 12px 0" }}
      disabled={!loaded || busy}
    >
      <legend>{legend}</legend>
      {options.map((l) => (
        <label
          key={l.key}
          style={{ display: "flex", gap: 8, alignItems: "flex-start", padding: "4px 0" }}
        >
          <input
            type="radio"
            name={`avm-audio-${kind}`}
            checked={value === l.key}
            onChange={() => void choose(kind, l.key)}
          />
          <span>
            {l.label}
            <span className="avm-settings-muted" style={{ display: "block" }}>
              {l.hint}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.audio.title")}</h2>
      {renderGroup("spatial", t("settingsFull.audio.spatialLegend"), spatialLevels, spatial)}
      {renderGroup("cinema", t("settingsFull.audio.cinemaLegend"), cinemaLevels, cinema)}
      <div style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 8 }}>
        {abPhase === null ? (
          <Button variant="secondary" disabled={!canCompare} onClick={() => setAbPhase("A")}>
            {t("settingsFull.audio.compareBtn")}
          </Button>
        ) : (
          <Button variant="secondary" onClick={stopAb}>
            {t("settingsFull.audio.stopCompareBtn")}
          </Button>
        )}
        <span role="status" aria-live="polite" className="avm-settings-muted">
          {abPhase === "A" && t("settingsFull.audio.phaseA")}
          {abPhase === "B" && t("settingsFull.audio.phaseB", { desc: describeCurrent })}
          {abPhase === null && !canCompare && anyEffect && t("settingsFull.audio.playToCompare")}
        </span>
      </div>
      <p className="avm-settings-muted">
        {t("settingsFull.audio.description", { secs: AB_PHASE_MS / 1000 })}
      </p>
      {error && <p className="avm-settings-error">{error}</p>}
    </section>
  );
}

function ExperimentalPlayerSection() {
  const { t } = useI18n();
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.experimental.title")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.experimental.description")}
      </p>
      <Button variant="secondary" onClick={() => void invoke("open_player_window")}>
        {t("settingsFull.experimental.button")}
      </Button>
    </section>
  );
}

/** Section « Métadonnées en ligne (TMDB) » (Étape 7) : clé API stockée
dans aethervault.db (non sensible), langue des fiches, enrichissement
automatique après scan. */
function TmdbSection() {
  const { t } = useI18n();
  const [apiKey, setApiKey] = useState("");
  const [language, setLanguage] = useState("fr-FR");
  const [autoEnrich, setAutoEnrich] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    metadataApi
      .getSettings()
      .then((s) => {
        setApiKey(s.api_key);
        setLanguage(s.language);
        setAutoEnrich(s.auto_enrich);
      })
      .catch(() => {});
  }, []);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    setError(null);
    try {
      await metadataApi.saveSettings({
        api_key: apiKey,
        language,
        auto_enrich: autoEnrich,
      });
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("settingsFull.tmdb.saveErr"));
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.tmdb.title")}</h2>
      <form onSubmit={(e) => void handleSubmit(e)} className="avm-vault-form">
        <p className="avm-settings-muted">
          {t("settingsFull.tmdb.description")}
        </p>
        <label className="avm-form-field">
          <span>{t("settingsFull.tmdb.apiKeyLabel")}</span>
          <input
            type="password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
            placeholder={t("settingsFull.tmdb.apiKeyPlaceholder")}
          />
        </label>
        <label className="avm-form-field">
          <span>{t("settingsFull.tmdb.languageLabel")}</span>
          <select value={language} onChange={(event) => setLanguage(event.target.value)}>
            <option value="fr-FR">Français</option>
            <option value="en-US">English</option>
            <option value="de-DE">Deutsch</option>
            <option value="es-ES">Español</option>
            <option value="it-IT">Italiano</option>
            <option value="pt-BR">Português</option>
            <option value="ja-JP">日本語</option>
          </select>
        </label>
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <span style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="checkbox"
              checked={autoEnrich}
              onChange={(event) => setAutoEnrich(event.target.checked)}
            />
            {t("settingsFull.tmdb.autoEnrichLabel")}
          </span>
        </label>
        {error && <p className="avm-settings-error">{error}</p>}
        {saved && <p className="avm-settings-success">{t("settingsFull.tmdb.saved")}</p>}
        <div className="avm-form-actions">
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? t("settingsFull.tmdb.saving") : t("settingsFull.tmdb.save")}
          </Button>
        </div>
      </form>
    </section>
  );
}

/** Convertit une couleur CSS (#rgb, #rrggbb, rgb()) en #rrggbb pour
`<input type="color">` ; repli neutre si format non reconnu. */
function cssToHex(css: string): string {
  const s = css.trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return s;
  if (/^#[0-9a-f]{3}$/i.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`;
  }
  const m = s.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (m) {
    const hex = (n: string) => parseInt(n, 10).toString(16).padStart(2, "0");
    return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}`;
  }
  return "#7c5cff";
}

function ThemeCustomizerSection() {
  const { t } = useI18n();
  const [currentPreset, setCurrentPreset] = useState("default");
  const [edited, setEdited] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // CORRECTIF (le thème se réinitialise au redémarrage) : `main.tsx`
  // réapplique déjà le thème persisté avant ce montage — ici, on lit la
  // même source pour resynchroniser l'état de CE composant (le preset
  // sélectionné, les valeurs affichées dans l'éditeur), au lieu de
  // toujours repartir des variables par défaut de la feuille de style.
  useEffect(() => {
    const saved = readPersistedTheme();
    if (saved && Object.keys(saved.vars).length > 0) {
      // CORRECTIF : réapplique aussi les variables ici (pas seulement
      // l'état React qui sélectionne le bouton) — filet de sécurité si
      // jamais elles ont été écrasées entre le démarrage et l'ouverture
      // de cette page (voir le correctif dans App.tsx pour la cause
      // réelle : le système de thème de `ThemeProvider`).
      applyVars(saved.vars);
      setEdited(saved.vars);
      setCurrentPreset(saved.preset || "default");
      return;
    }
    const style = getComputedStyle(document.documentElement);
    const initial: Record<string, string> = {};
    for (const key of Object.keys(THEME_PRESETS.ocean)) {
      initial[key] = style.getPropertyValue(key).trim() || THEME_PRESETS.ocean[key];
    }
    setEdited(initial);
  }, []);
  const applyVars = (vars: Record<string, string>) => {
    const root = document.documentElement;
    for (const [key, value] of Object.entries(vars)) {
      root.style.setProperty(key, value);
    }
  };
  const selectPreset = (name: string) => {
    setCurrentPreset(name);
    const vars = THEME_PRESETS[name];
    if (name === "default") {
      const root = document.documentElement;
      for (const key of Object.keys(edited)) {
        root.style.removeProperty(key);
      }
      const style = getComputedStyle(root);
      const fresh: Record<string, string> = {};
      for (const key of Object.keys(THEME_PRESETS.ocean)) {
        fresh[key] = style.getPropertyValue(key).trim() || "";
      }
      setEdited(fresh);
      writePersistedTheme({ preset: name, vars: fresh });
    } else {
      applyVars(vars);
      setEdited({ ...vars });
      writePersistedTheme({ preset: name, vars });
    }
  };
  const updateVar = (key: string, value: string) => {
    const next = { ...edited, [key]: value };
    setEdited(next);
    document.documentElement.style.setProperty(key, value);
    writePersistedTheme({ preset: currentPreset, vars: next });
  };
  const handleExport = () => {
    const blob = new Blob([JSON.stringify(edited, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "aethervault-theme.json";
    a.click();
    URL.revokeObjectURL(url);
  };
  const handleImport = async () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      setBusy(true);
      setError(null);
      try {
        const text = await file.text();
        const vars = JSON.parse(text) as Record<string, string>;
        applyVars(vars);
        setEdited(vars);
        setCurrentPreset("importé");
        writePersistedTheme({ preset: "importé", vars });
      } catch (err) {
        setError(err instanceof Error ? err.message : t("settingsFull.theme.applyErr"));
      } finally {
        setBusy(false);
      }
    };
    input.click();
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.theme.title")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.theme.description")}
      </p>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
          gap: 10,
        }}
      >
        {Object.entries(edited).map(([key, value]) => (
          <label key={key} style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <input
              type="color"
              value={cssToHex(value)}
              onChange={(e) => updateVar(key, e.target.value)}
              style={{ width: 28, height: 28, border: "none", background: "none", cursor: "pointer" }}
            />
            <span style={{ fontSize: 12, color: "var(--color-text-muted, #9a9aa3)" }}>{key}</span>
          </label>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 14, flexWrap: "wrap" }}>
        {Object.keys(THEME_PRESETS).map((name) => (
          <Button
            key={name}
            variant={currentPreset === name ? "primary" : "secondary"}
            onClick={() => selectPreset(name)}
          >
            {name === "default"
              ? t("settingsFull.theme.defaultLabel")
              : name.charAt(0).toUpperCase() + name.slice(1)}
          </Button>
        ))}
        <Button variant="secondary" onClick={handleExport}>
          {t("settingsFull.theme.exportBtn")}
        </Button>
        <Button variant="secondary" onClick={() => void handleImport()} disabled={busy}>
          {t("settingsFull.theme.importBtn")}
        </Button>
      </div>
      {error && <p className="avm-settings-error">{error}</p>}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/*  0.5.4 — Section « Typographie » (polices personnalisables)        */
/* ------------------------------------------------------------------ */

const FONT_OPTIONS = [
  "Panchang",
  "Space Grotesk",
  "Manrope",
  "Inter",
  "Roboto",
  "JetBrains Mono",
  "system-ui",
];

type TypographySettings = { display: string; ui: string; body: string; mono: string };

const TYPO_DEFAULTS: TypographySettings = {
  display: "Panchang",
  ui: "Panchang",
  body: "Space Grotesk",
  mono: "Space Grotesk",
};

/** Applique immédiatement les 4 familles via les variables CSS globales. */
function applyTypography(t: TypographySettings): void {
  const root = document.documentElement;
  root.style.setProperty("--font-display", `"${t.display}", system-ui, sans-serif`);
  root.style.setProperty("--font-ui", `"${t.ui}", system-ui, sans-serif`);
  root.style.setProperty("--font-body", `"${t.body}", system-ui, sans-serif`);
  root.style.setProperty("--font-mono", `"${t.mono}", ui-monospace, monospace`);
}

function TypographySection() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<TypographySettings>(TYPO_DEFAULTS);
  useEffect(() => {
    invoke<TypographySettings>("get_typography_settings")
      .then((t) => {
        setSettings(t);
        applyTypography(t);
      })
      .catch(() => {});
  }, []);
  const update = (key: keyof TypographySettings, value: string) => {
    const next = { ...settings, [key]: value };
    setSettings(next);
    applyTypography(next);
    invoke("save_typography_settings", next).catch(() => {});
  };
  const rows: { key: keyof TypographySettings; label: string; hint: string }[] = [
    {
      key: "display",
      label: t("settingsFull.typography.displayLabel"),
      hint: t("settingsFull.typography.displayHint"),
    },
    {
      key: "ui",
      label: t("settingsFull.typography.uiLabel"),
      hint: t("settingsFull.typography.uiHint"),
    },
    {
      key: "body",
      label: t("settingsFull.typography.bodyLabel"),
      hint: t("settingsFull.typography.bodyHint"),
    },
    {
      key: "mono",
      label: t("settingsFull.typography.monoLabel"),
      hint: t("settingsFull.typography.monoHint"),
    },
  ];
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.typography.title")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.typography.description")}
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {rows.map((row) => (
          <div key={row.key} style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{row.label}</div>
              <div style={{ fontSize: 11, color: "var(--color-text-muted, #9a9aa3)" }}>
                {row.hint}
              </div>
            </div>
            <select
              value={settings[row.key]}
              onChange={(e) => update(row.key, e.target.value)}
              style={{
                padding: "7px 10px",
                borderRadius: 8,
                border: "1px solid rgba(255,255,255,.12)",
                background: "rgba(255,255,255,.06)",
                color: "#e8e8ec",
                fontSize: 12,
                fontFamily: `"${settings[row.key]}", system-ui, sans-serif`,
              }}
            >
              {FONT_OPTIONS.map((f) => (
                <option key={f} value={f}>
                  {f === "system-ui" ? t("settingsFull.typography.systemDefault") : f}
                </option>
              ))}
            </select>
          </div>
        ))}
      </div>
    </section>
  );
}

function HidePrivateSection() {
  const { t } = useI18n();
  const [hidePrivate, setHidePrivate] = useState(() => {
    try {
      return localStorage.getItem("avm-home-hide-private") === "1";
    } catch {
      return false;
    }
  });
  const toggle = (value: boolean) => {
    setHidePrivate(value);
    try {
      localStorage.setItem("avm-home-hide-private", value ? "1" : "0");
    } catch {
      // best-effort
    }
    // 0.9.14 — ALIGNEMENT avec HomePage : même événement
    window.dispatchEvent(new Event("avm-home-hide-private-changed"));
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.hidePrivate.title")}</h2>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="checkbox"
          checked={hidePrivate}
          onChange={(e) => toggle(e.target.checked)}
        />
        {t("settingsFull.hidePrivate.label")}
      </label>
      <p className="avm-settings-muted">
        {t("settingsFull.hidePrivate.description")}
      </p>
    </section>
  );
}

function CategoryBackdropSection() {
  const { t } = useI18n();
  const [hidden, setHidden] = useState(readCategoryBackdropHidden);
  const toggle = (value: boolean) => {
    setHidden(value);
    try {
      localStorage.setItem("avm-hide-category-backdrop", value ? "1" : "0");
    } catch {
      // best-effort
    }
    window.dispatchEvent(new Event(CATEGORY_BACKDROP_EVENT));
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.categoryBackdrop.title")}</h2>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="checkbox"
          checked={hidden}
          onChange={(e) => toggle(e.target.checked)}
        />
        {t("settingsFull.categoryBackdrop.label")}
      </label>
      <p className="avm-settings-muted">
        {t("settingsFull.categoryBackdrop.description")}
      </p>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/*  Page Paramètres (assemblage)                                      */
/* ------------------------------------------------------------------ */

type SettingsCategoryId =
  | "general"
  | "appearance"
  | "playback"
  | "libraries"
  | "network"
  | "security";

const SETTINGS_TAB_KEY = "avm-settings-tab";

interface SettingsItemDef {
  id: string;
  category: SettingsCategoryId;
  keywords: string;
  render: () => ReactNode;
}

const SETTINGS_CATEGORIES: ReadonlyArray<{
  id: SettingsCategoryId;
  Icon: typeof SettingsIcon;
  titleKey:
    | "settingsFull.nav.categories.general.title"
    | "settingsFull.nav.categories.appearance.title"
    | "settingsFull.nav.categories.playback.title"
    | "settingsFull.nav.categories.libraries.title"
    | "settingsFull.nav.categories.network.title"
    | "settingsFull.nav.categories.security.title";
  descKey:
    | "settingsFull.nav.categories.general.desc"
    | "settingsFull.nav.categories.appearance.desc"
    | "settingsFull.nav.categories.playback.desc"
    | "settingsFull.nav.categories.libraries.desc"
    | "settingsFull.nav.categories.network.desc"
    | "settingsFull.nav.categories.security.desc";
}> = [
  {
    id: "general",
    Icon: UserCog,
    titleKey: "settingsFull.nav.categories.general.title",
    descKey: "settingsFull.nav.categories.general.desc",
  },
  {
    id: "appearance",
    Icon: Palette,
    titleKey: "settingsFull.nav.categories.appearance.title",
    descKey: "settingsFull.nav.categories.appearance.desc",
  },
  {
    id: "playback",
    Icon: PlayCircle,
    titleKey: "settingsFull.nav.categories.playback.title",
    descKey: "settingsFull.nav.categories.playback.desc",
  },
  {
    id: "libraries",
    Icon: FolderSync,
    titleKey: "settingsFull.nav.categories.libraries.title",
    descKey: "settingsFull.nav.categories.libraries.desc",
  },
  {
    id: "network",
    Icon: Cast,
    titleKey: "settingsFull.nav.categories.network.title",
    descKey: "settingsFull.nav.categories.network.desc",
  },
  {
    id: "security",
    Icon: ShieldCheck,
    titleKey: "settingsFull.nav.categories.security.title",
    descKey: "settingsFull.nav.categories.security.desc",
  },
];

function isValidCategory(v: string | null): v is SettingsCategoryId {
  return (
    v === "general" ||
    v === "appearance" ||
    v === "playback" ||
    v === "libraries" ||
    v === "network" ||
    v === "security"
  );
}

export function SettingsPage() {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const [filterQuery, setFilterQuery] = useState("");

  const paramTab = searchParams.get("tab");
  const [activeTab, setActiveTab] = useState<SettingsCategoryId>(() => {
    if (isValidCategory(paramTab)) return paramTab;
    try {
      const saved = sessionStorage.getItem(SETTINGS_TAB_KEY);
      if (isValidCategory(saved)) return saved;
    } catch {
      /* ignore */
    }
    return "general";
  });

  useEffect(() => {
    if (isValidCategory(paramTab) && paramTab !== activeTab) {
      setActiveTab(paramTab);
    }
  }, [paramTab, activeTab]);

  const selectCategory = (id: SettingsCategoryId) => {
    setActiveTab(id);
    setFilterQuery("");
    try {
      sessionStorage.setItem(SETTINGS_TAB_KEY, id);
    } catch {
      /* ignore */
    }
    const next = new URLSearchParams(searchParams);
    next.set("tab", id);
    setSearchParams(next, { replace: true });
  };

  const items = useMemo<SettingsItemDef[]>(
    () => [
      {
        id: "language",
        category: "general",
        keywords: `${t("settings.language.title")} langue language fr en`,
        render: () => <LanguageSection />,
      },
      {
        id: "avatar",
        category: "general",
        keywords: `${t("settingsFull.profileAvatar.title")} avatar profil photo image`,
        render: () => <ProfileAvatarSection />,
      },
      {
        id: "quickAccess",
        category: "general",
        keywords: `${t("settingsFull.quickAccess.title")} connexion rapide clic password`,
        render: () => <QuickAccessSection />,
      },
      {
        id: "hidePrivate",
        category: "general",
        keywords: `${t("settingsFull.hidePrivate.title")} prive accueil tuile masquer`,
        render: () => <HidePrivateSection />,
      },
      {
        id: "theme",
        category: "appearance",
        keywords: `${t("settingsFull.theme.title")} theme couleurs dark white export import`,
        render: () => <ThemeCustomizerSection />,
      },
      {
        id: "transparentTheme",
        category: "appearance",
        keywords: `${t("settingsFull.transparentTheme.title")} transparence glass flou couleur`,
        render: () => <TransparentThemeSection />,
      },
      {
        id: "typography",
        category: "appearance",
        keywords: `${t("settingsFull.typography.title")} police font typo`,
        render: () => <TypographySection />,
      },
      {
        id: "homeBackdrop",
        category: "appearance",
        keywords: `${t("settingsFull.homeBackdrop.title")} fond accueil wallpaper image`,
        render: () => <HomeBackdropSection />,
      },
      {
        id: "heroTrailer",
        category: "appearance",
        keywords: `${t("settingsFull.heroTrailer.title")} bande annonce trailer youtube hero`,
        render: () => <HeroTrailerSection />,
      },
      {
        id: "categoryBackdrop",
        category: "appearance",
        keywords: `${t("settingsFull.categoryBackdrop.title")} categorie fond films series anime`,
        render: () => <CategoryBackdropSection />,
      },
      {
        id: "animatedBackdrop",
        category: "appearance",
        keywords: `${t("settingsFull.animatedBackdrop.title")} fond anime video boucle mp4`,
        render: () => <AnimatedBackdropSection />,
      },
      {
        id: "renderQuality",
        category: "playback",
        keywords: `${t("settingsFull.renderQuality.title")} 720p 1080p qualite rendu libmpv`,
        render: () => <RenderQualitySection />,
      },
      {
        id: "skip",
        category: "playback",
        keywords: `${t("settingsFull.skip.title")} intro outro generique passer skip`,
        render: () => <SkipSettingsSection />,
      },
      {
        id: "prefetch",
        category: "playback",
        keywords: `${t("settingsFull.prefetch.title")} prechargement tampon cache aetherfy`,
        render: () => <PrefetchSettingsSection />,
      },
      {
        id: "audio",
        category: "playback",
        keywords: `${t("settingsFull.audio.title")} spatialisation cinema casque son`,
        render: () => <AudioSection />,
      },
      {
        id: "equalizer",
        category: "playback",
        keywords: `${t("settingsFull.equalizer.title")} egaliseur eq profil basse clarte surround`,
        render: () => <EqualizerSettingsSection />,
      },
      {
        id: "uiSounds",
        category: "playback",
        keywords: `${t("settingsFull.uiSounds.title")} sons interface clic volume`,
        render: () => <UiSoundsSection />,
      },
      {
        id: "experimental",
        category: "playback",
        keywords: `${t("settingsFull.experimental.title")} lecteur experimental mpv`,
        render: () => <ExperimentalPlayerSection />,
      },
      {
        id: "autoScan",
        category: "libraries",
        keywords: `${t("settingsFull.autoScan.title")} scan dossier bibliotheque auto`,
        render: () => <AutoScanSettingsSection />,
      },
      {
        id: "scanBooster",
        category: "libraries",
        keywords: `${t("settingsFull.scanBooster.title")} booster carte ticket foil scan decouverte`,
        render: () => <ScanBoosterSettingsSection />,
      },
      {
        id: "tmdb",
        category: "libraries",
        keywords: `${t("settingsFull.tmdb.title")} tmdb api metadonnee affiche synopsis`,
        render: () => <TmdbSection />,
      },
      {
        id: "diffuser",
        category: "network",
        keywords: `${t("diffuser.title")} diffuser tv cast ffmpeg ip local tunnel qr`,
        render: () => <DiffuserSection />,
      },
      {
        id: "remote",
        category: "network",
        keywords: `${t("remote.title")} telecommande mobile remote qr wifi ip pare-feu`,
        render: () => <RemoteControlSection />,
      },
      {
        id: "accountSecurity",
        category: "security",
        keywords: `${t("settingsFull.accountSecurity.title")} compte pin mot de passe recuperation`,
        render: () => <AccountSecuritySection />,
      },
      {
        id: "vaultSecurity",
        category: "security",
        keywords: `${t("settingsFull.security.vaultTitle")} coffre prive secret pin`,
        render: () => <SecuritySection />,
      },
      {
        id: "system",
        category: "security",
        keywords: `${t("settings.system.title")} version mise a jour update logs base diagnostic`,
        render: () => <SystemInfoSection />,
      },
      {
        id: "runtimeUpdates",
        category: "security",
        keywords: `${t("settings.system.runtimeTitle")} yt-dlp ytdlp libmpv mpv ffmpeg ffprobe iptv dll codec streaming mise a jour`,
        render: () => <RuntimeUpdatesSection />,
      },
    ],
    [t]
  );

  const normalizedQuery = filterQuery.trim().toLowerCase();
  const isSearching = normalizedQuery.length > 0;
  const visibleItems = useMemo(() => {
    if (isSearching) {
      return items.filter((item) => item.keywords.toLowerCase().includes(normalizedQuery));
    }
    return items.filter((item) => item.category === activeTab);
  }, [items, isSearching, normalizedQuery, activeTab]);

  const activeCategory = SETTINGS_CATEGORIES.find((c) => c.id === activeTab) ?? SETTINGS_CATEGORIES[0];
  const ActiveIcon = activeCategory.Icon;

  return (
    <div className="avm-settings-page">
      <ModernPageHeader
        icon={<SettingsIcon size={26} />}
        tint={PAGE_TINTS.settings}
        kicker={t("settingsFull.kicker")}
        title={t("settings.pageTitle")}
        description={t("settings.pageSubtitle")}
      />

      <div className="avm-settings-layout">
        <aside className="avm-settings-sidebar">
          <div className="avm-settings-search-wrap">
            <Search size={14} className="avm-settings-search-ico" />
            <input
              type="text"
              className="avm-settings-search"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder={t("settingsFull.nav.searchPlaceholder")}
            />
            {filterQuery && (
              <button
                type="button"
                className="avm-settings-search-clear"
                onClick={() => setFilterQuery("")}
                title={t("settingsFull.nav.clearSearch")}
                aria-label={t("settingsFull.nav.clearSearch")}
              >
                <X size={13} />
              </button>
            )}
          </div>

          <nav className="avm-settings-nav" aria-label={t("settings.pageTitle")}>
            {SETTINGS_CATEGORIES.map((cat) => {
              const Icon = cat.Icon;
              const count = items.filter((it) => it.category === cat.id).length;
              const isActive = !isSearching && activeTab === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  className={`avm-settings-tab avm-motion-tab${isActive ? " is-active" : ""}`}
                  onClick={() => selectCategory(cat.id)}
                >
                  {isActive && <AvmActivePill layoutId="avm-settings-nav-pill" variant="settings" />}
                  <Icon size={16} className="avm-settings-tab__ico" />
                  <span className="avm-settings-tab__label">{t(cat.titleKey)}</span>
                  <span className="avm-settings-tab__count">{count}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <div className="avm-settings-content">
          <AvmRevealStage
            revealKey={isSearching ? "settings-search" : `settings-${activeTab}`}
            className="avm-settings-content"
            sweep={!isSearching}
          >
            {!isSearching && (
              <header className="avm-settings-cat-head">
                <div className="avm-settings-cat-head__ico">
                  <ActiveIcon size={20} />
                </div>
                <div>
                  <h2>{t(activeCategory.titleKey)}</h2>
                  <p>{t(activeCategory.descKey)}</p>
                </div>
              </header>
            )}

            {visibleItems.length === 0 ? (
              <div className="avm-settings-empty">
                <p>{t("settingsFull.nav.noSearchMatch")}</p>
              </div>
            ) : (
              <div className="avm-settings-cards avm-stagger-group">
                {visibleItems.map((item) => (
                  <div key={item.id} className="avm-settings-card-slot">
                    {item.render()}
                  </div>
                ))}
              </div>
            )}
          </AvmRevealStage>
        </div>
      </div>
    </div>
  );
}