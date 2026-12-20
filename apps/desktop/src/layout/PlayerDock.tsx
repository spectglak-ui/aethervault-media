import { useEffect, useState } from "react";
import { ChevronUp, Heart, Music, Pause, Play, SkipBack, SkipForward, X } from "lucide-react";
import { usePlayerCore, usePlayerProgress, FULLSCREEN_TARGET_ID, isAetherFyInlineVideo } from "../player/PlayerContext";
import { PlayerSurface } from "../player/PlayerSurface";
import { PlayerControls } from "../player/PlayerControls";
import { useControlsAutoHide } from "../player/useControlsAutoHide";
import { useLocation } from "react-router-dom";
import { useI18n } from "../i18n";
import { useActiveProfile } from "../profile/ActiveProfileContext";
import {
  isTrackLiked,
  listMusicLikes,
  MUSIC_LIKES_EVENT,
  recordMusicPlay,
  toggleMusicLike,
  type LikedMusicTrack,
} from "../features/aetherfy/musicStats";

/** 0.4.0 — Déduit la miniature depuis les métadonnées OU l'URL de lecture. */
function artFromMedia(m: {
  thumbnail?: string;
  youtubeId?: string;
  path: string;
}): string | null {
  if (m.thumbnail) return m.thumbnail;
  if (m.youtubeId) return `https://i.ytimg.com/vi/${m.youtubeId}/hqdefault.jpg`;
  const yt = m.path.match(/[?&]v=([^&]+)/) ?? m.path.match(/youtu\.be\/([^?/&]+)/);
  if (yt) return `https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg`;
  const dm = m.path.match(/dailymotion\.com\/video\/([^?/&]+)/);
  if (dm) return `https://www.dailymotion.com/thumbnail/video/${dm[1]}`;
  return null;
}

/**
 * 0.4.0 — Mini-barre audio : le lecteur musique se réduit en bas de
 * l'écran pour le multitâche ; ⌃ rouvre la vue immersive Spotify.
 */
function MiniBarProgressLine() {
  const { position, duration } = usePlayerProgress();
  const pct = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
  return (
    <div
      style={{
        position: "absolute",
        top: -1,
        left: 0,
        height: 2,
        width: `${pct}%`,
        background: "var(--color-accent, #7c5cff)",
        transition: "width .2s linear",
      }}
    />
  );
}

