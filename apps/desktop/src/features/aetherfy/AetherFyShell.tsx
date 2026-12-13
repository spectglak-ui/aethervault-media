import { createContext, useContext, useState, type ReactNode } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { useCoverTint } from "./coverTint";
import { AetherFyTopbar } from "./AetherFyTopbar";
import { AvmRevealStage } from "../../components/motionTransitions";
import "./aetherfyVideo.css";

interface AetherFyTintContextValue {
  setTintImage: (url: string | null | undefined) => void;
}

const AetherFyTintContext = createContext<AetherFyTintContextValue>({
  setTintImage: () => {},
});

export function useAetherFyTint() {
  return useContext(AetherFyTintContext);
}

/**
 * Coque éditoriale unifiée pour AetherFy Vidéo (`/aetherfy/*`) :
 * même ADN visuel que MusicHub (en-tête éditorial, navigation en pilules,
 * halo dynamique teinté par la miniature active, zéro double sidebar).
 */
export function AetherFyShell({ children }: { children?: ReactNode }) {
  const location = useLocation();
  const [tintImage, setTintImage] = useState<string | null | undefined>(null);
  const coverRgb = useCoverTint(tintImage);

  return (
    <AetherFyTintContext.Provider value={{ setTintImage }}>
      <div className="avm-vh" style={{ ["--vh-cover-rgb" as string]: coverRgb || "255, 46, 99" }}>
        <AetherFyTopbar />
        {children ?? (
          <AvmRevealStage
            revealKey={location.pathname}
            sweep={!location.pathname.startsWith("/aetherfy/watch")}
          >
            <Outlet />
          </AvmRevealStage>
        )}
      </div>
    </AetherFyTintContext.Provider>
  );
}
