import { useEffect } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { applyNearMax } from "../window/nearMax";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import { PlayerDock } from "./PlayerDock";
import { useSidebarCollapsed } from "./useSidebarCollapsed";
import { usePlayer } from "../player/PlayerContext";
import { useUiSounds } from "../features/sound/useUiSounds";
import { AudioPlayerOverlay } from "../player/AudioPlayerOverlay";
import { VideoWatchLayout } from "../player/VideoWatchLayout";
// 0.8.x — pont télécommande mobile (actions WS → navigation/lecteur,
// état lecteur → WS). Rendu nul : purement logique.
import { RemoteBridge } from "../features/remote/RemoteBridge";
import { DiffuserBridge } from "../features/diffuser/DiffuserBridge";
import { UpdateModal } from "../features/updater/UpdateModal";
import { RuntimeUpdateWatcher } from "../features/updater/RuntimeUpdatesSection";
import { ScanDiscoveryBooster } from "../components/ScanDiscoveryBooster";
import { AvmRevealStage, routeGroupKey } from "../components/motionTransitions";
import "./layout.css";
import "../features/diffuser/diffuserPhone.css";

/**
 * CORRECTIF (interface qui disparaît après quelques navigations) :
 * l'ancien `<AnimatePresence mode="wait"><motion.div initial={{opacity:0}} …>`
 * autour de `<Outlet/>` est SUPPRIMÉ. Deux raisons :
 *  1. Pendant l'exit, l'arbre sortant re-rend le contenu de la NOUVELLE route
 *     (Outlet suit le routeur) → double montage des pages à chaque navigation ;
 *  2. sur des changements de clé rapprochés (et sous React.StrictMode), la course
 *     exit/enter de framer-motion en mode "wait" peut laisser le wrapper entrant
 *     bloqué à son `initial` opacity:0 → tout le contenu reste invisible alors
 *     que le fond `AppBackdrop` (fixed, z-index 1) continue de s'afficher.
 * La transition est désormais 100 % CSS (révélation + balayage dans
 * `AvmRevealStage`), sans état masqué persistant possible. Le fondu de sortie
 * 0,11 s est abandonné au profit de la révélation d'entrée (voir transitions.css).
 */
export function AppShell() {
  const location = useLocation();
  const shellRouteKey = routeGroupKey(location.pathname);
  const { collapsed, isForced, toggleCollapsed } = useSidebarCollapsed();
  const { immersiveMode, immersiveOpen, isPlaying } = usePlayer();

  // Sons d'interface (0.7.8) : discrets pendant une lecture.
  useUiSounds({ ducked: isPlaying });

  useEffect(() => {
    void applyNearMax();
  }, []);

  return (
    <div
      className={[
        "avm-shell",
        collapsed ? "avm-shell--collapsed" : "",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {/* 0.8.x — télécommande mobile : montée une seule fois, fenêtre main. */}
      <RemoteBridge />
      {/* 0.8.x — Diffuser : relaie le thème / les préférences vers la télé. */}
      <DiffuserBridge />
      {/* 0.8.x — Vérification des mises à jour GitHub Releases. */}
      <UpdateModal />
      {/* 0.9.x — Vérification/MAJ automatique de yt-dlp et libmpv selon l'appareil. */}
      <RuntimeUpdateWatcher />
      {/* Booster foil & tickets de cinéma en fin de scan avec nouveautés. */}
      <ScanDiscoveryBooster />
      <Sidebar
        collapsed={collapsed}
        canToggle={!isForced}
        onToggleCollapsed={toggleCollapsed}
      />
      <div className="avm-shell__main">
        <TopBar />
        <div className="avm-shell__content">
          {/* Slot de route : remonté uniquement au changement de COQUILLE
              (entrée/sortie d'/aetherfy). La révélation externe utilise aussi
              shellRouteKey afin que l'en-tête AetherFy et ses pilules glissantes
              restent nets pendant la navigation interne (/aetherfy/*). */}
          <div key={shellRouteKey} className="avm-route-slot">
            <AvmRevealStage
              revealKey={shellRouteKey}
              sweep={!location.pathname.includes("/watch")}
            >
              <Outlet />
            </AvmRevealStage>
          </div>
        </div>
        <PlayerDock />
        {immersiveOpen && immersiveMode === "audio" && <AudioPlayerOverlay />}
        {immersiveOpen && immersiveMode === "video" && <VideoWatchLayout />}
      </div>
    </div>
  );
}
