import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useNavigate } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowRight,
  Check,
  ExternalLink,
  Film,
  LayoutGrid,
  Layers,
  Scissors,
  Ticket,
} from "lucide-react";
import { assetUrl } from "../lib/assetUrl";
import { playUiSound } from "../features/sound/uiSounds";
import {
  cardRarity,
  categoryBoosterPalette,
  isScanBoosterEnabled,
  SCAN_BOOSTER_CHANGED_EVENT,
  type BoosterRarity,
  type ScanDiscoveriesPayload,
  type ScanDiscoveryCard,
} from "../features/library/scanBooster";
import { useI18n } from "../i18n";
import { AVM_EASE, AVM_SPRING } from "./motionTransitions";
import { BoosterPack3D } from "./BoosterPack3D";
import "./scanBooster.css";

type BoosterPhase = "sealed" | "tearing" | "emerging" | "stack" | "grid";

function updateFoilCoords(
  el: HTMLElement,
  clientX: number,
  clientY: number,
  tilt = false,
  maxTiltX = 9,
  maxTiltY = 12
) {
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  const px = ((clientX - rect.left) / rect.width) * 100;
  const py = ((clientY - rect.top) / rect.height) * 100;
  el.style.setProperty("--mx", `${px.toFixed(1)}%`);
  el.style.setProperty("--my", `${py.toFixed(1)}%`);
  if (tilt) {
    const ry = ((px - 50) / 50) * maxTiltY;
    const rx = ((50 - py) / 50) * maxTiltX;
    el.style.setProperty("--rx", `${rx.toFixed(2)}deg`);
    el.style.setProperty("--ry", `${ry.toFixed(2)}deg`);
  }
}

function resetFoilCoords(el: HTMLElement) {
  el.style.setProperty("--mx", "50%");
  el.style.setProperty("--my", "50%");
  el.style.setProperty("--rx", "0deg");
  el.style.setProperty("--ry", "0deg");
}

function rarityText(
  rarity: BoosterRarity,
  t: (k: "library.booster.rarityPrism" | "library.booster.rarityHolo" | "library.booster.rarityNew") => string
) {
  if (rarity === "prism") return t("library.booster.rarityPrism");
  if (rarity === "holo") return t("library.booster.rarityHolo");
  return t("library.booster.rarityNew");
}

function HoloCardArtwork({
  card,
  categoryLabel,
  rarity,
  rarityLabel,
  compact = false,
}: {
  card: ScanDiscoveryCard;
  categoryLabel: string;
  rarity: BoosterRarity;
  rarityLabel: string;
  compact?: boolean;
}) {
  const posterSrc = assetUrl(card.poster);

  return (
    <div className="avm-holo-card__frame">
      <div className={`avm-holo-card__inner${compact ? " is-compact" : ""}`}>
        {/* Bandeau collector supérieur hors affiche pour ne jamais masquer le titre du poster */}
        <div className="avm-holo-card__header">
          <span className={`avm-holo-card__rarity avm-holo-card__rarity--${rarity}`}>
            {rarityLabel}
          </span>
          <span className="avm-holo-card__id">#{String(card.id).padStart(4, "0")}</span>
          {typeof card.rating === "number" && card.rating > 0 ? (
            <span className="avm-holo-card__score">★ {card.rating.toFixed(1)}</span>
          ) : (
            <span className="avm-holo-card__score avm-holo-card__score--muted">HD</span>
          )}
        </div>

        <div className="avm-holo-card__art">
          {posterSrc ? (
            <img src={posterSrc} alt={card.name} loading="eager" draggable={false} />
          ) : (
            <div className="avm-ticket-poster-fallback">
              <Film size={compact ? 26 : 36} style={{ opacity: 0.65 }} />
              <span>{card.name}</span>
            </div>
          )}
          <span className="avm-holo-card__glare" aria-hidden="true" />
        </div>

        <div className="avm-holo-card__caption">
          <div className="avm-holo-card__title" title={card.name}>
            {card.name}
          </div>
          <div className="avm-holo-card__sub">
            <span>{categoryLabel}</span>
            {card.year ? <span>{card.year}</span> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Booster foil & paquet de cartes holographiques AetherVault Media :
 * 1) Sachet foil avec bande supérieure déchirable de gauche à droite (ou clic)
 * 2) Extraction fluide du paquet de cartes depuis l'ouverture du sachet
 * 3) Feuilletage des cartes en pile 3D à bordure prismatique (+ vue grille)
 */
