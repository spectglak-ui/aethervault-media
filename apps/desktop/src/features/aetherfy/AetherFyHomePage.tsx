import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bookmark,
  Check,
  Clock,
  History,
  ListPlus,
  Play,
  RefreshCw,
  Sparkles,
  Tv,
  Users,
  Zap,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import type { VaultTubeSubscription } from "../vaulttube/api";
import { VaultTubePlaylistPicker, type PickableVideo } from "../../components/VaultTubePlaylistPicker";
import { AetherFyVideoCard } from "./AetherFyVideoCard";
import { useAetherFyTint } from "./AetherFyShell";
import {
  AFY_DATA_EVENT,
  getCachedVideoFeed,
  loadVideoFeed,
  type EnrichedVideo,
} from "./aetherfyCache";
import {
  AFY_LIBRARY_EVENT,
  isInWatchLater,
  listHistory,
  toggleWatchLater,
  type AfySavedVideo,
} from "./afyLibrary";
import { useI18n } from "../../i18n";

type ChipKey = "all" | "new" | "shorts" | "music" | "gaming" | "live";

const CHIPS: {
  key: ChipKey;
  labelKey:
    | "aetherfy.home.chips.all"
    | "aetherfy.home.chips.recent"
    | "aetherfy.home.chips.shorts"
    | "aetherfy.home.chips.music"
    | "aetherfy.home.chips.indie"
    | "aetherfy.home.chips.live";
}[] = [
  { key: "all", labelKey: "aetherfy.home.chips.all" },
  { key: "new", labelKey: "aetherfy.home.chips.recent" },
  { key: "shorts", labelKey: "aetherfy.home.chips.shorts" },
  { key: "music", labelKey: "aetherfy.home.chips.music" },
  { key: "gaming", labelKey: "aetherfy.home.chips.indie" },
  { key: "live", labelKey: "aetherfy.home.chips.live" },
];

