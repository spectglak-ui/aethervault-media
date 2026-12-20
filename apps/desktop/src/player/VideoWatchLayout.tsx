import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ArrowLeft, ChevronUp, Minus, Play, Square, X } from "lucide-react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { usePlayer, FULLSCREEN_TARGET_ID } from "./PlayerContext";
import { PlayerSurface } from "./PlayerSurface";
import { PlayerControls } from "./PlayerControls";
import { PlayerErrorBanner } from "./PlayerErrorBanner";
import { useControlsAutoHide } from "./useControlsAutoHide";
import { useI18n } from "../i18n";

/** 0.4.0 — Déduit la miniature depuis les métadonnées OU l'URL de lecture. */
function artFromMedia(m: {
  thumbnail?: string;
  youtubeId?: string;
  path: string;
}): string | null {
  if (m.thumbnail) return m.thumbnail;
  if (m.youtubeId) return `https://i.ytimg.com/vi/${m.youtubeId}/hqdefault.jpg`;
  // 0.5.4 : regex corrigées (points et slashes échappés).
  const yt =
    m.path.match(/[?&]v=([^&]+)/) ?? m.path.match(/youtu\.be\/([^?/&]+)/);
  if (yt) return `https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg`;
  const dm = m.path.match(/dailymotion\.com\/video\/([^?/&]+)/);
  if (dm) return `https://www.dailymotion.com/thumbnail/video/${dm[1]}`;
  return null;
}

const topBtn: CSSProperties = {
  background: "rgba(255,255,255,.08)",
  border: "none",
  borderRadius: 8,
  color: "#e8e8ec",
  padding: 7,
  cursor: "pointer",
  display: "inline-flex",
};

/** 0.5.0 — Option de qualité renvoyée par le backend. */
type QualityOption = {
  height: number;
  label: string;
  has_audio: boolean;
};

const QUALITY_STORAGE_KEY = "avm-aetherfy-quality";

const menuItemStyle = (active: boolean): CSSProperties => ({
  display: "block",
  width: "100%",
  textAlign: "left",
  padding: "6px 10px",
  border: "none",
  borderRadius: 7,
  fontSize: 12,
  cursor: "pointer",
  background: active ? "var(--color-accent, #7c5cff)" : "transparent",
  color: active ? "#fff" : "#e8e8ec",
});

/**
 * 0.5.0 — Sélecteur de résolution AetherFy.
 */