function AudioMiniBar() {
  const { t } = useI18n();
  const { activeProfile } = useActiveProfile();
  const profileId = activeProfile?.id ?? null;
  const {
    currentMedia,
    isPlaying,
    duration,
    hasNext,
    hasPrevious,
    lastError,
    dismissError,
    togglePlay,
    playNext,
    playPrevious,
    openImmersive,
  } = usePlayerCore();

  const [likes, setLikes] = useState<LikedMusicTrack[]>(() => listMusicLikes(profileId));

  useEffect(() => {
    setLikes(listMusicLikes(profileId));
  }, [profileId]);

  useEffect(() => {
    const sync = () => setLikes(listMusicLikes(profileId));
    window.addEventListener(MUSIC_LIKES_EVENT, sync);
    return () => window.removeEventListener(MUSIC_LIKES_EVENT, sync);
  }, [profileId]);

  if (!currentMedia) return null;

  const thumb = artFromMedia(currentMedia);
  const liked = isTrackLiked(likes, String(currentMedia.id), currentMedia.title);

  return (
    <div
      style={{
        position: "fixed",
        left: 0,
        right: 0,
        bottom: 0,
        height: 64,
        background: "var(--color-surface, rgba(18,16,24,.96))",
        borderTop: "1px solid var(--color-border, rgba(255,255,255,.08))",
        display: "flex",
        alignItems: "center",
        gap: 10,
        padding: "0 16px",
        zIndex: 800,
        backdropFilter: "blur(12px)",
      }}
    >
      <MiniBarProgressLine />
      {lastError && (
        <div
          role="alert"
          style={{
            position: "absolute",
            left: 16,
            right: 16,
            bottom: "calc(100% + 8px)",
            padding: "8px 12px",
            borderRadius: 10,
            background: "rgba(38, 14, 18, 0.94)",
            border: "1px solid rgba(255, 79, 94, 0.45)",
            color: "#ff8a93",
            fontSize: 12,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            boxShadow: "0 8px 24px rgba(0,0,0,.45)",
          }}
        >
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {lastError}
          </span>
          <button
            type="button"
            onClick={dismissError}
            aria-label={t("socialTv.playerExtra.dismissErrorAria")}
            style={{
              background: "transparent",
              border: "none",
              color: "#ff8a93",
              cursor: "pointer",
              display: "inline-flex",
              padding: 2,
              flexShrink: 0,
            }}
          >
            <X size={14} />
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={openImmersive}
        title={t("aetherfy.musicPlayer.miniBarExpand")}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 12,
          flex: 1,
          minWidth: 0,
          background: "transparent",
          border: "none",
          color: "inherit",
          cursor: "pointer",
          textAlign: "left",
          padding: 0,
        }}
      >
        {thumb ? (
          <img
            src={thumb}
            alt=""
            style={{ width: 42, height: 42, borderRadius: 8, objectFit: "cover", background: "#000", flexShrink: 0 }}
          />
        ) : (
          <div
            style={{
              width: 42,
              height: 42,
              borderRadius: 8,
              background: "rgba(124,92,255,.22)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            <Music size={18} style={{ opacity: 0.65 }} />
          </div>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div
            style={{
              fontSize: 13,
              fontWeight: 600,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {currentMedia.title}
          </div>
          <div
            style={{
              fontSize: 11,
              color: "var(--color-text-muted, #9a9aa3)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {currentMedia.channel ?? "AetherFy"}
          </div>
        </div>
      </button>

      <button
        type="button"
        onClick={() =>
          toggleMusicLike(profileId, {
            id: String(currentMedia.id),
            title: currentMedia.title,
            artist: currentMedia.channel ?? "",
            cover: thumb,
            duration: duration > 0 ? Math.round(duration) : null,
          })
        }
        title={liked ? t("aetherfy.musicPlayer.unlike") : t("aetherfy.musicPlayer.like")}
        style={{
          background: "transparent",
          border: "none",
          color: liked ? "#fb7185" : "var(--color-text-muted, #9a9aa3)",
          cursor: "pointer",
          display: "inline-flex",
          padding: 6,
        }}
      >
        <Heart size={16} fill={liked ? "currentColor" : "none"} />
      </button>

      {hasPrevious && (
        <button
          type="button"
          onClick={playPrevious}
          title={t("player.previous")}
          style={{
            background: "transparent",
            border: "none",
            color: "#e8e8ec",
            cursor: "pointer",
            display: "inline-flex",
            padding: 6,
          }}
        >
          <SkipBack size={16} />
        </button>
      )}
      <button
        type="button"
        onClick={togglePlay}
        title={isPlaying ? t("player.pause") : t("player.play")}
        style={{
          background: "var(--color-accent, #7c5cff)",
          border: "none",
          borderRadius: "50%",
          width: 34,
          height: 34,
          color: "var(--color-accent-contrast, #fff)",
          cursor: "pointer",
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {isPlaying ? <Pause size={17} /> : <Play size={17} />}
      </button>
      {hasNext && (
        <button
          type="button"
          onClick={playNext}
          title={t("player.next")}
          style={{
            background: "transparent",
            border: "none",
            color: "#e8e8ec",
            cursor: "pointer",
            display: "inline-flex",
            padding: 6,
          }}
        >
          <SkipForward size={16} />
        </button>
      )}
      <button
        type="button"
        onClick={openImmersive}
        title={t("aetherfy.musicPlayer.miniBarExpand")}
        style={{
          background: "rgba(255,255,255,.08)",
          border: "none",
          borderRadius: "50%",
          color: "#e8e8ec",
          cursor: "pointer",
          display: "inline-flex",
          padding: 7,
        }}
      >
        <ChevronUp size={17} />
      </button>
    </div>
  );
}

/**
 * Habillage du lecteur dans la fenêtre principale.
 * 0.4.0 : piste audio → mini-barre discrète (multitâche) quand la vue
 * immersive est fermée ; rien ici quand l'overlay Spotify est ouvert.
 * Vue immersive vidéo ouverte → elle contient son propre affichage.
 */
export function PlayerDock() {
  const { t } = useI18n();
  const location = useLocation();
  const { activeProfile } = useActiveProfile();
  const { currentMedia, isDetached, isPlaying, duration, immersiveOpen, stop } = usePlayerCore();
  const active = Boolean(currentMedia) && !isDetached;
  const {
    visible: controlsVisible,
    manuallyLowered,
    lowerControls,
    raiseControls,
    onActivity,
    controlsHoverHandlers,
  } = useControlsAutoHide(active, isPlaying);

  // Enregistre chaque écoute audio démarrée pour l'onglet Statistiques & Récents.
  useEffect(() => {
    if (!currentMedia || currentMedia.mode !== "audio" || !isPlaying) return;
    recordMusicPlay(activeProfile?.id ?? null, {
      id: String(currentMedia.id),
      title: currentMedia.title,
      artist: currentMedia.channel ?? "",
      cover: artFromMedia(currentMedia),
      durationSec: duration > 0 ? duration : undefined,
    });
  }, [currentMedia, isPlaying, duration, activeProfile?.id]);

  // Vidéo AetherFy dont plus rien n'affiche l'image : on a quitté la page de
  // lecture (clic sur « Films » dans la barre latérale, etc.) sans passer par
  // le PiP ni la vue classique. Comme pour la TV, quitter la page arrête la
  // lecture ; sans cela le pane plein écran ci-dessous se rendait par-dessus la
  // page demandée.
  // `/aetherfy/watch/` AVEC la barre finale : `/aetherfy/watch-later` (« À
  // regarder plus tard ») n'est PAS une page de lecture.
  const onAfyWatchPage = location.pathname.startsWith("/aetherfy/watch/");
  const orphanAfyVideo =
    isAetherFyInlineVideo(currentMedia) &&
    !isDetached &&
    !immersiveOpen &&
    !onAfyWatchPage;
  useEffect(() => {
    if (orphanAfyVideo) stop();
  }, [orphanAfyVideo, stop]);

  if (!currentMedia || isDetached) return null;

  if (currentMedia.mode === "audio") {
    return immersiveOpen ? null : <AudioMiniBar />;
  }

  if (immersiveOpen) return null;

  // Jamais de lecteur plein écran du Dock pour une vidéo AetherFy (voir plus haut).
  if (isAetherFyInlineVideo(currentMedia)) return null;

    // 0.7.10 — la page watch AetherFy héberge sa propre PlayerSurface
  // inline : le pane .avm-player du Dock monterait une DEUXIÈME surface
  // (canal de rendu unique → canvas inline affamé) et recouvrirait la
  // page. Sur cette route, le Dock vidéo ne se rend donc jamais.
  // (La mini-barre audio, elle, reste disponible partout.)
  // 0.9.1 : les pages watch INLINE (AetherFy ET TV) hébergent leur propre
  // PlayerSurface — le pane plein écran du Dock ne doit jamais s'y rendre.
  if (onAfyWatchPage || location.pathname.startsWith("/tv/watch")) {
    return null;
  }

  return (
    <div id={FULLSCREEN_TARGET_ID} className="avm-player" onMouseMove={onActivity}>
      <PlayerSurface className="avm-player__surface" />
      <div
        className={[
          "avm-player__controls-wrap",
          !controlsVisible ? "avm-player__controls-wrap--hidden" : "",
        ].join(" ")}
        {...controlsHoverHandlers}
      >
        <PlayerControls variant="normal" onLowerBar={lowerControls} />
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
    </div>
  );
}