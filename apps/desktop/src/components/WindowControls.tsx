import { useCallback, useEffect, useState } from "react";
import { Copy, Minus, Square, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { IconButton } from "@aethervault/ui-kit";
import { useI18n } from "../i18n";
import { isFittedToWorkArea, toggleWorkAreaMaximize } from "../window/nearMax";

/**
 * Boutons réduire / ajuster à l'écran / fermer de la fenêtre principale frameless
 * (`"decorations": false` dans tauri.conf.json). L'agrandissement épouse
 * strictement la zone de travail (bords d'écran + barre des tâches) sans
 * déclencher les artefacts DWM du mode maximisé natif.
 */
export function WindowControls() {
  const { t } = useI18n();
  const [maximized, setMaximized] = useState(true);

  const syncState = useCallback(() => {
    void isFittedToWorkArea().then(setMaximized).catch(() => {});
  }, []);

  useEffect(() => {
    const win = getCurrentWindow();
    syncState();
    let unlistenResize: (() => void) | undefined;
    let unlistenMove: (() => void) | undefined;
    void win
      .onResized(() => syncState())
      .then((fn) => {
        unlistenResize = fn;
      });
    void win
      .onMoved(() => syncState())
      .then((fn) => {
        unlistenMove = fn;
      });
    return () => {
      unlistenResize?.();
      unlistenMove?.();
    };
  }, [syncState]);

  const win = getCurrentWindow();

  const handleToggleMaximize = () => {
    void toggleWorkAreaMaximize().then(setMaximized).catch(() => syncState());
  };

  return (
    <div className="avm-window-controls">
      <IconButton label={t("window.minimize")} onClick={() => void win.minimize()}>
        <Minus size={14} />
      </IconButton>
      <IconButton
        label={maximized ? t("window.restore") : t("window.maximize")}
        onClick={handleToggleMaximize}
      >
        {maximized ? <Copy size={13} /> : <Square size={13} />}
      </IconButton>
      <IconButton label={t("window.close")} onClick={() => void win.close()}>
        <X size={14} />
      </IconButton>
    </div>
  );
}
