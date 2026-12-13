import { motion, type Variants } from "framer-motion";
import { useEffect, useRef, useState, type ReactNode } from "react";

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
 *  - Le restart se fait par retrait/réapplication de la classe après un reflow,
 *    SANS démonter les enfants : le TopBar AetherFy, les lecteurs et l'état des
 *    pages survivent aux navigations internes (l'ancien `key={revealKey}` sur la
 *    racine provoquait des remontages inutiles, et ne rejouait rien quand la clé
 *    de groupe restait identique).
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
  const stageRef = useRef<HTMLDivElement | null>(null);
  const lastKeyRef = useRef<string | null>(null);
  const [animating, setAnimating] = useState(true);
  const [showSweep, setShowSweep] = useState(sweep);
  const [sweepNonce, setSweepNonce] = useState(0);

  useEffect(() => {
    const isFirst = lastKeyRef.current === null;
    const keyChanged = !isFirst && lastKeyRef.current !== revealKey;
    lastKeyRef.current = revealKey;

    let raf1 = 0;
    let raf2 = 0;
    if (keyChanged) {
      // 1) on retire la classe : le contenu redevient immédiatement visible ;
      // 2) après un reflow forcé, on la réapplique : l'animation CSS repart de 0.
      setAnimating(false);
      raf1 = requestAnimationFrame(() => {
        void stageRef.current?.getBoundingClientRect();
        raf2 = requestAnimationFrame(() => setAnimating(true));
      });
    }

    setShowSweep(sweep);
    if (sweep && (isFirst || keyChanged)) {
      setSweepNonce((n) => n + 1);
    }
    const timer = sweep
      ? window.setTimeout(() => setShowSweep(false), 560)
      : undefined;

    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [revealKey, sweep]);

  return (
    <div
      ref={stageRef}
      className={[
        "avm-reveal-stage",
        animating ? "avm-reveal-stage--animate" : "",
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
