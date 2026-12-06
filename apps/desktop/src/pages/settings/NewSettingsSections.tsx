import { invoke } from "@tauri-apps/api/core";
import QRCode from "react-qr-code";
import { useEffect, useRef, useState } from "react";
import { Button, Slider } from "@aethervault/ui-kit";
import { convertFileSrc } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { Plus, Trash2 } from "lucide-react";
import {
  addAnimatedBackdrops,
  getAnimatedBackdropLibrary,
  getSelectedId,
  removeAnimatedBackdrop,
  setSelectedId,
} from "../../lib/animatedBackdropLibrary";
import {
  armUiSounds,
  getUiSoundSettings,
  playUiSound,
  setUiSoundSettings,
  subscribeUiSoundSettings,
  type UiSoundId,
  type UiSoundSettings,
} from "../../features/sound/uiSounds";
import {
  getHeroTrailerEnabled,
  setHeroTrailerEnabled,
  subscribeHeroTrailerEnabled,
} from "../../features/trailer/heroTrailerSetting";
import {
  ACCENT_SWATCHES,
  DEFAULT_TRANSPARENT_COLORS,
  TRANSPARENT_PALETTES,
  applyTransparentColors,
  contrastRatio,
  currentTransparentColors,
  mixHex,
  resetTransparentColors,
  type TransparentColors,
} from "../../theme/transparentColors";
import { TRANSPARENT_THEME_VARS, writePersistedTheme } from "../../theme/persistedCustomTheme";
import { useI18n, type TranslationKey } from "../../i18n";
import "./settings-sections.css";

const SOUND_TESTS: { id: UiSoundId; labelKey: TranslationKey }[] = [
  { id: "tap-primary", labelKey: "settingsFull.uiSounds.sounds.tapPrimary" },
  { id: "toggle-on", labelKey: "settingsFull.uiSounds.sounds.toggleOn" },
  { id: "nav", labelKey: "settingsFull.uiSounds.sounds.nav" },
  { id: "open", labelKey: "settingsFull.uiSounds.sounds.open" },
  { id: "success", labelKey: "settingsFull.uiSounds.sounds.success" },
  { id: "error", labelKey: "settingsFull.uiSounds.sounds.error" },
  { id: "notify", labelKey: "settingsFull.uiSounds.sounds.notify" },
  { id: "favorite", labelKey: "settingsFull.uiSounds.sounds.favorite" },
  { id: "unlock", labelKey: "settingsFull.uiSounds.sounds.unlock" },
  { id: "welcome", labelKey: "settingsFull.uiSounds.sounds.welcome" },
];

/** Paramètres → Sons de l'interface (0.7.8). */
export function UiSoundsSection() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<UiSoundSettings>(() => getUiSoundSettings());
  const previewTimer = useRef<number | null>(null);
  useEffect(() => subscribeUiSoundSettings(setSettings), []);
  useEffect(() => () => {
    if (previewTimer.current) window.clearTimeout(previewTimer.current);
  }, []);

  const update = (patch: Partial<UiSoundSettings>) => setSettings(setUiSoundSettings(patch));
  const onVolume = (percent: number) => {
    update({ volume: percent / 100 });
    // Aperçu du nouveau niveau, une fois le curseur posé.
    if (previewTimer.current) window.clearTimeout(previewTimer.current);
    previewTimer.current = window.setTimeout(() => {
      armUiSounds();
      playUiSound("tap-primary");
    }, 160);
  };

  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.uiSounds.title")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.uiSounds.description")}
      </p>
      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(e) => update({ enabled: e.target.checked })}
        />
        {t("settingsFull.uiSounds.enableLabel")}
      </label>
      <div className="avm-volume-row">
        <span>{t("settingsFull.uiSounds.volume")}</span>
        <Slider
          value={Math.round(settings.volume * 100)}
          min={0}
          max={100}
          step={1}
          onChange={onVolume}
          ariaLabel={t("settingsFull.uiSounds.volumeAria")}
        />
        <span className="avm-volume-row__value">{Math.round(settings.volume * 100)} %</span>
      </div>
      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", marginBottom: 6 }}>
        <input
          type="checkbox"
          checked={settings.welcome}
          disabled={!settings.enabled}
          onChange={(e) => update({ welcome: e.target.checked })}
        />
        {t("settingsFull.uiSounds.welcomeLabel")}
      </label>
      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
        <input
          type="checkbox"
          checked={settings.hover}
          disabled={!settings.enabled}
          onChange={(e) => update({ hover: e.target.checked })}
        />
        {t("settingsFull.uiSounds.hoverLabel")}
      </label>
      <div className="avm-sound-tests" role="group" aria-label={t("settingsFull.uiSounds.testGroupAria")}>
        {SOUND_TESTS.map((test) => (
          <Button
            key={test.id}
            variant="secondary"
            data-sound="none"
            disabled={!settings.enabled}
            onClick={() => {
              armUiSounds();
              playUiSound(test.id);
            }}
          >
            {t(test.labelKey)}
          </Button>
        ))}
      </div>
    </section>
  );
}

