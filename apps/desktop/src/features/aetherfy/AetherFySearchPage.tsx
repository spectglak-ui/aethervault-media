import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Check,
  Clock,
  ListPlus,
  ListVideo,
  Play,
  Plus,
  SearchX,
  UserCircle2,
} from "lucide-react";
import type { SearchResult, VaultTubeVideo } from "../vaulttube/api";
import { vaultTubeApi } from "../vaulttube/api";
import { addSubscriptionInMode } from "../vaulttube/followMode";
import { VaultTubePlaylistPicker, type PickableVideo } from "../../components/VaultTubePlaylistPicker";
import {
  getCachedVideoSearch,
  invalidateVideoFeedCache,
  setCachedVideoSearch,
} from "./aetherfyCache";
import { AFY_LIBRARY_EVENT, isInWatchLater, toggleWatchLater } from "./afyLibrary";
import { useI18n } from "../../i18n";

type KindFilter = "all" | "video" | "channel" | "playlist";
type SourceFilter = "all" | "youtube" | "dailymotion";

function formatDuration(seconds?: number | null): string {
  if (!seconds || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function toWatchVideo(r: SearchResult): VaultTubeVideo {
  return {
    id: 0,
    subscription_id: 0,
    youtube_id: r.id,
    title: r.title,
    description: null,
    thumbnail_url: r.thumbnail_url,
    duration_seconds: r.duration_seconds,
    published_at: null,
    added_at: 0,
    source: r.source,
    mode: "video",
    is_short: false,
    channel: r.channel,
  };
}

/**
 * Résultats de recherche en ligne AetherFy Vidéo :
 *  - cache LRU (15 requêtes) pour retour instantané depuis WatchPage ;
 *  - filtres par type (Tout, Vidéos, Chaînes, Playlists) et source (YouTube, Dailymotion) ;
 *  - actions directes : Lecture, À regarder plus tard, + Playlist, + Suivre, Voir playlist.
 */
export function AetherFySearchPage() {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const query = (params.get("q") ?? "").trim();
  const navigate = useNavigate();

  const [results, setResults] = useState<SearchResult[]>(() =>
    query ? getCachedVideoSearch(query) ?? [] : []
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<KindFilter>("all");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("all");
  const [busyUrl, setBusyUrl] = useState<string | null>(null);
  const [followedUrls, setFollowedUrls] = useState<Set<string>>(() => new Set());
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);
  const [, setLibTick] = useState(0);

  useEffect(() => {
    const sync = () => setLibTick((x) => x + 1);
    window.addEventListener(AFY_LIBRARY_EVENT, sync);
    return () => window.removeEventListener(AFY_LIBRARY_EVENT, sync);
  }, []);

  useEffect(() => {
    if (!query) {
      setResults([]);
      setLoading(false);
      setError(null);
      return;
    }

    const cached = getCachedVideoSearch(query);
    if (cached) {
      setResults(cached);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    vaultTubeApi
      .search(query)
      .then((r) => {
        if (cancelled) return;
        setCachedVideoSearch(query, r);
        setResults(r);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : t("aetherfy.search.impossible"));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [query, t]);

  const filtered = useMemo(() => {
    return results.filter((r) => {
      if (kindFilter !== "all" && r.kind !== kindFilter) return false;
      if (sourceFilter !== "all" && r.source !== sourceFilter) return false;
      return true;
    });
  }, [results, kindFilter, sourceFilter]);

  const handleFollow = async (r: SearchResult) => {
    setBusyUrl(r.url);
    try {
      await addSubscriptionInMode(r.url, "video");
      setFollowedUrls((prev) => new Set(prev).add(r.url));
      invalidateVideoFeedCache();
    } finally {
      setBusyUrl(null);
    }
  };

  return (
    <section className="avm-vh-panel">
      <header className="avm-vh-head">
        <h2>
          {t("aetherfy.search.resultsFor")}
          <span style={{ color: "rgb(var(--vh-cover-rgb))" }}>{query || "…"}</span>
          {t("aetherfy.search.resultsForClose")}
        </h2>
        <span className="avm-vh-head-sub">
          {t("aetherfy.videoHub.searchResultsCount", { count: filtered.length })}
        </span>
      </header>

      <div className="avm-vh-toolbar">
        <div className="avm-vh-chips">
          {(
            [
              ["all", t("aetherfy.videoHub.searchFilterAll")],
              ["video", t("aetherfy.videoHub.searchFilterVideos")],
              ["channel", t("aetherfy.videoHub.searchFilterChannels")],
              ["playlist", t("aetherfy.videoHub.searchFilterPlaylists")],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              className={`avm-vh-chip${kindFilter === k ? " is-active" : ""}`}
              onClick={() => setKindFilter(k)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="avm-vh-chips" style={{ marginLeft: "auto" }}>
          {(
            [
              ["all", t("aetherfy.videoHub.searchSourceAll")],
              ["youtube", "YouTube"],
              ["dailymotion", "Dailymotion"],
            ] as const
          ).map(([s, label]) => (
            <button
              key={s}
              type="button"
              className={`avm-vh-chip${sourceFilter === s ? " is-active" : ""}`}
              onClick={() => setSourceFilter(s)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {loading && <div className="afy-loader">{t("aetherfy.search.loading")}</div>}

      {!loading && error && (
        <div className="avm-vh-empty">
          <strong>{error}</strong>
        </div>
      )}

      {!loading && !error && filtered.length === 0 && query !== "" && (
        <div className="avm-vh-empty">
          <SearchX size={34} />
          <strong>{t("aetherfy.search.noResults")}</strong>
          <p>{t("aetherfy.search.noResultsHint")}</p>
        </div>
      )}

      {!loading && filtered.length > 0 && (
        <div className="avm-vh-search-list">
          {filtered.map((r) => {
            const isVideo = r.kind === "video";
            const isChannel = r.kind === "channel";
            const isPlaylist = r.kind === "playlist";
            const inLater = isVideo && isInWatchLater(r.id);
            const followed = followedUrls.has(r.url);

            const onOpenPrimary = () => {
              if (isVideo) {
                navigate(`/aetherfy/watch/${r.id}`, { state: { video: toWatchVideo(r) } });
              } else if (isPlaylist && r.source === "youtube") {
                navigate(`/aetherfy/yt-playlist/${r.id}`, {
                  state: { title: r.title, channel: r.channel, count: r.video_count },
                });
              } else {
                navigate(
                  `/aetherfy/playlist-preview?url=${encodeURIComponent(r.url)}&title=${encodeURIComponent(r.title)}`
                );
              }
            };

            return (
              <div key={`${r.source}-${r.kind}-${r.id}`} className="avm-vh-search-row">
                <button
                  type="button"
                  className="avm-vh-search-row__main"
                  onClick={onOpenPrimary}
                >
                  <span
                    className={`avm-vh-search-row__thumb${isChannel ? " avm-vh-search-row__thumb--round" : ""}`}
                  >
                    {r.thumbnail_url ? (
                      <img src={r.thumbnail_url} alt="" loading="lazy" />
                    ) : isChannel ? (
                      <UserCircle2 size={30} />
                    ) : isPlaylist ? (
                      <ListVideo size={26} />
                    ) : (
                      <Play size={22} />
                    )}
                    {isVideo && r.duration_seconds != null && r.duration_seconds > 0 && (
                      <span className="avm-vh-card__duration">
                        {formatDuration(r.duration_seconds)}
                      </span>
                    )}
                  </span>

                  <span className="avm-vh-search-row__info">
                    <span className="avm-vh-search-row__title">{r.title}</span>
                    <span className="avm-vh-search-row__meta">
                      <span
                        className={`avm-vh-badge${r.source === "youtube" ? " avm-vh-badge--yt" : r.source === "dailymotion" ? " avm-vh-badge--dm" : ""}`}
                      >
                        {r.source}
                      </span>
                      {isChannel && (
                        <span className="avm-vh-badge">
                          {t("aetherfy.videoHub.searchChannelBadge")}
                        </span>
                      )}
                      {isPlaylist && (
                        <span className="avm-vh-badge">
                          {t("aetherfy.videoHub.searchPlaylistBadge")}
                        </span>
                      )}
                      {r.channel && <span>{r.channel}</span>}
                      {isPlaylist && r.video_count != null && (
                        <span>{t("aetherfy.vaultTube.playlistsCardCount", { count: r.video_count })}</span>
                      )}
                    </span>
                  </span>
                </button>

                <div className="avm-vh-search-row__actions">
                  {isVideo && (
                    <>
                      <button
                        type="button"
                        className={`avm-vh-btn avm-vh-btn--small${inLater ? " avm-vh-btn--active" : ""}`}
                        title={
                          inLater
                            ? t("aetherfy.videoHub.savedWatchLater")
                            : t("aetherfy.videoHub.saveWatchLater")
                        }
                        onClick={() =>
                          toggleWatchLater({
                            youtube_id: r.id,
                            source: r.source,
                            title: r.title,
                            thumbnail_url: r.thumbnail_url,
                            channel: r.channel,
                            duration_seconds: r.duration_seconds,
                            added_at: Math.floor(Date.now() / 1000),
                          })
                        }
                      >
                        {inLater ? <Check size={13} /> : <Clock size={13} />}
                      </button>
                      <button
                        type="button"
                        className="avm-vh-btn avm-vh-btn--small"
                        title={t("aetherfy.videoHub.addToPlaylist")}
                        onClick={() =>
                          setPickerVideo({
                            youtube_id: r.id,
                            title: r.title,
                            thumbnail_url: r.thumbnail_url,
                            duration_seconds: r.duration_seconds,
                            channel: r.channel,
                            source: r.source,
                          })
                        }
                      >
                        <ListPlus size={13} />
                      </button>
                      <button
                        type="button"
                        className="avm-vh-btn avm-vh-btn--primary avm-vh-btn--small"
                        onClick={onOpenPrimary}
                      >
                        <Play size={13} fill="#fff" />
                        <span>{t("aetherfy.vaultTube.play")}</span>
                      </button>
                    </>
                  )}

                  {(isChannel || isPlaylist) && (
                    <>
                      {isPlaylist && (
                        <button
                          type="button"
                          className="avm-vh-btn avm-vh-btn--small"
                          onClick={onOpenPrimary}
                        >
                          {t("aetherfy.vaultTube.view")}
                        </button>
                      )}
                      <button
                        type="button"
                        className={`avm-vh-btn avm-vh-btn--small${followed ? " avm-vh-btn--active" : " avm-vh-btn--primary"}`}
                        disabled={busyUrl === r.url || followed}
                        onClick={() => void handleFollow(r)}
                      >
                        {followed ? <Check size={13} /> : <Plus size={13} />}
                        <span>
                          {followed
                            ? t("aetherfy.videoHub.searchFollowing")
                            : busyUrl === r.url
                              ? t("aetherfy.vaultTube.adding")
                              : t("aetherfy.vaultTube.follow")}
                        </span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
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
