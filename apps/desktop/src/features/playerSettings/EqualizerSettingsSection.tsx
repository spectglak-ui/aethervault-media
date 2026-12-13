import { useEffect, useMemo, useRef, useState } from "react";
import { Power, RotateCcw, Save, Trash2 } from "lucide-react";
import { Button } from "@aethervault/ui-kit";
import { useI18n } from "../../i18n";
import {
  EQ_BAND_LABELS,
  equalizerApi,
  getPresetDisplayName,
  subscribeEqualizerState,
  type EqualizerFilterConfig,
  type EqualizerStatePayload,
} from "./equalizerApi";
import "./equalizer.css";

const EMPTY_CONFIG: EqualizerFilterConfig = {
  enabled: false,
  bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  clarity: 0,
  ambience: 0,
  surround: 0,
  dynamic_boost: 0,
  bass_boost: 0,
};

function buildCurvePath(bands: number[]): { line: string; area: string; pts: { x: number; y: number }[] } {
  const width = 1000;
  const height = 176;
  const padY = 18;
  const usableH = height - padY * 2;
  const pts = bands.map((db, i) => {
    const x = ((i + 0.5) / bands.length) * width;
    const norm = Math.max(-12, Math.min(12, db));
    const y = padY + ((12 - norm) / 24) * usableH;
    return { x, y };
  });
  if (pts.length === 0) return { line: "", area: "", pts: [] };
  let line = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i];
    const p1 = pts[i + 1];
    const mx = ((p0.x + p1.x) / 2).toFixed(1);
    line += ` C ${mx} ${p0.y.toFixed(1)}, ${mx} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  const area = `${line} L ${last.x.toFixed(1)} ${height} L ${pts[0].x.toFixed(1)} ${height} Z`;
  return { line, area, pts };
}

/**
 * Égaliseur audio 10 bandes + effets DSP + gestion des profils personnalisés
 * (inspiré de l'interface FxSound, adapté au thème AetherVault Media).
 */
export function EqualizerSettingsSection() {
  const { t } = useI18n();
  const [state, setState] = useState<EqualizerStatePayload | null>(null);
  const [draftConfig, setDraftConfig] = useState<EqualizerFilterConfig>(EMPTY_CONFIG);
  const [activeId, setActiveId] = useState<string>("off");
  const [saveName, setSaveName] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const applyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    let alive = true;
    equalizerApi
      .getState()
      .then((res) => {
        if (!alive) return;
        setState(res);
        setActiveId(res.active_profile_id);
        setDraftConfig(res.config);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    const unsub = subscribeEqualizerState((res) => {
      setState(res);
      setActiveId(res.active_profile_id);
      setDraftConfig(res.config);
    });
    return () => {
      alive = false;
      unsub();
      if (applyTimerRef.current !== undefined) window.clearTimeout(applyTimerRef.current);
    };
  }, []);

  const allProfiles = useMemo(
    () => [...(state?.builtin_presets ?? []), ...(state?.custom_profiles ?? [])],
    [state],
  );
  const currentCustom = useMemo(
    () => state?.custom_profiles.find((p) => p.id === activeId) ?? null,
    [state, activeId],
  );

  const scheduleApply = (nextId: string, nextCfg: EqualizerFilterConfig) => {
    setError(null);
    setFeedback(null);
    if (applyTimerRef.current !== undefined) {
      window.clearTimeout(applyTimerRef.current);
    }
    applyTimerRef.current = window.setTimeout(() => {
      void equalizerApi
        .apply(nextId, nextCfg)
        .then((res) => setState(res))
        .catch((e) => setError(String(e)));
    }, 80);
  };

  const updateBand = (index: number, db: number) => {
    const bands = [...draftConfig.bands];
    bands[index] = db;
    const nextCfg: EqualizerFilterConfig = {
      ...draftConfig,
      enabled: true,
      bands,
    };
    const nextId = currentCustom ? currentCustom.id : "custom";
    setActiveId(nextId);
    setDraftConfig(nextCfg);
    scheduleApply(nextId, nextCfg);
  };

  const updateEffect = (
    field: "clarity" | "ambience" | "surround" | "dynamic_boost" | "bass_boost",
    val: number,
  ) => {
    const nextCfg: EqualizerFilterConfig = {
      ...draftConfig,
      enabled: true,
      [field]: val,
    };
    const nextId = currentCustom ? currentCustom.id : "custom";
    setActiveId(nextId);
    setDraftConfig(nextCfg);
    scheduleApply(nextId, nextCfg);
  };

  const togglePower = async () => {
    const nextEnabled = !draftConfig.enabled;
    const nextCfg: EqualizerFilterConfig = {
      ...draftConfig,
      enabled: nextEnabled,
    };
    setDraftConfig(nextCfg);
    setError(null);
    try {
      const res = await equalizerApi.apply(activeId, nextCfg);
      setState(res);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleSelectProfile = async (profileId: string) => {
    setError(null);
    setFeedback(null);
    try {
      const res = await equalizerApi.selectProfile(profileId);
      setState(res);
      setActiveId(res.active_profile_id);
      setDraftConfig(res.config);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleResetFlat = async () => {
    const nextCfg: EqualizerFilterConfig = {
      ...EMPTY_CONFIG,
      enabled: true,
    };
    setActiveId("custom");
    setDraftConfig(nextCfg);
    setError(null);
    setFeedback(null);
    try {
      const res = await equalizerApi.apply("custom", nextCfg);
      setState(res);
    } catch (e) {
      setError(String(e));
    }
  };

  const handleSaveNewProfile = async () => {
    const name = saveName.trim();
    if (!name) return;
    setSaving(true);
    setError(null);
    try {
      const res = await equalizerApi.saveProfile(name, { ...draftConfig, enabled: true }, null);
      setState(res);
      setActiveId(res.active_profile_id);
      setDraftConfig(res.config);
      setSaveName("");
      setFeedback(t("settingsFull.equalizer.savedMsg", { name }));
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateCurrentCustom = async () => {
    if (!currentCustom) return;
    setSaving(true);
    setError(null);
    try {
      const res = await equalizerApi.saveProfile(
        currentCustom.name,
        draftConfig,
        currentCustom.id,
      );
      setState(res);
      setFeedback(t("settingsFull.equalizer.updatedMsg", { name: currentCustom.name }));
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteCurrentCustom = async () => {
    if (!currentCustom) return;
    setSaving(true);
    setError(null);
    try {
      const res = await equalizerApi.deleteProfile(currentCustom.id);
      setState(res);
      setActiveId(res.active_profile_id);
      setDraftConfig(res.config);
      setFeedback(t("settingsFull.equalizer.deletedMsg"));
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const curve = useMemo(() => buildCurvePath(draftConfig.bands), [draftConfig.bands]);

  const effectRows: {
    key: "clarity" | "ambience" | "surround" | "dynamic_boost" | "bass_boost";
    label: string;
    value: number;
  }[] = [
    { key: "clarity", label: t("settingsFull.equalizer.clarity"), value: draftConfig.clarity },
    { key: "ambience", label: t("settingsFull.equalizer.ambience"), value: draftConfig.ambience },
    { key: "surround", label: t("settingsFull.equalizer.surround"), value: draftConfig.surround },
    {
      key: "dynamic_boost",
      label: t("settingsFull.equalizer.dynamicBoost"),
      value: draftConfig.dynamic_boost,
    },
    { key: "bass_boost", label: t("settingsFull.equalizer.bassBoost"), value: draftConfig.bass_boost },
  ];

  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.equalizer.title")}</h2>

      <div className="avm-eq-shell">
        <div className="avm-eq-topbar">
          <div className="avm-eq-profile-bar">
            <select
              className="avm-eq-select"
              aria-label={t("settingsFull.equalizer.profileLabel")}
              value={allProfiles.some((p) => p.id === activeId) ? activeId : "__custom__"}
              onChange={(e) => {
                if (e.target.value !== "__custom__") {
                  void handleSelectProfile(e.target.value);
                }
              }}
            >
              {!allProfiles.some((p) => p.id === activeId) && (
                <option value="__custom__">{t("settingsFull.equalizer.unsavedLabel")}</option>
              )}
              <optgroup label={t("settingsFull.equalizer.builtinGroup")}>
                {(state?.builtin_presets ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {getPresetDisplayName(p, t)}
                  </option>
                ))}
              </optgroup>
              {(state?.custom_profiles.length ?? 0) > 0 && (
                <optgroup label={t("settingsFull.equalizer.customGroup")}>
                  {state!.custom_profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            <Button variant="ghost" onClick={() => void handleResetFlat()}>
              <RotateCcw size={14} />
              <span>{t("settingsFull.equalizer.resetFlat")}</span>
            </Button>

            {currentCustom && (
              <>
                <Button
                  variant="secondary"
                  disabled={saving}
                  onClick={() => void handleUpdateCurrentCustom()}
                >
                  <Save size={14} />
                  <span>{t("settingsFull.equalizer.updateProfile")}</span>
                </Button>
                <Button
                  variant="danger"
                  disabled={saving}
                  onClick={() => void handleDeleteCurrentCustom()}
                >
                  <Trash2 size={14} />
                  <span>{t("settingsFull.equalizer.deleteProfile")}</span>
                </Button>
              </>
            )}
          </div>

          <button
            type="button"
            className={`avm-eq-power${draftConfig.enabled ? " is-on" : ""}`}
            onClick={() => void togglePower()}
            aria-pressed={draftConfig.enabled}
          >
            <Power size={15} />
            <span>
              {draftConfig.enabled
                ? t("settingsFull.equalizer.statusOn")
                : t("settingsFull.equalizer.statusOff")}
            </span>
          </button>
        </div>

        <div className={`avm-eq-board${!draftConfig.enabled ? " is-bypassed" : ""}`}>
          <div className="avm-eq-effects">
            {effectRows.map((row) => (
              <div key={row.key} className="avm-eq-effect-row">
                <div className="avm-eq-effect-head">
                  <span>{row.label}</span>
                  <span className="avm-eq-effect-val">{row.value}</span>
                </div>
                <input
                  type="range"
                  className="avm-eq-range"
                  min={0}
                  max={10}
                  step={1}
                  value={row.value}
                  aria-label={row.label}
                  onChange={(e) => updateEffect(row.key, Number(e.target.value))}
                />
              </div>
            ))}
          </div>

          <div className="avm-eq-bands-panel">
            <div className="avm-eq-curve-stage">
              <svg
                className="avm-eq-svg"
                viewBox="0 0 1000 176"
                preserveAspectRatio="none"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="avmEqAreaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--color-accent, #7c5cff)" stopOpacity="0.34" />
                    <stop offset="100%" stopColor="var(--color-accent, #7c5cff)" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <line
                  x1="0"
                  y1="88"
                  x2="1000"
                  y2="88"
                  stroke="rgba(255,255,255,0.12)"
                  strokeDasharray="4 6"
                />
                {curve.area && <path d={curve.area} fill="url(#avmEqAreaGrad)" />}
                {curve.line && (
                  <path
                    d={curve.line}
                    fill="none"
                    stroke="var(--color-accent, #7c5cff)"
                    strokeWidth="2.6"
                  />
                )}
                {curve.pts.map((pt, i) => (
                  <circle
                    key={i}
                    cx={pt.x}
                    cy={pt.y}
                    r="5.5"
                    fill="#0d0e14"
                    stroke="var(--color-accent, #7c5cff)"
                    strokeWidth="2.5"
                  />
                ))}
              </svg>

              <div className="avm-eq-columns">
                {EQ_BAND_LABELS.map((freq, idx) => (
                  <div key={freq} className="avm-eq-col">
                    <input
                      type="range"
                      className="avm-eq-vslider"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={draftConfig.bands[idx] ?? 0}
                      aria-label={freq}
                      onChange={(e) => updateBand(idx, Number(e.target.value))}
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="avm-eq-labels-row">
              {EQ_BAND_LABELS.map((freq, idx) => {
                const db = draftConfig.bands[idx] ?? 0;
                const pct = Math.round(((db + 12) / 24) * 75);
                const label = db > 0 ? `+${Number(db.toFixed(1))}` : `${Number(db.toFixed(1))}`;
                return (
                  <div key={freq} className="avm-eq-band-meta">
                    <span className="avm-eq-band-freq">{freq}</span>
                    <div
                      className="avm-eq-dial"
                      style={{ ["--dial-pct" as string]: `${pct}%` }}
                      title={`${freq} : ${label} dB`}
                    >
                      {label}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        <div className="avm-eq-save-row">
          <input
            type="text"
            className="avm-eq-input"
            value={saveName}
            onChange={(e) => setSaveName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleSaveNewProfile();
            }}
            placeholder={t("settingsFull.equalizer.savePlaceholder")}
          />
          <Button
            variant="primary"
            disabled={saving || !saveName.trim()}
            onClick={() => void handleSaveNewProfile()}
          >
            <Save size={14} />
            <span>{t("settingsFull.equalizer.saveNewBtn")}</span>
          </Button>
        </div>

        <p className="avm-settings-muted">{t("settingsFull.equalizer.description")}</p>

        {feedback && (
          <p role="status" style={{ margin: 0, fontSize: 13, color: "var(--color-success, #6ee7a8)" }}>
            {feedback}
          </p>
        )}
        {error && (
          <p role="alert" style={{ margin: 0, fontSize: 13, color: "var(--color-danger, #f28b82)" }}>
            {error}
          </p>
        )}
      </div>
    </section>
  );
}