/** Paramètres → Bande-annonce dans le Héro de l'accueil (0.7.8). */
export function HeroTrailerSection() {
  const { t } = useI18n();
  const [enabled, setEnabled] = useState(() => getHeroTrailerEnabled());
  useEffect(() => subscribeHeroTrailerEnabled(setEnabled), []);
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.heroTrailer.title")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.heroTrailer.description")}
      </p>
      <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setHeroTrailerEnabled(e.target.checked)}
        />
        {t("settingsFull.heroTrailer.enableLabel")}
      </label>
    </section>
  );
}

function ColorRow({
  label,
  color,
  onColor,
  opacity,
  onOpacity,
  colorAria,
  opacityAria,
}: {
  label: string;
  color: string;
  onColor: (hex: string) => void;
  opacity?: number;
  onOpacity?: (value: number) => void;
  colorAria: string;
  opacityAria?: string;
}) {
  return (
    <>
      <span className="avm-tcolors__label">{label}</span>
      <input
        type="color"
        className="avm-tcolors__color"
        value={color}
        onChange={(e) => onColor(e.target.value)}
        aria-label={colorAria}
      />
      {opacity !== undefined && onOpacity ? (
        <>
          <Slider
            value={Math.round(opacity * 100)}
            min={10}
            max={100}
            step={1}
            onChange={(v) => onOpacity(v / 100)}
            ariaLabel={opacityAria ?? colorAria}
          />
          <span className="avm-tcolors__pct">{Math.round(opacity * 100)} %</span>
        </>
      ) : (
        <>
          <span />
          <span />
        </>
      )}
    </>
  );
}

/**
 * Paramètres → Thème transparent : couleurs de l'interface (0.7.8).
 * Teinte + opacité pour le fond, les panneaux et la barre latérale, couleur
 * d'accentuation, couleur du texte, ambiances prêtes à l'emploi. Tout s'applique
 * en direct et se conserve au redémarrage.
 */