function formatViews(views?: number | null): string {
  if (!views) return "";
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1).replace(".0", "")} M`;
  if (views >= 1_000) return `${(views / 1_000).toFixed(0)} k`;
  return String(views);
}

function dateScore(v: EnrichedVideo): number {
  return v.published_at ?? v.added_at ?? v.id ?? 0;
}

/**
 * Équilibre les vidéos de « Dernières sorties » entre chaînes lorsque plusieurs
 * vidéos importées en bloc n'ont pas de `published_at` et partagent le même
 * `added_at`, afin d'éviter qu'une seule chaîne monopolise les 12 premiers choix.
 */
function buildBalancedFeed(list: EnrichedVideo[]): EnrichedVideo[] {
  const dated = list
    .filter((v) => v.published_at != null && v.published_at > 0)
    .sort((a, b) => dateScore(b) - dateScore(a));
  const undated = list
    .filter((v) => !v.published_at)
    .sort((a, b) => dateScore(b) - dateScore(a));

  if (undated.length <= 1) return [...dated, ...undated];

  const byChannel = new Map<number, EnrichedVideo[]>();
  for (const v of undated) {
    const key = v.subId ?? v.subscription_id ?? 0;
    const bucket = byChannel.get(key);
    if (bucket) bucket.push(v);
    else byChannel.set(key, [v]);
  }
  const queues = Array.from(byChannel.values());
  const interleaved: EnrichedVideo[] = [];
  let cursor = 0;
  let added = true;
  while (added) {
    added = false;
    for (const q of queues) {
      if (cursor < q.length) {
        interleaved.push(q[cursor]);
        added = true;
      }
    }
    cursor += 1;
  }
  return [...dated, ...interleaved];
}

export function AetherFyHomePage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const { setTintImage } = useAetherFyTint();

  const initialCache = getCachedVideoFeed();
  const [subscriptions, setSubscriptions] = useState<VaultTubeSubscription[]>(
    () => initialCache?.subscriptions ?? []
  );
  const [videos, setVideos] = useState<EnrichedVideo[]>(() => initialCache?.videos ?? []);
  const [loading, setLoading] = useState(() => !initialCache);
  const [refreshing, setRefreshing] = useState(false);
  const [chip, setChip] = useState<ChipKey>("all");
  const [latestShown, setLatestShown] = useState(8);
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);
  const [historyList, setHistoryList] = useState<AfySavedVideo[]>(() => listHistory().slice(0, 4));
  const [heroSaved, setHeroSaved] = useState(false);

  const load = useCallback(async (force = false) => {
    if (force) setRefreshing(true);
    else if (!getCachedVideoFeed()) setLoading(true);
    try {
      const feed = await loadVideoFeed(force);
      setSubscriptions(feed.subscriptions);
      setVideos(feed.videos);
    } catch (err) {
      console.error("[AetherFy] Chargement échoué", err);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const onDataChange = () => void load(true);
    window.addEventListener(AFY_DATA_EVENT, onDataChange);
    return () => window.removeEventListener(AFY_DATA_EVENT, onDataChange);
  }, [load]);

  const shorts = useMemo(() => videos.filter((v) => v.is_short ?? false), [videos]);
  const normals = useMemo(
    () => buildBalancedFeed(videos.filter((v) => !(v.is_short ?? false))),
    [videos]
  );

  const heroVideo = normals[0] ?? null;

  useEffect(() => {
    setTintImage(heroVideo?.thumbnail_url ?? null);
  }, [heroVideo?.thumbnail_url, setTintImage]);

  useEffect(() => {
    const syncLib = () => {
      setHistoryList(listHistory().slice(0, 4));
      if (heroVideo) setHeroSaved(isInWatchLater(heroVideo.youtube_id));
    };
    syncLib();
    window.addEventListener(AFY_LIBRARY_EVENT, syncLib);
    return () => window.removeEventListener(AFY_LIBRARY_EVENT, syncLib);
  }, [heroVideo]);

  const filtered = useMemo(() => {
    if (chip === "shorts") return shorts;
    let list = normals;
    if (chip === "music") {
      list = list.filter((v) => /music|clip|album|song|lyric|\bmv\b/i.test(v.title));
    } else if (chip === "gaming") {
      list = list.filter((v) => /game|gameplay|speedrun|let'?s play|trailer/i.test(v.title));
    } else if (chip === "live") {
      list = list.filter((v) => /live|direct|stream/i.test(v.title));
    }
    return list;
  }, [normals, shorts, chip]);

  if (loading && videos.length === 0) {
    return <div className="afy-loader">{t("aetherfy.home.loading")}</div>;
  }

  const activeChip = CHIPS.find((c) => c.key === chip);
  const quickFallback = historyList.length === 0 ? normals.slice(1, 5) : [];

  return (
    <>
      {/* ── Puces de catégories + bouton actualiser ──────────────────────── */}
      <div className="avm-vh-head">
        <div className="avm-vh-chips">
          {CHIPS.map((c) => (
            <button
              key={c.key}
              type="button"
              className={`avm-vh-chip${chip === c.key ? " is-active" : ""}`}
              onClick={() => setChip(c.key)}
            >
              {t(c.labelKey)}
            </button>
          ))}
        </div>

        <button
          type="button"
          className="avm-vh-btn avm-vh-btn--small"
          onClick={() => void load(true)}
          disabled={refreshing}
          title={t("aetherfy.videoHub.refreshFeed")}
        >
          <RefreshCw size={13} className={refreshing ? "afy-spin" : undefined} />
          <span>{t("aetherfy.subscription.refresh")}</span>
        </button>
      </div>

      {/* ── État vide si aucun abonnement ───────────────────────────────── */}
      {subscriptions.length === 0 && (
        <div className="avm-vh-empty">
          <Tv size={32} />
          <strong>{t("aetherfy.videoHub.feedEmptyTitle")}</strong>
          <p>{t("aetherfy.videoHub.feedEmptyHint")}</p>
          <button
            type="button"
            className="avm-vh-btn avm-vh-btn--primary"
            onClick={() => navigate("/aetherfy/subscriptions")}
          >
            <Users size={14} />
            <span>{t("aetherfy.videoHub.nav.subscriptions")}</span>
          </button>
        </div>
      )}

      {/* ── Bento Hero : À la une + Reprendre / Récents ─────────────────── */}
      {heroVideo && chip === "all" && (
        <div className="avm-vh-bento">
          <section className="avm-vh-stage">
            {heroVideo.thumbnail_url && (
              <img
                src={heroVideo.thumbnail_url}
                alt=""
                className="avm-vh-stage__bg"
                decoding="async"
              />
            )}
            <div className="avm-vh-stage__scrim" />
            <div className="avm-vh-stage__body">
              <div
                className="avm-vh-stage__thumb"
                onClick={() =>
                  navigate(`/aetherfy/watch/${heroVideo.youtube_id}`, {
                    state: { video: heroVideo },
                  })
                }
              >
                {heroVideo.thumbnail_url && (
                  <img src={heroVideo.thumbnail_url} alt={heroVideo.title} decoding="async" />
                )}
              </div>

              <div className="avm-vh-stage__info">
                <span className="avm-vh-kicker">
                  <Sparkles size={12} /> {t("aetherfy.home.featured")}
                </span>
                <h2 className="avm-vh-stage__title">{heroVideo.title}</h2>
                <button
                  type="button"
                  className="avm-vh-stage__channel"
                  onClick={() => {
                    if (heroVideo.subId) navigate(`/aetherfy/subscription/${heroVideo.subId}`);
                  }}
                >
                  {heroVideo.channelAvatar && <img src={heroVideo.channelAvatar} alt="" />}
                  <span>
                    {heroVideo.channel ?? t("aetherfy.home.unknownChannel")}
                    {heroVideo.views
                      ? ` • ${formatViews(heroVideo.views)} ${t("aetherfy.home.viewsUnit")}`
                      : ""}
                  </span>
                </button>

                <div className="avm-vh-stage__actions">
                  <button
                    type="button"
                    className="avm-vh-btn avm-vh-btn--primary"
                    onClick={() =>
                      navigate(`/aetherfy/watch/${heroVideo.youtube_id}`, {
                        state: { video: heroVideo },
                      })
                    }
                  >
                    <Play size={14} fill="#fff" /> {t("aetherfy.home.playNow")}
                  </button>

                  <button
                    type="button"
                    className={`avm-vh-btn${heroSaved ? " avm-vh-btn--active" : ""}`}
                    onClick={() => {
                      const next = toggleWatchLater({
                        youtube_id: heroVideo.youtube_id,
                        source: heroVideo.source,
                        title: heroVideo.title,
                        thumbnail_url: heroVideo.thumbnail_url,
                        channel: heroVideo.channel ?? null,
                        duration_seconds: heroVideo.duration_seconds,
                        added_at: Math.floor(Date.now() / 1000),
                      });
                      setHeroSaved(next);
                    }}
                  >
                    {heroSaved ? <Check size={14} /> : <Bookmark size={14} />}
                    <span>
                      {heroSaved ? t("aetherfy.videoHub.savedWatchLater") : t("aetherfy.home.myList")}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="avm-vh-btn"
                    title={t("aetherfy.videoHub.addToPlaylist")}
                    onClick={() =>
                      setPickerVideo({
                        youtube_id: heroVideo.youtube_id,
                        title: heroVideo.title,
                        thumbnail_url: heroVideo.thumbnail_url,
                        duration_seconds: heroVideo.duration_seconds,
                        channel: heroVideo.channel ?? null,
                        source: heroVideo.source,
                      })
                    }
                  >
                    <ListPlus size={14} />
                  </button>
                </div>
              </div>
            </div>
          </section>

          <aside className="avm-vh-panel">
            <div className="avm-vh-head">
              <h2>
                {historyList.length > 0 ? <History size={15} /> : <Clock size={15} />}
                <span>{t("aetherfy.videoHub.quickResumeTitle")}</span>
              </h2>
              {historyList.length > 0 && (
                <button
                  type="button"
                  className="avm-vh-btn avm-vh-btn--small"
                  onClick={() => navigate("/aetherfy/history")}
                >
                  {t("aetherfy.home.seeAll")}
                </button>
              )}
            </div>

            {historyList.length === 0 && quickFallback.length === 0 ? (
              <p className="avm-vh-head-sub" style={{ margin: 0 }}>
                {t("aetherfy.videoHub.quickResumeEmpty")}
              </p>
            ) : (
              <div className="avm-vh-quick-list">
                {historyList.map((item) => (
                  <button
                    key={`${item.source}-${item.youtube_id}`}
                    type="button"
                    className="avm-vh-quick-item"
                    onClick={() =>
                      navigate(`/aetherfy/watch/${item.youtube_id}`, {
                        state: {
                          video: {
                            id: 0,
                            subscription_id: 0,
                            youtube_id: item.youtube_id,
                            title: item.title,
                            description: null,
                            thumbnail_url: item.thumbnail_url,
                            duration_seconds: item.duration_seconds,
                            published_at: null,
                            added_at: item.added_at,
                            source: item.source,
                            mode: "video",
                            is_short: false,
                            channel: item.channel,
                          },
                        },
                      })
                    }
                  >
                    {item.thumbnail_url ? (
                      <img
                        src={item.thumbnail_url}
                        alt=""
                        className="avm-vh-quick-thumb"
                        loading="lazy"
                      />
                    ) : (
                      <span className="avm-vh-quick-thumb" />
                    )}
                    <span className="avm-vh-quick-meta">
                      <strong>{item.title}</strong>
                      <small>{item.channel ?? t("aetherfy.home.unknownChannel")}</small>
                    </span>
                  </button>
                ))}
                {quickFallback.map((v) => (
                  <button
                    key={`q-${v.source}-${v.youtube_id}`}
                    type="button"
                    className="avm-vh-quick-item"
                    onClick={() => navigate(`/aetherfy/watch/${v.youtube_id}`, { state: { video: v } })}
                  >
                    {v.thumbnail_url ? (
                      <img src={v.thumbnail_url} alt="" className="avm-vh-quick-thumb" loading="lazy" />
                    ) : (
                      <span className="avm-vh-quick-thumb" />
                    )}
                    <span className="avm-vh-quick-meta">
                      <strong>{v.title}</strong>
                      <small>{v.channel ?? t("aetherfy.home.unknownChannel")}</small>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </aside>
        </div>
      )}

      {/* ── Fil chronologique "Dernières sorties" ────────────────────────── */}
      {chip === "all" && normals.length > 1 && (
        <section className="avm-vh-panel">
          <header className="avm-vh-head">
            <h2>{t("aetherfy.videoHub.latestFeedTitle")}</h2>
            {normals.length > latestShown && (
              <button
                type="button"
                className="avm-vh-btn avm-vh-btn--small"
                onClick={() => setLatestShown((n) => n + 12)}
              >
                {t("aetherfy.subscription.showMoreRemaining", {
                  count: normals.length - latestShown,
                })}
              </button>
            )}
          </header>
          <div className="avm-vh-grid">
            {normals.slice(0, latestShown).map((v) => (
              <AetherFyVideoCard
                key={`latest-${v.source}-${v.youtube_id}`}
                video={v}
                onPickPlaylist={setPickerVideo}
              />
            ))}
          </div>
        </section>
      )}

      {/* ── Étagère Shorts ──────────────────────────────────────────────── */}
      {chip === "all" && shorts.length > 0 && (
        <section className="avm-vh-panel">
          <header className="avm-vh-head">
            <h2>
              <Zap size={16} style={{ color: "#ff2e63" }} />
              <span>{t("aetherfy.home.shortsTitle")}</span>
            </h2>
            <button
              type="button"
              className="avm-vh-btn avm-vh-btn--small"
              onClick={() => setChip("shorts")}
            >
              {t("aetherfy.home.seeAll")}
            </button>
          </header>
          <div className="avm-vh-shorts-shelf">
            {shorts.slice(0, 12).map((v) => (
              <AetherFyVideoCard
                key={`short-${v.source}-${v.youtube_id}`}
                video={v}
                variant="short"
                onPickPlaylist={setPickerVideo}
              />
            ))}
          </div>
        </section>
      )}

      {/* ── Rangées par abonnement ───────────────────────────────────────── */}
      {chip === "all" &&
        subscriptions.slice(0, 6).map((sub) => {
          const subVideos = normals.filter((v) => v.subId === sub.id).slice(0, 8);
          if (subVideos.length === 0) return null;
          return (
            <section key={sub.id} className="avm-vh-panel">
              <header className="avm-vh-head">
                <h2>
                  {sub.thumbnail_url && (
                    <img src={sub.thumbnail_url} alt="" className="avm-vh-channel-avatar" />
                  )}
                  <span>{sub.name}</span>
                </h2>
                <button
                  type="button"
                  className="avm-vh-btn avm-vh-btn--small"
                  onClick={() => navigate(`/aetherfy/subscription/${sub.id}`)}
                >
                  {t("aetherfy.home.seeAll")}
                </button>
              </header>
              <div className="avm-vh-grid">
                {subVideos.map((v) => (
                  <AetherFyVideoCard
                    key={`${sub.id}-${v.source}-${v.youtube_id}`}
                    video={v}
                    onPickPlaylist={setPickerVideo}
                  />
                ))}
              </div>
            </section>
          );
        })}

      {/* ── Grille filtrée (puces) ───────────────────────────────────────── */}
      {chip !== "all" && (
        <section key={`chip-${chip}`} className="avm-vh-panel avm-panel-enter">
          <header className="avm-vh-head">
            <h2>{activeChip ? t(activeChip.labelKey) : t("aetherfy.home.videosFallback")}</h2>
            <span className="avm-vh-head-sub">
              {t("aetherfy.videoHub.searchResultsCount", { count: filtered.length })}
            </span>
          </header>
          {filtered.length === 0 ? (
            <div className="avm-vh-empty">
              <strong>{t("aetherfy.home.emptyCategory")}</strong>
              <p>{t("aetherfy.home.emptyCategoryHint")}</p>
            </div>
          ) : (
            <div className={`avm-vh-grid${chip === "shorts" ? " avm-vh-grid--shorts" : ""}`}>
              {filtered.slice(0, 36).map((v) => (
                <AetherFyVideoCard
                  key={`flt-${v.source}-${v.youtube_id}`}
                  video={v}
                  variant={chip === "shorts" ? "short" : "normal"}
                  onPickPlaylist={setPickerVideo}
                />
              ))}
            </div>
          )}
        </section>
      )}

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
