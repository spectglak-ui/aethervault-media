import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { CheckCircle2, ListVideo, Play, RefreshCw, Users } from "lucide-react";
import type {
  VaultTubePlaylist,
  VaultTubeSubscription,
  VaultTubeVideo,
} from "../vaulttube/api";
import { vaultTubeApi } from "../vaulttube/api";
import { VaultTubePlaylistPicker, type PickableVideo } from "../../components/VaultTubePlaylistPicker";
import { AetherFyVideoCard } from "./AetherFyVideoCard";
import { useAetherFyTint } from "./AetherFyShell";
import { getCachedVideoFeed, invalidateVideoFeedCache } from "./aetherfyCache";
import { useI18n } from "../../i18n";

type Tab = "videos" | "shorts" | "playlists";
type SortKey = "recent" | "oldest" | "popular";

const VIDEOS_PAGE = 36;
const SHORTS_PAGE = 48;
const SORT_KEYS: SortKey[] = ["recent", "oldest", "popular"];

function dateOf(v: VaultTubeVideo): number {
  return v.published_at ?? v.added_at ?? 0;
}

function sortVideos(list: VaultTubeVideo[], key: SortKey): VaultTubeVideo[] {
  const copy = [...list];
  switch (key) {
    case "oldest":
      return copy.sort((a, b) => dateOf(a) - dateOf(b));
    case "popular":
      return copy.sort((a, b) => (b.views ?? 0) - (a.views ?? 0) || dateOf(b) - dateOf(a));
    default:
      return copy.sort((a, b) => dateOf(b) - dateOf(a));
  }
}

