import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useI18n } from "../../i18n";

type TypographySettings = { display: string; ui: string; body: string; mono: string };

const FONT_OPTIONS = [
  "Panchang",
  "Space Grotesk",
  // FONCTIONNALITÉ : police ajoutée à la bibliothèque (embarquée
  // localement, voir styles/fonts.css) — géométrique/mono, plutôt
  // pensée pour un titre ou un accent que pour du corps de texte.
  "Major Mono Display",
  "Manrope",
  "Inter",
  "Roboto",
  "JetBrains Mono",
  "system-ui",
];

const DEFAULTS: TypographySettings = {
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

/** 0.5.4 — Section Paramètres « Typographie » : 4 familles remplaçables,
    application immédiate + persistance en base (app_settings). */
export function TypographySection() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<TypographySettings>(DEFAULTS);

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
    { key: "display", label: t("settingsFull.typography.displayLabel"), hint: t("settingsFull.typography.displayHint") },
    { key: "ui", label: t("settingsFull.typography.uiLabel"), hint: t("settingsFull.typography.uiHint") },
    { key: "body", label: t("settingsFull.typography.bodyLabel"), hint: t("settingsFull.typography.bodyHint") },
    { key: "mono", label: t("settingsFull.typography.monoLabel"), hint: t("settingsFull.typography.monoHint") },
  ];

  return (
    <section style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <h2 style={{ fontSize: 16, fontWeight: 700, margin: 0 }}>{t("settingsFull.typography.title")}</h2>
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
              // Chaque menu déroule la liste DANS sa propre police : aperçu direct.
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
      <p style={{ fontSize: 11, color: "var(--color-text-muted, #9a9aa3)", margin: 0 }}>
        {t("settingsFull.typography.description")}
      </p>
    </section>
  );
}