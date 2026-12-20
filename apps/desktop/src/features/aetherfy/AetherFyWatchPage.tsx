import { memo, useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { useNavigate, useParams, useLocation } from "react-router-dom";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Bookmark,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ListPlus,
  Loader2,
  Maximize,
  Minimize,
  MessageSquare,
  MonitorPlay,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  PictureInPicture2,
  Play,
  Share2,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  ThumbsDown,
  ThumbsUp,
  Volume2,
  VolumeX,
} from "lucide-react";
import type { VaultTubeVideo, VaultTubeSubscription, Comment } from "../vaulttube/api";
import { vaultTubeApi, watchUrl } from "../vaulttube/api";
import { addSubscriptionInMode } from "../vaulttube/followMode";
import { usePlayerCore, usePlayerProgress } from "../../player/PlayerContext";
import { EqualizerQuickMenu } from "../../features/playerSettings/EqualizerQuickMenu";
import { PlayerSurface } from "../../player/PlayerSurface";
import { VaultTubePlaylistPicker, type PickableVideo } from "../../components/VaultTubePlaylistPicker";
import { AetherFyPlaylistPanel } from "./AetherFyPlaylistPanel";
import { getPlaylistSession } from "./playlistSession";
import { AetherFyVideoCard } from "./AetherFyVideoCard";
import { useAetherFyTint } from "./AetherFyShell";
import {
  getCachedVideoFeed,
  invalidateVideoFeedCache,
  loadVideoFeed,
} from "./aetherfyCache";
import {
  AFY_LIBRARY_EVENT,
  addToHistory,
  isInLiked,
  isInWatchLater,
  toggleLiked,
  toggleWatchLater,
} from "./afyLibrary";
import { useI18n } from "../../i18n";

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatDuration(seconds?: number | null): string {
  return seconds ? formatClock(seconds) : "";
}

function initialFromChannel(channel?: string | null): string {
  if (!channel) return "YT";
  const clean = channel.replace(/[^a-zA-Z0-9]/g, "");
  return clean.slice(0, 2).toUpperCase() || "YT";
}

type QualityOption = {
  height: number;
  label: string;
  has_audio: boolean;
};

const QUALITY_STORAGE_KEY = "avm-aetherfy-quality";