export function TransparentThemeSection() {
  const { locale, t } = useI18n();
  const [state, setState] = useState(() => currentTransparentColors());
  useEffect(() => {
    const refresh = () => setState(currentTransparentColors());
    window.addEventListener("avm-theme-changed", refresh);
    return () => window.removeEventListener("avm-theme-changed", refresh);
  }, []);

  const { active, preset, colors } = state;
  const change = (patch: Partial<TransparentColors>) => applyTransparentColors({ ...colors, ...patch });
  const activate = () => {
    writePersistedTheme({ preset: "transparent", vars: { ...TRANSPARENT_THEME_VARS } });
    const root = document.documentElement;
    for (const [key, value] of Object.entries(TRANSPARENT_THEME_VARS)) root.style.setProperty(key, value);
  };
  const samePalette = (c: TransparentColors) =>
    c.accent === colors.accent && c.background === colors.background && c.panels === colors.panels &&
    c.sidebar === colors.sidebar && c.text === colors.text;

  // Lisibilité : texte sur panneaux (couleurs opaques, hors transparence).
  const lowContrast = active && contrastRatio(colors.text, mixHex(colors.panels, colors.background, 0.5)) < 4.5;

  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.transparentTheme.title")}</h2>
      {!active ? (
        <>
          <p className="avm-settings-muted">
            {t("settingsFull.transparentTheme.inactiveNote", { preset })}
          </p>
          <Button variant="secondary" onClick={activate}>
            {t("settingsFull.transparentTheme.useBtn")}
          </Button>
        </>
      ) : (
        <>
          <p className="avm-settings-muted">
            {t("settingsFull.transparentTheme.description")}
          </p>
          <div className="avm-tcolors__palettes" role="group" aria-label={t("settingsFull.transparentTheme.palettesAria")}>
            {TRANSPARENT_PALETTES.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`avm-tcolors__palette${samePalette(p.colors) ? " avm-tcolors__palette--on" : ""}`}
                onClick={() =>
                  applyTransparentColors({
                    ...p.colors,
                    // On garde les opacités choisies par l'utilisateur.
                    backgroundOpacity: colors.backgroundOpacity,
                    panelsOpacity: colors.panelsOpacity,
                    sidebarOpacity: colors.sidebarOpacity,
                  })
                }
              >
                <span className="avm-tcolors__dots" aria-hidden="true">
                  <i style={{ background: p.colors.accent }} />
                  <i style={{ background: p.colors.panels }} />
                  <i style={{ background: p.colors.background }} />
                </span>
                {locale === "en" ? p.labelEn : p.label}
              </button>
            ))}
          </div>

          <div className="avm-tcolors__grid">
            <span className="avm-tcolors__label">{t("settingsFull.transparentTheme.accentLabel")}</span>
            <input
              type="color"
              className="avm-tcolors__color"
              value={colors.accent}
              onChange={(e) => change({ accent: e.target.value })}
              aria-label={t("settingsFull.transparentTheme.accentAria")}
            />
            <div className="avm-tcolors__swatches" role="group" aria-label={t("settingsFull.transparentTheme.swatchesAria")}>
              {ACCENT_SWATCHES.map((hex) => (
                <button
                  key={hex}
                  type="button"
                  className={`avm-tcolors__swatch${colors.accent === hex ? " avm-tcolors__swatch--on" : ""}`}
                  style={{ background: hex }}
                  onClick={() => change({ accent: hex })}
                  aria-label={t("settingsFull.transparentTheme.accentSwatchAria", { hex })}
                />
              ))}
            </div>
            <span />
            <ColorRow
              label={t("settingsFull.transparentTheme.backgroundLabel")}
              color={colors.background}
              onColor={(background) => change({ background })}
              opacity={colors.backgroundOpacity}
              onOpacity={(backgroundOpacity) => change({ backgroundOpacity })}
              colorAria={t("settingsFull.transparentTheme.colorAria", {
                label: t("settingsFull.transparentTheme.backgroundLabel"),
              })}
              opacityAria={t("settingsFull.transparentTheme.opacityAria", {
                label: t("settingsFull.transparentTheme.backgroundLabel"),
              })}
            />
            <ColorRow
              label={t("settingsFull.transparentTheme.panelsLabel")}
              color={colors.panels}
              onColor={(panels) => change({ panels })}
              opacity={colors.panelsOpacity}
              onOpacity={(panelsOpacity) => change({ panelsOpacity })}
              colorAria={t("settingsFull.transparentTheme.colorAria", {
                label: t("settingsFull.transparentTheme.panelsLabel"),
              })}
              opacityAria={t("settingsFull.transparentTheme.opacityAria", {
                label: t("settingsFull.transparentTheme.panelsLabel"),
              })}
            />
            <ColorRow
              label={t("settingsFull.transparentTheme.sidebarLabel")}
              color={colors.sidebar}
              onColor={(sidebar) => change({ sidebar })}
              opacity={colors.sidebarOpacity}
              onOpacity={(sidebarOpacity) => change({ sidebarOpacity })}
              colorAria={t("settingsFull.transparentTheme.colorAria", {
                label: t("settingsFull.transparentTheme.sidebarLabel"),
              })}
              opacityAria={t("settingsFull.transparentTheme.opacityAria", {
                label: t("settingsFull.transparentTheme.sidebarLabel"),
              })}
            />
            <ColorRow
              label={t("settingsFull.transparentTheme.textLabel")}
              color={colors.text}
              onColor={(text) => change({ text })}
              colorAria={t("settingsFull.transparentTheme.colorAria", {
                label: t("settingsFull.transparentTheme.textLabel"),
              })}
            />
          </div>
          {lowContrast && (
            <p className="avm-tcolors__warn" role="note">
              {t("settingsFull.transparentTheme.lowContrastWarn")}
            </p>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              resetTransparentColors();
            }}
            disabled={samePalette(DEFAULT_TRANSPARENT_COLORS) && colors.backgroundOpacity === DEFAULT_TRANSPARENT_COLORS.backgroundOpacity &&
              colors.panelsOpacity === DEFAULT_TRANSPARENT_COLORS.panelsOpacity && colors.sidebarOpacity === DEFAULT_TRANSPARENT_COLORS.sidebarOpacity}
          >
            {t("settingsFull.transparentTheme.resetBtn")}
          </Button>
        </>
      )}
    </section>
  );
}

