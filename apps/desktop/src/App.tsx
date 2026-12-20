import { useEffect } from "react";
import { RouterProvider } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { MotionConfig } from "framer-motion";
import { ThemeProvider } from "@aethervault/ui-kit";
import { PlayerProvider } from "./player/PlayerContext";
import { ActiveProfileProvider } from "./profile/ActiveProfileContext";
import { DetachedPlayerWindow } from "./player/DetachedPlayerWindow";
import { getWindowLabel } from "./window/getWindowLabel";
import { AuthGate } from "./auth/AuthGate";
import { router } from "./router";
import { AppBackdrop } from "./components/AppBackdrop";   // ← AJOUT
import { DiffuserEntryGate } from "./features/diffuser/DiffuserEntryGate";
import { applyPersistedTheme } from "./theme/persistedCustomTheme";
import { I18nProvider } from "./i18n";

/**
 * Racine de composition. Aiguille sur le label de la fenêtre Tauri
 * courante : la fenêtre principale ("main") rend l'application complète
 * (gate d'authentification puis routeur + shell) ; la fenêtre détachée
 * du lecteur ("player") rend une mise en page dédiée, beaucoup plus
 * légère — voir `DetachedPlayerWindow`.
 */
function App() {
  const windowLabel = getWindowLabel();

  // CORRECTIF (thème personnalisé pas appliqué au démarrage tant qu'on ne
  // reclique pas dessus) : `main.tsx` réapplique déjà le thème persisté
  // AVANT le premier rendu, mais `ThemeProvider` (ci-dessous) a son PROPRE
  // système de thème (non branché sur un bouton aujourd'hui, mais actif
  // par défaut) qui écrase les mêmes variables CSS dans SON PROPRE effet
  // de montage — lequel se déclenche juste APRÈS l'exécution synchrone de
  // `main.tsx`, donc après elle. Comme React déclenche les effets des
  // enfants avant ceux des parents, cet effet ici (posé sur `App`, PARENT
  // de `ThemeProvider`) s'exécute forcément APRÈS le sien : il gagne la
  // course pour de bon, à chaque démarrage.
  useEffect(() => {
    applyPersistedTheme();
    invoke<{ display: string; ui: string; body: string; mono: string }>("get_typography_settings")
      .then((typo) => {
        const root = document.documentElement;
        root.style.setProperty("--font-display", `"${typo.display}", system-ui, sans-serif`);
        root.style.setProperty("--font-ui", `"${typo.ui}", system-ui, sans-serif`);
        root.style.setProperty("--font-body", `"${typo.body}", system-ui, sans-serif`);
        root.style.setProperty("--font-sans", `"${typo.body}", system-ui, sans-serif`);
        root.style.setProperty("--font-mono", `"${typo.mono}", ui-monospace, monospace`);
      })
      .catch(() => {});
  }, []);

  return (
    <I18nProvider>
      <MotionConfig reducedMotion="user">
        <ThemeProvider>
          {windowLabel === "player" ? (
            <ActiveProfileProvider>
              <PlayerProvider>
                <DetachedPlayerWindow />
              </PlayerProvider>
            </ActiveProfileProvider>
          ) : (
            <AuthGate>
              <ActiveProfileProvider>
                <PlayerProvider>
                  <DiffuserEntryGate>
                    <AppBackdrop />                 {/* ← AJOUT */}
                    <RouterProvider router={router} />
                  </DiffuserEntryGate>
                </PlayerProvider>
              </ActiveProfileProvider>
            </AuthGate>
          )}
        </ThemeProvider>
      </MotionConfig>
    </I18nProvider>
  );
}

export default App;