function AetherFyQualitySelector({ url }: { url: string }) {
  const { t } = useI18n();
  const [qualities, setQualities] = useState<QualityOption[]>([]);
  const [loadingQualities, setLoadingQualities] = useState(false);
  const [open, setOpen] = useState(false);
  const requestedUrlRef = useRef<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<number | null>(() => {
    try {
      const v = localStorage.getItem(QUALITY_STORAGE_KEY);
      return v ? Number(v) : null;
    } catch {
      return null;
    }
  });

  useEffect(() => {
    requestedUrlRef.current = null;
    setQualities([]);
    setLoadingQualities(false);
    setOpen(false);
    let saved: number | null = null;
    try {
      const v = localStorage.getItem(QUALITY_STORAGE_KEY);
      saved = v ? Number(v) : null;
    } catch {
      saved = null;
    }
    invoke("player_set_preferred_quality", { height: saved }).catch(() => {});
  }, [url]);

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
      /* ignore */
    }
    invoke("player_set_preferred_quality", { height }).catch(() => {});
    invoke("player_load_url_quality", { url, height }).catch(() => {});
  };

  return (
    <div ref={rootRef} className="avm-vh-quality-wrap">
      <button
        type="button"
        className="avm-vh-quality-btn"
        onClick={() => setOpen((o) => !o)}
        title={t("socialTv.playerExtra.videoQualityTitle")}
      >
        <SlidersHorizontal size={12} />
        <span>{selected === null ? "Auto" : `${selected}p`}</span>
      </button>
      {open && (
        <div className="avm-vh-quality-menu" role="menu">
          <button
            type="button"
            className={`avm-vh-quality-item${selected === null ? " is-active" : ""}`}
            onClick={() => apply(null)}
          >
            {t("socialTv.playerExtra.autoQualityOption")}
          </button>
          {loadingQualities && (
            <div style={{ padding: "6px 10px", fontSize: 12, color: "var(--vh-muted)" }}>
              {t("aetherfy.watch.loadingComments")}
            </div>
          )}
          {qualities.map((q) => (
            <button
              key={q.height}
              type="button"
              className={`avm-vh-quality-item${selected === q.height ? " is-active" : ""}`}
              onClick={() => apply(q.height)}
            >
              {q.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

interface ControlsProps {
  videoUrl: string;
  positionRef: MutableRefObject<number>;
  isPlaying: boolean;
  isBuffering: boolean;
  hasNext: boolean;
  hasPrevious: boolean;
  volume: number;
  muted: boolean;
  rate: number;
  localFs: boolean;
  togglePlay: () => void;
  playPrevious: () => void;
  playNext: () => void;
  seek: (sec: number) => void;
  toggleMuted: () => void;
  setVolumeLevel: (val: number) => void;
  setRate: (val: number) => void;
  toggleLocalFs: () => void;
  toggleDetached: () => void;
  openClassic: () => void;
}

/**
 * Barre de contrôles isolée qui consomme `usePlayerProgress()` :
 * évite de re-rendre toute la page Watch (surface vidéo, commentaires, file) 5 fois/s.
 */
const AetherFyPlayerControls = memo(function AetherFyPlayerControls({
  videoUrl,
  positionRef,
  isPlaying,
  isBuffering,
  hasNext,
  hasPrevious,
  volume,
  muted,
  rate,
  localFs,
  togglePlay,
  playPrevious,
  playNext,
  seek,
  toggleMuted,
  setVolumeLevel,
  setRate,
  toggleLocalFs,
  toggleDetached,
  openClassic,
}: ControlsProps) {
  const { t } = useI18n();
  const { position, duration, buffered } = usePlayerProgress();
  const [barLowered, setBarLowered] = useState(false);
  positionRef.current = position;
  const aheadSeconds = Math.max(0, buffered - position);
  const aheadLevel = aheadSeconds < 3 ? "low" : aheadSeconds < 10 ? "mid" : "ok";

  return (
    <>
      <div
        className={`afy-controls${
          !isPlaying || isBuffering ? " afy-controls--visible" : ""
        }${barLowered ? " afy-controls--lowered" : ""}`}
      >
      <div
        className="afy-seek"
        title={
          duration > 0
            ? t("aetherfy.watch.preloadTitle", {
                status:
                  aheadSeconds > 0
                    ? t("aetherfy.watch.preloadLead", { sec: Math.round(aheadSeconds) })
                    : t("aetherfy.watch.preloadNone"),
              })
            : undefined
        }
      >
        <div className="afy-seek__track" />
        {duration > 0 && buffered > position && (
          <div
            className="afy-seek__buffered"
            style={{ width: `${Math.min(100, (buffered / duration) * 100)}%` }}
          />
        )}
        <div
          className="afy-seek__played"
          style={{
            width: `${duration > 0 ? Math.min(100, (position / duration) * 100) : 0}%`,
          }}
        />
        <input
          type="range"
          className="afy-controls__seek afy-seek__input"
          min={0}
          max={Math.max(0, duration)}
          step={1}
          value={Math.min(position, duration || 0)}
          onChange={(e) => seek(Number(e.target.value))}
        />
      </div>
      <div className="afy-controls__row">
        <button
          type="button"
          className="afy-controls__btn"
          onClick={togglePlay}
          title={isPlaying ? t("aetherfy.watch.pause") : t("aetherfy.watch.play")}
        >
          {isPlaying ? <Pause size={18} /> : <Play size={18} />}
        </button>
        <button
          type="button"
          className="afy-controls__btn"
          onClick={playPrevious}
          disabled={!hasPrevious}
          title={t("aetherfy.watch.previous")}
        >
          <SkipBack size={16} />
        </button>
        <button
          type="button"
          className="afy-controls__btn"
          onClick={playNext}
          disabled={!hasNext}
          title={t("aetherfy.watch.next")}
        >
          <SkipForward size={16} />
        </button>
        <span className="afy-controls__time">
          {formatClock(position)} / {formatClock(duration)}
          {duration > 0 && (
            <span
              className={`afy-controls__ahead afy-controls__ahead--${aheadLevel}`}
              title={t("aetherfy.watch.preloadAheadTitle")}
            >
              {" "}
              · +{Math.round(aheadSeconds)} s
            </span>
          )}
          {isBuffering && (
            <Loader2
              size={12}
              className="afy-spin"
              style={{ marginLeft: 8, verticalAlign: "middle", color: "#ffb347" }}
            />
          )}
        </span>
        <span style={{ flex: 1 }} />
        <EqualizerQuickMenu variant="afy" />
        <AetherFyQualitySelector url={videoUrl} />
        <button
          type="button"
          className="afy-controls__btn"
          onClick={toggleMuted}
          title={muted ? t("aetherfy.watch.unmute") : t("aetherfy.watch.mute")}
        >
          {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
        <input
          type="range"
          className="afy-controls__vol"
          min={0}
          max={1}
          step={0.05}
          value={muted ? 0 : volume}
          onChange={(e) => setVolumeLevel(Number(e.target.value))}
        />
        <select
          className="afy-controls__rate"
          value={rate}
          onChange={(e) => setRate(Number(e.target.value))}
          title={t("aetherfy.watch.playbackSpeed")}
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => (
            <option key={r} value={r}>
              {r}×
            </option>
          ))}
        </select>
        <button
          type="button"
          className="afy-controls__btn"
          onClick={() => setBarLowered(true)}
          title={t("player.lowerBar")}
        >
          <ChevronDown size={16} />
        </button>
        <button
          type="button"
          className="afy-controls__btn"
          onClick={toggleLocalFs}
          title={t("aetherfy.watch.fullscreen")}
        >
          {localFs ? <Minimize size={16} /> : <Maximize size={16} />}
        </button>
        <button
          type="button"
          className="afy-controls__btn"
          onClick={toggleDetached}
          title={t("aetherfy.watch.pipTitle")}
        >
          <PictureInPicture2 size={16} />
        </button>
        <button
          type="button"
          className="afy-controls__btn"
          onClick={openClassic}
          title={t("aetherfy.watch.classicViewTitle")}
        >
          <MonitorPlay size={16} />
        </button>
      </div>
    </div>
    {barLowered && (
      <button
        type="button"
        className="afy-controls-reveal"
        onClick={() => setBarLowered(false)}
        title={t("player.showBar")}
        aria-label={t("player.showBar")}
      >
        <ChevronUp size={15} />
      </button>
    )}
    </>
  );
});

export function AetherFyWatchPage() {
  const { t, dateLocale } = useI18n();
  const { videoId } = useParams<{ videoId: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { setTintImage } = useAetherFyTint();

  const formatRel = (epoch: number | null): string => {
    if (!epoch) return "";
    const diff = Math.max(0, Date.now() - epoch * 1000);
    const years = Math.floor(diff / (1000 * 60 * 60 * 24 * 365));
    if (years > 0) return t(years > 1 ? "aetherfy.card.yearMany" : "aetherfy.card.yearOne", { count: years });
    const months = Math.floor(diff / (1000 * 60 * 60 * 24 * 30));
    if (months > 0) return t("aetherfy.card.month", { count: months });
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    if (days > 0) return t(days > 1 ? "aetherfy.card.dayMany" : "aetherfy.card.dayOne", { count: days });
    const hours = Math.floor(diff / (1000 * 60 * 60));
    if (hours > 0) return t("aetherfy.card.hour", { count: hours });
    const minutes = Math.floor(diff / (1000 * 60));
    return t("aetherfy.card.minute", { count: minutes });
  };

  const passedState =
    (location.state as {
      video?: VaultTubeVideo & { channelAvatar?: string | null };
      playlistId?: number;
      playlistTitle?: string;
      playlistKey?: string;
    } | null) ?? null;
  const passedVideo = passedState?.video ?? null;

  const {
    currentMedia,
    playQueueBackground,
    immersiveOpen,
    openImmersive,
    closeAudioView,
    isDetached,
    toggleDetached,
    isPlaying,
    isBuffering,
    togglePlay,
    seek,
    playNext,
    playPrevious,
    hasNext,
    hasPrevious,
    volume,
    muted,
    setVolumeLevel,
    toggleMuted,
    rate,
    setRate,
    loopEnabled,
    toggleLoop,
    shuffleEnabled,
    toggleShuffle,
  } = usePlayerCore();

  const [video, setVideo] = useState<(VaultTubeVideo & { channelAvatar?: string | null }) | null>(
    () => (passedVideo && passedVideo.youtube_id === videoId ? passedVideo : null)
  );
  const [playlist, setPlaylist] = useState<VaultTubeVideo[]>([]);
  const [related, setRelated] = useState<(VaultTubeVideo & { channelAvatar?: string | null })[]>([]);
  const [subscription, setSubscription] = useState<VaultTubeSubscription | null>(null);
  const [playlistId, setPlaylistId] = useState<number | null>(null);
  const [playlistKey, setPlaylistKey] = useState<string | null>(null);
  const [playlistTitle, setPlaylistTitle] = useState<string | null>(null);
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const [railTab, setRailTab] = useState<"queue" | "upnext">("queue");
  const [error, setError] = useState<string | null>(null);
  const [liked, setLiked] = useState(false);
  const [disliked, setDisliked] = useState(false);
  const [watchLater, setWatchLater] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);
  const [comments, setComments] = useState<Comment[]>([]);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentsLoading, setCommentsLoading] = useState(false);

  const wrapRef = useRef<HTMLDivElement>(null);
  const [localFs, setLocalFs] = useState(false);
  const [wantsImmersive, setWantsImmersive] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3500);
  }, []);

  const closePlaylist = useCallback(() => setRailCollapsed(true), []);

  const loadVideo = useCallback(async () => {
    if (!videoId) return;
    setError(null);
    setComments([]);
    setCommentsOpen(false);

    // Rendu immédiat si la vidéo a été transmise par la carte/recherche
    if (passedVideo && passedVideo.youtube_id === videoId) {
      setVideo(passedVideo);
    }

    try {
      // 1) Playlist publique d'une chaîne
      const session = getPlaylistSession(passedState?.playlistKey);
      if (session) {
        const found = session.videos.find((v) => v.youtube_id === videoId) ?? passedVideo;
        if (found) {
          setVideo(found);
          setPlaylist(session.videos);
          setPlaylistId(null);
          setPlaylistKey(session.key);
          setPlaylistTitle(session.title);
          setSubscription(null);
          setRelated([]);
          return;
        }
      }

      // 2) Playlist locale utilisateur
      if (passedState?.playlistId) {
        const items = await vaultTubeApi.listUserPlaylistItems(passedState.playlistId);
        const mapped: VaultTubeVideo[] = items.map((it) => ({
          id: it.id,
          subscription_id: 0,
          youtube_id: it.youtube_id,
          title: it.title,
          description: null,
          thumbnail_url: it.thumbnail_url,
          duration_seconds: it.duration_seconds,
          published_at: null,
          added_at: it.added_at,
          source: it.source,
          mode: it.mode,
          is_short: false,
          channel: it.channel,
        }));
        const found = mapped.find((v) => v.youtube_id === videoId) ?? passedVideo ?? null;
        if (found) {
          setVideo(found);
          setPlaylist(mapped);
          setPlaylistId(passedState.playlistId);
          setPlaylistKey(null);
          setPlaylistTitle(passedState.playlistTitle ?? t("aetherfy.watch.localPlaylistFallback"));
          setSubscription(null);
          setRelated([]);
          return;
        }
      }

      // 3) Résolution rapide via cache SWR (0 ms) puis chargement parallèle
      const feed = getCachedVideoFeed() ?? (await loadVideoFeed(false));
      const directSubId = passedVideo?.subscription_id ?? 0;

      let matchedSub: VaultTubeSubscription | null = null;
      let matchedVideos: VaultTubeVideo[] = [];

      if (directSubId > 0) {
        matchedSub = feed.subscriptions.find((s) => s.id === directSubId) ?? null;
        matchedVideos = feed.videos.filter((v) => v.subId === directSubId);
      }

      if (matchedVideos.length === 0) {
        const inFeed = feed.videos.find((v) => v.youtube_id === videoId);
        if (inFeed?.subId) {
          matchedSub = feed.subscriptions.find((s) => s.id === inFeed.subId) ?? null;
          matchedVideos = feed.videos.filter((v) => v.subId === inFeed.subId);
        }
      }

      if (matchedSub && matchedVideos.length > 0) {
        const found = matchedVideos.find((v) => v.youtube_id === videoId) ?? passedVideo!;
        const idx = matchedVideos.findIndex((v) => v.youtube_id === videoId);
        const following = idx >= 0 ? matchedVideos.slice(idx + 1, idx + 8) : [];
        const others = feed.videos
          .filter((v) => v.subId !== matchedSub!.id && !(v.is_short ?? false))
          .slice(0, 6);

        setVideo({
          ...found,
          channel: found.channel ?? matchedSub.name,
          channelAvatar: matchedSub.thumbnail_url ?? null,
        });
        setPlaylist(matchedVideos);
        setSubscription(matchedSub);
        setPlaylistId(null);
        setPlaylistKey(null);
        setPlaylistTitle(null);
        setRelated([...following, ...others]);
        return;
      }

      // 4) Vidéo hors abonnements (recherche, directs, historique…)
      if (passedVideo && passedVideo.youtube_id === videoId) {
        setVideo(passedVideo);
        setPlaylist([passedVideo]);
        setSubscription(null);
        setPlaylistId(null);
        setPlaylistKey(null);
        setPlaylistTitle(null);
        const suggestions = feed.videos
          .filter((v) => v.youtube_id !== videoId && !(v.is_short ?? false))
          .slice(0, 8);
        setRelated(suggestions);
        return;
      }

      setVideo(null);
      setError(t("aetherfy.watch.videoNotFound"));
    } catch (err) {
      console.error("[AetherFy] Vidéo introuvable", err);
      setError(t("aetherfy.watch.loadingFailed"));
    }
  }, [videoId, passedVideo, passedState, t]);

  useEffect(() => {
    void loadVideo();
  }, [loadVideo]);

  // Teinte éditoriale dynamique basée sur la miniature de la vidéo
  useEffect(() => {
    setTintImage(video?.thumbnail_url ?? null);
  }, [video?.thumbnail_url, setTintImage]);

  // Historique local à chaque ouverture de vidéo
  useEffect(() => {
    if (!video) return;
    addToHistory({
      youtube_id: video.youtube_id,
      source: video.source,
      title: video.title,
      thumbnail_url: video.thumbnail_url,
      channel: video.channel ?? subscription?.name ?? null,
      duration_seconds: video.duration_seconds,
      added_at: Math.floor(Date.now() / 1000),
    });
  }, [video, subscription]);

  // Synchro J'aime & À regarder plus tard
  useEffect(() => {
    if (!video) return;
    const sync = () => {
      setLiked(isInLiked(video.youtube_id));
      setWatchLater(isInWatchLater(video.youtube_id));
    };
    sync();
    setDisliked(false);
    window.addEventListener(AFY_LIBRARY_EVENT, sync);
    return () => window.removeEventListener(AFY_LIBRARY_EVENT, sync);
  }, [video]);

  // Verrou anti-overlay
  useEffect(() => {
    closeAudioView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!immersiveOpen) {
      if (wantsImmersive) setWantsImmersive(false);
      return;
    }
    if (!wantsImmersive) closeAudioView();
  }, [immersiveOpen, wantsImmersive, closeAudioView]);

  // Lancement file de lecture inline (métadonnées complètes, sans `mode`),
  // + synchronisation URL/UI quand PlayerContext passe au suivant/précédent/auto-next.
  const playQueueBackgroundRef = useRef(playQueueBackground);
  playQueueBackgroundRef.current = playQueueBackground;
  const currentMediaPathRef = useRef<string | null>(null);
  currentMediaPathRef.current = currentMedia?.path ?? null;
  const expectedPathRef = useRef<string | null>(null);
  const syncedPathRef = useRef<string | null>(null);
  const positionRef = useRef(0);

  useEffect(() => {
    if (!video || playlist.length === 0) return;
    const targetPath = watchUrl(video.source, video.youtube_id);
    expectedPathRef.current = targetPath;
    if (currentMediaPathRef.current === targetPath) {
      syncedPathRef.current = targetPath;
      return;
    }
    syncedPathRef.current = null;
    const items = playlist.map((v, i) => ({
      id: v.id || i + 1,
      title: v.title,
      path: watchUrl(v.source, v.youtube_id),
      libraryId: -1,
      thumbnail: v.thumbnail_url ?? undefined,
      youtubeId: v.source === "youtube" ? v.youtube_id : undefined,
      channel: v.channel ?? subscription?.name ?? undefined,
    }));
    const index = playlist.findIndex((v) => v.youtube_id === video.youtube_id);
    let savedQuality: number | null = null;
    try {
      const v = localStorage.getItem(QUALITY_STORAGE_KEY);
      savedQuality = v ? Number(v) : null;
    } catch {
      savedQuality = null;
    }
    void invoke("player_set_preferred_quality", { height: savedQuality })
      .catch(() => {})
      .finally(() => {
        playQueueBackgroundRef.current(items, index === -1 ? 0 : index);
      });
  }, [video, playlist, subscription?.name]);

  useEffect(() => {
    const activePath = currentMedia?.path ?? null;
    if (!activePath || !expectedPathRef.current) return;
    if (activePath === expectedPathRef.current) {
      syncedPathRef.current = activePath;
      return;
    }
    if (syncedPathRef.current !== expectedPathRef.current) return;
    const matched = playlist.find((v) => watchUrl(v.source, v.youtube_id) === activePath);
    if (!matched || matched.youtube_id === videoId) return;
    navigate(`/aetherfy/watch/${matched.youtube_id}`, {
      replace: true,
      state: {
        video: {
          ...matched,
          channel: matched.channel ?? subscription?.name ?? null,
          channelAvatar: subscription?.thumbnail_url ?? null,
        },
        playlistId: playlistId ?? undefined,
        playlistKey: playlistKey ?? undefined,
        playlistTitle: playlistTitle ?? undefined,
      },
    });
  }, [
    currentMedia?.path,
    playlist,
    videoId,
    navigate,
    subscription,
    playlistId,
    playlistKey,
    playlistTitle,
  ]);

  // Fin de téléchargement en arrière-plan (émis par `vaulttube_download_video`)
  useEffect(() => {
    let active = true;
    const unlisten = listen<{ video_id: string; ok: boolean; dest?: string; error?: string }>(
      "vaulttube-download-done",
      (ev) => {
        if (!active) return;
        if (ev.payload.ok) {
          showToast(
            t("aetherfy.watch.downloadComplete", {
              dest: ev.payload.dest ?? "Vidéos/AetherFy",
            })
          );
        } else {
          showToast(t("aetherfy.watch.downloadFailed"));
        }
      }
    );
    return () => {
      active = false;
      void unlisten.then((fn) => fn());
    };
  }, [showToast, t]);

  // Plein écran local + raccourcis clavier façon YouTube
  useEffect(() => {
    const onChange = () => setLocalFs(document.fullscreenElement === wrapRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleLocalFs = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void wrapRef.current?.requestFullscreen();
    }
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.code === "Space" || e.key.toLowerCase() === "k") {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === "m") {
        toggleMuted();
      } else if (e.key.toLowerCase() === "f") {
        toggleLocalFs();
      } else if (e.key === "ArrowLeft" || e.key.toLowerCase() === "j") {
        seek(Math.max(0, positionRef.current - 10));
      } else if (e.key === "ArrowRight" || e.key.toLowerCase() === "l") {
        seek(positionRef.current + 10);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePlay, toggleMuted, toggleLocalFs, seek]);

  const handleLike = () => {
    if (!video) return;
    const next = !liked;
    setLiked(next);
    setDisliked(false);
    toggleLiked({
      youtube_id: video.youtube_id,
      source: video.source,
      title: video.title,
      thumbnail_url: video.thumbnail_url,
      channel: video.channel ?? subscription?.name ?? null,
      duration_seconds: video.duration_seconds,
      added_at: Math.floor(Date.now() / 1000),
    });
    showToast(next ? t("aetherfy.watch.addedToLiked") : t("aetherfy.watch.removedFromLiked"));
  };

  const handleWatchLater = () => {
    if (!video) return;
    const next = toggleWatchLater({
      youtube_id: video.youtube_id,
      source: video.source,
      title: video.title,
      thumbnail_url: video.thumbnail_url,
      channel: video.channel ?? subscription?.name ?? null,
      duration_seconds: video.duration_seconds,
      added_at: Math.floor(Date.now() / 1000),
    });
    setWatchLater(next);
    showToast(next ? t("aetherfy.videoHub.watchLaterAdded") : t("aetherfy.videoHub.watchLaterRemoved"));
  };

  const handleSubscribe = async () => {
    if (!video || subscription || subscribing) return;
    const channelQuery = video.channel?.trim();
    if (!channelQuery) {
      showToast(t("aetherfy.videoHub.followError"));
      return;
    }
    setSubscribing(true);
    try {
      const results = await vaultTubeApi.search(channelQuery, video.source || "youtube");
      const channelRes = results.find((r) => r.kind === "channel");
      if (!channelRes) {
        showToast(t("aetherfy.videoHub.followError"));
        return;
      }
      const created = await addSubscriptionInMode(channelRes.url, "video");
      setSubscription(created);
      invalidateVideoFeedCache();
      showToast(t("aetherfy.videoHub.watchSubscribeOk"));
    } catch {
      showToast(t("aetherfy.videoHub.followError"));
    } finally {
      setSubscribing(false);
    }
  };

  const handleShare = () => {
    if (!video) return;
    const url = watchUrl(video.source, video.youtube_id);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(
        () => showToast(t("aetherfy.watch.linkCopied")),
        () => window.prompt(t("aetherfy.watch.copyLinkPrompt"), url)
      );
    } else {
      window.prompt(t("aetherfy.watch.copyLinkPrompt"), url);
    }
  };

  const handleDownload = () => {
    if (!video) return;
    showToast(t("aetherfy.watch.preparingDownload"));
    try {
      vaultTubeApi
        .downloadVideo(video.youtube_id, video.source)
        .then((dest) => showToast(t("aetherfy.watch.downloadStarted", { dest })))
        .catch(() => showToast(t("aetherfy.watch.downloadFailed")));
    } catch {
      showToast(t("aetherfy.watch.downloadUnavailable"));
    }
  };

  const loadComments = useCallback(async () => {
    if (!video || commentsLoading) return;
    setCommentsLoading(true);
    try {
      const list = await vaultTubeApi.getComments(video.youtube_id, video.source);
      setComments(list);
    } catch {
      setComments([]);
    } finally {
      setCommentsLoading(false);
    }
  }, [video, commentsLoading]);

  const handleToggleComments = () => {
    const next = !commentsOpen;
    setCommentsOpen(next);
    if (next && comments.length === 0) void loadComments();
  };

  const openClassic = useCallback(() => {
    setWantsImmersive(true);
    openImmersive();
  }, [openImmersive]);

  if (error) {
    return (
      <div className="avm-vh-empty">
        <strong>{error}</strong>
        <button type="button" className="avm-vh-btn" onClick={() => navigate(-1)}>
          {t("aetherfy.watch.back")}
        </button>
      </div>
    );
  }

  if (!video) {
    return <div className="afy-loader">{t("aetherfy.watch.loadingVideo")}</div>;
  }

  const channelName = subscription?.name ?? video.channel ?? t("aetherfy.watch.channelFallback");
  const channelAvatar = subscription?.thumbnail_url ?? video.channelAvatar ?? null;
  const sideTitle = playlistTitle ?? subscription?.name ?? t("aetherfy.watch.playlistFallback");
  const hasQueuePanel = playlist.length > 0 && Boolean(subscription || playlistTitle);
  const showAside = !railCollapsed && (hasQueuePanel || related.length > 0);
  const statsParts = [
    video.published_at
      ? t("aetherfy.watch.publishedOn", {
          date: new Date(video.published_at * 1000).toLocaleDateString(dateLocale),
        })
      : null,
    video.duration_seconds ? formatDuration(video.duration_seconds) : null,
    video.source || null,
  ].filter(Boolean) as string[];

  return (
    <div className={`avm-vh-watch${showAside ? "" : " is-rail-collapsed"}`}>
      <div className="avm-vh-watch__primary">
        {/* ── Lecteur inline ─────────────────────────────────────────────── */}
        <div className="avm-vh-player-wrap afy-player-wrap" ref={wrapRef}>
          {immersiveOpen ? (
            <div className="afy-player-placeholder">{t("aetherfy.watch.playingClassic")}</div>
          ) : isDetached ? (
            <div className="afy-player-placeholder">
              <span>{t("aetherfy.watch.playingFloating")}</span>
              <button
                type="button"
                className="avm-vh-btn avm-vh-btn--small"
                style={{ marginLeft: 12 }}
                onClick={toggleDetached}
                title={t("aetherfy.watch.bringBackTitle")}
              >
                {t("aetherfy.watch.bringBack")}
              </button>
            </div>
          ) : (
            <>
              <PlayerSurface />
              <div
                className="avm-vh-player-hit"
                onClick={togglePlay}
                onDoubleClick={toggleLocalFs}
              />
            </>
          )}

          {!immersiveOpen && !isDetached && (
            <AetherFyPlayerControls
              videoUrl={watchUrl(video.source, video.youtube_id)}
              positionRef={positionRef}
              isPlaying={isPlaying}
              isBuffering={isBuffering}
              hasNext={hasNext}
              hasPrevious={hasPrevious}
              volume={volume}
              muted={muted}
              rate={rate}
              localFs={localFs}
              togglePlay={togglePlay}
              playPrevious={playPrevious}
              playNext={playNext}
              seek={seek}
              toggleMuted={toggleMuted}
              setVolumeLevel={setVolumeLevel}
              setRate={setRate}
              toggleLocalFs={toggleLocalFs}
              toggleDetached={toggleDetached}
              openClassic={openClassic}
            />
          )}
        </div>

        {/* ── Métadonnées & Actions ──────────────────────────────────────── */}
        <div className="avm-vh-panel">
          <h1 className="avm-vh-watch__title">{video.title}</h1>

          <div className="avm-vh-watch__actions">
            <button
              type="button"
              className="avm-vh-watch__channel"
              onClick={() => {
                if (subscription) navigate(`/aetherfy/subscription/${subscription.id}`);
              }}
              disabled={!subscription}
            >
              <span className="avm-vh-watch__channel-avatar">
                {channelAvatar ? (
                  <img src={channelAvatar} alt="" />
                ) : (
                  initialFromChannel(channelName)
                )}
              </span>
              <span>
                <div className="avm-vh-watch__channel-name">{channelName}</div>
                {subscription && (
                  <div className="avm-vh-watch__channel-sub">{t("aetherfy.watch.subscribed")}</div>
                )}
              </span>
            </button>

            {subscription ? (
              <button
                type="button"
                className="avm-vh-btn avm-vh-btn--small"
                disabled
                title={t("aetherfy.watch.alreadyFollowingTitle")}
              >
                <CheckCircle2 size={14} /> {t("aetherfy.watch.subscribed")}
              </button>
            ) : (
              <button
                type="button"
                className="avm-vh-btn avm-vh-btn--primary avm-vh-btn--small"
                onClick={() => void handleSubscribe()}
                disabled={subscribing}
              >
                {subscribing ? t("aetherfy.videoHub.followAdding") : t("aetherfy.watch.subscribe")}
              </button>
            )}

            <div className="afy-action-btn__split">
              <button
                type="button"
                className={liked ? "afy-split-active" : undefined}
                onClick={handleLike}
                title={t("aetherfy.watch.like")}
              >
                <ThumbsUp size={14} /> {t("aetherfy.watch.like")}
              </button>
              <span className="afy-action-btn__split-divider" />
              <button
                type="button"
                className={disliked ? "afy-split-active" : undefined}
                onClick={() => {
                  setDisliked((v) => !v);
                  setLiked(false);
                }}
                title={t("aetherfy.watch.dislike")}
              >
                <ThumbsDown size={14} />
              </button>
            </div>

            <button
              type="button"
              className={`avm-vh-btn avm-vh-btn--small${watchLater ? " avm-vh-btn--active" : ""}`}
              onClick={handleWatchLater}
            >
              {watchLater ? <Check size={14} /> : <Bookmark size={14} />}
              <span>{watchLater ? t("aetherfy.videoHub.watchSaved") : t("aetherfy.videoHub.watchSave")}</span>
            </button>

            <button
              type="button"
              className="avm-vh-btn avm-vh-btn--small"
              onClick={() =>
                setPickerVideo({
                  youtube_id: video.youtube_id,
                  title: video.title,
                  thumbnail_url: video.thumbnail_url,
                  duration_seconds: video.duration_seconds,
                  channel: video.channel ?? subscription?.name ?? null,
                  source: video.source,
                })
              }
            >
              <ListPlus size={14} /> {t("aetherfy.videoHub.watchAddPlaylist")}
            </button>

            <button type="button" className="avm-vh-btn avm-vh-btn--small" onClick={handleShare}>
              <Share2 size={14} /> {t("aetherfy.watch.share")}
            </button>
            <button type="button" className="avm-vh-btn avm-vh-btn--small" onClick={handleDownload}>
              <Download size={14} /> {t("aetherfy.watch.download")}
            </button>

            {(hasQueuePanel || related.length > 0) && (
              <button
                type="button"
                className="avm-vh-icon-btn"
                title={
                  railCollapsed
                    ? t("aetherfy.videoHub.watchExpandRail")
                    : t("aetherfy.videoHub.watchCollapseRail")
                }
                onClick={() => setRailCollapsed((c) => !c)}
              >
                {railCollapsed ? <PanelRightOpen size={15} /> : <PanelRightClose size={15} />}
              </button>
            )}
          </div>

          <div className="avm-vh-shortcuts">{t("aetherfy.videoHub.watchShortcutsHint")}</div>

          {(video.description || statsParts.length > 0) && (
            <div
              className={`afy-description${descriptionExpanded ? " afy-description--expanded" : ""}`}
              style={{ marginBottom: 4 }}
            >
              {statsParts.length > 0 && (
                <div className="afy-description__stats">{statsParts.join(" • ")}</div>
              )}
              {video.description && (
                <div className="afy-description__text">{video.description}</div>
              )}
              {video.description && video.description.length > 200 && (
                <button
                  type="button"
                  className="afy-description__toggle"
                  onClick={() => setDescriptionExpanded((e) => !e)}
                >
                  {descriptionExpanded ? t("aetherfy.watch.showLess") : t("aetherfy.watch.moreEllipsis")}
                </button>
              )}
            </div>
          )}

          <div className="afy-comments" style={{ marginTop: 4, borderTop: "none", paddingTop: 0 }}>
            <button type="button" className="afy-comments__head" onClick={handleToggleComments}>
              <MessageSquare size={17} />
              <span>
                {comments.length > 0
                  ? t("aetherfy.watch.commentsCount", { count: comments.length })
                  : t("aetherfy.watch.comments")}
              </span>
              {commentsOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
            </button>
            {commentsOpen && (
              <div className="afy-comments__body">
                {commentsLoading ? (
                  <div className="afy-comments__loading">
                    <Loader2 size={16} className="afy-spin" /> {t("aetherfy.watch.loadingComments")}
                  </div>
                ) : comments.length === 0 ? (
                  <div className="afy-comments__empty">{t("aetherfy.watch.noComments")}</div>
                ) : (
                  comments.slice(0, 20).map((c) => (
                    <div key={c.id} className="afy-comment">
                      <div className="afy-comment__avatar">{initialFromChannel(c.author)}</div>
                      <div className="afy-comment__body">
                        <div className="afy-comment__head">
                          <span className="afy-comment__author">{c.author}</span>
                          {c.published_at && (
                            <span className="afy-comment__time">
                              {t("aetherfy.card.ago", { time: formatRel(c.published_at) })}
                            </span>
                          )}
                        </div>
                        <div className="afy-comment__text">{c.text}</div>
                        {c.likes !== null && c.likes > 0 && (
                          <div className="afy-comment__likes">
                            <ThumbsUp size={12} /> {c.likes}
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ── Rail latéral droit (File / À suivre) ─────────────────────────── */}
      {showAside && (
        <aside className="avm-vh-watch__aside">
          {hasQueuePanel && related.length > 0 && (
            <div className="avm-vh-rail-tabs">
              <button
                type="button"
                className={`avm-vh-rail-tab${railTab === "queue" ? " is-active" : ""}`}
                onClick={() => setRailTab("queue")}
              >
                {t("aetherfy.videoHub.watchRailQueue")} ({playlist.length})
              </button>
              <button
                type="button"
                className={`avm-vh-rail-tab${railTab === "upnext" ? " is-active" : ""}`}
                onClick={() => setRailTab("upnext")}
              >
                {t("aetherfy.videoHub.watchRailUpNext")} ({related.length})
              </button>
            </div>
          )}

          {hasQueuePanel && (railTab === "queue" || related.length === 0) && (
            <AetherFyPlaylistPanel
              playlist={playlist}
              activeYoutubeId={video.youtube_id}
              sideTitle={sideTitle}
              playlistId={playlistId}
              playlistKey={playlistKey}
              playlistTitle={playlistTitle}
              loop={loopEnabled}
              shuffle={shuffleEnabled}
              onToggleLoop={toggleLoop}
              onToggleShuffle={toggleShuffle}
              onClose={closePlaylist}
            />
          )}

          {related.length > 0 && (!hasQueuePanel || railTab === "upnext") && (
            <div className="avm-vh-panel">
              <div className="avm-vh-head">
                <h2>{t("aetherfy.watch.upNext")}</h2>
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {related.slice(0, 6).map((v) => (
                  <AetherFyVideoCard
                    key={`${v.source}-${v.youtube_id}`}
                    video={v}
                    onPickPlaylist={setPickerVideo}
                  />
                ))}
              </div>
            </div>
          )}
        </aside>
      )}

      {pickerVideo && (
        <VaultTubePlaylistPicker
          video={pickerVideo}
          mode="video"
          onClose={() => setPickerVideo(null)}
        />
      )}

      {toast && <div className="afy-toast">{toast}</div>}
    </div>
  );
}