/**
Paramètres → Fond animé (panneau FUSIONNÉ, 0.8.0) : bibliothèque
personnelle de fonds animés. Vidéos locales (mp4, webm…) lues en
boucle, muettes, derrière toute l'interface ; la vidéo sélectionnée
ici est prioritaire sur les fonds intégrés et sur l'ancienne vidéo
personnelle. Rendu SANS <section> propre : ce bloc s'insère dans le
panneau « Fond animé » de SettingsPage.
*/
export function AnimatedBackdropLibrarySection() {
  const { t } = useI18n();
  const [library, setLibrary] = useState(getAnimatedBackdropLibrary);
  const [selected, setSelected] = useState<string | null>(getSelectedId);
  useEffect(() => {
    const refresh = () => {
      setLibrary(getAnimatedBackdropLibrary());
      setSelected(getSelectedId());
    };
    window.addEventListener("avm-home-backdrop-changed", refresh);
    return () => window.removeEventListener("avm-home-backdrop-changed", refresh);
  }, []);

  const pick = async () => {
    const picked = await open({
      multiple: true,
      filters: [{ name: t("settingsFull.animatedBackdrop.libFilterName"), extensions: ["mp4", "webm", "mov", "mkv"] }],
    });
    if (!picked) return;
    const paths = (Array.isArray(picked) ? picked : [picked]).map(String);
    setLibrary(addAnimatedBackdrops(paths));
  };

  return (
    <div>
      <h3 style={{ fontSize: 15, fontWeight: 700, margin: "18px 0 6px" }}>
        {t("settingsFull.animatedBackdrop.libTitle")}
      </h3>
      <p className="avm-settings-muted">
        {t("settingsFull.animatedBackdrop.libDesc")}
      </p>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <Button variant="secondary" onClick={() => void pick()}>
          <Plus size={14} /> {t("settingsFull.animatedBackdrop.libAddBtn")}
        </Button>
        {selected !== null && (
          <Button variant="ghost" onClick={() => setSelectedId(null)}>
            {t("settingsFull.animatedBackdrop.libResetBtn")}
          </Button>
        )}
      </div>
      {library.length === 0 ? (
        <p className="avm-settings-muted">{t("settingsFull.animatedBackdrop.libEmpty")}</p>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
            gap: 12,
          }}
        >
          {library.map((entry) => {
            const isOn = selected === entry.id;
            return (
              <div
                key={entry.id}
                style={{
                  border: `1px solid ${isOn ? "var(--color-accent, #7c5cff)" : "rgba(255,255,255,.08)"}`,
                  borderRadius: 12,
                  padding: 8,
                  background: isOn ? "rgba(124,92,255,.12)" : "rgba(255,255,255,.03)",
                }}
              >
                <video
                  src={convertFileSrc(entry.path)}
                  muted
                  loop
                  playsInline
                  preload="metadata"
                  onClick={() => setSelectedId(entry.id)}
                  onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})}
                  onMouseLeave={(e) => e.currentTarget.pause()}
                  style={{
                    width: "100%",
                    aspectRatio: "16/9",
                    objectFit: "cover",
                    borderRadius: 8,
                    background: "#000",
                    cursor: "pointer",
                    display: "block",
                  }}
                />
                <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 8 }}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(entry.id)}
                    style={{
                      flex: 1,
                      textAlign: "left",
                      background: "transparent",
                      border: "none",
                      color: "inherit",
                      cursor: "pointer",
                      fontSize: 12.5,
                      fontWeight: isOn ? 700 : 500,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {entry.name}
                  </button>
                  <Button
                    variant="ghost"
                    onClick={() => setLibrary(removeAnimatedBackdrop(entry.id))}
                  >
                    <Trash2 size={13} />
                  </Button>
                </div>
                {isOn && (
                  <p style={{ fontSize: 11, color: "var(--color-accent, #7c5cff)", margin: "4px 0 0" }}>
                    {t("settingsFull.animatedBackdrop.libActive")}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
/** Paramètres → Télécommande mobile (0.8.x) : serveur local + QR d'appairage. */
export function RemoteControlSection() {
  const [info, setInfo] = useState<{ url: string; token: string; port: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    invoke<{ url: string; token: string; port: number } | null>("remote_status")
      .then(setInfo)
      .catch(() => setInfo(null));
  }, []);
  const toggle = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (on) {
        const started = await invoke<{ url: string; token: string; port: number }>("remote_start");
        setInfo(started);
        localStorage.setItem("avm-remote-enabled", "1");
      } else {
        await invoke("remote_stop");
        setInfo(null);
        localStorage.setItem("avm-remote-enabled", "0");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const copy = async () => {
    if (!info) return;
    try {
      await navigator.clipboard.writeText(info.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Copie impossible.");
    }
  };
  return (
    <section className="avm-settings-section">
      <h2>Télécommande mobile</h2>
      <p className="avm-settings-muted">
        Transforme votre téléphone en télécommande : même réseau Wi-Fi que ce PC, scannez le
        QR code (ou ouvrez le lien), puis pilotez la lecture, la navigation et la recherche.
        La page est installable sur l'écran d'accueil du téléphone (PWA).
      </p>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="checkbox"
          checked={info !== null}
          disabled={busy}
          onChange={(e) => void toggle(e.target.checked)}
        />
        Activer la télécommande mobile
      </label>
      {info && (
        <div style={{ display: "flex", gap: 18, alignItems: "center", flexWrap: "wrap", marginTop: 14 }}>
          <div style={{ background: "#fff", padding: 10, borderRadius: 12 }}>
            <QRCode value={info.url} size={148} />
          </div>
          <div style={{ minWidth: 220, flex: 1 }}>
            <p className="avm-settings-muted" style={{ wordBreak: "break-all" }}>{info.url}</p>
            <Button variant="secondary" onClick={() => void copy()}>
              {copied ? "Lien copié ✓" : "Copier le lien"}
            </Button>
            <p className="avm-settings-muted">
              Port {info.port} · token d'appairage intégré au lien. Windows peut demander
              une autorisation pare-feu (réseau privé) : acceptez-la une seule fois.
            </p>
          </div>
        </div>
      )}
      {error && <p className="avm-settings-error">{error}</p>}
    </section>
  );
}