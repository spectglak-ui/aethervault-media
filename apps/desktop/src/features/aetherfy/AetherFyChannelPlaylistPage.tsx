import { useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Check, ListVideo, Play, Plus } from "lucide-react";
import type { VaultTubeVideo } from "../vaulttube/api";
import { vaultTubeApi } from "../vaulttube/api";
import { addSubscriptionInMode } from "../vaulttube/followMode";
import { VaultTubePlaylistPicker, type PickableVideo } from "../../components/VaultTubePlaylistPicker";
import { AetherFyVideoCard } from "./AetherFyVideoCard";
import { useAetherFyTint } from "./AetherFyShell";
import { invalidateVideoFeedCache } from "./aetherfyCache";
import { setPlaylistSession } from "./playlistSession";
import { useI18n } from "../../i18n";

const PAGE = 48;

export function AetherFyChannelPlaylistPage() {
  const { t } = useI18n();
  const { ytId } = useParams<{ ytId: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { setTintImage } = useAetherFyTint();

  const state =
    (useLocation().state as {
      title?: string;
      channel?: string | null;
      count?: number | null;
    } | null) ?? null;

  const rawUrl = searchParams.get("url");
  const targetUrl = rawUrl
    ? rawUrl
    : ytId
      ? `https://www.youtube.com/playlist?list=${ytId}`
      : "";

  const [videos, setVideos] = useState<VaultTubeVideo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [following, setFollowing] = useState(false);
  const [followed, setFollowed] = useState(false);
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);

  const playlistKey = rawUrl ? `url:${rawUrl}` : `yt:${ytId ?? ""}`;
  const playlistTitle =
    state?.title ?? searchParams.get("title") ?? t("aetherfy.channelPlaylist.defaultTitle");

  const load = useCallback(async () => {
    if (!targetUrl) return;
    setVideos(null);
    setError(null);
    setShown(PAGE);
    try {
      setVideos(await vaultTubeApi.previewVideos(targetUrl));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setVideos([]);
    }
  }, [targetUrl]);

  useEffect(() => {
    void load();
  }, [load]);

  const withChannel = useCallback(
    (v: VaultTubeVideo) => ({ ...v, channel: state?.channel ?? v.channel ?? null }),
    [state?.channel]
  );

  useEffect(() => {
    if (videos && videos.length > 0) {
      setPlaylistSession({
        key: playlistKey,
        title: playlistTitle,
        videos: videos.map(withChannel),
      });
      setTintImage(videos[0]?.thumbnail_url ?? null);
    }
  }, [videos, playlistKey, playlistTitle, withChannel, setTintImage]);

  const playAll = () => {
    const first = videos?.[0];
    if (first) {
      navigate(`/aetherfy/watch/${first.youtube_id}`, {
        state: { video: withChannel(first), playlistKey, playlistTitle },
      });
    }
  };

  const handleFollow = async () => {
    if (!targetUrl || following || followed) return;
    setFollowing(true);
    try {
      await addSubscriptionInMode(targetUrl, "video");
      setFollowed(true);
      invalidateVideoFeedCache();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFollowing(false);
    }
  };

  return (
    <section className="avm-vh-panel">
      <header className="avm-vh-head">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button
            type="button"
            className="avm-vh-icon-btn"
            onClick={() => navigate(-1)}
            title={t("aetherfy.channelPlaylist.back")}
            aria-label={t("aetherfy.channelPlaylist.back")}
          >
            <ArrowLeft size={15} />
          </button>
          <div>
            <h1>
              <ListVideo size={18} />
              <span>{playlistTitle}</span>
            </h1>
            <div className="avm-vh-head-sub">
              {videos === null
                ? t("aetherfy.channelPlaylist.loading")
                : `${t("aetherfy.channelPlaylist.videosCount", { count: videos.length })}${state?.channel ? ` • ${state.channel}` : ""}`}
            </div>
          </div>
        </div>

        <div className="avm-vh-toolbar">
          {targetUrl && (
            <button
              type="button"
              className={`avm-vh-btn avm-vh-btn--small${followed ? " avm-vh-btn--active" : ""}`}
              onClick={() => void handleFollow()}
              disabled={following || followed}
            >
              {followed ? <Check size={13} /> : <Plus size={13} />}
              <span>
                {followed
                  ? t("aetherfy.videoHub.searchFollowing")
                  : following
                    ? t("aetherfy.vaultTube.adding")
                    : t("aetherfy.vaultTube.follow")}
              </span>
            </button>
          )}
          <button
            type="button"
            className="avm-vh-btn avm-vh-btn--primary avm-vh-btn--small"
            onClick={playAll}
            disabled={!videos || videos.length === 0}
          >
            <Play size={13} fill="#fff" /> {t("aetherfy.channelPlaylist.playAll")}
          </button>
        </div>
      </header>

      {videos === null && <div className="afy-loader">{t("aetherfy.channelPlaylist.loading")}</div>}

      {error && (
        <div className="avm-vh-empty">
          <strong>{error}</strong>
          <button type="button" className="avm-vh-btn avm-vh-btn--small" onClick={() => void load()}>
            {t("aetherfy.channelPlaylist.retry")}
          </button>
        </div>
      )}

      {videos !== null && videos.length === 0 && !error && (
        <div className="avm-vh-empty">
          <strong>{t("aetherfy.channelPlaylist.empty")}</strong>
        </div>
      )}

      {videos !== null && videos.length > 0 && (
        <>
          <div className="avm-vh-grid">
            {videos.slice(0, shown).map((v) => (
              <AetherFyVideoCard
                key={`${v.source}-${v.youtube_id}`}
                video={withChannel(v)}
                navState={{ playlistKey, playlistTitle }}
                onPickPlaylist={setPickerVideo}
              />
            ))}
          </div>
          {shown < videos.length && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: 14 }}>
              <button
                type="button"
                className="avm-vh-btn avm-vh-btn--small"
                onClick={() => setShown((n) => n + PAGE)}
              >
                {t("aetherfy.channelPlaylist.showMore", { count: videos.length - shown })}
              </button>
            </div>
          )}
        </>
      )}

      {pickerVideo && (
        <VaultTubePlaylistPicker
          video={pickerVideo}
          mode="video"
          onClose={() => setPickerVideo(null)}
        />
      )}
    </section>
  );
}
