import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowDown, ArrowUp, BadgeCheck, Check, Clock, ListPlus, X } from "lucide-react";
import type { VaultTubeVideo } from "../vaulttube/models";
import { VaultTubePlaylistPicker, type PickableVideo } from "../../components/VaultTubePlaylistPicker";
import { AFY_LIBRARY_EVENT, isInWatchLater, toggleWatchLater } from "./afyLibrary";
import { useI18n } from "../../i18n";

function formatDuration(seconds?: number | null): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatViews(views?: number | null): string {
  if (!views) return "";
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1).replace(".0", "")} M`;
  if (views >= 1_000) return `${(views / 1_000).toFixed(0)} k`;
  return String(views);
}

function initialFromChannel(channel?: string | null): string {
  if (!channel) return "YT";
  const clean = channel.replace(/[^a-zA-Z0-9]/g, "");
  return clean.slice(0, 2).toUpperCase() || "YT";
}

interface Props {
  video: VaultTubeVideo & { channelAvatar?: string | null; subId?: number };
  live?: boolean;
  verified?: boolean;
  variant?: "normal" | "short";
  /** Badge de classement optionnel (ex. page Tendances). */
  rank?: number;
  /** Ligne de stats personnalisée (ex. nombre de visionnages). */
  extraStats?: string;
  /** Contexte additionnel transmis à la page watch. */
  navState?: Record<string, unknown>;
  /** Action de suppression optionnelle (Historique, À regarder plus tard, Aimées…). */
  onRemove?: () => void;
  /** Actions de réordonnancement (playlists locales). */
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  /** Handler optionnel partagé pour ouvrir le sélecteur de playlist. */
  onPickPlaylist?: (video: PickableVideo) => void;
}

export function AetherFyVideoCard({
  video,
  live,
  verified,
  variant = "normal",
  rank,
  extraStats,
  navState,
  onRemove,
  onMoveUp,
  onMoveDown,
  onPickPlaylist,
}: Props) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const channelAvatar = video.channelAvatar ?? null;
  const subId = video.subId ?? (video.subscription_id > 0 ? video.subscription_id : undefined);

  const [inLater, setInLater] = useState(() => isInWatchLater(video.youtube_id));
  const [localPickerOpen, setLocalPickerOpen] = useState(false);

  useEffect(() => {
    const sync = () => setInLater(isInWatchLater(video.youtube_id));
    sync();
    window.addEventListener(AFY_LIBRARY_EVENT, sync);
    return () => window.removeEventListener(AFY_LIBRARY_EVENT, sync);
  }, [video.youtube_id]);

  const handleOpen = () => {
    navigate(`/aetherfy/watch/${video.youtube_id}`, { state: { video, ...(navState ?? {}) } });
  };

  const handleWatchLater = (e: React.MouseEvent) => {
    e.stopPropagation();
    const added = toggleWatchLater({
      youtube_id: video.youtube_id,
      source: video.source,
      title: video.title,
      thumbnail_url: video.thumbnail_url,
      channel: video.channel ?? null,
      duration_seconds: video.duration_seconds,
      added_at: Math.floor(Date.now() / 1000),
    });
    setInLater(added);
  };

  const handleOpenPicker = (e: React.MouseEvent) => {
    e.stopPropagation();
    const payload: PickableVideo = {
      youtube_id: video.youtube_id,
      title: video.title,
      thumbnail_url: video.thumbnail_url,
      duration_seconds: video.duration_seconds,
      channel: video.channel ?? null,
      source: video.source,
    };
    if (onPickPlaylist) onPickPlaylist(payload);
    else setLocalPickerOpen(true);
  };

  const formatRel = (isoOrEpoch: string | number): string => {
    const then = typeof isoOrEpoch === "number" ? isoOrEpoch * 1000 : new Date(isoOrEpoch).getTime();
    const diff = Math.max(0, Date.now() - then);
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

  const nonYoutubeSource = video.source && video.source !== "youtube" ? video.source : null;

  return (
    <div className={`avm-vh-card-wrap${variant === "short" ? " avm-vh-card-wrap--short" : ""}`}>
      <button
        type="button"
        className={`avm-vh-card${variant === "short" ? " avm-vh-card--short" : ""}`}
        onClick={handleOpen}
      >
        <div className="avm-vh-card__thumb-wrap">
          {video.thumbnail_url ? (
            <img
              src={video.thumbnail_url}
              alt={video.title}
              loading="lazy"
              decoding="async"
              className="avm-vh-card__thumb"
            />
          ) : (
            <div className="avm-vh-card__thumb" />
          )}

          {rank != null && <span className="avm-vh-card__rank">#{rank}</span>}

          {live ? (
            <span className="avm-vh-card__live">{t("aetherfy.card.live")}</span>
          ) : nonYoutubeSource && rank == null ? (
            <span className="avm-vh-card__source">{nonYoutubeSource}</span>
          ) : null}

          {!live && video.duration_seconds != null && video.duration_seconds > 0 && (
            <span className="avm-vh-card__duration">{formatDuration(video.duration_seconds)}</span>
          )}
        </div>

        {variant === "short" ? (
          <div className="avm-vh-card__info">
            <h3 className="avm-vh-card__title">{video.title}</h3>
            <div className="avm-vh-card__stats">
              {extraStats ?? (video.views ? t("aetherfy.card.views", { count: formatViews(video.views) }) : video.channel ?? "")}
            </div>
          </div>
        ) : (
          <div className="avm-vh-card__body">
            <div
              className="avm-vh-card__avatar"
              onClick={
                subId
                  ? (e) => {
                      e.stopPropagation();
                      navigate(`/aetherfy/subscription/${subId}`);
                    }
                  : undefined
              }
            >
              {channelAvatar ? (
                <img src={channelAvatar} alt="" loading="lazy" />
              ) : (
                initialFromChannel(video.channel)
              )}
            </div>
            <div className="avm-vh-card__info">
              <h3 className="avm-vh-card__title">{video.title}</h3>
              <div className="avm-vh-card__channel">
                {video.channel ?? t("aetherfy.card.channelFallback")}
                {verified && <BadgeCheck size={12} />}
              </div>
              <div className="avm-vh-card__stats">
                {extraStats ? (
                  extraStats
                ) : (
                  <>
                    {video.views ? t("aetherfy.card.views", { count: formatViews(video.views) }) : ""}
                    {video.views && video.published_at ? " • " : ""}
                    {video.published_at
                      ? t("aetherfy.card.ago", { time: formatRel(video.published_at) })
                      : ""}
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </button>

      <div className={`avm-vh-card__tools${inLater ? " is-pinned" : ""}`}>
        <button
          type="button"
          className={`avm-vh-card__tool${inLater ? " is-on" : ""}`}
          title={inLater ? t("aetherfy.videoHub.savedWatchLater") : t("aetherfy.videoHub.saveWatchLater")}
          aria-label={inLater ? t("aetherfy.videoHub.savedWatchLater") : t("aetherfy.videoHub.saveWatchLater")}
          onClick={handleWatchLater}
        >
          {inLater ? <Check size={13} /> : <Clock size={13} />}
        </button>
        <button
          type="button"
          className="avm-vh-card__tool"
          title={t("aetherfy.videoHub.addToPlaylist")}
          aria-label={t("aetherfy.videoHub.addToPlaylist")}
          onClick={handleOpenPicker}
        >
          <ListPlus size={13} />
        </button>
        {onMoveUp && (
          <button
            type="button"
            className="avm-vh-card__tool"
            title={t("aetherfy.vaultTube.moveUp")}
            aria-label={t("aetherfy.vaultTube.moveUp")}
            onClick={(e) => {
              e.stopPropagation();
              onMoveUp();
            }}
          >
            <ArrowUp size={13} />
          </button>
        )}
        {onMoveDown && (
          <button
            type="button"
            className="avm-vh-card__tool"
            title={t("aetherfy.vaultTube.moveDown")}
            aria-label={t("aetherfy.vaultTube.moveDown")}
            onClick={(e) => {
              e.stopPropagation();
              onMoveDown();
            }}
          >
            <ArrowDown size={13} />
          </button>
        )}
        {onRemove && (
          <button
            type="button"
            className="avm-vh-card__tool avm-vh-card__tool--danger"
            title={t("aetherfy.pages.removeTitle")}
            aria-label={t("aetherfy.pages.removeTitle")}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
          >
            <X size={13} />
          </button>
        )}
      </div>

      {localPickerOpen && (
        <VaultTubePlaylistPicker
          video={{
            youtube_id: video.youtube_id,
            title: video.title,
            thumbnail_url: video.thumbnail_url,
            duration_seconds: video.duration_seconds,
            channel: video.channel ?? null,
            source: video.source,
          }}
          mode="video"
          onClose={() => setLocalPickerOpen(false)}
        />
      )}
    </div>
  );
}
