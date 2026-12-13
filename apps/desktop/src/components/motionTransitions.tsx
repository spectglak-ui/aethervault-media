import { motion, type Variants } from "framer-motion";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Ressort nerveux et soyeux pour les indicateurs glissants (`layoutId`) et popovers. */
export const AVM_SPRING = {
  type: "spring",
  stiffness: 460,
  damping: 35,
  mass: 0.85,
} as const;

/** Courbe de décélération fluide (quintic ease-out). */
export const AVM_EASE = [0.22, 1, 0.36, 1] as const;

/** Transition légère des popovers (notifications, compte, ajout rapide). */
export const AVM_POPOVER_VARIANTS: Variants = {
  initial: { opacity: 0, y: -6, scale: 0.97 },
  animate: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { duration: 0.18, ease: AVM_EASE },
  },
  exit: {
    opacity: 0,
    y: -4,
    scale: 0.98,
    transition: { duration: 0.12, ease: AVM_EASE },
  },
};

/** Regroupe les sous-routes d'une même coquille (ex. `/aetherfy/*`) pour préserver
    le montage du Topbar lors de la navigation interne et animer uniquement l'Outlet.
    NOTE : cette clé sert au SLOT de route (remontage de la coquille), PAS à la
    révélation : `AvmRevealStage` reçoit le pathname complet pour rejouer à chaque
    sous-route (voir AppShell). */
export function routeGroupKey(pathname: string): string {
  if (pathname === "/aetherfy" || pathname.startsWith("/aetherfy/")) {
    return "/aetherfy";
  }
  return pathname;
}

/** Indicateur actif glissant (`layoutId`) pour barres d'onglets et commutateurs. */
export function AvmActivePill({
  layoutId,
  variant,
}: {
  layoutId: string;
  variant: "vh" | "mh" | "settings" | "switch";
}) {
  return (
    <motion.span
      layoutId={layoutId}
      className={`avm-motion-pill avm-motion-pill--${variant}`}
      transition={AVM_SPRING}
      aria-hidden="true"
    />
  );
}

/**
 * Enveloppe d'apparition de surface avec vague chromatique pixel-dither one-shot
 * qui disparaît complètement du DOM après 560 ms (zéro coût en veille).
 *
 * CORRECTIF (interface qui disparaît / animations invisibles) :
 *  - L'état masqué (opacity 0) n'existe QUE pendant qu'une animation CSS est
 *    activement en cours. Au repos, la surface est toujours visible : si une
 *    animation est annulée, interrompue ou ne démarre pas (onglet masqué,
 *    reduced-motion, course de rendu), le contenu ne peut PAS rester invisible.
 *  - Le restart alterne deux keyframes identiques (`--a` / `--b`) dans
 *    `useLayoutEffect` (avant peinture du navigateur), SANS démonter les enfants
 *    et SANS flash de 2 frames entre deux routes : le TopBar AetherFy, les
 *    lecteurs et l'état des pages survivent aux navigations internes.
 *  - Le balayage est un élément feuille remonté via `sweepNonce` : son animation
 *    repart à chaque révélation, y compris à l'intérieur de `/aetherfy/*`.
 */
export function AvmRevealStage({
  revealKey,
  className,
  sweep = true,
  children,
}: {
  revealKey: string;
  className?: string;
  sweep?: boolean;
  children: ReactNode;
}) {
  const lastKeyRef = useRef<string | null>(null);
  const [animPhase, setAnimPhase] = useState<"a" | "b" | null>("a");
  const [showSweep, setShowSweep] = useState(sweep);
  const [sweepNonce, setSweepNonce] = useState(0);

  useLayoutEffect(() => {
    const isFirst = lastKeyRef.current === null;
    const keyChanged = !isFirst && lastKeyRef.current !== revealKey;
    lastKeyRef.current = revealKey;

    if (keyChanged) {
      setAnimPhase((prev) => (prev === "a" ? "b" : "a"));
    }

    const settleTimer = window.setTimeout(() => setAnimPhase(null), 720);

    setShowSweep(sweep);
    if (sweep && (isFirst || keyChanged)) {
      setSweepNonce((n) => n + 1);
    }
    const timer = sweep
      ? window.setTimeout(() => setShowSweep(false), 920)
      : undefined;

    return () => {
      window.clearTimeout(settleTimer);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [revealKey, sweep]);

  return (
    <div
      className={[
        "avm-reveal-stage",
        animPhase ? `avm-reveal-stage--${animPhase}` : "",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
      {showSweep && (
        <span key={sweepNonce} className="avm-dither-sweep" aria-hidden="true" />
      )}
    </div>
  );
}