function QualitySelector({ url }: { url: string }) {
  const { t } = useI18n();
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [loadingQualities, setLoadingQualities] = useState(false);
  const [open, setOpen] = useState(false);
  // URL pour laquelle la liste a été demandée (null = jamais). Sert à ne
  // l'interroger qu'UNE fois par vidéo ET à ignorer une réponse périmée.
  const requestedUrlRef = useRef<string | null>(null);
  const [selected, setSelected] = useState<number | null>(() => {
    try {
      const v = localStorage.getItem(QUALITY_STORAGE_KEY);
      return v ? Number(v) : null;
    } catch {
      return null;
    }
  });
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // Nouvelle vidéo : on oublie la liste de la précédente.
    requestedUrlRef.current = null;
    setQualities([]);
    setLoadingQualities(false);
    let saved: number | null = null;
    try {
      const v = localStorage.getItem(QUALITY_STORAGE_KEY);
      saved = v ? Number(v) : null;
    } catch {
      saved = null;
    }
    invoke("player_set_preferred_quality", { height: saved }).catch(() => {});
  }, [url]);

  // La liste des résolutions lance une SECONDE extraction yt-dlp complète
  // de la vidéo. Elle n'est donc demandée qu'à la première ouverture du
  // menu (et plus au montage, où elle concurrençait — et sérialisait,
  // les commandes synchrones tournant sur le thread principal — la
  // vraie extraction de lecture).
  useEffect(() => {
    if (!open || requestedUrlRef.current === url) return;
    requestedUrlRef.current = url;
    setLoadingQualities(true);
    invoke<QualityOption[]>("player_list_qualities", { url })
      .then((q) => {
        if (requestedUrlRef.current === url) setQualities(q);
      })
      .catch(() => {
        if (requestedUrlRef.current === url) setQualities([]);
      })
      .finally(() => {
        if (requestedUrlRef.current === url) setLoadingQualities(false);
      });
  }, [open, url]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const apply = (height: number | null) => {
    setSelected(height);
    setOpen(false);
    try {
      if (height === null) localStorage.removeItem(QUALITY_STORAGE_KEY);
      else localStorage.setItem(QUALITY_STORAGE_KEY, String(height));
    } catch {
      // best-effort
    }
    invoke("player_set_preferred_quality", { height }).catch(() => {});
    invoke("player_load_url_quality", { url, height }).catch(() => {});
  };

  const label = selected === null ? "Auto" : `${selected}p`;

  return (
    <div ref={rootRef} style={{ position: "relative" }}>
      <button
        onClick={() => setOpen((o) => !o)}
        title={t("socialTv.playerExtra.videoQualityTitle")}
        style={{
          background: "rgba(255,255,255,.08)",
          border: "none",
          borderRadius: 999,
          color: "#e8e8ec",
          padding: "7px 12px",
          cursor: "pointer",
          fontSize: 12,
          display: "inline-flex",
          alignItems: "center",
          gap: 5,
        }}
      >
        {label} ▾
      </button>
      {open && (
        <div
          style={{
            position: "absolute",
            right: 0,
            top: "100%",
            marginTop: 6,
            zIndex: 60,
            background: "#1b1b22",
            border: "1px solid rgba(255,255,255,.12)",
            borderRadius: 10,
            padding: 4,
            minWidth: 130,
            boxShadow: "0 8px 24px rgba(0,0,0,.5)",
          }}
        >
          <button onClick={() => apply(null)} style={menuItemStyle(selected === null)}>
            {t("socialTv.playerExtra.autoQualityOption")}
          </button>
          {qualities.map((q) => (
            <button
              key={q.height}
              onClick={() => apply(q.height)}
              style={menuItemStyle(selected === q.height)}
            >
              {q.label}
            </button>
          ))}
          {qualities.length === 0 && (
            <div style={{ padding: "6px 10px", fontSize: 11, color: "#9a9aa3" }}>
              {loadingQualities
                ? t("socialTv.playerExtra.loadingQualities")
                : t("socialTv.playerExtra.qualitiesUnavailable")}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * 0.4.0 — Disposition VIDÉO façon YouTube : grand lecteur 16:9, colonne
 * « À suivre » avec miniatures, barre de fenêtre en haut.
 * 0.5.0 : sélecteur de qualité AetherFy dans la barre de titre.
 * 0.5.4 : « Retour » / « Réduire » MASQUENT l'overlay (état local
 * `reduced`) au lieu de naviguer : cet overlay est monté au niveau
 * applicatif PAR-DESSUS les routes (la page playlist est déjà dessous),
 * donc `navigate(-1)` ne le masquait jamais et partait sur la mauvaise
 * page. La lecture CONTINUE en arrière-plan ; une pastille flottante
 * permet de rouvrir le lecteur. Nouvel item lu → overlay réaffiché.
 */
export function VideoWatchLayout() {
  const { t } = useI18n();
  const {
    queue,
    currentMedia,
    isPlaying,
    playQueue,
    displayMode,
    setDisplayMode,
    isFullscreen,
    toggleFullscreen,
    isDetached,
  } = usePlayer();

  // 0.5.4 : overlay masqué (= « retour à la navigation »), lecture continue.
  const [reduced, setReduced] = useState(false);
  const mediaId = currentMedia?.id ?? null;
  const {
    visible: controlsVisible,
    manuallyLowered,
    lowerControls,
    raiseControls,
    onActivity,
    controlsHoverHandlers,
  } = useControlsAutoHide(Boolean(currentMedia) && !isDetached && !reduced, isPlaying);

  // Nouvel item lu → on réaffiche toujours le lecteur.
  useEffect(() => {
    setReduced(false);
  }, [mediaId]);

  // 0.4.0 : cette vue ne doit JAMAIS laisser la fenêtre « toujours au-dessus ».
  useEffect(() => {
    void getCurrentWindow().setAlwaysOnTop(false);
  }, []);

  if (!currentMedia) return null;

  // 0.5.4 : mode réduit — pastille flottante pour rouvrir le lecteur.
  if (reduced) {
    return (
      <button
        onClick={() => setReduced(false)}
        title={t("socialTv.playerExtra.reopenVideoTitle")}
        style={{
          position: "fixed",
          right: 16,
          bottom: 16,
          zIndex: 950,
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          maxWidth: 320,
          padding: "10px 14px",
          border: "1px solid rgba(255,255,255,.14)",
          borderRadius: 999,
          background: "rgba(20,20,26,.92)",
          color: "#e8e8ec",
          fontSize: 12,
          cursor: "pointer",
          boxShadow: "0 8px 24px rgba(0,0,0,.5)",
        }}
      >
        <Play size={14} style={{ flexShrink: 0 }} />
        <span
          style={{
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
        >
          {currentMedia.title}
        </span>
      </button>
    );
  }

  const upNext = queue.items.filter((_, i) => i !== queue.currentIndex);
  const isStream = currentMedia.path.startsWith("http");

  // 0.5.4 : « Retour » / « Réduire » → masque l'overlay (la page playlist
  // réapparaît, elle était dessous), lecture continue en arrière-plan.
  const handleBack = () => {
    // Sort proprement du plein écran élément le cas échéant (gère aussi
    // le always-on-top via syncFullscreen du PlayerContext).
    if (isFullscreen) toggleFullscreen();
    setReduced(true);
  };

  const toggleWindowFullscreen = () => {
    const win = getCurrentWindow();
    void win.isFullscreen().then((f) => win.setFullscreen(!f));
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 900,
        background: "var(--color-bg, #0f0f14)",
        overflowY: "auto",
      }}
    >
      {/* ----- Barre supérieure : retour + boutons de fenêtre ----- */}
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "8px 12px" }}>
        <button onClick={handleBack} title={t("socialTv.playerExtra.backPageTitle")} style={topBtn}>
          <ArrowLeft size={17} />
        </button>
        <div style={{ flex: 1 }} />
        <button
          onClick={() => void getCurrentWindow().minimize()}
          title={t("socialTv.playerExtra.minimizeWindowTitle")}
          style={topBtn}
        >
          <Minus size={15} />
        </button>
        <button onClick={toggleWindowFullscreen} title={t("socialTv.playerExtra.windowFullscreenTitle")} style={topBtn}>
          <Square size={13} />
        </button>
        <button
          onClick={() => void getCurrentWindow().close()}
          title={t("socialTv.playerExtra.closeAppTitle")}
          style={topBtn}
        >
          <X size={16} />
        </button>
      </div>
      <div
        style={{
          display: "flex",
          gap: 20,
          padding: "0 16px 40px 10px",
          alignItems: "flex-start",
        }}
      >
        {/* ----- Colonne lecteur ----- */}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            id={FULLSCREEN_TARGET_ID}
            className="avm-player avm-player--inline"
            onMouseMove={onActivity}
            style={{
              position: "relative",
              aspectRatio: "16/9",
              borderRadius: 10,
              overflow: "hidden",
              background: "#000",
            }}
          >
            {isDetached ? (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  background: "#000",
                  color: "var(--color-text-muted, #9a9aa3)",
                  fontSize: 13,
                  zIndex: 2,
                }}
              >
                {t("socialTv.playerExtra.playingInDetached")}
              </div>
            ) : (
              <>
                <PlayerSurface className="avm-player__surface" />
                <PlayerErrorBanner />
                <div
                  className={[
                    "avm-player__controls-wrap",
                    !controlsVisible ? "avm-player__controls-wrap--hidden" : "",
                  ].join(" ")}
                  {...controlsHoverHandlers}
                >
                  <PlayerControls
                    variant="normal"
                    floatMode="detach"
                    onLowerBar={lowerControls}
                  />
                </div>
                {manuallyLowered && (
                  <button
                    type="button"
                    className="avm-player__controls-reveal"
                    onClick={raiseControls}
                    title={t("player.showBar")}
                    aria-label={t("player.showBar")}
                  >
                    <ChevronUp size={15} />
                  </button>
                )}
              </>
            )}
          </div>
          {/* Titre + cadrage + qualité + réduire */}
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 12 }}>
            <h1
              style={{
                fontSize: 19,
                fontWeight: 800,
                margin: 0,
                flex: 1,
                minWidth: 0,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {currentMedia.title}
            </h1>
            <div
              style={{
                display: "flex",
                gap: 4,
                background: "rgba(255,255,255,.06)",
                borderRadius: 999,
                padding: 3,
              }}
            >
              {(
                [
                  ["contain", t("socialTv.playerExtra.displayContain")],
                  ["cover", t("socialTv.playerExtra.displayCover")],
                  ["stretch", t("socialTv.playerExtra.displayStretch")],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  onClick={() => setDisplayMode(m)}
                  title={t("socialTv.playerExtra.framingTitle", { label })}
                  style={{
                    padding: "5px 10px",
                    borderRadius: 999,
                    border: "none",
                    fontSize: 11,
                    cursor: "pointer",
                    background:
                      displayMode === m ? "var(--color-accent, #7c5cff)" : "transparent",
                    color: displayMode === m ? "#fff" : "var(--color-text-muted, #9a9aa3)",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {isStream && <QualitySelector url={currentMedia.path} />}
            <button
              onClick={handleBack}
              style={{
                background: "rgba(255,255,255,.08)",
                border: "none",
                borderRadius: 999,
                color: "#e8e8ec",
                padding: "7px 14px",
                cursor: "pointer",
                fontSize: 12,
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
              }}
              title={t("socialTv.playerExtra.reduceBtnTitle")}
            >
              <X size={14} /> {t("socialTv.playerExtra.reduceBtn")}
            </button>
          </div>
          <div style={{ marginTop: 6, fontSize: 13, color: "var(--color-text-muted, #9a9aa3)" }}>
            {currentMedia.channel ?? "AetherFy"}
          </div>
        </div>
        {/* ----- Colonne « À suivre » ----- */}
        <aside style={{ width: 400, flexShrink: 0 }}>
          <div
            style={{
              fontWeight: 700,
              fontSize: 13,
              textTransform: "uppercase",
              letterSpacing: 0.6,
              color: "var(--color-text-muted, #9a9aa3)",
              marginBottom: 10,
            }}
          >
            {t("socialTv.playerExtra.upNextCount", { count: upNext.length })}
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {upNext.map((item) => {
              const realIndex = queue.items.indexOf(item);
              const itemThumb = artFromMedia(item);
              return (
                <div
                  key={`${item.id}-${realIndex}`}
                  onClick={() => playQueue(queue.items, realIndex)}
                  style={{
                    display: "flex",
                    gap: 10,
                    cursor: "pointer",
                    padding: 6,
                    borderRadius: 8,
                    transition: "background .15s ease",
                  }}
                  onMouseEnter={(e) =>
                    (e.currentTarget.style.background = "rgba(255,255,255,.06)")
                  }
                  onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                >
                  <div
                    style={{
                      position: "relative",
                      width: 148,
                      aspectRatio: "16/9",
                      borderRadius: 6,
                      overflow: "hidden",
                      background: "#000",
                      flexShrink: 0,
                    }}
                  >
                    {itemThumb ? (
                      <img
                        src={itemThumb}
                        alt=""
                        loading="lazy"
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                      />
                    ) : (
                      <div
                        style={{
                          width: "100%",
                          height: "100%",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          background: "#241b4d",
                          color: "#9a9aa3",
                          fontSize: 10,
                        }}
                      >
                        —
                      </div>
                    )}
                  </div>
                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        lineHeight: 1.3,
                        display: "-webkit-box",
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: "vertical",
                        overflow: "hidden",
                      }}
                    >
                      {item.title}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: "var(--color-text-muted, #9a9aa3)",
                        marginTop: 4,
                      }}
                    >
                      {item.channel ?? ""}
                    </div>
                  </div>
                </div>
              );
            })}
            {upNext.length === 0 && (
              <p style={{ fontSize: 12, color: "var(--color-text-muted, #9a9aa3)" }}>
                {t("socialTv.playerExtra.upNextEmpty")}
              </p>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}