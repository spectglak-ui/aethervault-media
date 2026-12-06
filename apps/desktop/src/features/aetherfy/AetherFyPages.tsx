import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  Clock,
  Flame,
  Heart,
  History as HistoryIcon,
  Library as LibraryIcon,
  Link2,
  ListVideo,
  Music,
  Play,
  Plus,
  Radio,
  RefreshCw,
  Trash2,
  Users,
} from "lucide-react";
import type { VaultTubeVideo, VaultTubeSubscription, SearchResult } from "../vaulttube/api";
import { vaultTubeApi } from "../vaulttube/api";
import { addSubscriptionInMode } from "../vaulttube/followMode";
import { VaultTubePlaylistPicker, type PickableVideo } from "../../components/VaultTubePlaylistPicker";
import { AetherFyVideoCard } from "./AetherFyVideoCard";
import { PlaylistCover } from "./PlaylistCover";
import { setPlaylistSession } from "./playlistSession";
import {
  AFY_DATA_EVENT,
  getCachedLiveStreams,
  getCachedVideoFeed,
  invalidateVideoFeedCache,
  loadLiveStreams,
  loadVideoFeed,
  loadVideoUserPlaylists,
} from "./aetherfyCache";
import {
  AFY_LIBRARY_EVENT,
  clearHistory,
  listHistory,
  listLiked,
  listWatchLater,
  removeFromHistory,
  toggleLiked,
  toggleWatchLater,
  type AfySavedVideo,
} from "./afyLibrary";
import { translate, useI18n } from "../../i18n";

type CardVideo = VaultTubeVideo & { channelAvatar?: string | null; subId?: number };

