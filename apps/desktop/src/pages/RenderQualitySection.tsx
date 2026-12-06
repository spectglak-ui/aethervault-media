import { useState } from "react";
import { getRenderQuality, setRenderQuality, type RenderQuality } from "../player/renderQuality";
import { useI18n } from "../i18n";

/**
 * Paramètres → Qualité de rendu : propose les deux méthodes de lecture
 * (1080p natif = qualité maximale, stable / 720p upscalé = plus léger).
 */
export function RenderQualitySection() {
  const { t } = useI18n();
  const [quality, setQuality] = useState<RenderQuality>(() => getRenderQuality());
  const choose = (q: RenderQuality) => {
    setQuality(q);
    setRenderQuality(q);
  };
  return (
    <section className="avm-settings-section">
      <h2>{t("settingsFull.renderQuality.title")}</h2>
      <p className="avm-settings-muted">
        {t("settingsFull.renderQuality.description")}
      </p>
      <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
          <input
            type="radio"
            name="avm-render-quality"
            checked={quality === "fluid"}
            onChange={() => choose("fluid")}
          />
          <span>
            <strong>{t("settingsFull.renderQuality.fluidTitle")}</strong>
            <br />
            <span className="avm-settings-muted">
              {t("settingsFull.renderQuality.fluidDesc")}
            </span>
          </span>
        </label>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
          <input
            type="radio"
            name="avm-render-quality"
            checked={quality === "native"}
            onChange={() => choose("native")}
          />
          <span>
            <strong>{t("settingsFull.renderQuality.nativeTitle")}</strong>
            <br />
            <span className="avm-settings-muted">
              {t("settingsFull.renderQuality.nativeDesc")}
            </span>
          </span>
        </label>
      </div>
    </section>
  );
}