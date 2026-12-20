import { useCallback, useEffect, useRef, useState } from "react";

/** Délai d'inactivité avant masquage — convention courante des lecteurs
 * vidéo grand public (YouTube, VLC, Jellyfin), ni trop court (masquage
 * agaçant pendant une hésitation de la souris) ni trop long (barre de
 * contrôle qui traîne inutilement sur l'image). */
const HIDE_DELAY_MS = 3000;

/**
 * Masquage automatique et manuel de la barre de contrôle du lecteur :
 * - apparition immédiate au moindre mouvement de souris (`onActivity`), sauf
 *   si l'utilisateur a explicitement baissé la barre via `lowerControls` ;
 * - disparition après `HIDE_DELAY_MS` d'inactivité ;
 * - toujours visible si la vidéo est en pause (`isPlaying` faux), sauf si
 *   baissée manuellement ;
 * - toujours visible tant que la souris survole la barre elle-même
 *   (`controlsHoverHandlers`, à poser sur le conteneur des contrôles).
 *
 * `active` permet à l'appelant de désactiver entièrement le masquage
 * automatique : les contrôles restent alors visibles tant que l'utilisateur
 * ne les baisse pas manuellement.
 */
export function useControlsAutoHide(active: boolean, isPlaying: boolean) {
  const [autoVisible, setAutoVisible] = useState(true);
  const [manuallyLowered, setManuallyLowered] = useState(false);
  const hideTimerRef = useRef<number | null>(null);
  const hoveringControlsRef = useRef(false);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    // Ni en pause, ni si la souris est sur la barre elle-même, ni si le
    // masquage est désactivé pour ce mode d'affichage.
    if (!active || !isPlaying || hoveringControlsRef.current) return;
    hideTimerRef.current = window.setTimeout(() => setAutoVisible(false), HIDE_DELAY_MS);
  }, [active, isPlaying, clearHideTimer]);

  /** À poser sur `onMouseMove` (et assimilés) de la zone du lecteur. */
  const onActivity = useCallback(() => {
    setAutoVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  // Recalcule l'état visible/minuteur chaque fois que le mode ou l'état de
  // lecture change (ex. passage en pause → réapparition immédiate et
  // annulation du minuteur, sans attendre un mouvement de souris).
  useEffect(() => {
    if (!active || !isPlaying) {
      setAutoVisible(true);
      clearHideTimer();
      return clearHideTimer;
    }
    scheduleHide();
    return clearHideTimer;
  }, [active, isPlaying, scheduleHide, clearHideTimer]);

  const onControlsMouseEnter = useCallback(() => {
    hoveringControlsRef.current = true;
    clearHideTimer();
    setAutoVisible(true);
  }, [clearHideTimer]);

  const onControlsMouseLeave = useCallback(() => {
    hoveringControlsRef.current = false;
    scheduleHide();
  }, [scheduleHide]);

  /** Baisse manuellement la barre de lecture jusqu'à réouverture explicite. */
  const lowerControls = useCallback(() => {
    clearHideTimer();
    hoveringControlsRef.current = false;
    setManuallyLowered(true);
    setAutoVisible(false);
  }, [clearHideTimer]);

  /** Remonte manuellement la barre de lecture après un masquage manuel. */
  const raiseControls = useCallback(() => {
    setManuallyLowered(false);
    setAutoVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  return {
    /** `true` : la barre de contrôle doit être affichée. */
    visible: !manuallyLowered && autoVisible,
    /** `true` : l'utilisateur a baissé manuellement la barre. */
    manuallyLowered,
    lowerControls,
    raiseControls,
    /** À poser sur `onMouseMove` du conteneur englobant (vidéo + contrôles). */
    onActivity,
    /** À poser sur la barre de contrôle elle-même. */
    controlsHoverHandlers: {
      onMouseEnter: onControlsMouseEnter,
      onMouseLeave: onControlsMouseLeave,
    },
  };
}