export function AetherFySubscriptionPage() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { setTintImage } = useAetherFyTint();
  const subId = Number(id);

  const cachedFeed = getCachedVideoFeed();
  const [subscription, setSubscription] = useState<VaultTubeSubscription | null>(
    () => cachedFeed?.subscriptions.find((s) => s.id === subId) ?? null
  );
  const [videos, setVideos] = useState<VaultTubeVideo[]>(
    () => cachedFeed?.videos.filter((v) => v.subId === subId) ?? []
  );
  const [loading, setLoading] = useState(() => videos.length === 0);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>("videos");
  const [sort, setSort] = useState<SortKey>("recent");
  const [filter, setFilter] = useState("");
  const [videosShown, setVideosShown] = useState(VIDEOS_PAGE);
  const [shortsShown, setShortsShown] = useState(SHORTS_PAGE);
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);

  const [playlists, setPlaylists] = useState<VaultTubePlaylist[] | null>(null);
  const [playlistsLoading, setPlaylistsLoading] = useState(false);
  const [playlistsError, setPlaylistsError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [subs, vids] = await Promise.all([
        vaultTubeApi.listSubscriptions(),
        vaultTubeApi.listVideos(subId),
      ]);
      setSubscription(subs.find((s) => s.id === subId) ?? null);
      setVideos(vids);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("aetherfy.subscription.loadingFailed"));
    } finally {
      setLoading(false);
    }
  }, [subId, t]);

  useEffect(() => {
    setTab("videos");
    setSort("recent");
    setFilter("");
    setVideosShown(VIDEOS_PAGE);
    setShortsShown(SHORTS_PAGE);
    setPlaylists(null);
    setPlaylistsError(null);
    void load();
  }, [load]);

  useEffect(() => {
    setTintImage(subscription?.thumbnail_url ?? videos[0]?.thumbnail_url ?? null);
  }, [subscription?.thumbnail_url, videos, setTintImage]);

  const loadPlaylists = useCallback(
    async (forceSync: boolean) => {
      setPlaylistsLoading(true);
      setPlaylistsError(null);
      try {
        let list = await vaultTubeApi.listPlaylists(subId);
        if (list.length === 0 || forceSync) {
          await vaultTubeApi.syncPlaylists(subId).catch(() => 0);
          list = await vaultTubeApi.listPlaylists(subId);
        }
        setPlaylists(list);
      } catch (err) {
        setPlaylistsError(err instanceof Error ? err.message : String(err));
        setPlaylists([]);
      } finally {
        setPlaylistsLoading(false);
      }
    },
    [subId]
  );

  useEffect(() => {
    if (tab === "playlists" && playlists === null && !playlistsLoading) {
      void loadPlaylists(false);
    }
  }, [tab, playlists, playlistsLoading, loadPlaylists]);

  const handleSync = async () => {
    setSyncing(true);
    setError(null);
    try {
      await vaultTubeApi.refreshSubscription(subId);
      invalidateVideoFeedCache();
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t("aetherfy.subscription.syncFailed"));
    } finally {
      setSyncing(false);
    }
  };

  const horizontal = useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = videos.filter(
      (v) => !v.is_short && (!q || v.title.toLowerCase().includes(q))
    );
    return sortVideos(list, sort);
  }, [videos, sort, filter]);

  const shorts = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return sortVideos(
      videos.filter((v) => v.is_short && (!q || v.title.toLowerCase().includes(q))),
      "recent"
    );
  }, [videos, filter]);

  const changeSort = (next: SortKey) => {
    setSort(next);
    setVideosShown(VIDEOS_PAGE);
  };

  const withChannel = (v: VaultTubeVideo) => ({
    ...v,
    channel: subscription?.name ?? null,
    channelAvatar: subscription?.thumbnail_url ?? null,
    subId,
  });

  const handlePlayAll = () => {
    const first = horizontal[0];
    if (!first) return;
    navigate(`/aetherfy/watch/${first.youtube_id}`, {
      state: { video: withChannel(first) },
    });
  };

  if (loading && videos.length === 0) {
    return <div className="afy-loader">{t("aetherfy.subscription.loading")}</div>;
  }

  const tabs: { key: Tab; label: string; count: string }[] = [
    { key: "videos", label: t("aetherfy.subscription.tabVideos"), count: String(horizontal.length) },
    { key: "shorts", label: t("aetherfy.subscription.tabShorts"), count: String(shorts.length) },
    {
      key: "playlists",
      label: t("aetherfy.subscription.tabPlaylists"),
      count: playlists === null ? "" : String(playlists.length),
    },
  ];

  const sortLabel = (k: SortKey) =>
    k === "recent"
      ? t("aetherfy.subscription.sortRecent")
      : k === "oldest"
        ? t("aetherfy.subscription.sortOldest")
        : t("aetherfy.subscription.sortPopular");

  return (
    <>
      {subscription && (
        <header className="avm-vh-channel-banner">
          {subscription.thumbnail_url ? (
            <img
              className="avm-vh-channel-banner__avatar"
              src={subscription.thumbnail_url}
              alt=""
            />
          ) : (
            <div className="avm-vh-channel-banner__avatar">
              {subscription.name.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div className="avm-vh-channel-banner__info">
            <h1 className="avm-vh-channel-banner__name">
              <span>{subscription.name}</span>
              <CheckCircle2 size={17} style={{ color: "rgb(var(--vh-cover-rgb))" }} />
            </h1>
            <div className="avm-vh-channel-banner__meta">
              <Users size={13} />
              <span>
                {t("aetherfy.subscription.metaCounts", {
                  videos: horizontal.length,
                  shorts: shorts.length,
                })}
                {playlists !== null &&
                  t("aetherfy.subscription.metaPlaylists", { playlists: playlists.length })}
              </span>
            </div>
          </div>

          <div className="avm-vh-toolbar">
            {horizontal.length > 0 && (
              <button
                type="button"
                className="avm-vh-btn avm-vh-btn--primary avm-vh-btn--small"
                onClick={handlePlayAll}
              >
                <Play size={13} fill="#fff" />
                <span>{t("aetherfy.videoHub.subPlayAll")}</span>
              </button>
            )}
            <button
              type="button"
              className="avm-vh-btn avm-vh-btn--small"
              onClick={handleSync}
              disabled={syncing}
            >
              <RefreshCw size={13} className={syncing ? "afy-spin" : undefined} />
              <span>
                {syncing ? t("aetherfy.subscription.syncing") : t("aetherfy.subscription.sync")}
              </span>
            </button>
          </div>
        </header>
      )}

      {error && (
        <div className="avm-vh-empty">
          <strong>{error}</strong>
        </div>
      )}

      <div className="avm-vh-panel">
        <div className="avm-vh-head">
          <div
            className="avm-vh-nav"
            role="tablist"
            aria-label={t("aetherfy.subscription.channelContentLabel")}
          >
            {tabs.map((tb) => (
              <button
                key={tb.key}
                type="button"
                role="tab"
                aria-selected={tab === tb.key}
                className={`avm-vh-tab${tab === tb.key ? " is-active" : ""}`}
                onClick={() => setTab(tb.key)}
              >
                <span>{tb.label}</span>
                {tb.count !== "" && <span className="avm-vh-tab-count">{tb.count}</span>}
              </button>
            ))}
          </div>

          {tab !== "playlists" && (
            <div className="avm-vh-toolbar">
              <input
                type="text"
                className="avm-vh-input"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t("aetherfy.videoHub.subFilterPlaceholder")}
              />
              {tab === "videos" && (
                <select
                  className="avm-vh-select"
                  value={sort}
                  onChange={(e) => changeSort(e.target.value as SortKey)}
                  aria-label={t("aetherfy.subscription.sortBy")}
                >
                  {SORT_KEYS.map((k) => (
                    <option key={k} value={k}>
                      {sortLabel(k)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
        </div>

        {/* Vidéos */}
        {tab === "videos" && (
          <div role="tabpanel">
            {horizontal.length > 0 ? (
              <>
                <div className="avm-vh-grid">
                  {horizontal.slice(0, videosShown).map((v) => (
                    <AetherFyVideoCard
                      key={`${v.source}-${v.youtube_id}`}
                      video={withChannel(v)}
                      onPickPlaylist={setPickerVideo}
                    />
                  ))}
                </div>
                {videosShown < horizontal.length && (
                  <div style={{ display: "flex", justifyContent: "center", marginTop: 18 }}>
                    <button
                      type="button"
                      className="avm-vh-btn avm-vh-btn--small"
                      onClick={() => setVideosShown((n) => n + VIDEOS_PAGE)}
                    >
                      {t("aetherfy.subscription.showMoreRemaining", {
                        count: horizontal.length - videosShown,
                      })}
                    </button>
                  </div>
                )}
              </>
            ) : (
              !loading &&
              !error && (
                <div className="avm-vh-empty">
                  <strong>
                    {videos.length === 0
                      ? t("aetherfy.subscription.noSyncedVideo")
                      : t("aetherfy.subscription.noHorizontalVideo")}
                  </strong>
                  {videos.length === 0 && <p>{t("aetherfy.subscription.syncHint")}</p>}
                </div>
              )
            )}
          </div>
        )}

        {/* Shorts */}
        {tab === "shorts" && (
          <div role="tabpanel">
            {shorts.length > 0 ? (
              <>
                <div className="avm-vh-grid avm-vh-grid--shorts">
                  {shorts.slice(0, shortsShown).map((v) => (
                    <AetherFyVideoCard
                      key={`s-${v.source}-${v.youtube_id}`}
                      video={withChannel(v)}
                      variant="short"
                      onPickPlaylist={setPickerVideo}
                    />
                  ))}
                </div>
                {shortsShown < shorts.length && (
                  <div style={{ display: "flex", justifyContent: "center", marginTop: 18 }}>
                    <button
                      type="button"
                      className="avm-vh-btn avm-vh-btn--small"
                      onClick={() => setShortsShown((n) => n + SHORTS_PAGE)}
                    >
                      {t("aetherfy.subscription.showMoreShortsRemaining", {
                        count: shorts.length - shortsShown,
                      })}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="avm-vh-empty">
                <strong>{t("aetherfy.subscription.noShort")}</strong>
              </div>
            )}
          </div>
        )}

        {/* Playlists publiques */}
        {tab === "playlists" && (
          <div role="tabpanel" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div className="avm-vh-head">
              <span className="avm-vh-head-sub">{t("aetherfy.subscription.publicPlaylists")}</span>
              <button
                type="button"
                className="avm-vh-btn avm-vh-btn--small"
                onClick={() => void loadPlaylists(true)}
                disabled={playlistsLoading}
              >
                <RefreshCw size={13} className={playlistsLoading ? "afy-spin" : undefined} />
                <span>{t("aetherfy.subscription.refresh")}</span>
              </button>
            </div>

            {playlistsLoading && playlists === null && (
              <div className="afy-loader">{t("aetherfy.subscription.syncingPlaylists")}</div>
            )}
            {playlistsError && (
              <div className="avm-vh-empty">
                <strong>{playlistsError}</strong>
              </div>
            )}
            {playlists !== null && playlists.length === 0 && !playlistsLoading && !playlistsError && (
              <div className="avm-vh-empty">
                <strong>{t("aetherfy.subscription.noPublicPlaylist")}</strong>
              </div>
            )}
            {playlists !== null && playlists.length > 0 && (
              <div className="avm-vh-playlists">
                {playlists.map((pl) => (
                  <div key={pl.id} className="avm-vh-pl-item">
                    <button
                      type="button"
                      className="avm-vh-pl"
                      onClick={() =>
                        navigate(`/aetherfy/yt-playlist/${pl.youtube_id}`, {
                          state: {
                            title: pl.title,
                            channel: subscription?.name ?? null,
                            count: pl.video_count,
                          },
                        })
                      }
                    >
                      <span className="avm-mh-cover">
                        {pl.thumbnail_url ? (
                          <img src={pl.thumbnail_url} alt="" loading="lazy" />
                        ) : (
                          <ListVideo size={26} />
                        )}
                      </span>
                      <strong>{pl.title}</strong>
                      <small>
                        {pl.video_count != null
                          ? t("aetherfy.subscription.playlistVideoCount", {
                              count: pl.video_count,
                            })
                          : t("aetherfy.subscription.playlistFallback")}
                      </small>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {pickerVideo && (
        <VaultTubePlaylistPicker
          video={pickerVideo}
          mode="video"
          onClose={() => setPickerVideo(null)}
        />
      )}
    </>
  );
}