export function ScanDiscoveryBooster() {
  const { t, translateCategory } = useI18n();
  const navigate = useNavigate();
  const [enabled, setEnabled] = useState<boolean>(() => isScanBoosterEnabled());
  const [packs, setPacks] = useState<ScanDiscoveriesPayload[]>([]);
  const [phase, setPhase] = useState<BoosterPhase>("sealed");
  const [tearProgress, setTearProgress] = useState(0);
  const [activeIndex, setActiveIndex] = useState(0);
  const [seenIndices, setSeenIndices] = useState<number[]>([0]);
  const [flippingOutIndex, setFlippingOutIndex] = useState<number | null>(null);
  const [flipStage, setFlipStage] = useState<"idle" | "out" | "tuck">("idle");
  const [flipDir, setFlipDir] = useState<1 | -1>(1);

  const timersRef = useRef<number[]>([]);
  const dragTearRef = useRef<{ active: boolean; startX: number; width: number; moved: boolean }>({
    active: false,
    startX: 0,
    width: 260,
    moved: false,
  });
  const dragCardRef = useRef<{ active: boolean; startX: number; moved: boolean }>({
    active: false,
    startX: 0,
    moved: false,
  });
  const [cardDragX, setCardDragX] = useState(0);

  const isDiffuser =
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-diffuser") === "1";

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) window.clearTimeout(id);
    timersRef.current = [];
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  useEffect(() => {
    const sync = () => setEnabled(isScanBoosterEnabled());
    window.addEventListener(SCAN_BOOSTER_CHANGED_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(SCAN_BOOSTER_CHANGED_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  useEffect(() => {
    if (isDiffuser) return;
    const unlisten = listen<ScanDiscoveriesPayload>("library:scan-discoveries", (event) => {
      if (!isScanBoosterEnabled()) return;
      const payload = event.payload;
      if (!payload || !payload.cards || payload.cards.length === 0) return;
      setPacks((prev) => [...prev, payload]);
    });
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, [isDiffuser]);

  const activePack = packs[0] ?? null;

  // Précharge toutes les affiches du booster dès son apparition pour que la carte
  // du dessus soit affichée instantanément dès la fin de l'animation d'ouverture.
  useEffect(() => {
    if (!activePack) return;
    for (const card of activePack.cards) {
      const src = assetUrl(card.poster);
      if (src) {
        const img = new Image();
        img.src = src;
      }
    }
  }, [activePack]);

  const resetPackState = useCallback(() => {
    clearTimers();
    setPhase("sealed");
    setTearProgress(0);
    setActiveIndex(0);
    setSeenIndices([0]);
    setFlippingOutIndex(null);
    setFlipStage("idle");
    setCardDragX(0);
  }, [clearTimers]);

  const dismissCurrent = useCallback(() => {
    playUiSound("close");
    resetPackState();
    setPacks((prev) => prev.slice(1));
  }, [resetPackState]);

  const triggerOpenSequence = useCallback(() => {
    if (!activePack || phase !== "sealed") return;
    clearTimers();
    playUiSound("open");
    setTearProgress(1);
    setPhase("tearing");

    const t1 = window.setTimeout(() => {
      setPhase("emerging");
    }, 430);

    const t2 = window.setTimeout(() => {
      playUiSound("success");
      setPhase("stack");
      setActiveIndex(0);
      setSeenIndices([0]);
    }, 1080);

    timersRef.current.push(t1, t2);
  }, [activePack, phase, clearTimers]);

  const cycleCard = useCallback(
    (direction: 1 | -1 = 1) => {
      if (
        !activePack ||
        phase !== "stack" ||
        activePack.cards.length <= 1 ||
        flippingOutIndex !== null
      ) {
        return;
      }
      playUiSound("select");
      setFlipDir(direction);
      setFlippingOutIndex(activeIndex);
      setFlipStage("out");
      setCardDragX(0);

      const nextIdx = (activeIndex + 1) % activePack.cards.length;

      // Étape 1 : la carte sort latéralement ; Étape 2 : elle passe derrière le paquet avant de s'empiler
      const t1 = window.setTimeout(() => {
        setFlipStage("tuck");
        setActiveIndex(nextIdx);
        setSeenIndices((prev) => (prev.includes(nextIdx) ? prev : [...prev, nextIdx]));
      }, 185);

      const t2 = window.setTimeout(() => {
        setFlippingOutIndex(null);
        setFlipStage("idle");
      }, 390);

      timersRef.current.push(t1, t2);
    },
    [activePack, phase, activeIndex, flippingOutIndex]
  );

  const handleOpenTitle = useCallback(
    (card: ScanDiscoveryCard) => {
      if (!activePack) return;
      resetPackState();
      setPacks((prev) => prev.slice(1));
      navigate(`/category/${activePack.category_key}/title/${card.id}`);
    },
    [activePack, navigate, resetPackState]
  );

  const allSeen = activePack
    ? seenIndices.length >= activePack.cards.length || phase === "grid"
    : false;

  useEffect(() => {
    if (!activePack || (phase !== "stack" && phase !== "grid")) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && allSeen) {
        dismissCurrent();
      } else if (phase === "stack" && (e.key === "ArrowRight" || e.key === " ")) {
        e.preventDefault();
        cycleCard(1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activePack, phase, allSeen, dismissCurrent, cycleCard]);

  // Interactions de déchirure : un glisser de >= 22% ou un simple clic sur la bande / pochette ouvre le booster
  const onPackPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (phase !== "sealed") return;
    const rect = e.currentTarget.getBoundingClientRect();
    dragTearRef.current = {
      active: true,
      startX: e.clientX,
      width: Math.max(rect.width, 220),
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onPackPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    updateFoilCoords(e.currentTarget, e.clientX, e.clientY, true, 7, 10);
    if (!dragTearRef.current.active || phase !== "sealed") return;
    const dx = e.clientX - dragTearRef.current.startX;
    if (Math.abs(dx) > 10) {
      dragTearRef.current.moved = true;
    }
    if (dx > 0) {
      const p = Math.min(1, dx / (dragTearRef.current.width * 0.34));
      setTearProgress(p);
      if (p >= 0.78) {
        dragTearRef.current.active = false;
        triggerOpenSequence();
      }
    }
  };

  const onPackPointerUp = () => {
    if (!dragTearRef.current.active || phase !== "sealed") return;
    dragTearRef.current.active = false;
    if (!dragTearRef.current.moved || tearProgress >= 0.22) {
      triggerOpenSequence();
    } else {
      setTearProgress(0);
    }
  };

  // Glissement horizontal de la carte au sommet du paquet
  const onTopCardPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (phase !== "stack" || !activePack || activePack.cards.length <= 1 || flippingOutIndex !== null) {
      return;
    }
    dragCardRef.current = { active: true, startX: e.clientX, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onTopCardPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    updateFoilCoords(e.currentTarget, e.clientX, e.clientY, true, 7, 10);
    if (!dragCardRef.current.active) return;
    const dx = e.clientX - dragCardRef.current.startX;
    if (Math.abs(dx) > 8) dragCardRef.current.moved = true;
    setCardDragX(Math.max(-175, Math.min(175, dx)));
  };

  const onTopCardPointerUp = () => {
    if (!dragCardRef.current.active) return;
    const dx = cardDragX;
    const moved = dragCardRef.current.moved;
    dragCardRef.current.active = false;
    setCardDragX(0);

    if (!moved) {
      cycleCard(1);
    } else if (Math.abs(dx) >= 38) {
      cycleCard(dx < 0 ? -1 : 1);
    }
  };

  if (!enabled || isDiffuser) return null;

  const palette = activePack ? categoryBoosterPalette(activePack.category_key) : null;
  const categoryLabel = activePack
    ? translateCategory(activePack.category_key, activePack.category_name)
    : "";
  const extraCount = activePack
    ? Math.max(0, activePack.total_new_titles - activePack.cards.length)
    : 0;
  const currentCard = activePack ? activePack.cards[activeIndex] ?? activePack.cards[0] : null;
  const previewCard = activePack ? activePack.cards[0] : null;
  const isPouchStage = phase === "sealed" || phase === "tearing" || phase === "emerging";

  return (
    <AnimatePresence>
      {activePack && palette && (
        <motion.div
          key={`${activePack.library_id}-${activePack.total_new_titles}`}
          className="avm-booster-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t("library.booster.dialogAria", { category: categoryLabel })}
          style={{
            ["--booster-accent" as string]: palette.accentRgb,
            ["--booster-secondary" as string]: palette.secondaryRgb,
          }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { duration: 0.22, ease: AVM_EASE } }}
          exit={{ opacity: 0, transition: { duration: 0.16, ease: AVM_EASE } }}
        >
          <div className="avm-booster-topbar">
            <div className="avm-booster-heading">
              <span className="avm-booster-kicker">
                <Ticket size={14} />
                {t("library.booster.kicker", { category: categoryLabel })}
              </span>
              <h2 className="avm-booster-title">
                {isPouchStage
                  ? t("library.booster.sealedTitle", { category: categoryLabel })
                  : t("library.booster.openTitle", { count: activePack.total_new_titles })}
              </h2>
              <p className="avm-booster-sub">
                {activePack.library_name} ·{" "}
                {t(
                  activePack.total_new_titles > 1
                    ? "library.common.titleCountMany"
                    : "library.common.titleCountOne",
                  { count: activePack.total_new_titles }
                )}
              </p>
            </div>
          </div>

          {isPouchStage ? (
            <motion.div
              className="avm-booster-stage"
              initial={{ opacity: 0, scale: 0.92, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={AVM_SPRING}
            >
              <BoosterPack3D
                phase={phase}
                tearProgress={tearProgress}
                accentRgb={palette.accentRgb}
                secondaryRgb={palette.secondaryRgb}
                categoryLabel={categoryLabel}
                edition={palette.edition}
                libraryName={activePack.library_name}
                count={activePack.total_new_titles}
                tearBadge={t("library.booster.tearBadge")}
                previewPoster={previewCard?.poster ?? null}
                previewTitle={previewCard?.name ?? activePack.library_name}
                ariaLabel={t("library.booster.tearAction")}
                onPointerDown={onPackPointerDown}
                onPointerMove={onPackPointerMove}
                onPointerUp={onPackPointerUp}
                onPointerCancel={() => {
                  dragTearRef.current.active = false;
                  setTearProgress(0);
                }}
                onActivateKeyboard={triggerOpenSequence}
              />

              <div className="avm-booster-cta-slot">
                {phase === "sealed" && (
                  <button
                    type="button"
                    className="avm-booster-cta"
                    onClick={triggerOpenSequence}
                  >
                    <Scissors size={16} />
                    <span>{t("library.booster.tearAction")}</span>
                  </button>
                )}
              </div>
            </motion.div>
          ) : phase === "stack" && currentCard ? (
            <motion.div
              className="avm-booster-stack-stage"
              initial={{ opacity: 0.75, y: 6, scale: 0.99 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              transition={{ duration: 0.2, ease: AVM_EASE }}
            >
              <div className="avm-deck-arena">
                <div className="avm-deck">
                  {activePack.cards.map((card, idx) => {
                    const total = activePack.cards.length;
                    const depth = (idx - activeIndex + total) % total;
                    const isFront = depth === 0;
                    const isFlipping = flippingOutIndex === idx;
                    const rarity = cardRarity(card.rating);
                    const rarityLabel = rarityText(rarity, t);

                    if (depth > 4 && !isFlipping) return null;

                    let visualOffsetX = isFront ? cardDragX : depth * 10;
                    let visualOffsetY = depth * 4;
                    let visualRotateZ = isFront
                      ? cardDragX * 0.055
                      : (depth % 2 === 0 ? -1 : 1) * depth * 1.6;
                    let visualScale = 1 - depth * 0.032;
                    let visualOpacity = 1 - depth * 0.07;
                    let zIndex = total - depth + 4;

                    if (isFlipping && flipStage === "out") {
                      visualOffsetX = flipDir * 240;
                      visualOffsetY = -12;
                      visualRotateZ = flipDir * 13;
                      visualScale = 0.94;
                      visualOpacity = 0.92;
                      zIndex = total + 10;
                    } else if (isFlipping && flipStage === "tuck") {
                      visualOffsetX = Math.min(total - 1, 4) * 10;
                      visualOffsetY = Math.min(total - 1, 4) * 4;
                      visualRotateZ = 4;
                      visualScale = 0.87;
                      visualOpacity = 0.72;
                      zIndex = 1;
                    }

                    return (
                      <motion.div
                        key={card.id}
                        className={[
                          "avm-holo-card",
                          `avm-holo-card--${rarity}`,
                          isFront && !isFlipping ? "is-front" : "is-behind",
                        ].join(" ")}
                        style={{ zIndex }}
                        animate={{
                          x: visualOffsetX,
                          y: visualOffsetY,
                          rotate: visualRotateZ,
                          scale: visualScale,
                          opacity: visualOpacity,
                        }}
                        transition={{
                          type: "spring",
                          stiffness: 340,
                          damping: 26,
                        }}
                        onPointerDown={isFront && !isFlipping ? onTopCardPointerDown : undefined}
                        onPointerMove={isFront && !isFlipping ? onTopCardPointerMove : undefined}
                        onPointerUp={isFront && !isFlipping ? onTopCardPointerUp : undefined}
                        onPointerCancel={() => {
                          dragCardRef.current.active = false;
                          setCardDragX(0);
                        }}
                        onMouseLeave={(e) => {
                          if (isFront) resetFoilCoords(e.currentTarget);
                        }}
                      >
                        <HoloCardArtwork
                          card={card}
                          categoryLabel={categoryLabel}
                          rarity={rarity}
                          rarityLabel={rarityLabel}
                        />
                      </motion.div>
                    );
                  })}
                </div>
                <span className="avm-deck-shadow" aria-hidden="true" />
              </div>

              {activePack.cards.length > 1 && (
                <p className="avm-deck-hint">{t("library.booster.stackHint")}</p>
              )}

              {extraCount > 0 && (
                <div className="avm-booster-more-pill">
                  {t("library.booster.moreCount", { count: extraCount })}
                </div>
              )}

              <div className="avm-booster-footer">
                {activePack.cards.length > 1 && (
                  <span className="avm-booster-counter-pill">
                    {t("library.booster.cardProgress", {
                      current: activeIndex + 1,
                      total: activePack.cards.length,
                    })}
                  </span>
                )}

                <button
                  type="button"
                  className="avm-booster-btn-sec"
                  onClick={() => handleOpenTitle(currentCard)}
                >
                  <ExternalLink size={14} />
                  <span>{t("library.booster.openTitleBtn")}</span>
                </button>

                {activePack.cards.length > 1 && (
                  <button
                    type="button"
                    className={allSeen ? "avm-booster-btn-sec" : "avm-booster-cta"}
                    onClick={() => cycleCard(1)}
                  >
                    <span>{t("library.booster.nextCard")}</span>
                    <ArrowRight size={15} />
                  </button>
                )}

                {allSeen && activePack.cards.length > 1 && (
                  <button
                    type="button"
                    className="avm-booster-btn-sec"
                    onClick={() => {
                      playUiSound("select");
                      setPhase("grid");
                    }}
                  >
                    <LayoutGrid size={14} />
                    <span>{t("library.booster.viewGrid")}</span>
                  </button>
                )}

                {allSeen && (
                  <button
                    type="button"
                    className="avm-booster-cta avm-booster-cta--done"
                    onClick={dismissCurrent}
                  >
                    <Check size={15} />
                    <span>
                      {packs.length > 1
                        ? t("library.booster.nextPack", { count: packs.length - 1 })
                        : t("library.booster.done")}
                    </span>
                  </button>
                )}
              </div>
            </motion.div>
          ) : (
            <div className="avm-booster-spread">
              <div className="avm-ticket-grid">
                {activePack.cards.map((card, i) => {
                  const rarity = cardRarity(card.rating);
                  const rarityLabel = rarityText(rarity, t);
                  return (
                    <motion.button
                      key={card.id}
                      type="button"
                      className={`avm-holo-card avm-holo-card--grid avm-holo-card--${rarity}`}
                      initial={{ opacity: 0, y: 18, scale: 0.94 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      transition={{ ...AVM_SPRING, delay: Math.min(i * 0.045, 0.3) }}
                      onMouseMove={(e: MouseEvent<HTMLButtonElement>) =>
                        updateFoilCoords(e.currentTarget, e.clientX, e.clientY, true, 7, 10)
                      }
                      onMouseLeave={(e) => resetFoilCoords(e.currentTarget)}
                      onClick={() => handleOpenTitle(card)}
                    >
                      <HoloCardArtwork
                        card={card}
                        categoryLabel={categoryLabel}
                        rarity={rarity}
                        rarityLabel={rarityLabel}
                        compact
                      />
                    </motion.button>
                  );
                })}
              </div>

              {extraCount > 0 && (
                <div className="avm-booster-more-pill">
                  {t("library.booster.moreCount", { count: extraCount })}
                </div>
              )}

              <div className="avm-booster-footer">
                {activePack.cards.length > 1 && (
                  <button
                    type="button"
                    className="avm-booster-btn-sec"
                    onClick={() => {
                      playUiSound("select");
                      setPhase("stack");
                    }}
                  >
                    <Layers size={14} />
                    <span>{t("library.booster.viewStack")}</span>
                  </button>
                )}
                <button
                  type="button"
                  className="avm-booster-cta avm-booster-cta--done"
                  onClick={dismissCurrent}
                >
                  <Check size={15} />
                  <span>
                    {packs.length > 1
                      ? t("library.booster.nextPack", { count: packs.length - 1 })
                      : t("library.booster.done")}
                  </span>
                </button>
              </div>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
