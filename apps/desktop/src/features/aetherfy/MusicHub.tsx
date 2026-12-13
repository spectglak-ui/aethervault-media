import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { PlaylistCover } from "./PlaylistCover";
import { AVM_EASE, AvmActivePill, AvmRevealStage } from "../../components/motionTransitions";
import {
  ArrowLeft,
  BarChart3,
  Clock,
  Compass,
  Disc3,
  Heart,
  Home,
  ImagePlus,
  ListMusic,
  Maximize2,
  Mic2,
  Music2,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  Plus,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useI18n } from "../../i18n";
import { useActiveProfile } from "../../profile/ActiveProfileContext";
import { usePlayerProgress } from "../../player/PlayerContext";
import { useCoverTint } from "./coverTint";
import { MusicLyricsView } from "./MusicLyricsView";
import { MusicStatsView } from "./MusicStatsView";
import {
  filterPlaysByRange,
  getTodayListeningSeconds,
  isTrackLiked,
  listMusicLikes,
  listMusicPlays,
  MUSIC_LIKES_EVENT,
  MUSIC_STATS_EVENT,
  type LikedMusicTrack,
  type MusicPlayEntry,
  type StatsRange,
} from "./musicStats";

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  duration: string;
  cover?: string | null;
  /** Repli si `cover` (maxres) n'existe pas pour cette vidéo. */
  coverFallback?: string | null;
  source: "youtube" | "dailymotion";
  liked?: boolean;
}
export interface MusicPlaylist {
  id: string;
  name: string;
  /** Image choisie par l'utilisateur (data URL). */
  cover?: string | null;
  /** Vignettes des 4 premiers titres : image par défaut (mosaïque). */
  previews?: string[];
  count: number;
  local?: boolean;
}
export interface MusicSubscription {
  id: string;
  name: string;
  cover?: string | null;
  kind: "channel" | "playlist";
}
export interface MusicHubProps {
  tracks: MusicTrack[];
  playlists: MusicPlaylist[];
  subscriptions: MusicSubscription[];
  current: MusicTrack | null;
  playing?: boolean;
  progress?: { position: number; duration: number } | null;
  queue?: MusicTrack[];
  query: string;
  onQuery: (q: string) => void;
  /** Page de résultats (titres, playlists, albums, artistes…) : remplace les panneaux quand on cherche. */
  searchView?: ReactNode;
  /** Un ajout par URL est en cours. */
  following?: boolean;
  onPlayTrack: (id: string) => void;
  onPlayAll: () => void;
  onShuffle: () => void;
  onToggleLike: (id: string, track?: MusicTrack) => void;
  onCreatePlaylist: (name: string) => void;
  onOpenPlaylist: (id: string) => void;
  onOpenSubscription: (id: string) => void;
  /** `false` si l'ajout a échoué (l'adresse saisie est alors conservée). */
  onFollowUrl: (url: string) => void | Promise<boolean | void>;
  /** Retour : ferme la recherche en cours, sinon revient au choix Vidéo / Musique. */
  onBack?: () => void;
  /** Choisir (`File`) ou retirer (`null`) l'image d'une playlist locale. */
  onSetPlaylistCover?: (id: string, file: File | null) => void | Promise<void>;
  onDeletePlaylist?: (id: string, name: string) => void;
  onDeleteSubscription?: (id: string, name: string) => void;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrev: () => void;
  /** Fonctions enrichies (facultatives pour compatibilité). */
  onSeek?: (seconds: number) => void;
  onPlayTrackIds?: (ids: string[]) => void;
  onOpenFullscreen?: () => void;
  shuffleActive?: boolean;
}

type HubTab = "home" | "tracks" | "library" | "stats";
type RailTab = "queue" | "lyrics" | "info";

/* Portraits d'artistes via iTunes Search (gratuit, sans clé).
   Cache persistant (localStorage, max 80 artistes) + timeout 4 s. */
const ARTIST_ART_KEY = "avm.music.artistArt.v1";
const ARTIST_ART_MAX = 80;
const artistArtCache = new Map<string, string | null>();
try {
  const saved = localStorage.getItem(ARTIST_ART_KEY);
  if (saved) {
    const parsed = JSON.parse(saved) as Record<string, string | null>;
    for (const [k, v] of Object.entries(parsed)) {
      artistArtCache.set(k, v);
    }
  }
} catch {}

function persistArtistArtCache() {
  try {
    const entries = [...artistArtCache.entries()].slice(-ARTIST_ART_MAX);
    const obj: Record<string, string | null> = {};
    for (const [k, v] of entries) {
      if (v) obj[k] = v;
    }
    localStorage.setItem(ARTIST_ART_KEY, JSON.stringify(obj));
  } catch {}
}

