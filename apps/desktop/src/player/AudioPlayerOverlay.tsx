import { useEffect, useState } from "react";
import {
  ChevronDown,
  Heart,
  ListMusic,
  Mic2,
  Music,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Pin,
  Play,
  Repeat,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { usePlayerCore, usePlayerProgress } from "./PlayerContext";
import { PlayerErrorBanner } from "./PlayerErrorBanner";
import { formatDuration } from "../pages/VaultTubeVideoGrid";
import { useI18n } from "../i18n";
import { useActiveProfile } from "../profile/ActiveProfileContext";
import { useCoverTint } from "../features/aetherfy/coverTint";
import { MusicLyricsView } from "../features/aetherfy/MusicLyricsView";
import { EqualizerQuickMenu } from "../features/playerSettings/EqualizerQuickMenu";
import {
  isTrackLiked,
  listMusicLikes,
  MUSIC_LIKES_EVENT,
  toggleMusicLike,
  type LikedMusicTrack,
} from "../features/aetherfy/musicStats";
import "../features/aetherfy/musicHub.css";

/** Chaîne de candidats pochette, du plus net au plus sûr. */
function artChainFromMedia(m: {
  thumbnail?: string | null;
  youtubeId?: string | null;
  path: string;
}): string[] {
  const out: string[] = [];
  if (m.thumbnail) out.push(m.thumbnail);
  let ytId = m.youtubeId ?? null;
  if (!ytId) {
    const yt = m.path.match(/[?&]v=([^&]+)/) ?? m.path.match(/youtu\.be\/([^?/&]+)/);
    ytId = yt?.[1] ?? null;
  }
  if (ytId) {
    out.push(`https://i.ytimg.com/vi/${ytId}/maxresdefault.jpg`);
    out.push(`https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`);
  } else {
    const dm = m.path.match(/dailymotion\.com\/video\/([^?/&]+)/);
    if (dm) out.push(`https://www.dailymotion.com/thumbnail/video/${dm[1]}`);
  }
  return [...new Set(out)];
}

/** Image avec repli automatique sur le candidat suivant (onError). */
function ArtImg({ chain, style }: { chain: string[]; style?: React.CSSProperties }) {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    setIndex(0);
  }, [chain[0]]);
  if (chain.length === 0) return null;
  const safe = Math.min(index, chain.length - 1);
  return (
    <img
      src={chain[safe]}
      alt=""
      style={style}
      draggable={false}
      onError={() => setIndex((i) => Math.min(i + 1, chain.length - 1))}
    />
  );
}

type SidePanelMode = "lyrics" | "queue";

function OverlayLyricsPane({
  title,
  artist,
  onSeek,
}: {
  title: string;
  artist: string | undefined;
  onSeek: (sec: number) => void;
}) {
  const { position, duration } = usePlayerProgress();
  return (
    <MusicLyricsView
      title={title}
      artist={artist}
      durationSec={duration > 0 ? duration : undefined}
      position={position}
      onSeek={onSeek}
      immersive
    />
  );
}

function OverlaySeekBar({ onSeek }: { onSeek: (sec: number) => void }) {
  const { position, duration } = usePlayerProgress();
  return (
    <div>
      <input
        type="range"
        min={0}
        max={Math.max(duration, 1)}
        step={1}
        value={Math.min(position, duration || position)}
        onChange={(e) => onSeek(Number(e.target.value))}
        className="avm-audio-range"
        style={{ width: "100%" }}
      />
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          fontSize: 11,
          color: "var(--color-text-muted, #9a9aa3)",
          marginTop: 4,
          fontFamily: "monospace",
        }}
      >
        <span>{formatDuration(position)}</span>
        <span>{formatDuration(duration)}</span>
      </div>
    </div>
  );
}

/**
 * Lecteur audio plein écran AetherFy : pochette HD teintée dynamiquement,
 * paroles synchronisées LRCLIB (clic pour avancer), file d'attente épinglable,
 * favoris et contrôles complets sans visualiseur GPU.
 */
