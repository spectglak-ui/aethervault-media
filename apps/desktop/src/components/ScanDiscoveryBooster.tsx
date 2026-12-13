import { useCallback, useEffect, useState, type MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import { AnimatePresence, motion } from "framer-motion";
import { Film, Scissors, Sparkles, Ticket } from "lucide-react";
import { assetUrl } from "../lib/assetUrl";
import { playUiSound } from "../features/sound/uiSounds";
import {
  cardRarity,
  categoryBoosterPalette,
  isScanBoosterEnabled,
  SCAN_BOOSTER_CHANGED_EVENT,
  type ScanDiscoveriesPayload,
  type ScanDiscoveryCard,
} from "../features/library/scanBooster";
import { useI18n } from "../i18n";
import { AVM_EASE, AVM_SPRING } from "./motionTransitions";
import logoSmallUrl from "../assets/logo-small.png";
import "./scanBooster.css";

function updateFoilCoords(el: HTMLElement, e: MouseEvent<HTMLElement>, tilt = false) {
  const rect = el.getBoundingClientRect();
  if (rect.width === 0 || rect.height === 0) return;
  const px = ((e.clientX - rect.left) / rect.width) * 100;
  const py = ((e.clientY - rect.top) / rect.height) * 100;
  el.style.setProperty("--mx", `${px.toFixed(1)}%`);
  el.style.setProperty("--my", `${py.toFixed(1)}%`);
  if (tilt) {
    const ry = ((px - 50) / 50) * 11;
    const rx = ((50 - py) / 50) * 9;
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

function TicketCard({
  card,
  index,
  revealed,
  categoryLabel,
  onReveal,
  onOpenTitle,
}: {
  card: ScanDiscoveryCard;
  index: number;
  revealed: boolean;
  categoryLabel: string;
  onReveal: () => void;
  onOpenTitle: (card: ScanDiscoveryCard) => void;
}) {
  const { t } = useI18n();
  const rarity = cardRarity(card.rating);
  const posterSrc = assetUrl(card.poster);
  const rarityLabel =
    rarity === "prism"
      ? t("library.booster.rarityPrism")
      : rarity === "holo"
        ? t("library.booster.rarityHolo")
        : t("library.booster.rarityNew");

  return (
    <motion.button
      type="button"
      className={[
        "avm-ticket-card",
        revealed ? `avm-ticket-card--${rarity}` : "avm-ticket-card--hidden",
      ].join(" ")}
      initial={{ opacity: 0, y: 20, scale: 0.94 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ ...AVM_SPRING, delay: Math.min(index * 0.055, 0.35) }}
      onMouseMove={(e) => updateFoilCoords(e.currentTarget, e)}
      onMouseLeave={(e) => resetFoilCoords(e.currentTarget)}
      onClick={() => (revealed ? onOpenTitle(card) : onReveal())}
    >
      {!revealed ? (
        <>
          <div className="avm-ticket-backface">
            <img src={logoSmallUrl} alt="" draggable={false} />
            <span>{t("library.booster.tapToReveal")}</span>
          </div>
          <div className="avm-ticket-stub">
            <div className="avm-ticket-name">•••</div>
            <div className="avm-ticket-admit">
              <span>ADMIT ONE</span>
              <span>#{String(card.id).padStart(4, "0")}</span>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="avm-ticket-poster">
            {posterSrc ? (
              <img src={posterSrc} alt={card.name} loading="lazy" draggable={false} />
            ) : (
              <div className="avm-ticket-poster-fallback">
                <Film size={28} style={{ opacity: 0.6 }} />
                <span>{card.name}</span>
              </div>
            )}
            <span className="avm-ticket-rarity">{rarityLabel}</span>
            <span className="avm-ticket-holo" aria-hidden="true" />
          </div>
          <div className="avm-ticket-stub">
            <div className="avm-ticket-name" title={card.name}>
              {card.name}
            </div>
            <div className="avm-ticket-meta">
              <span>
                {categoryLabel}
                {card.year ? ` · ${card.year}` : ""}
              </span>
              {typeof card.rating === "number" && card.rating > 0 && (
                <span>★ {card.rating.toFixed(1)}</span>
              )}
            </div>
            <div className="avm-ticket-admit">
              <span>AETHERVAULT</span>
              <span>#{String(card.id).padStart(4, "0")}</span>
            </div>
          </div>
        </>
      )}
    </motion.button>
  );
}

/**
 * Booster foil & tickets de cinéma AetherVault Media : s'ouvre à la fin d'un
 * scan lorsqu'au moins un nouveau média a été ajouté dans la catégorie.
 */
export function ScanDiscoveryBooster() {
  const { t, translateCategory } = useI18n();
  const navigate = useNavigate();
  const [enabled, setEnabled] = useState<boolean>(() => isScanBoosterEnabled());
  const [packs, setPacks] = useState<ScanDiscoveriesPayload[]>([]);
  const [tearing, setTearing] = useState(false);
  const [opened, setOpened] = useState(false);
  const [revealedCount, setRevealedCount] = useState(0);

  const isDiffuser =
    typeof document !== "undefined" &&
    document.documentElement.getAttribute("data-diffuser") === "1";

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

  const dismissCurrent = useCallback(() => {
    playUiSound("close");
    setTearing(false);
    setOpened(false);
    setRevealedCount(0);
    setPacks((prev) => prev.slice(1));
  }, []);

  const tearPack = useCallback(() => {
    if (!activePack || tearing || opened) return;
    playUiSound("open");
    setTearing(true);
    window.setTimeout(() => {
      setTearing(false);
      setOpened(true);
      setRevealedCount(activePack.cards.length <= 2 ? activePack.cards.length : 1);
    }, 360);
  }, [activePack, tearing, opened]);

  const revealAll = useCallback(() => {
    if (!activePack) return;
    playUiSound("success");
    setRevealedCount(activePack.cards.length);
  }, [activePack]);

  const revealNext = useCallback(
    (index: number) => {
      playUiSound("select");
      setRevealedCount((n) => Math.max(n, index + 1));
    },
    []
  );

  const handleOpenTitle = useCallback(
    (card: ScanDiscoveryCard) => {
      if (!activePack) return;
      setTearing(false);
      setOpened(false);
      setRevealedCount(0);
      setPacks((prev) => prev.slice(1));
      navigate(`/category/${activePack.category_key}/title/${card.id}`);
    },
    [activePack, navigate]
  );

  const allRevealed = activePack ? revealedCount >= activePack.cards.length : false;

  useEffect(() => {
    if (!activePack || !opened || !allRevealed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        dismissCurrent();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [activePack, opened, allRevealed, dismissCurrent]);

  if (!enabled || isDiffuser) return null;

  const palette = activePack ? categoryBoosterPalette(activePack.category_key) : null;
  const categoryLabel = activePack
    ? translateCategory(activePack.category_key, activePack.category_name)
    : "";
  const extraCount = activePack
    ? Math.max(0, activePack.total_new_titles - activePack.cards.length)
    : 0;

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
              {opened
                ? t("library.booster.openTitle", { count: activePack.total_new_titles })
                : t("library.booster.sealedTitle", { category: categoryLabel })}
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

        {!opened ? (
          <motion.div
            className="avm-booster-stage"
            initial={{ opacity: 0, scale: 0.92, y: 16 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            transition={AVM_SPRING}
          >
            <div className="avm-booster-pack-wrap">
              <button
                type="button"
                className={`avm-booster-pack${tearing ? " is-tearing" : ""}`}
                onClick={tearPack}
                onMouseMove={(e) => updateFoilCoords(e.currentTarget, e, true)}
                onMouseLeave={(e) => resetFoilCoords(e.currentTarget)}
                aria-label={t("library.booster.tearAction")}
              >
                <div className="avm-booster-body">
                  <div className="avm-booster-crimp avm-booster-crimp--top">
                    <span className="avm-booster-tear-hint">
                      ✂ {t("library.booster.tearBadge")}
                    </span>
                  </div>
                  <div className="avm-booster-center">
                    <div className="avm-booster-emblem">
                      <img src={logoSmallUrl} alt="" draggable={false} />
                    </div>
                    <div className="avm-booster-brand">AetherVault Media</div>
                    <div className="avm-booster-edition">
                      <Sparkles size={12} />
                      <span>
                        {categoryLabel} · {palette.edition}
                      </span>
                    </div>
                    <div className="avm-booster-count">
                      +{activePack.total_new_titles}
                    </div>
                    <div className="avm-booster-lib-tag">{activePack.library_name}</div>
                  </div>
                  <div className="avm-booster-crimp avm-booster-crimp--bottom" />
                  <span className="avm-booster-foil" aria-hidden="true" />
                </div>
              </button>
            </div>

            <button type="button" className="avm-booster-cta" onClick={tearPack}>
              <Scissors size={16} />
              <span>{t("library.booster.tearAction")}</span>
            </button>
          </motion.div>
        ) : (
          <div className="avm-booster-spread">
            <div className="avm-ticket-grid">
              {activePack.cards.map((card, i) => (
                <TicketCard
                  key={card.id}
                  card={card}
                  index={i}
                  revealed={i < revealedCount}
                  categoryLabel={categoryLabel}
                  onReveal={() => revealNext(i)}
                  onOpenTitle={handleOpenTitle}
                />
              ))}
            </div>

            {extraCount > 0 && (
              <div className="avm-booster-more-pill">
                {t("library.booster.moreCount", { count: extraCount })}
              </div>
            )}

            <div className="avm-booster-footer">
              {!allRevealed ? (
                <button type="button" className="avm-booster-cta" onClick={revealAll}>
                  <Sparkles size={16} />
                  <span>{t("library.booster.revealAll")}</span>
                </button>
              ) : (
                <button type="button" className="avm-booster-btn-sec" onClick={dismissCurrent}>
                  {packs.length > 1
                    ? t("library.booster.nextPack", { count: packs.length - 1 })
                    : t("library.booster.done")}
                </button>
              )}
            </div>
          </div>
        )}
      </motion.div>
      )}
    </AnimatePresence>
  );
}