async function fetchArtistArt(name: string): Promise<string | null> {
  if (artistArtCache.has(name)) return artistArtCache.get(name) ?? null;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 4000);
  try {
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(name)}&entity=musicArtist&limit=1`,
      { signal: ctrl.signal },
    );
    if (!res.ok) throw new Error("http");
    const json = (await res.json()) as { results?: { artworkUrl100?: string }[] };
    const art = json.results?.[0]?.artworkUrl100?.replace("100x100bb", "400x400bb") ?? null;
    if (artistArtCache.size >= ARTIST_ART_MAX) {
      const oldest = artistArtCache.keys().next().value;
      if (oldest !== undefined) artistArtCache.delete(oldest);
    }
    artistArtCache.set(name, art);
    if (art) persistArtistArtCache();
    return art;
  } catch {
    artistArtCache.set(name, null);
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/** Image avec chaîne de repli (maxres → hq → vignette stockée). */
function Cover({
  src,
  fallback,
  className,
}: {
  src?: string | null;
  fallback?: string | null;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);
  const url = failed ? (fallback ?? null) : (src ?? null);
  if (!url) return null;
  return (
    <img
      className={className}
      src={url}
      alt=""
      loading="lazy"
      draggable={false}
      onError={() => setFailed(true)}
    />
  );
}

/** Égaliseur CSS léger (mis en pause si `paused`, zéro rAF). */
function Equalizer({ paused }: { paused?: boolean }) {
  return (
    <span className={`avm-mh-eq${paused ? " avm-mh-eq--paused" : ""}`} aria-hidden="true">
      <span /><span /><span /><span />
    </span>
  );
}

function fmtTime(total: number): string {
  if (!Number.isFinite(total) || total < 0) return "0:00";
  const m = Math.floor(total / 60);
  const s = Math.floor(total % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

const RECENT_RANGES: StatsRange[] = ["today", "week", "month", "all"];
const TRACKS_PAGE_SIZE = 80;
const UI_STATE_KEY = "avm.musicHub.ui.v1";

interface SavedHubUi {
  tab: HubTab;
  railTab: RailTab;
  railCollapsed: boolean;
}

function loadSavedHubUi(): SavedHubUi {
  try {
    const raw = sessionStorage.getItem(UI_STATE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<SavedHubUi>;
      const tab: HubTab =
        p.tab === "home" || p.tab === "tracks" || p.tab === "library" || p.tab === "stats"
          ? p.tab
          : "home";
      const railTab: RailTab =
        p.railTab === "queue" || p.railTab === "lyrics" || p.railTab === "info"
          ? p.railTab
          : "queue";
      return { tab, railTab, railCollapsed: Boolean(p.railCollapsed) };
    }
  } catch {}
  return { tab: "home", railTab: "queue", railCollapsed: false };
}

function MusicStageProgress({
  external,
  onSeek,
  label,
}: {
  external?: { position: number; duration: number } | null;
  onSeek?: (seconds: number) => void;
  label: string;
}) {
  const ctx = usePlayerProgress();
  const position = external ? external.position : ctx.position;
  const duration = external ? external.duration : ctx.duration;
  const pct = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;

  return (
    <div className="avm-mh-stage__prog">
      <span>{fmtTime(position)}</span>
      <input
        type="range"
        min={0}
        max={Math.max(1, duration)}
        step={0.5}
        value={Math.min(position, duration)}
        disabled={!onSeek || duration <= 0}
        onChange={(e) => onSeek?.(Number(e.target.value))}
        style={{
          ["--seek-pct" as string]: `${pct}%`,
        }}
        aria-label={label}
      />
      <span>{fmtTime(duration)}</span>
    </div>
  );
}

function MusicRailLyrics({
  title,
  artist,
  external,
  onSeek,
}: {
  title: string | null | undefined;
  artist: string | null | undefined;
  external?: { position: number; duration: number } | null;
  onSeek?: (seconds: number) => void;
}) {
  const ctx = usePlayerProgress();
  const position = external ? external.position : ctx.position;
  const duration = external ? external.duration : ctx.duration;
  return (
    <MusicLyricsView
      title={title}
      artist={artist}
      durationSec={duration > 0 ? duration : undefined}
      position={position}
      onSeek={onSeek}
      compact
    />
  );
}

function MusicInfoDuration({
  externalDuration,
  fallback,
}: {
  externalDuration?: number | null;
  fallback?: string;
}) {
  const ctx = usePlayerProgress();
  const duration = externalDuration && externalDuration > 0 ? externalDuration : ctx.duration;
  return <>{duration > 0 ? fmtTime(duration) : fallback || "—"}</>;
}

export function MusicHub(p: MusicHubProps) {
  const { t } = useI18n();
  const { activeProfile } = useActiveProfile();
  const profileId = activeProfile?.id ?? null;

  const initialUi = useMemo(loadSavedHubUi, []);
  const [tab, setTab] = useState<HubTab>(initialUi.tab);
  const [railTab, setRailTab] = useState<RailTab>(initialUi.railTab);
  const [railCollapsed, setRailCollapsed] = useState(initialUi.railCollapsed);
  const [recentRange, setRecentRange] = useState<StatsRange>("week");
  const [tracksMode, setTracksMode] = useState<"all" | "liked">("all");
  const [tracksFilter, setTracksFilter] = useState("");
  const [tracksLimit, setTracksLimit] = useState(TRACKS_PAGE_SIZE);

  useEffect(() => {
    try {
      sessionStorage.setItem(
        UI_STATE_KEY,
        JSON.stringify({ tab, railTab, railCollapsed }),
      );
    } catch {}
  }, [tab, railTab, railCollapsed]);

  useEffect(() => {
    setTracksLimit(TRACKS_PAGE_SIZE);
  }, [tracksMode, tracksFilter]);

  const [newName, setNewName] = useState("");
  const [followUrl, setFollowUrl] = useState("");
  const [artistArt, setArtistArt] = useState<Record<string, string | null>>({});
  const coverInput = useRef<HTMLInputElement>(null);
  const [coverTarget, setCoverTarget] = useState<string | null>(null);

  // État local synchronisé des stats et favoris
  const [plays, setPlays] = useState<MusicPlayEntry[]>(() => listMusicPlays(profileId));
  const [likes, setLikes] = useState<LikedMusicTrack[]>(() => listMusicLikes(profileId));

  useEffect(() => {
    setPlays(listMusicPlays(profileId));
    setLikes(listMusicLikes(profileId));
  }, [profileId]);

  useEffect(() => {
    const syncPlays = () => setPlays(listMusicPlays(profileId));
    const syncLikes = () => setLikes(listMusicLikes(profileId));
    window.addEventListener(MUSIC_STATS_EVENT, syncPlays);
    window.addEventListener(MUSIC_LIKES_EVENT, syncLikes);
    return () => {
      window.removeEventListener(MUSIC_STATS_EVENT, syncPlays);
      window.removeEventListener(MUSIC_LIKES_EVENT, syncLikes);
    };
  }, [profileId]);

  const heroTrack = p.current ?? p.tracks[0] ?? null;
  const coverRgb = useCoverTint(heroTrack?.cover ?? heroTrack?.coverFallback ?? null);

  const todayMinutes = useMemo(() => {
    void plays;
    return Math.round(getTodayListeningSeconds(profileId) / 60);
  }, [plays, profileId]);

  const greetingText = useMemo(() => {
    const name = activeProfile?.name?.trim();
    if (!name) return t("aetherfy.musicHub.greetingGuest");
    const hour = new Date().getHours();
    if (hour < 12) return t("aetherfy.musicHub.greetingMorning", { name });
    if (hour < 18) return t("aetherfy.musicHub.greetingAfternoon", { name });
    return t("aetherfy.musicHub.greetingEvening", { name });
  }, [activeProfile?.name, t]);

  const topArtists = useMemo(() => {
    const map = new Map<string, { name: string; cover: string | null; count: number }>();
    for (const tr of p.tracks) {
      if (!tr.artist) continue;
      const cur = map.get(tr.artist);
      if (cur) cur.count += 1;
      else map.set(tr.artist, { name: tr.artist, cover: tr.cover ?? null, count: 1 });
    }
    return [...map.values()].sort((a, b) => b.count - a.count).slice(0, 6);
  }, [p.tracks]);

  useEffect(() => {
    let alive = true;
    for (const a of topArtists) {
      if (artistArtCache.has(a.name)) continue;
      void fetchArtistArt(a.name).then((art) => {
        if (alive) setArtistArt((prev) => ({ ...prev, [a.name]: art }));
      });
    }
    return () => {
      alive = false;
    };
  }, [topArtists]);

  // Pistes jamais ou rarement écoutées (pour Découverte & Quick Picks)
  const playCountById = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of plays) {
      counts.set(entry.id, (counts.get(entry.id) ?? 0) + 1);
    }
    return counts;
  }, [plays]);

  const discoveryTracks = useMemo(() => {
    if (p.tracks.length === 0) return [];
    const sorted = [...p.tracks].sort(
      (a, b) => (playCountById.get(a.id) ?? 0) - (playCountById.get(b.id) ?? 0),
    );
    return sorted.slice(0, 24);
  }, [p.tracks, playCountById]);

  const quickPicks = useMemo(() => {
    const base = discoveryTracks.length > 0 ? discoveryTracks : p.tracks;
    return base.filter((tr) => tr.id !== p.current?.id).slice(0, 4);
  }, [discoveryTracks, p.tracks, p.current?.id]);

  const recentPlays = useMemo(() => {
    const filtered = filterPlaysByRange(plays, recentRange);
    const seen = new Set<string>();
    const deduped: MusicPlayEntry[] = [];
    for (const entry of filtered) {
      const k = entry.title.trim().toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      deduped.push(entry);
      if (deduped.length >= 12) break;
    }
    return deduped;
  }, [plays, recentRange]);

  const likedInCatalog = useMemo(
    () => p.tracks.filter((tr) => tr.liked || isTrackLiked(likes, tr.id, tr.title)),
    [p.tracks, likes],
  );

  const visibleTracks = useMemo(() => {
    const source = tracksMode === "liked" ? likedInCatalog : p.tracks;
    const q = tracksFilter.trim().toLowerCase();
    if (!q) return source;
    return source.filter(
      (tr) =>
        tr.title.toLowerCase().includes(q) ||
        tr.artist.toLowerCase().includes(q),
    );
  }, [p.tracks, likedInCatalog, tracksMode, tracksFilter]);

  const handlePlayByIdOrTitle = (id: string, title?: string) => {
    const byId = p.tracks.find((tr) => tr.id === id);
    if (byId) {
      p.onPlayTrack(byId.id);
      return;
    }
    if (title) {
      const norm = title.trim().toLowerCase();
      const byTitle = p.tracks.find((tr) => tr.title.trim().toLowerCase() === norm);
      if (byTitle) {
        p.onPlayTrack(byTitle.id);
        return;
      }
      p.onQuery(title);
    }
  };

  const handlePlayLiked = () => {
    if (likedInCatalog.length === 0) return;
    if (p.onPlayTrackIds) {
      p.onPlayTrackIds(likedInCatalog.map((tr) => tr.id));
    } else {
      p.onPlayTrack(likedInCatalog[0].id);
    }
  };

  const handlePlayDiscovery = () => {
    if (discoveryTracks.length === 0) return;
    if (p.onPlayTrackIds) {
      p.onPlayTrackIds(discoveryTracks.map((tr) => tr.id));
    } else {
      p.onPlayTrack(discoveryTracks[0].id);
    }
  };

  const currentLiked = p.current
    ? Boolean(p.current.liked || isTrackLiked(likes, p.current.id, p.current.title))
    : false;

  const isSearching = Boolean(p.query.trim() && p.searchView);

  const renderPlaylistsSection = (compact = false) => (
    <section className="avm-mh-panel">
      <header className="avm-mh-head">
        <h2>{t("aetherfy.musicHub.myPlaylists")}</h2>
        <span className="avm-mh-create">
          <input
            placeholder={t("aetherfy.musicHub.newPlaylistPlaceholder")}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newName.trim()) {
                p.onCreatePlaylist(newName.trim());
                setNewName("");
              }
            }}
          />
          <button
            type="button"
            className="avm-mh-btn avm-mh-btn--small"
            disabled={!newName.trim()}
            onClick={() => {
              p.onCreatePlaylist(newName.trim());
              setNewName("");
            }}
          >
            <Plus size={13} /> {t("aetherfy.musicHub.create")}
          </button>
        </span>
      </header>
      <input
        ref={coverInput}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file && coverTarget) void p.onSetPlaylistCover?.(coverTarget, file);
        }}
      />
      {p.playlists.length === 0 ? (
        <p className="avm-mh-empty">{t("aetherfy.musicHub.noLocalPlaylist")}</p>
      ) : (
        <div className={`avm-mh-playlists${compact ? " is-compact" : ""}`}>
          {p.playlists.map((pl) => (
            <div key={pl.id} className="avm-mh-pl-item">
              <button type="button" className="avm-mh-pl" onClick={() => p.onOpenPlaylist(pl.id)}>
                <PlaylistCover custom={pl.cover} previews={pl.previews} />
                <strong>{pl.name}</strong>
                <small>
                  {t(pl.count > 1 ? "aetherfy.musicHub.tracksMany" : "aetherfy.musicHub.tracksOne", {
                    count: pl.count,
                  })}
                  {pl.local ? t("aetherfy.musicHub.localSuffix") : ""}
                </small>
              </button>
              {(p.onSetPlaylistCover || p.onDeletePlaylist) && (
                <span className="avm-mh-pl__tools">
                  {p.onSetPlaylistCover && (
                    <>
                      <button
                        type="button"
                        className="avm-mh-pl__tool"
                        title={t("aetherfy.musicHub.chooseCoverTitle")}
                        aria-label={t("aetherfy.musicHub.chooseCoverAria", { name: pl.name })}
                        onClick={(e) => {
                          e.stopPropagation();
                          setCoverTarget(pl.id);
                          coverInput.current?.click();
                        }}
                      >
                        <ImagePlus size={14} />
                      </button>
                      {pl.cover && (
                        <button
                          type="button"
                          className="avm-mh-pl__tool"
                          title={t("aetherfy.musicHub.removeCoverTitle")}
                          aria-label={t("aetherfy.musicHub.removeCoverAria", { name: pl.name })}
                          onClick={(e) => {
                            e.stopPropagation();
                            void p.onSetPlaylistCover?.(pl.id, null);
                          }}
                        >
                          <X size={14} />
                        </button>
                      )}
                    </>
                  )}
                  {p.onDeletePlaylist && (
                    <button
                      type="button"
                      className="avm-mh-pl__tool avm-mh-pl__tool--danger"
                      title={t("aetherfy.vaultTube.removeTitle")}
                      aria-label={`${t("aetherfy.vaultTube.removeTitle")} ${pl.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        p.onDeletePlaylist?.(pl.id, pl.name);
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );

  const renderSubscriptionsSection = () => (
    <section className="avm-mh-panel">
      <header className="avm-mh-head">
        <h2>{t("aetherfy.musicHub.subscriptions")}</h2>
      </header>
      {p.subscriptions.length === 0 ? (
        <p className="avm-mh-empty">{t("aetherfy.musicHub.noSubscription")}</p>
      ) : (
        <div className="avm-mh-subs">
          {p.subscriptions.map((s) => (
            <div key={s.id} className="avm-mh-pl-item">
              <button
                type="button"
                className="avm-mh-sub"
                onClick={() => p.onOpenSubscription(s.id)}
              >
                <span className={`avm-mh-cover${s.cover ? "" : " avm-mh-cover--void"}`}>
                  {s.cover ? (
                    <img src={s.cover} alt="" loading="lazy" draggable={false} />
                  ) : (
                    <Music2 size={26} />
                  )}
                </span>
                <strong>{s.name}</strong>
                <small>
                  {s.kind === "channel"
                    ? t("aetherfy.musicHub.followedChannel")
                    : t("aetherfy.musicHub.followedPlaylist")}
                </small>
              </button>
              {p.onDeleteSubscription && (
                <span className="avm-mh-pl__tools">
                  <button
                    type="button"
                    className="avm-mh-pl__tool avm-mh-pl__tool--danger"
                    title={t("aetherfy.vaultTube.removeTitle")}
                    aria-label={`${t("aetherfy.vaultTube.removeTitle")} ${s.name}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      p.onDeleteSubscription?.(s.id, s.name);
                    }}
                  >
                    <Trash2 size={14} />
                  </button>
                </span>
              )}
            </div>
          ))}
        </div>
      )}
      <form
        className="avm-mh-follow"
        onSubmit={async (e) => {
          e.preventDefault();
          const url = followUrl.trim();
          if (!url || p.following) return;
          const ok = await p.onFollowUrl(url);
          if (ok !== false) setFollowUrl("");
        }}
      >
        <input
          placeholder={t("aetherfy.musicHub.followUrlPlaceholder")}
          value={followUrl}
          onChange={(e) => setFollowUrl(e.target.value)}
        />
        <button
          className="avm-mh-btn avm-mh-btn--small"
          type="submit"
          disabled={!followUrl.trim() || p.following}
        >
          <Plus size={13} /> {p.following ? t("aetherfy.musicHub.adding") : t("aetherfy.musicHub.follow")}
        </button>
      </form>
    </section>
  );

  return (
    <div
      className="avm-mh"
      style={{ ["--mh-cover-rgb" as string]: coverRgb }}
    >
      {/* ── En-tête éditorial + navigation AetherFy ────────────── */}
      <header className="avm-mh-topbar">
        <div className="avm-mh-topbar-left">
          {p.onBack && (
            <button
              type="button"
              className="avm-mh-icon-btn"
              onClick={p.onBack}
              title={p.query.trim() ? t("aetherfy.musicHub.closeSearch") : t("aetherfy.musicHub.backToChoice")}
              aria-label={t("aetherfy.musicHub.back")}
            >
              <ArrowLeft size={16} />
            </button>
          )}
          <div className="avm-mh-greet">
            <div className="avm-mh-brand-row">
              <span className="avm-brand-aetherfy">AetherFy</span>
              <span className="avm-mh-brand-tag">{t("aetherfy.musicHub.titleSuffix")}</span>
              <span className="avm-mh-greet-time">
                {todayMinutes > 0
                  ? t("aetherfy.musicHub.todayListenSummary", { minutes: todayMinutes })
                  : t("aetherfy.musicHub.todayListenNone")}
              </span>
            </div>
            <h1 className="avm-mh-greet-title">{greetingText}</h1>
          </div>
        </div>

        <div className="avm-mh-topbar-right">
          <div className="avm-mh-search-wrap">
            <Search size={14} className="avm-mh-search-ico" />
            <input
              className="avm-mh-search"
              type="search"
              placeholder={t("aetherfy.musicHub.searchPlaceholder")}
              value={p.query}
              onChange={(e) => p.onQuery(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="avm-mh-icon-btn"
            onClick={() => setRailCollapsed((v) => !v)}
            title={
              railCollapsed
                ? t("aetherfy.musicHub.expandRail")
                : t("aetherfy.musicHub.collapseRail")
            }
            aria-label={
              railCollapsed
                ? t("aetherfy.musicHub.expandRail")
                : t("aetherfy.musicHub.collapseRail")
            }
          >
            {railCollapsed ? <PanelRightOpen size={16} /> : <PanelRightClose size={16} />}
          </button>
        </div>
      </header>

      {/* ── Sous-onglets internes AetherFy Musique ──────────────── */}
      <nav className="avm-mh-nav" aria-label={t("aetherfy.musicHub.titleSuffix")}>
        {(
          [
            { id: "home", icon: Home, label: t("aetherfy.musicHub.tabs.home") },
            { id: "tracks", icon: Music2, label: t("aetherfy.musicHub.tabs.tracks") },
            { id: "library", icon: ListMusic, label: t("aetherfy.musicHub.tabs.library") },
            { id: "stats", icon: BarChart3, label: t("aetherfy.musicHub.tabs.stats") },
          ] as const
        ).map(({ id, icon: Icon, label }) => {
          const active = !isSearching && tab === id;
          return (
            <button
              key={id}
              type="button"
              className={`avm-mh-tab avm-motion-tab${active ? " is-active" : ""}`}
              onClick={() => {
                if (isSearching) p.onQuery("");
                setTab(id);
              }}
            >
              {active && <AvmActivePill layoutId="avm-mh-nav-pill" variant="mh" />}
              <Icon size={14} />
              <span>{label}</span>
            </button>
          );
        })}
        <span className="avm-mh-nav-count">
          {t(p.tracks.length > 1 ? "aetherfy.musicHub.tracksMany" : "aetherfy.musicHub.tracksOne", {
            count: p.tracks.length,
          })}
        </span>
      </nav>

      {/* ── Grille principale + Rail droit ─────────────────────── */}
      <div className={`avm-mh-grid${railCollapsed ? " is-rail-collapsed" : ""}`}>
        <div className="avm-mh-main">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={isSearching ? "search" : tab}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0, transition: { duration: 0.09, ease: AVM_EASE } }}
              transition={{ duration: 0.14, ease: AVM_EASE }}
            >
              <AvmRevealStage revealKey={isSearching ? "mh-search" : `mh-${tab}`} sweep={!isSearching}>
                {isSearching ? (
                  p.searchView
                ) : tab === "home" ? (
            <>
              {/* Hero Bento : Carte Lecture en cours + Quick Picks */}
              <div className="avm-mh-bento">
                <section className="avm-mh-stage">
                  {heroTrack?.cover && (
                    <Cover
                      className="avm-mh-stage__bg"
                      src={heroTrack.cover}
                      fallback={heroTrack.coverFallback}
                    />
                  )}
                  <div className="avm-mh-stage__scrim" aria-hidden="true" />
                  <div className="avm-mh-stage__body">
                    <div className="avm-mh-stage__visual">
                      <div
                        className={`avm-mh-vinyl${p.playing && p.current ? " is-spinning" : ""}`}
                        aria-hidden="true"
                      />
                      <div className="avm-mh-stage__cover-wrap">
                        {heroTrack?.cover ? (
                          <Cover
                            className="avm-mh-stage__cover"
                            src={heroTrack.cover}
                            fallback={heroTrack.coverFallback}
                          />
                        ) : (
                          <div className="avm-mh-stage__cover avm-mh-stage__cover--void">
                            <Disc3 size={34} />
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="avm-mh-stage__info">
                      <div className="avm-mh-stage__eyebrow">
                        <span className="avm-mh-kicker">
                          {p.current
                            ? t("aetherfy.musicHub.nowPlayingLabel")
                            : t("aetherfy.musicHub.kicker")}
                        </span>
                        {p.current && <Equalizer paused={!p.playing} />}
                      </div>

                      {p.current ? (
                        <>
                          <h2 className="avm-mh-stage__title">{p.current.title}</h2>
                          <p className="avm-mh-stage__artist">
                            {p.current.artist || t("aetherfy.music.artistFallback")}
                          </p>

                          <MusicStageProgress
                            external={p.progress}
                            onSeek={p.onSeek}
                            label={t("aetherfy.musicHub.nowPlayingLabel")}
                          />

                          <div className="avm-mh-stage__controls">
                            <button
                              type="button"
                              className={`avm-mh-ctrl${p.shuffleActive ? " is-on" : ""}`}
                              onClick={p.onShuffle}
                              title={t("aetherfy.musicHub.shuffleAria")}
                              aria-label={t("aetherfy.musicHub.shuffleAria")}
                            >
                              <Shuffle size={15} />
                            </button>
                            <button
                              type="button"
                              className="avm-mh-ctrl"
                              onClick={p.onPrev}
                              title={t("aetherfy.musicHub.previousAria")}
                              aria-label={t("aetherfy.musicHub.previousAria")}
                            >
                              <SkipBack size={16} />
                            </button>
                            <button
                              type="button"
                              className="avm-mh-play-main"
                              onClick={p.onTogglePlay}
                              aria-label={t("aetherfy.musicHub.playPauseAria")}
                            >
                              {p.playing ? (
                                <Pause size={18} fill="currentColor" />
                              ) : (
                                <Play size={18} fill="currentColor" />
                              )}
                            </button>
                            <button
                              type="button"
                              className="avm-mh-ctrl"
                              onClick={p.onNext}
                              title={t("aetherfy.musicHub.nextAria")}
                              aria-label={t("aetherfy.musicHub.nextAria")}
                            >
                              <SkipForward size={16} />
                            </button>
                            <button
                              type="button"
                              className={`avm-mh-ctrl${currentLiked ? " is-liked" : ""}`}
                              onClick={() => p.current && p.onToggleLike(p.current.id, p.current)}
                              title={
                                currentLiked
                                  ? t("aetherfy.musicHub.unlikeTitle")
                                  : t("aetherfy.musicHub.likeTitle")
                              }
                              aria-label={
                                currentLiked
                                  ? t("aetherfy.musicHub.unlikeTitle")
                                  : t("aetherfy.musicHub.likeTitle")
                              }
                            >
                              <Heart size={15} fill={currentLiked ? "currentColor" : "none"} />
                            </button>
                            {p.onOpenFullscreen && (
                              <button
                                type="button"
                                className="avm-mh-ctrl"
                                onClick={p.onOpenFullscreen}
                                title={t("aetherfy.musicHub.infoOpenFullscreen")}
                                aria-label={t("aetherfy.musicHub.infoOpenFullscreen")}
                              >
                                <Maximize2 size={15} />
                              </button>
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          <h2 className="avm-mh-stage__title">{t("aetherfy.musicHub.idleHeroTitle")}</h2>
                          <p className="avm-mh-stage__artist">{t("aetherfy.musicHub.idleHeroHint")}</p>
                          <div className="avm-mh-stage__controls">
                            <button
                              type="button"
                              className="avm-mh-btn avm-mh-btn--primary"
                              onClick={p.onPlayAll}
                              disabled={p.tracks.length === 0}
                            >
                              <Play size={14} fill="currentColor" /> {t("aetherfy.musicHub.listen")}
                            </button>
                            <button
                              type="button"
                              className="avm-mh-btn"
                              onClick={p.onShuffle}
                              disabled={p.tracks.length === 0}
                            >
                              <Shuffle size={14} /> {t("aetherfy.musicHub.shuffle")}
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </section>

                {/* Quick Picks */}
                <section className="avm-mh-panel avm-mh-picks">
                  <header className="avm-mh-head">
                    <h2>{t("aetherfy.musicHub.quickPicks")}</h2>
                  </header>
                  {quickPicks.length === 0 ? (
                    <p className="avm-mh-empty">{t("aetherfy.musicHub.quickPicksEmpty")}</p>
                  ) : (
                    <ul className="avm-mh-picks-list">
                      {quickPicks.map((tr) => {
                        const liked = Boolean(
                          tr.liked || isTrackLiked(likes, tr.id, tr.title),
                        );
                        return (
                          <li key={tr.id} className="avm-mh-pick-row">
                            <button
                              type="button"
                              className="avm-mh-pick-btn"
                              onClick={() => p.onPlayTrack(tr.id)}
                            >
                              <span className="avm-mh-pick-thumb">
                                {tr.cover ? (
                                  <Cover src={tr.cover} fallback={tr.coverFallback} />
                                ) : (
                                  <Music2 size={14} />
                                )}
                                <span className="avm-mh-pick-play">
                                  <Play size={12} fill="currentColor" />
                                </span>
                              </span>
                              <span className="avm-mh-pick-meta">
                                <strong>{tr.title}</strong>
                                <small>{tr.artist}</small>
                              </span>
                            </button>
                            <button
                              type="button"
                              className={`avm-mh-heart${liked ? " is-liked" : ""}`}
                              onClick={() => p.onToggleLike(tr.id, tr)}
                              title={
                                liked
                                  ? t("aetherfy.musicHub.unlikeTitle")
                                  : t("aetherfy.musicHub.likeTitle")
                              }
                            >
                              <Heart size={13} fill={liked ? "currentColor" : "none"} />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </section>
              </div>

              {/* Made For You */}
              <section className="avm-mh-section">
                <header className="avm-mh-head">
                  <h2>{t("aetherfy.musicHub.madeForYou")}</h2>
                </header>
                <div className="avm-mh-mixes">
                  <button
                    type="button"
                    className="avm-mh-mix avm-mh-mix--accent"
                    onClick={p.onShuffle}
                    disabled={p.tracks.length === 0}
                  >
                    <span className="avm-mh-mix__ico"><Shuffle size={18} /></span>
                    <strong>{t("aetherfy.musicHub.mixShuffleTitle")}</strong>
                    <small>{t("aetherfy.musicHub.mixShuffleSub")}</small>
                  </button>

                  <button
                    type="button"
                    className="avm-mh-mix avm-mh-mix--rose"
                    onClick={handlePlayLiked}
                    disabled={likedInCatalog.length === 0}
                  >
                    <span className="avm-mh-mix__ico"><Heart size={18} /></span>
                    <strong>{t("aetherfy.musicHub.mixLikedTitle")}</strong>
                    <small>
                      {t("aetherfy.musicHub.mixLikedSub", { count: likedInCatalog.length })}
                    </small>
                  </button>

                  <button
                    type="button"
                    className="avm-mh-mix avm-mh-mix--teal"
                    onClick={handlePlayDiscovery}
                    disabled={discoveryTracks.length === 0}
                  >
                    <span className="avm-mh-mix__ico"><Compass size={18} /></span>
                    <strong>{t("aetherfy.musicHub.mixDiscoveryTitle")}</strong>
                    <small>{t("aetherfy.musicHub.mixDiscoverySub")}</small>
                  </button>

                  <button
                    type="button"
                    className="avm-mh-mix avm-mh-mix--amber"
                    onClick={p.onPlayAll}
                    disabled={p.tracks.length === 0}
                  >
                    <span className="avm-mh-mix__ico"><Sparkles size={18} /></span>
                    <strong>{t("aetherfy.musicHub.mixRecentTitle")}</strong>
                    <small>{t("aetherfy.musicHub.mixRecentSub")}</small>
                  </button>
                </div>
              </section>

              {/* Écoutés récemment */}
              <section className="avm-mh-panel">
                <header className="avm-mh-head">
                  <h2>{t("aetherfy.musicHub.recentlyPlayed")}</h2>
                  <div className="avm-mh-pills" role="tablist">
                    {RECENT_RANGES.map((r) => (
                      <button
                        key={r}
                        type="button"
                        role="tab"
                        aria-selected={recentRange === r}
                        className={`avm-mh-pill${recentRange === r ? " is-active" : ""}`}
                        onClick={() => setRecentRange(r)}
                      >
                        {t(`aetherfy.musicHub.ranges.${r}`)}
                      </button>
                    ))}
                  </div>
                </header>
                {recentPlays.length === 0 ? (
                  <p className="avm-mh-empty">{t("aetherfy.musicHub.recentlyPlayedEmpty")}</p>
                ) : (
                  <div className="avm-mh-recent-grid">
                    {recentPlays.slice(0, 8).map((entry) => (
                      <button
                        key={`${entry.id}-${entry.playedAt}`}
                        type="button"
                        className="avm-mh-recent-card"
                        onClick={() => handlePlayByIdOrTitle(entry.id, entry.title)}
                      >
                        <div className="avm-mh-recent-cover">
                          {entry.cover ? (
                            <img src={entry.cover} alt="" loading="lazy" draggable={false} />
                          ) : (
                            <Music2 size={22} />
                          )}
                          <span className="avm-mh-recent-play">
                            <Play size={14} fill="currentColor" />
                          </span>
                        </div>
                        <strong>{entry.title}</strong>
                        <small>{entry.artist}</small>
                      </button>
                    ))}
                  </div>
                )}
              </section>

              {renderPlaylistsSection(true)}
              {renderSubscriptionsSection()}
            </>
          ) : tab === "tracks" ? (
            <section className="avm-mh-panel">
              <header className="avm-mh-head avm-mh-tracks-head">
                <div className="avm-mh-pills">
                  <button
                    type="button"
                    className={`avm-mh-pill${tracksMode === "all" ? " is-active" : ""}`}
                    onClick={() => setTracksMode("all")}
                  >
                    {t("aetherfy.musicHub.tracksFilterAll", { count: p.tracks.length })}
                  </button>
                  <button
                    type="button"
                    className={`avm-mh-pill${tracksMode === "liked" ? " is-active" : ""}`}
                    onClick={() => setTracksMode("liked")}
                  >
                    {t("aetherfy.musicHub.tracksFilterLiked", { count: likedInCatalog.length })}
                  </button>
                </div>
                <div className="avm-mh-tracks-tools">
                  <input
                    className="avm-mh-inline-search"
                    type="search"
                    placeholder={t("aetherfy.musicHub.tracksSearchFilter")}
                    value={tracksFilter}
                    onChange={(e) => setTracksFilter(e.target.value)}
                  />
                  <button
                    type="button"
                    className="avm-mh-btn avm-mh-btn--small"
                    onClick={tracksMode === "liked" ? handlePlayLiked : p.onPlayAll}
                    disabled={visibleTracks.length === 0}
                  >
                    <Play size={12} fill="currentColor" /> {t("aetherfy.musicHub.listen")}
                  </button>
                </div>
              </header>

              {visibleTracks.length === 0 ? (
                <p className="avm-mh-empty">{t("aetherfy.musicHub.tracksEmptyFiltered")}</p>
              ) : (
                <>
                  <ul className="avm-mh-track-table">
                    {visibleTracks.slice(0, tracksLimit).map((tr, i) => {
                      const isCur = p.current?.id === tr.id;
                      const liked = Boolean(tr.liked || isTrackLiked(likes, tr.id, tr.title));
                      return (
                        <li key={tr.id} className={`avm-mh-track-row${isCur ? " is-current" : ""}`}>
                          <button
                            type="button"
                            className="avm-mh-track-row-main"
                            onClick={() => p.onPlayTrack(tr.id)}
                          >
                            <span className="avm-mh-track-idx">
                              {isCur && p.playing ? <Equalizer /> : i + 1}
                            </span>
                            <span className="avm-mh-track-art">
                              {tr.cover ? (
                                <Cover src={tr.cover} fallback={tr.coverFallback} />
                              ) : (
                                <Music2 size={14} />
                              )}
                            </span>
                            <span className="avm-mh-track-meta">
                              <strong>{tr.title}</strong>
                              <small>{tr.artist}</small>
                            </span>
                          </button>
                          <span className="avm-mh-track__time">{tr.duration || "—"}</span>
                          <button
                            type="button"
                            className={`avm-mh-heart${liked ? " is-liked" : ""}`}
                            onClick={() => p.onToggleLike(tr.id, tr)}
                            title={
                              liked
                                ? t("aetherfy.musicHub.unlikeTitle")
                                : t("aetherfy.musicHub.likeTitle")
                            }
                          >
                            <Heart size={14} fill={liked ? "currentColor" : "none"} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  {visibleTracks.length > tracksLimit && (
                    <div className="avm-mh-show-more">
                      <button
                        type="button"
                        className="avm-mh-btn avm-mh-btn--small"
                        onClick={() => setTracksLimit((n) => n + TRACKS_PAGE_SIZE)}
                      >
                        {t("aetherfy.channelPlaylist.showMore", {
                          count: visibleTracks.length - tracksLimit,
                        })}
                      </button>
                    </div>
                  )}
                </>
              )}
            </section>
          ) : tab === "library" ? (
            <>
              {renderPlaylistsSection(false)}
              {renderSubscriptionsSection()}
            </>
          ) : (
            <MusicStatsView
              plays={plays}
              onPlayTrackId={handlePlayByIdOrTitle}
              onSearchArtist={(artist) => p.onQuery(artist)}
            />
          )}
              </AvmRevealStage>
            </motion.div>
          </AnimatePresence>
        </div>

        {/* ── Rail latéral : File | Paroles LRCLIB | Infos ──────── */}
        {!railCollapsed && (
          <aside className="avm-mh-rail">
            <section className="avm-mh-panel avm-mh-rail-box">
              <div className="avm-mh-rail-tabs" role="tablist">
                {(
                  [
                    { id: "queue", icon: ListMusic, label: t("aetherfy.musicHub.railTabs.queue") },
                    { id: "lyrics", icon: Mic2, label: t("aetherfy.musicHub.railTabs.lyrics") },
                    { id: "info", icon: Clock, label: t("aetherfy.musicHub.railTabs.info") },
                  ] as const
                ).map(({ id, icon: Icon, label }) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={railTab === id}
                    className={`avm-mh-rail-tab${railTab === id ? " is-active" : ""}`}
                    onClick={() => setRailTab(id)}
                  >
                    <Icon size={13} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>

              {railTab === "queue" && (
                <div className="avm-mh-rail-pane">
                  {p.queue && p.queue.length > 0 ? (
                    <>
                      <header className="avm-mh-head">
                        <h2>{t("aetherfy.musicHub.upNext")}</h2>
                      </header>
                      <ul className="avm-mh-queue">
                        {p.queue.slice(0, 8).map((tr) => (
                          <li key={tr.id}>
                            <button
                              type="button"
                              className="avm-mh-queue__row"
                              onClick={() => p.onPlayTrack(tr.id)}
                            >
                              {tr.cover ? (
                                <Cover src={tr.cover} fallback={tr.coverFallback} />
                              ) : (
                                <span className="avm-mh-queue__void">
                                  <Music2 size={12} />
                                </span>
                              )}
                              <span>
                                <strong>{tr.title}</strong>
                                <small>{tr.artist}</small>
                              </span>
                              <span className="avm-mh-track__time">{tr.duration}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p className="avm-mh-empty">{t("aetherfy.musicHub.nothingPlaying")}</p>
                  )}
                </div>
              )}

              {railTab === "lyrics" && (
                <div className="avm-mh-rail-pane avm-mh-rail-lyrics">
                  <MusicRailLyrics
                    title={p.current?.title}
                    artist={p.current?.artist}
                    external={p.progress}
                    onSeek={p.onSeek}
                  />
                </div>
              )}

              {railTab === "info" && (
                <div className="avm-mh-rail-pane">
                  {p.current ? (
                    <div className="avm-mh-info-card">
                      {p.current.cover ? (
                        <Cover
                          className="avm-mh-now__cover"
                          src={p.current.cover}
                          fallback={p.current.coverFallback}
                        />
                      ) : (
                        <div className="avm-mh-now__cover avm-mh-now__cover--void">
                          <Music2 size={28} />
                        </div>
                      )}
                      <h3 className="avm-mh-info-heading">
                        {t("aetherfy.musicHub.infoSectionTitle")}
                      </h3>
                      <dl className="avm-mh-info-dl">
                        <div>
                          <dt>{t("aetherfy.musicHub.infoArtistLabel")}</dt>
                          <dd>{p.current.artist || t("aetherfy.music.artistFallback")}</dd>
                        </div>
                        <div>
                          <dt>{t("aetherfy.musicHub.infoDurationLabel")}</dt>
                          <dd>
                            <MusicInfoDuration
                              externalDuration={p.progress?.duration}
                              fallback={p.current.duration}
                            />
                          </dd>
                        </div>
                        <div>
                          <dt>{t("aetherfy.musicHub.infoStatusLabel")}</dt>
                          <dd>
                            {p.playing
                              ? t("aetherfy.musicHub.infoStatusPlaying")
                              : t("aetherfy.musicHub.infoStatusPaused")}
                          </dd>
                        </div>
                      </dl>
                      {p.onOpenFullscreen && (
                        <button
                          type="button"
                          className="avm-mh-btn avm-mh-btn--primary avm-mh-btn--full"
                          onClick={p.onOpenFullscreen}
                        >
                          <Maximize2 size={14} /> {t("aetherfy.musicHub.infoOpenFullscreen")}
                        </button>
                      )}
                    </div>
                  ) : (
                    <p className="avm-mh-empty">{t("aetherfy.musicHub.nothingPlaying")}</p>
                  )}
                </div>
              )}
            </section>

            {topArtists.length > 0 && (
              <section className="avm-mh-panel">
                <header className="avm-mh-head">
                  <h2>{t("aetherfy.musicHub.topArtists")}</h2>
                  <span className="avm-mh-head__hint">{t("aetherfy.musicHub.fromYourTracks")}</span>
                </header>
                <ul className="avm-mh-toplist">
                  {topArtists.map((a) => {
                    const art = artistArt[a.name] ?? artistArtCache.get(a.name) ?? null;
                    return (
                      <li key={a.name}>
                        <button
                          type="button"
                          className="avm-mh-toprow"
                          title={t("aetherfy.musicHub.searchArtistTitle", { name: a.name })}
                          onClick={() => p.onQuery(a.name)}
                        >
                          {art ? (
                            <img src={art} alt="" loading="lazy" />
                          ) : a.cover ? (
                            <Cover src={a.cover} fallback={null} />
                          ) : (
                            <span className="avm-mh-toprow__void">
                              <Music2 size={16} />
                            </span>
                          )}
                          <span>
                            <strong>{a.name}</strong>
                            <small>
                              {t(
                                a.count > 1
                                  ? "aetherfy.musicHub.tracksMany"
                                  : "aetherfy.musicHub.tracksOne",
                                { count: a.count },
                              )}
                            </small>
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