export function AudioPlayerOverlay() {
  const { t } = useI18n();
  const { activeProfile } = useActiveProfile();
  const profileId = activeProfile?.id ?? null;

  const {
    currentMedia,
    isPlaying,
    duration,
    volume,
    muted,
    hasNext,
    hasPrevious,
    togglePlay,
    playNext,
    playPrevious,
    seek,
    setVolumeLevel,
    toggleMuted,
    queue,
    playQueue,
    closeAudioView,
    shuffleEnabled,
    toggleShuffle,
    loopEnabled,
    toggleLoop,
    queueNext,
  } = usePlayerCore();

  const [showSide, setShowSide] = useState(true);
  const [sideTab, setSideTab] = useState<SidePanelMode>("lyrics");
  const [likes, setLikes] = useState<LikedMusicTrack[]>(() => listMusicLikes(profileId));

  useEffect(() => {
    setLikes(listMusicLikes(profileId));
  }, [profileId]);

  useEffect(() => {
    const sync = () => setLikes(listMusicLikes(profileId));
    window.addEventListener(MUSIC_LIKES_EVENT, sync);
    return () => window.removeEventListener(MUSIC_LIKES_EVENT, sync);
  }, [profileId]);

  const chain = currentMedia ? artChainFromMedia(currentMedia) : [];
  const coverRgb = useCoverTint(chain[0] ?? null);

  if (!currentMedia) return null;

  const liked = isTrackLiked(likes, String(currentMedia.id), currentMedia.title);

  const handleToggleLike = () => {
    toggleMusicLike(profileId, {
      id: String(currentMedia.id),
      title: currentMedia.title,
      artist: currentMedia.channel ?? "",
      cover: chain[0] ?? null,
      duration: duration > 0 ? Math.round(duration) : null,
    });
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 900,
        display: "flex",
        flexDirection: "column",
        ["--mh-cover-rgb" as string]: coverRgb,
        background: `radial-gradient(ellipse 75% 65% at 24% 26%, rgba(${coverRgb}, 0.34) 0%, transparent 68%), radial-gradient(ellipse 60% 60% at 80% 78%, rgba(${coverRgb}, 0.14) 0%, transparent 65%), linear-gradient(180deg, #161422 0%, #0b0a10 100%)`,
        color: "var(--color-text, #f4f4f6)",
      }}
    >
      <PlayerErrorBanner />
      {/* ── En-tête minimaliste ──────────────────────────────────── */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "16px 24px",
          gap: 12,
        }}
      >
        <button
          type="button"
          onClick={closeAudioView}
          title={t("socialTv.playerExtra.minimizeAudio")}
          style={{
            background: "rgba(255,255,255,.08)",
            border: "1px solid rgba(255,255,255,.1)",
            borderRadius: "50%",
            color: "#e8e8ec",
            width: 38,
            height: 38,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <ChevronDown size={20} />
        </button>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {showSide && (
            <div
              style={{
                display: "inline-flex",
                gap: 4,
                padding: 4,
                borderRadius: 999,
                background: "rgba(255,255,255,.06)",
                border: "1px solid rgba(255,255,255,.1)",
              }}
            >
              <button
                type="button"
                onClick={() => setSideTab("lyrics")}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  border: "none",
                  borderRadius: 999,
                  padding: "6px 14px",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                  background: sideTab === "lyrics" ? `rgba(${coverRgb}, 0.34)` : "transparent",
                  color: sideTab === "lyrics" ? "#fff" : "#a1a1aa",
                }}
              >
                <Mic2 size={14} /> {t("aetherfy.musicPlayer.lyricsTab")}
              </button>
              <button
                type="button"
                onClick={() => setSideTab("queue")}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 6,
                  border: "none",
                  borderRadius: 999,
                  padding: "6px 14px",
                  fontSize: 12,
                  fontWeight: 600,
                  cursor: "pointer",
                  background: sideTab === "queue" ? `rgba(${coverRgb}, 0.34)` : "transparent",
                  color: sideTab === "queue" ? "#fff" : "#a1a1aa",
                }}
              >
                <ListMusic size={14} /> {t("aetherfy.musicPlayer.queueTab")}
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowSide((s) => !s)}
            title={
              showSide ? t("aetherfy.musicHub.collapseRail") : t("aetherfy.musicHub.expandRail")
            }
            style={{
              background: showSide ? `rgba(${coverRgb}, 0.25)` : "rgba(255,255,255,.08)",
              border: "1px solid rgba(255,255,255,.1)",
              borderRadius: "50%",
              color: "#e8e8ec",
              width: 38,
              height: 38,
              cursor: "pointer",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            {showSide ? <PanelRightClose size={18} /> : <PanelRightOpen size={18} />}
          </button>
        </div>
      </div>

      {/* ── Zone centrale : Pochette à gauche + Paroles/File à droite ── */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: "grid",
          gridTemplateColumns: showSide ? "minmax(280px, 1fr) minmax(320px, 1.05fr)" : "1fr",
          gap: 32,
          padding: "8px 40px 18px",
          alignItems: "center",
          maxWidth: 1320,
          width: "100%",
          margin: "0 auto",
        }}
      >
        {/* Colonne pochette + titre */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            minWidth: 0,
          }}
        >
          <div
            style={{
              width: showSide ? "min(44vh, 380px)" : "min(48vh, 430px)",
              aspectRatio: "1/1",
              borderRadius: 18,
              overflow: "hidden",
              boxShadow: `0 28px 70px rgba(0,0,0,.62), 0 0 60px rgba(${coverRgb}, .18)`,
              border: "1px solid rgba(255,255,255,.12)",
              background: "#0d0c12",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            {chain.length > 0 ? (
              <ArtImg chain={chain} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
            ) : (
              <Music size={72} style={{ opacity: 0.4 }} />
            )}
          </div>

          <div
            style={{
              marginTop: 22,
              display: "flex",
              alignItems: "center",
              gap: 12,
              maxWidth: "90%",
            }}
          >
            <div style={{ minWidth: 0, textAlign: "center" }}>
              <div
                style={{
                  fontSize: "clamp(19px, 2vw, 24px)",
                  fontWeight: 800,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {currentMedia.title}
              </div>
              <div
                style={{
                  marginTop: 4,
                  color: "var(--color-text-muted, #a1a1aa)",
                  fontSize: 14,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                }}
              >
                {currentMedia.channel ?? "AetherFy"}
              </div>
            </div>
            <button
              type="button"
              onClick={handleToggleLike}
              title={
                liked ? t("aetherfy.musicPlayer.unlike") : t("aetherfy.musicPlayer.like")
              }
              style={{
                background: "rgba(255,255,255,.07)",
                border: "1px solid rgba(255,255,255,.12)",
                borderRadius: "50%",
                width: 36,
                height: 36,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                cursor: "pointer",
                color: liked ? "#fb7185" : "#d4d4dc",
                flexShrink: 0,
              }}
            >
              <Heart size={16} fill={liked ? "currentColor" : "none"} />
            </button>
          </div>
        </div>

        {/* Panneau droit : Paroles LRCLIB ou File d'attente */}
        {showSide && (
          <div
            style={{
              height: "min(62vh, 540px)",
              borderRadius: 18,
              border: "1px solid rgba(255,255,255,.09)",
              background: "rgba(12, 11, 18, 0.48)",
              backdropFilter: "blur(16px)",
              display: "flex",
              flexDirection: "column",
              overflow: "hidden",
            }}
          >
            {sideTab === "lyrics" ? (
              <div style={{ flex: 1, minHeight: 0, padding: "16px 20px", display: "flex", flexDirection: "column" }}>
                <OverlayLyricsPane
                  title={currentMedia.title}
                  artist={currentMedia.channel}
                  onSeek={seek}
                />
              </div>
            ) : (
              <>
                <div
                  style={{
                    padding: "16px 18px 10px",
                    fontWeight: 700,
                    fontSize: 13,
                    textTransform: "uppercase",
                    letterSpacing: 0.6,
                    color: "var(--color-text-muted, #9a9aa3)",
                  }}
                >
                  {t("socialTv.playerExtra.queueCountTitle", { count: queue.items.length })}
                </div>
                <div style={{ flex: 1, overflowY: "auto", padding: "0 10px 14px" }}>
                  {queue.items.map((item, i) => {
                    const isCurrent = i === queue.currentIndex;
                    const itemChain = artChainFromMedia(item);
                    return (
                      <div
                        key={`${item.id}-${i}`}
                        className="avm-af-queue-row"
                        onClick={() => playQueue(queue.items, i)}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 10,
                          padding: "7px 8px",
                          borderRadius: 10,
                          cursor: "pointer",
                          background: isCurrent ? `rgba(${coverRgb}, .24)` : "transparent",
                        }}
                        onMouseEnter={(e) => {
                          if (!isCurrent) e.currentTarget.style.background = "rgba(255,255,255,.06)";
                        }}
                        onMouseLeave={(e) => {
                          if (!isCurrent) e.currentTarget.style.background = "transparent";
                        }}
                      >
                        <span
                          style={{
                            width: 22,
                            textAlign: "center",
                            fontSize: 11,
                            color: isCurrent ? "#fff" : "var(--color-text-muted, #9a9aa3)",
                            fontFamily: "monospace",
                          }}
                        >
                          {i + 1}
                        </span>
                        {itemChain.length > 0 ? (
                          <ArtImg
                            chain={itemChain}
                            style={{
                              width: 42,
                              height: 42,
                              borderRadius: 7,
                              objectFit: "cover",
                              background: "#000",
                              flexShrink: 0,
                            }}
                          />
                        ) : (
                          <div
                            style={{
                              width: 42,
                              height: 42,
                              borderRadius: 7,
                              background: `rgba(${coverRgb}, .2)`,
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              flexShrink: 0,
                            }}
                          >
                            <Music size={16} style={{ opacity: 0.5 }} />
                          </div>
                        )}
                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div
                            style={{
                              fontSize: 13,
                              fontWeight: isCurrent ? 700 : 500,
                              color: isCurrent ? "#fff" : "#e8e8ec",
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            {item.title}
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
                            {item.channel ?? ""}
                          </div>
                        </div>
                        <button
                          className="avm-q-next"
                          title={t("socialTv.playerExtra.queueNextTitle")}
                          onClick={(e) => {
                            e.stopPropagation();
                            queueNext(i);
                          }}
                          style={{
                            background: "transparent",
                            border: "none",
                            color: "#9a9aa3",
                            cursor: "pointer",
                            display: "inline-flex",
                            padding: 4,
                            opacity: 0,
                            transition: "opacity .15s ease",
                          }}
                        >
                          <Pin size={14} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}
      </div>

      {/* ── Barre de transport inférieure ──────────────────────────── */}
      <div
        style={{
          padding: "12px 40px 26px",
          maxWidth: 960,
          width: "100%",
          margin: "0 auto",
          display: "flex",
          flexDirection: "column",
          gap: 10,
        }}
      >
        <OverlaySeekBar onSeek={seek} />

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr auto 1fr",
            alignItems: "center",
            gap: 16,
          }}
        >
          <div />
          <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
            <button
              type="button"
              onClick={toggleShuffle}
              title={t("socialTv.playerExtra.shuffleTitle")}
              style={{
                background: "transparent",
                border: "none",
                cursor: "pointer",
                display: "inline-flex",
                color: shuffleEnabled ? `rgb(${coverRgb})` : "#9a9aa3",
                padding: 6,
              }}
            >
              <Shuffle size={18} />
            </button>
            <button
              type="button"
              onClick={playPrevious}
              disabled={!hasPrevious}
              style={{
                background: "transparent",
                border: "none",
                color: "#e8e8ec",
                cursor: hasPrevious ? "pointer" : "default",
                opacity: hasPrevious ? 1 : 0.35,
                display: "inline-flex",
                padding: 6,
              }}
            >
              <SkipBack size={22} />
            </button>
            <button
              type="button"
              onClick={togglePlay}
              style={{
                width: 52,
                height: 52,
                borderRadius: "50%",
                background: "#fff",
                color: "#111",
                border: "none",
                cursor: "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                boxShadow: "0 8px 24px rgba(0,0,0,.4)",
              }}
            >
              {isPlaying ? <Pause size={24} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
            </button>
            <button
              type="button"
              onClick={playNext}
              disabled={!hasNext}
              style={{
                background: "transparent",
                border: "none",
                color: "#e8e8ec",
                cursor: hasNext ? "pointer" : "default",
                opacity: hasNext ? 1 : 0.35,
                display: "inline-flex",
                padding: 6,
              }}
            >
              <SkipForward size={22} />
            </button>
            <button
              type="button"
              onClick={toggleLoop}
              title={
                loopEnabled
                  ? t("aetherfy.musicPlayer.loopDisable")
                  : t("aetherfy.musicPlayer.loopEnable")
              }
              style={{
                background: "transparent",
                border: "none",
                cursor: "pointer",
                display: "inline-flex",
                color: loopEnabled ? `rgb(${coverRgb})` : "#9a9aa3",
                padding: 6,
              }}
            >
              <Repeat size={18} />
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 10 }}>
            <EqualizerQuickMenu variant="audio" onOpenSettings={closeAudioView} />
            <button
              type="button"
              onClick={toggleMuted}
              style={{
                background: "transparent",
                border: "none",
                color: "#e8e8ec",
                cursor: "pointer",
                display: "inline-flex",
              }}
            >
              {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={muted ? 0 : volume}
              onChange={(e) => setVolumeLevel(Number(e.target.value))}
              className="avm-audio-range"
              style={{ width: 118 }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
