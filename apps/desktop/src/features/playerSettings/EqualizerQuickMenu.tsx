import { useEffect, useRef, useState } from "react";
import { useInRouterContext, useNavigate } from "react-router-dom";
import { Check, Settings2, SlidersHorizontal } from "lucide-react";
import { IconButton } from "@aethervault/ui-kit";
import { useI18n } from "../../i18n";
import {
  equalizerApi,
  getPresetDisplayName,
  subscribeEqualizerState,
  type EqualizerStatePayload,
} from "./equalizerApi";
import "./equalizer.css";

interface EqualizerQuickMenuProps {
  /** Style du bouton déclencheur selon le lecteur hôte. */
  variant?: "icon-button" | "afy" | "audio";
  /** Appelé avant de naviguer vers Paramètres (ex. fermer le mode immersif / plein écran). */
  onOpenSettings?: () => void;
}

function RouterSettingsShortcut({
  onClose,
  onOpenSettings,
  label,
}: {
  onClose: () => void;
  onOpenSettings?: () => void;
  label: string;
}) {
  const navigate = useNavigate();
  return (
    <>
      <div className="avm-eq-popover__sep" />
      <button
        type="button"
        className="avm-eq-popover__gear"
        onClick={() => {
          onClose();
          onOpenSettings?.();
          navigate("/settings?tab=playback");
        }}
      >
        <span>{label}</span>
        <Settings2 size={14} />
      </button>
    </>
  );
}

/**
 * Bouton raccourci dans les lecteurs (Vidéo, AetherFy Vidéo, AetherFy Musique)
 * pour basculer instantanément entre les profils d'égaliseur et vos profils
 * personnalisés sauvegardés dans les Paramètres.
 */
export function EqualizerQuickMenu({
  variant = "icon-button",
  onOpenSettings,
}: EqualizerQuickMenuProps) {
  const { t } = useI18n();
  const inRouter = useInRouterContext();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [eqState, setEqState] = useState<EqualizerStatePayload | null>(null);

  useEffect(() => {
    let alive = true;
    equalizerApi
      .getState()
      .then((res) => {
        if (alive) setEqState(res);
      })
      .catch(() => {});
    const unsub = subscribeEqualizerState((res) => setEqState(res));
    return () => {
      alive = false;
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const isActive = Boolean(eqState?.config.enabled);
  const profiles = [
    ...(eqState?.builtin_presets ?? []),
    ...(eqState?.custom_profiles ?? []),
  ];
  const label = t("settingsFull.equalizer.quickBtn");

  const choose = async (profileId: string) => {
    try {
      const res = await equalizerApi.selectProfile(profileId);
      setEqState(res);
      setOpen(false);
    } catch {
      // best-effort
    }
  };

  return (
    <div ref={wrapRef} className="avm-eq-quick-wrap">
      {variant === "icon-button" ? (
        <IconButton label={label} onClick={() => setOpen((v) => !v)}>
          <SlidersHorizontal
            size={16}
            style={isActive ? { color: "var(--color-accent, #7c5cff)" } : undefined}
          />
        </IconButton>
      ) : variant === "afy" ? (
        <button
          type="button"
          className="afy-controls__btn"
          onClick={() => setOpen((v) => !v)}
          title={label}
          aria-label={label}
          style={isActive ? { color: "var(--color-accent, #7c5cff)" } : undefined}
        >
          <SlidersHorizontal size={16} />
        </button>
      ) : (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          title={label}
          aria-label={label}
          style={{
            background: "transparent",
            border: "none",
            cursor: "pointer",
            display: "inline-flex",
            padding: 6,
            color: isActive ? "var(--color-accent, #7c5cff)" : "#e8e8ec",
          }}
        >
          <SlidersHorizontal size={18} />
        </button>
      )}

      {open && (
        <div className="avm-eq-popover" role="menu" aria-label={label}>
          <div className="avm-eq-popover__head">
            <span>{t("settingsFull.equalizer.quickHeading")}</span>
            <span>
              {isActive
                ? t("settingsFull.equalizer.statusOn")
                : t("settingsFull.equalizer.statusOff")}
            </span>
          </div>

          {profiles.map((p) => {
            const selected = eqState?.active_profile_id === p.id;
            return (
              <button
                key={p.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                className={`avm-eq-popover__item${selected ? " is-active" : ""}`}
                onClick={() => void choose(p.id)}
              >
                <span>{getPresetDisplayName(p, t)}</span>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  {!p.builtin && (
                    <span className="avm-eq-popover__tag">
                      {t("settingsFull.equalizer.customTag")}
                    </span>
                  )}
                  {selected && <Check size={14} />}
                </span>
              </button>
            );
          })}

          {inRouter && (
            <RouterSettingsShortcut
              onClose={() => setOpen(false)}
              onOpenSettings={onOpenSettings}
              label={t("settingsFull.equalizer.openSettingsBtn")}
            />
          )}
        </div>
      )}
    </div>
  );
}