function fromSearch(r: SearchResult): CardVideo {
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

function fromSaved(s: AfySavedVideo): CardVideo {
  return {
    id: 0,
    subscription_id: 0,
    youtube_id: s.youtube_id,
    title: s.title,
    description: null,
    thumbnail_url: s.thumbnail_url,
    duration_seconds: s.duration_seconds,
    published_at: null,
    added_at: s.added_at,
    source: s.source,
    mode: "video",
    is_short: false,
    channel: s.channel,
  };
}

function useFeed(loader: () => Promise<CardVideo[]>) {
  const [items, setItems] = useState<CardVideo[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const reload = useCallback(() => {
    setLoading(true);
    setError(null);
    loaderRef
      .current()
      .then((v) => setItems(v))
      .catch((e) =>
        setError(e instanceof Error ? e.message : translate("aetherfy.pages.loadingFailed"))
      )
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  return { items, loading, error, reload };
}

function AfyGridPage(props: {
  title: string;
  icon: React.ReactNode;
  items: CardVideo[];
  loading: boolean;
  error: string | null;
  empty?: string;
  live?: boolean;
  actions?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const { t } = useI18n();
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);

  return (
    <section className="avm-vh-panel">
      <header className="avm-vh-head">
        <h1>
          {props.icon}
          <span>{props.title}</span>
        </h1>
        <div className="avm-vh-toolbar">{props.actions}</div>
      </header>
      {props.children}
      {props.loading && <div className="afy-loader">{t("aetherfy.pages.loading")}</div>}
      {!props.loading && props.error && (
        <div className="avm-vh-empty">
          <strong>{props.error}</strong>
        </div>
      )}
      {!props.loading && !props.error && props.items.length === 0 && !props.children && (
        <div className="avm-vh-empty">
          <strong>{props.empty ?? t("aetherfy.pages.emptyDefault")}</strong>
        </div>
      )}
      {!props.loading && props.items.length > 0 && (
        <div className="avm-vh-grid">
          {props.items.map((v) => (
            <AetherFyVideoCard
              key={`${v.source}-${v.youtube_id}`}
              video={v}
              live={props.live}
              onPickPlaylist={setPickerVideo}
            />
          ))}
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

/* ---------- Tendances : vos vidéos les plus visionnées, classées ---------- */

export function AetherFyTrendingPage() {
  const { t } = useI18n();
  const [tick, setTick] = useState(0);
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);

  useEffect(() => {
    const sync = () => setTick((k) => k + 1);
    window.addEventListener(AFY_LIBRARY_EVENT, sync);
    return () => window.removeEventListener(AFY_LIBRARY_EVENT, sync);
  }, []);

  const top = useMemo(() => {
    void tick;
    return [...listHistory()]
      .sort((a, b) => (b.plays ?? 1) - (a.plays ?? 1) || b.added_at - a.added_at)
      .slice(0, 24);
  }, [tick]);

  return (
    <section className="avm-vh-panel">
      <header className="avm-vh-head">
        <h1>
          <Flame size={18} style={{ color: "#ff9f1c" }} />
          <span>{t("aetherfy.pages.trendingTitle")}</span>
        </h1>
        {top.length > 0 && (
          <span className="avm-vh-head-sub">
            {t("aetherfy.pages.videosCount", { count: top.length })}
          </span>
        )}
      </header>

      {top.length === 0 ? (
        <div className="avm-vh-empty">
          <strong>{t("aetherfy.pages.trendingEmpty")}</strong>
        </div>
      ) : (
        <div className="avm-vh-grid">
          {top.map((s, i) => (
            <AetherFyVideoCard
              key={s.youtube_id}
              video={fromSaved(s)}
              rank={i + 1}
              extraStats={t("aetherfy.pages.trendingStats", {
                plays: s.plays ?? 1,
                days: Math.max(0, Math.round((Date.now() / 1000 - s.added_at) / 86400)),
              })}
              onPickPlaylist={setPickerVideo}
            />
          ))}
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

/* ---------- Directs : flux live de vos abonnements ---------- */

export function AetherFyLivePage() {
  const { t } = useI18n();
  const [items, setItems] = useState<CardVideo[]>(() => getCachedLiveStreams() ?? []);
  const [loading, setLoading] = useState(() => getCachedLiveStreams() === null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    if (force || getCachedLiveStreams() === null) setLoading(true);
    setError(null);
    try {
      const list = await loadLiveStreams(force);
      setItems(list);
    } catch (e) {
      setError(e instanceof Error ? e.message : t("aetherfy.pages.loadingFailed"));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load(false);
  }, [load]);

  return (
    <AfyGridPage
      title={t("aetherfy.pages.liveTitle")}
      icon={<Radio size={18} style={{ color: "#ff2e63" }} />}
      items={items}
      loading={loading}
      error={error}
      live
      empty={t("aetherfy.pages.liveEmpty")}
      actions={
        <button
          type="button"
          className="avm-vh-btn avm-vh-btn--small"
          onClick={() => void load(true)}
          disabled={loading}
        >
          <RefreshCw size={13} className={loading ? "afy-spin" : undefined} />
          <span>{t("aetherfy.subscription.refresh")}</span>
        </button>
      }
    />
  );
}

/* ---------- Musique (clips / flux) ---------- */

export function AetherFyMusicPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const feed = useFeed(async () => {
    const subs = await vaultTubeApi.listSubscriptions();
    const audioSubs = subs.filter((s) => s.mode === "audio");
    if (audioSubs.length > 0) {
      const chunks = await Promise.all(
        audioSubs.map(async (s) => {
          try {
            return await vaultTubeApi.listVideos(s.id);
          } catch {
            return [] as VaultTubeVideo[];
          }
        })
      );
      const flat = chunks.flat();
      if (flat.length > 0) return flat;
    }
    const r = await vaultTubeApi.search(t("aetherfy.pages.musicDefaultSearch"));
    return r.filter((x) => x.kind === "video").map(fromSearch);
  });

  return (
    <AfyGridPage
      title={t("aetherfy.pages.musicTitle")}
      icon={<Music size={18} style={{ color: "#ff9f1c" }} />}
      {...feed}
      empty={t("aetherfy.pages.musicEmpty")}
      actions={
        <button
          type="button"
          className="avm-vh-btn avm-vh-btn--small"
          onClick={() => navigate("/vaulttube/music")}
        >
          <Music size={13} />
          <span>AetherFy {t("aetherfy.videoHub.switchToMusic")}</span>
        </button>
      }
    />
  );
}

/* ---------- Abonnements vidéo : ajout URL, filtre, sync global, suppression ---------- */

export function AetherFySubscriptionsPage() {
  const { t } = useI18n();
  const navigate = useNavigate();
  const initial = getCachedVideoFeed();

  const [subs, setSubs] = useState<VaultTubeSubscription[]>(() => initial?.subscriptions ?? []);
  const [counts, setCounts] = useState<Record<number, number>>(() => initial?.countsBySub ?? {});
  const [loading, setLoading] = useState(() => !initial);
  const [syncingId, setSyncingId] = useState<number | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const [filter, setFilter] = useState("");
  const [followUrl, setFollowUrl] = useState("");
  const [following, setFollowing] = useState(false);
  const [followErr, setFollowErr] = useState<string | null>(null);

  const load = useCallback(async (force = false) => {
    if (!getCachedVideoFeed()) setLoading(true);
    try {
      const feed = await loadVideoFeed(force);
      setSubs(feed.subscriptions);
      setCounts(feed.countsBySub);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
    const onChange = () => void load(true);
    window.addEventListener(AFY_DATA_EVENT, onChange);
    return () => window.removeEventListener(AFY_DATA_EVENT, onChange);
  }, [load]);

  const sync = async (id: number) => {
    setSyncingId(id);
    try {
      await vaultTubeApi.refreshSubscription(id);
      invalidateVideoFeedCache();
      await load(true);
    } finally {
      setSyncingId(null);
    }
  };

  const syncAll = async () => {
    if (syncingAll || subs.length === 0) return;
    setSyncingAll(true);
    try {
      for (const s of subs) {
        await vaultTubeApi.refreshSubscription(s.id).catch(() => {});
      }
      invalidateVideoFeedCache();
      await load(true);
    } finally {
      setSyncingAll(false);
    }
  };

  const remove = async (id: number, name: string) => {
    if (!window.confirm(t("aetherfy.pages.unsubscribeConfirm", { name }))) return;
    await vaultTubeApi.removeSubscription(id);
    invalidateVideoFeedCache();
    await load(true);
  };

  const handleFollow = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = followUrl.trim();
    if (!url || following) return;
    setFollowing(true);
    setFollowErr(null);
    try {
      await addSubscriptionInMode(url, "video");
      setFollowUrl("");
      invalidateVideoFeedCache();
      await load(true);
    } catch (err) {
      setFollowErr(err instanceof Error ? err.message : t("aetherfy.videoHub.followError"));
    } finally {
      setFollowing(false);
    }
  };

  const filteredSubs = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return subs;
    return subs.filter(
      (s) => s.name.toLowerCase().includes(q) || s.source.toLowerCase().includes(q)
    );
  }, [subs, filter]);

  return (
    <section className="avm-vh-panel">
      <header className="avm-vh-head">
        <h1>
          <Users size={18} />
          <span>{t("aetherfy.pages.subsTitle")}</span>
        </h1>
        <div className="avm-vh-toolbar">
          <input
            type="text"
            className="avm-vh-input"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("aetherfy.videoHub.subsFilterPlaceholder")}
          />
          {subs.length > 0 && (
            <button
              type="button"
              className="avm-vh-btn avm-vh-btn--small"
              onClick={() => void syncAll()}
              disabled={syncingAll}
            >
              <RefreshCw size={13} className={syncingAll ? "afy-spin" : undefined} />
              <span>
                {syncingAll
                  ? t("aetherfy.videoHub.subsSyncingAll")
                  : t("aetherfy.videoHub.subsSyncAll")}
              </span>
            </button>
          )}
        </div>
      </header>

      <form className="avm-vh-follow-pop" onSubmit={handleFollow}>
        <input
          type="url"
          value={followUrl}
          onChange={(e) => setFollowUrl(e.target.value)}
          placeholder={t("aetherfy.videoHub.followInputPlaceholder")}
          disabled={following}
        />
        <button
          type="submit"
          className="avm-vh-btn avm-vh-btn--primary avm-vh-btn--small"
          disabled={!followUrl.trim() || following}
        >
          <Plus size={13} />
          <span>
            {following ? t("aetherfy.videoHub.followAdding") : t("aetherfy.videoHub.followSubmit")}
          </span>
        </button>
        {followErr && <span className="avm-vh-feedback-err">{followErr}</span>}
      </form>

      {loading && subs.length === 0 ? (
        <div className="afy-loader">{t("aetherfy.pages.loading")}</div>
      ) : subs.length === 0 ? (
        <div className="avm-vh-empty">
          <strong>{t("aetherfy.videoHub.subsEmptyTitle")}</strong>
          <p>{t("aetherfy.videoHub.subsEmptyHint")}</p>
        </div>
      ) : filteredSubs.length === 0 ? (
        <div className="avm-vh-empty">
          <strong>{t("aetherfy.videoHub.subsEmptyFilter")}</strong>
        </div>
      ) : (
        <div className="avm-vh-sub-grid">
          {filteredSubs.map((s) => (
            <div key={s.id} className="avm-vh-sub-card">
              <div
                className="avm-vh-sub-card__head"
                style={{ cursor: "pointer" }}
                onClick={() => navigate(`/aetherfy/subscription/${s.id}`)}
              >
                {s.thumbnail_url ? (
                  <img className="avm-vh-sub-card__avatar" src={s.thumbnail_url} alt="" />
                ) : (
                  <div className="avm-vh-sub-card__avatar">{s.name.slice(0, 2).toUpperCase()}</div>
                )}
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="avm-vh-sub-card__name">{s.name}</div>
                  <div className="avm-vh-sub-card__meta">
                    {t("aetherfy.pages.subMeta", { count: counts[s.id] ?? 0, source: s.source })}
                  </div>
                </div>
              </div>
              <div className="avm-vh-sub-card__actions">
                <button
                  type="button"
                  className="avm-vh-btn avm-vh-btn--small"
                  style={{ flex: 1, justifyContent: "center" }}
                  onClick={() => navigate(`/aetherfy/subscription/${s.id}`)}
                >
                  {t("aetherfy.pages.open")}
                </button>
                <button
                  type="button"
                  className="avm-vh-btn avm-vh-btn--small"
                  onClick={() => void sync(s.id)}
                  disabled={syncingId === s.id || syncingAll}
                >
                  <RefreshCw size={13} className={syncingId === s.id ? "afy-spin" : undefined} />
                  <span>{t("aetherfy.pages.sync")}</span>
                </button>
                <button
                  type="button"
                  className="avm-vh-btn avm-vh-btn--small avm-vh-btn--danger"
                  onClick={() => void remove(s.id, s.name)}
                  title={t("aetherfy.pages.unsubscribeTitle")}
                  aria-label={`${t("aetherfy.pages.unsubscribeTitle")} ${s.name}`}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ---------- Bibliothèque : collections rapides + playlists vidéo locales ---------- */

export function AetherFyLibraryPage() {
  const { t } = useI18n();
  const navigate = useNavigate();

  const [playlists, setPlaylists] = useState<
    { id: number; name: string; item_count: number; mode: string }[]
  >([]);
  const [previews, setPreviews] = useState<Record<number, string[]>>({});
  const [newName, setNewName] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importUrl, setImportUrl] = useState("");
  const [importName, setImportName] = useState("");
  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState<string | null>(null);
  const [counts, setCounts] = useState(() => ({
    later: listWatchLater().length,
    liked: listLiked().length,
    history: listHistory().length,
  }));

  const refreshPlaylists = useCallback(async (force = false) => {
    const list = await loadVideoUserPlaylists(force).catch(() => []);
    setPlaylists(list);
    const pairs = await Promise.all(
      list.slice(0, 24).map(async (pl) => {
        try {
          const items = await vaultTubeApi.listUserPlaylistItems(pl.id);
          const thumbs = items
            .map((it) => it.thumbnail_url)
            .filter((x): x is string => Boolean(x))
            .slice(0, 4);
          return [pl.id, thumbs] as const;
        } catch {
          return [pl.id, [] as string[]] as const;
        }
      })
    );
    const map: Record<number, string[]> = {};
    for (const [id, thumbs] of pairs) map[id] = thumbs;
    setPreviews(map);
  }, []);

  useEffect(() => {
    void refreshPlaylists(false);
    const syncLib = () =>
      setCounts({
        later: listWatchLater().length,
        liked: listLiked().length,
        history: listHistory().length,
      });
    window.addEventListener(AFY_LIBRARY_EVENT, syncLib);
    return () => window.removeEventListener(AFY_LIBRARY_EVENT, syncLib);
  }, [refreshPlaylists]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    await vaultTubeApi.createUserPlaylist(name, "video");
    setNewName("");
    invalidateVideoFeedCache();
    await refreshPlaylists(true);
  };

  const handleImport = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = importUrl.trim();
    if (!url || importing) return;
    setImporting(true);
    setImportErr(null);
    try {
      const vids = await vaultTubeApi.previewVideos(url);
      if (vids.length === 0) {
        setImportErr(t("aetherfy.pages.noVideoFoundAtUrl"));
        return;
      }
      const title = importName.trim() || t("aetherfy.pages.importedDefaultName");
      const id = await vaultTubeApi.createUserPlaylist(title, "video");
      for (const v of vids.slice(0, 100)) {
        await vaultTubeApi.addToUserPlaylist({
          playlistId: id,
          youtubeId: v.youtube_id,
          title: v.title,
          thumbnailUrl: v.thumbnail_url,
          durationSeconds: v.duration_seconds,
          channel: v.channel ?? null,
          source: v.source,
        });
      }
      setImportUrl("");
      setImportName("");
      setImportOpen(false);
      invalidateVideoFeedCache();
      await refreshPlaylists(true);
    } catch (err) {
      setImportErr(err instanceof Error ? err.message : t("aetherfy.pages.importImpossible"));
    } finally {
      setImporting(false);
    }
  };

  const handlePlayAllPlaylist = async (pl: { id: number; name: string }) => {
    const items = await vaultTubeApi.listUserPlaylistItems(pl.id).catch(() => []);
    if (items.length === 0) return;
    const first = items[0];
    navigate(`/aetherfy/watch/${first.youtube_id}`, {
      state: {
        video: {
          id: first.id,
          subscription_id: 0,
          youtube_id: first.youtube_id,
          title: first.title,
          description: null,
          thumbnail_url: first.thumbnail_url,
          duration_seconds: first.duration_seconds,
          published_at: null,
          added_at: first.added_at,
          source: first.source,
          mode: first.mode,
          is_short: false,
          channel: first.channel,
        },
        playlistId: pl.id,
        playlistTitle: pl.name,
      },
    });
  };

  return (
    <>
      <section className="avm-vh-panel">
        <header className="avm-vh-head">
          <h1>
            <LibraryIcon size={18} />
            <span>{t("aetherfy.videoHub.libraryCollections")}</span>
          </h1>
        </header>

        <div className="avm-vh-sub-grid">
          <button
            type="button"
            className="avm-vh-sub-card"
            onClick={() => navigate("/aetherfy/watch-later")}
          >
            <div className="avm-vh-sub-card__head">
              <div
                className="avm-vh-sub-card__avatar"
                style={{ background: "rgba(255, 159, 28, 0.2)", color: "#ff9f1c" }}
              >
                <Clock size={22} />
              </div>
              <div>
                <div className="avm-vh-sub-card__name">{t("aetherfy.pages.watchLaterTitle")}</div>
                <div className="avm-vh-sub-card__meta">
                  {t("aetherfy.pages.videosCount", { count: counts.later })}
                </div>
              </div>
            </div>
          </button>

          <button
            type="button"
            className="avm-vh-sub-card"
            onClick={() => navigate("/aetherfy/liked")}
          >
            <div className="avm-vh-sub-card__head">
              <div
                className="avm-vh-sub-card__avatar"
                style={{ background: "rgba(255, 46, 99, 0.2)", color: "#ff2e63" }}
              >
                <Heart size={22} />
              </div>
              <div>
                <div className="avm-vh-sub-card__name">{t("aetherfy.pages.likedTitle")}</div>
                <div className="avm-vh-sub-card__meta">
                  {t("aetherfy.pages.videosCount", { count: counts.liked })}
                </div>
              </div>
            </div>
          </button>

          <button
            type="button"
            className="avm-vh-sub-card"
            onClick={() => navigate("/aetherfy/history")}
          >
            <div className="avm-vh-sub-card__head">
              <div
                className="avm-vh-sub-card__avatar"
                style={{ background: "rgba(46, 196, 182, 0.2)", color: "#2ec4b6" }}
              >
                <HistoryIcon size={22} />
              </div>
              <div>
                <div className="avm-vh-sub-card__name">{t("aetherfy.pages.historyTitle")}</div>
                <div className="avm-vh-sub-card__meta">
                  {t("aetherfy.pages.entriesCount", { count: counts.history })}
                </div>
              </div>
            </div>
          </button>
        </div>
      </section>

      <section className="avm-vh-panel">
        <header className="avm-vh-head">
          <h2>
            <ListVideo size={17} />
            <span>{t("aetherfy.videoHub.libraryPlaylists")}</span>
          </h2>

          <form className="avm-vh-toolbar" onSubmit={handleCreate}>
            <input
              type="text"
              className="avm-vh-input"
              placeholder={t("aetherfy.musicHub.newPlaylistPlaceholder")}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
            />
            <button
              type="submit"
              className="avm-vh-btn avm-vh-btn--small"
              disabled={!newName.trim()}
            >
              <Plus size={13} /> {t("aetherfy.musicHub.create")}
            </button>
            <button
              type="button"
              className={`avm-vh-btn avm-vh-btn--small${importOpen ? " avm-vh-btn--active" : ""}`}
              onClick={() => {
                setImportOpen((v) => !v);
                setImportErr(null);
              }}
            >
              <Link2 size={13} /> {t("aetherfy.videoHub.libraryImportToggle")}
            </button>
          </form>
        </header>

        {importOpen && (
          <form className="avm-vh-follow-pop" onSubmit={handleImport}>
            <input
              type="url"
              value={importUrl}
              onChange={(e) => setImportUrl(e.target.value)}
              placeholder={t("aetherfy.videoHub.libraryImportPlaceholder")}
              disabled={importing}
              autoFocus
            />
            <input
              type="text"
              value={importName}
              onChange={(e) => setImportName(e.target.value)}
              placeholder={t("aetherfy.videoHub.libraryImportNamePlaceholder")}
              disabled={importing}
              style={{ flex: "0 1 220px" }}
            />
            <button
              type="submit"
              className="avm-vh-btn avm-vh-btn--primary avm-vh-btn--small"
              disabled={!importUrl.trim() || importing}
            >
              {importing
                ? t("aetherfy.pages.importing")
                : t("aetherfy.videoHub.libraryImportSubmit")}
            </button>
            {importErr && <span className="avm-vh-feedback-err">{importErr}</span>}
          </form>
        )}

        {playlists.length === 0 ? (
          <div className="avm-vh-empty">
            <strong>{t("aetherfy.musicHub.noLocalPlaylist")}</strong>
          </div>
        ) : (
          <div className="avm-vh-playlists">
            {playlists.map((p) => (
              <div key={p.id} className="avm-vh-pl-item">
                <button
                  type="button"
                  className="avm-vh-pl"
                  onClick={() => navigate(`/aetherfy/playlist/${p.id}`)}
                >
                  <PlaylistCover previews={previews[p.id]} />
                  <strong>{p.name}</strong>
                  <small>{t("aetherfy.pages.videosCount", { count: p.item_count })}</small>
                </button>
                <span className="avm-vh-pl__tools">
                  {p.item_count > 0 && (
                    <button
                      type="button"
                      className="avm-vh-card__tool"
                      title={t("aetherfy.videoHub.libraryPlayAll")}
                      onClick={(e) => {
                        e.stopPropagation();
                        void handlePlayAllPlaylist(p);
                      }}
                    >
                      <Play size={13} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="avm-vh-card__tool avm-vh-card__tool--danger"
                    title={t("aetherfy.vaultTube.removeTitle")}
                    aria-label={`${t("aetherfy.vaultTube.removeTitle")} ${p.name}`}
                    onClick={async (e) => {
                      e.stopPropagation();
                      if (!window.confirm(t("aetherfy.pages.deletePlaylistConfirm", { name: p.name }))) {
                        return;
                      }
                      await vaultTubeApi.deleteUserPlaylist(p.id);
                      invalidateVideoFeedCache();
                      await refreshPlaylists(true);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}

/* ---------- Contenu d'une playlist locale ---------- */

export function AetherFyUserPlaylistPage() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const pid = Number(id);
  const navigate = useNavigate();

  const [title, setTitle] = useState(() => t("aetherfy.pages.localPlaylistFallback"));
  const [filter, setFilter] = useState("");
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);

  const feed = useFeed(async () => {
    const [playlists, items] = await Promise.all([
      vaultTubeApi.listUserPlaylists(),
      vaultTubeApi.listUserPlaylistItems(pid),
    ]);
    const p = playlists.find((x) => x.id === pid);
    if (p) setTitle(p.name);
    return items.map(
      (it): CardVideo => ({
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
      })
    );
  });

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return feed.items;
    return feed.items.filter(
      (v) =>
        v.title.toLowerCase().includes(q) || (v.channel ?? "").toLowerCase().includes(q)
    );
  }, [feed.items, filter]);

  const playAll = () => {
    const first = filtered[0] ?? feed.items[0];
    if (first) {
      navigate(`/aetherfy/watch/${first.youtube_id}`, {
        state: { video: first, playlistId: pid, playlistTitle: title },
      });
    }
  };

  const moveItem = async (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= feed.items.length) return;
    const reordered = [...feed.items];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(nextIdx, 0, moved);
    await vaultTubeApi.reorderUserPlaylist(
      pid,
      reordered.map((x) => x.id)
    );
    invalidateVideoFeedCache();
    feed.reload();
  };

  return (
    <section className="avm-vh-panel">
      <header className="avm-vh-head">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <button
            type="button"
            className="avm-vh-icon-btn"
            onClick={() => navigate("/aetherfy/library")}
            title={t("aetherfy.watch.back")}
          >
            <ArrowLeft size={15} />
          </button>
          <div>
            <h1>
              <ListVideo size={18} />
              <span>{title}</span>
            </h1>
            <div className="avm-vh-head-sub">
              {t("aetherfy.pages.videosCount", { count: feed.items.length })}
            </div>
          </div>
        </div>

        <div className="avm-vh-toolbar">
          {feed.items.length > 0 && (
            <>
              <input
                type="text"
                className="avm-vh-input"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t("aetherfy.videoHub.libraryFilterPlaceholder")}
              />
              <button
                type="button"
                className="avm-vh-btn avm-vh-btn--primary avm-vh-btn--small"
                onClick={playAll}
              >
                <Play size={13} fill="#fff" />
                <span>{t("aetherfy.pages.playAll")}</span>
              </button>
            </>
          )}
        </div>
      </header>

      {feed.loading && <div className="afy-loader">{t("aetherfy.pages.loading")}</div>}
      {!feed.loading && feed.error && (
        <div className="avm-vh-empty">
          <strong>{feed.error}</strong>
        </div>
      )}
      {!feed.loading && !feed.error && feed.items.length === 0 && (
        <div className="avm-vh-empty">
          <strong>{t("aetherfy.pages.emptyPlaylist")}</strong>
        </div>
      )}
      {!feed.loading && filtered.length > 0 && (
        <div className="avm-vh-grid">
          {filtered.map((v, i) => {
            const canReorder = !filter.trim();
            return (
              <AetherFyVideoCard
                key={`${v.id}-${v.source}-${v.youtube_id}`}
                video={v}
                navState={{ playlistId: pid, playlistTitle: title }}
                onPickPlaylist={setPickerVideo}
                onMoveUp={canReorder && i > 0 ? () => void moveItem(i, -1) : undefined}
                onMoveDown={
                  canReorder && i < filtered.length - 1 ? () => void moveItem(i, 1) : undefined
                }
                onRemove={async () => {
                  await vaultTubeApi.removeFromUserPlaylist(pid, v.youtube_id);
                  invalidateVideoFeedCache();
                  feed.reload();
                }}
              />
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

/* ---------- Historique / Plus tard / Aimées ---------- */

function AfySavedPage(props: {
  title: string;
  icon: React.ReactNode;
  list: AfySavedVideo[];
  onRemove: (id: string) => void;
  onClear?: () => void;
  empty: string;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [filter, setFilter] = useState("");
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);

  const filtered = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return props.list;
    return props.list.filter(
      (s) =>
        s.title.toLowerCase().includes(q) || (s.channel ?? "").toLowerCase().includes(q)
    );
  }, [props.list, filter]);

  const handlePlayAll = () => {
    if (filtered.length === 0) return;
    const mapped = filtered.map(fromSaved);
    const key = `saved:${props.title}`;
    setPlaylistSession({ key, title: props.title, videos: mapped });
    navigate(`/aetherfy/watch/${mapped[0].youtube_id}`, {
      state: { video: mapped[0], playlistKey: key, playlistTitle: props.title },
    });
  };

  return (
    <section className="avm-vh-panel">
      <header className="avm-vh-head">
        <h1>
          {props.icon}
          <span>{props.title}</span>
          {props.list.length > 0 && (
            <span className="avm-vh-tab-count">{props.list.length}</span>
          )}
        </h1>

        <div className="avm-vh-toolbar">
          {props.list.length > 0 && (
            <>
              <input
                type="text"
                className="avm-vh-input"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t("aetherfy.videoHub.libraryFilterPlaceholder")}
              />
              <button
                type="button"
                className="avm-vh-btn avm-vh-btn--primary avm-vh-btn--small"
                onClick={handlePlayAll}
              >
                <Play size={13} fill="#fff" />
                <span>{t("aetherfy.videoHub.libraryPlayAll")}</span>
              </button>
            </>
          )}
          {props.onClear && props.list.length > 0 && (
            <button
              type="button"
              className="avm-vh-btn avm-vh-btn--small avm-vh-btn--danger"
              onClick={props.onClear}
            >
              <Trash2 size={13} /> {t("aetherfy.pages.clearAll")}
            </button>
          )}
        </div>
      </header>

      {props.list.length === 0 ? (
        <div className="avm-vh-empty">
          <strong>{props.empty}</strong>
        </div>
      ) : filtered.length === 0 ? (
        <div className="avm-vh-empty">
          <strong>{t("aetherfy.videoHub.subsEmptyFilter")}</strong>
        </div>
      ) : (
        <div className="avm-vh-grid">
          {filtered.map((s) => (
            <AetherFyVideoCard
              key={s.youtube_id}
              video={fromSaved(s)}
              onRemove={() => props.onRemove(s.youtube_id)}
              onPickPlaylist={setPickerVideo}
            />
          ))}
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

export function AetherFyHistoryPage() {
  const { t } = useI18n();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const sync = () => setTick((k) => k + 1);
    window.addEventListener(AFY_LIBRARY_EVENT, sync);
    return () => window.removeEventListener(AFY_LIBRARY_EVENT, sync);
  }, []);
  const list = useMemo(() => {
    void tick;
    return listHistory();
  }, [tick]);

  return (
    <AfySavedPage
      title={t("aetherfy.pages.historyTitle")}
      icon={<HistoryIcon size={18} style={{ color: "#2ec4b6" }} />}
      list={list}
      empty={t("aetherfy.pages.historyEmpty")}
      onRemove={(id) => {
        removeFromHistory(id);
        setTick((k) => k + 1);
      }}
      onClear={() => {
        clearHistory();
        setTick((k) => k + 1);
      }}
    />
  );
}

export function AetherFyWatchLaterPage() {
  const { t } = useI18n();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const sync = () => setTick((k) => k + 1);
    window.addEventListener(AFY_LIBRARY_EVENT, sync);
    return () => window.removeEventListener(AFY_LIBRARY_EVENT, sync);
  }, []);
  const list = useMemo(() => {
    void tick;
    return listWatchLater();
  }, [tick]);

  return (
    <AfySavedPage
      title={t("aetherfy.pages.watchLaterTitle")}
      icon={<Clock size={18} style={{ color: "#ff9f1c" }} />}
      list={list}
      empty={t("aetherfy.pages.watchLaterEmpty")}
      onRemove={(id) => {
        const v = list.find((x) => x.youtube_id === id);
        if (v) toggleWatchLater(v);
        setTick((k) => k + 1);
      }}
    />
  );
}

export function AetherFyLikedPage() {
  const { t } = useI18n();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const sync = () => setTick((k) => k + 1);
    window.addEventListener(AFY_LIBRARY_EVENT, sync);
    return () => window.removeEventListener(AFY_LIBRARY_EVENT, sync);
  }, []);
  const list = useMemo(() => {
    void tick;
    return listLiked();
  }, [tick]);

  return (
    <AfySavedPage
      title={t("aetherfy.pages.likedTitle")}
      icon={<Heart size={18} style={{ color: "#ff2e63" }} />}
      list={list}
      empty={t("aetherfy.pages.likedEmpty")}
      onRemove={(id) => {
        const v = list.find((x) => x.youtube_id === id);
        if (v) toggleLiked(v);
        setTick((k) => k + 1);
      }}
    />
  );
}
