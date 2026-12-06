import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ListVideo,
  Music,
  Play,
  Plus,
  Radio,
  Search,
  Trash2,
  UserCircle2,
  Video,
} from "lucide-react";
import { Button } from "@aethervault/ui-kit";
import {
  vaultTubeApi,
  watchUrl,
  type PlaybackMode,
  type SearchResult,
  type UserPlaylist,
  type VaultTubeSubscription,
  type VaultTubeVideo,
} from "../features/vaulttube/api";
import { usePlayerCore } from "../player/PlayerContext";
import { useActiveProfile } from "../profile/ActiveProfileContext";
import { toggleMusicLike } from "../features/aetherfy/musicStats";
import { MusicSearchView } from "../features/music/MusicSearchView";
import { addSubscriptionInMode, followedPlaylistIds } from "../features/vaulttube/followMode";
import { artistFromChannel } from "../features/vaulttube/artist";
import { squareJpegDataUrl } from "../features/music/coverImage";
import { formatDuration } from "./VaultTubeVideoGrid";
import { VaultTubePlaylistPicker, type PickableVideo } from "../components/VaultTubePlaylistPicker";
import { useI18n } from "../i18n";
import "./pages.css";
import { ModernPageHeader } from "../components/ModernPageHeader";
import "../features/aetherfy/aetherfy-modern.css";
// 0.8.0 — AetherFy Musique : interface premium (panneaux de verre).
import {
  MusicHub,
  type MusicPlaylist,
  type MusicSubscription,
  type MusicTrack,
} from "../features/aetherfy/MusicHub";
import "../features/aetherfy/musicHub.css";

const inputStyle: CSSProperties = {
  flex: 1,
  background: "#131318",
  border: "1px solid #2a2a32",
  borderRadius: 8,
  color: "#e8e8ec",
  padding: "9px 12px",
  fontSize: 13,
  outline: "none",
};

const SOURCE_COLORS: Record<string, string> = {
  youtube: "#ff4d6d",
  dailymotion: "#00aaff",
  vimeo: "#1ab7ea",
  peertube: "#f1680d",
  generic: "#9a9aa3",
};

function SourceBadge({ source }: { source?: string }) {
  const s = source ?? "youtube";
  const c = SOURCE_COLORS[s] ?? "#9a9aa3";
  return (
    <span
      style={{
        display: "inline-block",
        padding: "1px 6px",
        borderRadius: 4,
        fontSize: 9,
        fontWeight: 700,
        textTransform: "uppercase",
        letterSpacing: 0.4,
        background: `${c}22`,
        color: c,
        border: `1px solid ${c}55`,
      }}
    >
      {s}
    </span>
  );
}

/** Badge indiquant le mode de lecture d'une carte (musique / vidéo). */
function ModeBadge({ mode }: { mode?: string }) {
  const { t } = useI18n();
  const audio = mode === "audio";
  return (
    <span
      title={audio ? t("aetherfy.vaultTube.modeMusicTitle") : t("aetherfy.vaultTube.modeVideoTitle")}
      style={{
        position: "absolute",
        top: 6,
        right: 6,
        display: "inline-flex",
        alignItems: "center",
        gap: 4,
        padding: "2px 7px",
        borderRadius: 4,
        fontSize: 9,
        fontWeight: 700,
        textTransform: "uppercase",
        letterSpacing: 0.4,
        background: audio ? "rgba(29,185,84,.20)" : "rgba(124,92,255,.20)",
        color: audio ? "#1db954" : "#c4b5ff",
        border: `1px solid ${audio ? "rgba(29,185,84,.45)" : "rgba(124,92,255,.45)"}`,
      }}
    >
      {audio ? <Music size={10} /> : <Video size={10} />}
      {audio ? t("aetherfy.vaultTube.modeMusicBadge") : t("aetherfy.vaultTube.modeVideoBadge")}
    </span>
  );
}

/** Carte carrée façon Spotify : vignette 1:1, badges source/mode,
bouton play rond et bascule de mode au survol. */
function AetherCard({
  title,
  subtitle,
  image,
  source,
  mode,
  onOpen,
  onPlayAll,
  onToggleMode,
  onRemove,
}: {
  title: string;
  subtitle: string;
  image: string | null;
  source?: string;
  mode?: string;
  onOpen: () => void;
  onPlayAll?: () => void;
  onToggleMode?: () => void;
  onRemove?: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      className="avm-af-card"
      onClick={onOpen}
      style={{
        background: "#181818",
        borderRadius: 8,
        padding: 12,
        cursor: "pointer",
        transition: "background .2s ease",
      }}
      onMouseEnter={(e) => (e.currentTarget.style.background = "#242424")}
      onMouseLeave={(e) => (e.currentTarget.style.background = "#181818")}
    >
      <div
        style={{
          position: "relative",
          aspectRatio: "1/1",
          borderRadius: 6,
          overflow: "hidden",
          background: "#000",
          marginBottom: 10,
        }}
      >
        {image ? (
          <img
            src={image}
            alt=""
            loading="lazy"
            style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
          />
        ) : (
          <div
            style={{
              width: "100%",
              height: "100%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: "linear-gradient(135deg, #241b4d, #12101c)",
            }}
          >
            <ListVideo size={44} style={{ opacity: 0.5 }} />
          </div>
        )}
        {source && (
          <span style={{ position: "absolute", top: 6, left: 6 }}>
            <SourceBadge source={source} />
          </span>
        )}
        {onRemove && (
          <button
            className="avm-af-card__remove"
            title={t("aetherfy.vaultTube.removeTitle")}
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            style={{
              position: "absolute",
              top: 6,
              right: 6,
              width: 28,
              height: 28,
              borderRadius: "50%",
              background: "rgba(0,0,0,.78)",
              border: "1px solid rgba(255,255,255,.22)",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              opacity: 0,
              transition: "opacity .15s ease, background .15s ease",
              zIndex: 2,
            }}
            onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(220,38,38,.85)")}
            onMouseLeave={(e) => (e.currentTarget.style.background = "rgba(0,0,0,.78)")}
          >
            <Trash2 size={13} />
          </button>
        )}
        {mode && <ModeBadge mode={mode} />}
        {onToggleMode && (
          <button
            className="avm-af-card__mode"
            title={mode === "audio" ? t("aetherfy.vaultTube.switchToVideoTitle") : t("aetherfy.vaultTube.switchToMusicTitle")}
            onClick={(e) => {
              e.stopPropagation();
              onToggleMode();
            }}
            style={{
              position: "absolute",
              left: 8,
              bottom: 8,
              width: 34,
              height: 34,
              borderRadius: "50%",
              background: "rgba(0,0,0,.78)",
              border: "1px solid rgba(255,255,255,.22)",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              opacity: 0,
              transition: "opacity .15s ease",
              zIndex: 2,
            }}
          >
            {mode === "audio" ? <Video size={15} /> : <Music size={15} />}
          </button>
        )}
        {onPlayAll && (
          <button
            className="avm-af-card__play"
            title={t("aetherfy.vaultTube.playAllTitle")}
            onClick={(e) => {
              e.stopPropagation();
              onPlayAll();
            }}
            style={{
              position: "absolute",
              right: 8,
              bottom: 8,
              width: 42,
              height: 42,
              borderRadius: "50%",
              background: "var(--color-accent, #7c5cff)",
              border: "none",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              opacity: 0,
              transform: "translateY(6px)",
              transition: "opacity .15s ease, transform .15s ease",
              boxShadow: "0 4px 12px rgba(0,0,0,.5)",
            }}
          >
            <Play size={18} fill="#fff" color="#fff" />
          </button>
        )}
      </div>
      <div
        style={{
          fontWeight: 700,
          fontSize: 14,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {title}
      </div>
      <div
        style={{
          fontSize: 12,
          color: "var(--color-text-muted, #9a9aa3)",
          marginTop: 3,
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {subtitle}
      </div>
    </div>
  );
}

const gridStyle: CSSProperties = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))",
  gap: 16,
};

const sectionTitle: CSSProperties = {
  fontSize: 20,
  fontWeight: 800,
  margin: "26px 0 14px",
};

/**
FONCTIONNALITÉ (refonte UI AetherFy, Phase 1 — séparation navigation) :
`defaultMode` filtre l'affichage sur les chaînes/playlists de ce mode
(`sub.mode`/`p.mode`, déjà stocké par élément — aucun changement
backend nécessaire). `undefined` = comportement d'origine, tout
confondu (route `/vaulttube` historique, conservée pour compatibilité
des liens existants). Voir `router.tsx` (`/vaulttube/video`,
`/vaulttube/music`) et `layout/Sidebar.tsx` pour les deux nouvelles
entrées de navigation.
0.8.0 : le mode "audio" rend désormais le hub premium `MusicHub`
(panneaux de verre, héro, rail « lecture en cours ») ; les modes
"video" et mixte conservent EXACTEMENT l'ancien rendu.
*/
export interface VaultTubePageProps {
  defaultMode?: PlaybackMode;
}

/** 0.8.0 — resserre toute source vers l'union attendue par MusicHub. */
function toMusicSource(source: string): "youtube" | "dailymotion" {
  return source === "dailymotion" ? "dailymotion" : "youtube";
}

/** 0.8.0 — devine l'artiste depuis un titre « Artiste - Titre » (les
playlists musicales multi-artistes ne stockent pas le canal par
vidéo ; `channel` contient alors le propriétaire de la playlist,
ex. « Spectglack S »). Gère les préfixes type « RÉACTION | Artiste - … ». */
function guessArtist(title: string, fallback: string): string {
  const afterPipe = title.includes("|") ? title.slice(title.lastIndexOf("|") + 1) : title;
  const m = afterPipe.match(/^\s*(.+?)\s+[-–—]\s+/);
  const candidate = (m?.[1] ?? "").trim();
  if (candidate.length >= 2 && candidate.length <= 60) return candidate;
  return fallback;
}

/** 0.8.0 — pochettes HD : CDN image YouTube (maxres 1280×720, repli
hqdefault 480×360 si maxres n'existe pas pour la vidéo). */
function youtubeCovers(
  source: string,
  youtubeId: string | null,
  stored: string | null
): { cover: string | null; coverFallback: string | null } {
  if (source !== "youtube" || !youtubeId) return { cover: stored, coverFallback: null };
  return {
    cover: `https://i.ytimg.com/vi/${youtubeId}/maxresdefault.jpg`,
    coverFallback: `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`,
  };
}

// Cache SWR léger en mémoire pour affichage instantané lors du retour sur AetherFy
const vaultTubeCache: {
  subscriptions: VaultTubeSubscription[];
  userPlaylists: UserPlaylist[];
  audioVideos: VaultTubeVideo[];
} = {
  subscriptions: [],
  userPlaylists: [],
  audioVideos: [],
};

/** 0.4.0 — AetherFy : hub multi-sources façon Spotify (YouTube,
Dailymotion, Vimeo, PeerTube) — abonnements, playlists locales avec
mode musique/vidéo, recherche unifiée, lecture en un clic. */
export function VaultTubePage({ defaultMode }: VaultTubePageProps) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { activeProfile } = useActiveProfile();
  const {
    playQueue,
    currentMedia,
    isPlaying,
    duration,
    shuffleEnabled,
    seek,
    openImmersive,
    togglePlay,
    playNext,
    playPrevious,
  } = usePlayerCore();
  const [subscriptions, setSubscriptions] = useState<VaultTubeSubscription[]>(
    () => vaultTubeCache.subscriptions
  );
  const [userPlaylists, setUserPlaylists] = useState<UserPlaylist[]>(
    () => vaultTubeCache.userPlaylists
  );
  const [newUrl, setNewUrl] = useState("");
  const [newPlaylist, setNewPlaylist] = useState("");
  // Une playlist est créée dans l'espace de la page (Musique ou Vidéo) : plus de choix.
  const newPlaylistMode: PlaybackMode = defaultMode ?? "video";
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [searchQuery, setSearchQueryState] = useState(() =>
    defaultMode === "audio" ? (searchParams.get("q") ?? "") : ""
  );
  const setSearchQuery = useCallback(
    (next: string) => {
      setSearchQueryState(next);
      if (defaultMode !== "audio") return;
      const trimmed = next.trim();
      setSearchParams(
        (prev) => {
          const updated = new URLSearchParams(prev);
          if (trimmed) updated.set("q", next);
          else updated.delete("q");
          return updated;
        },
        { replace: true }
      );
    },
    [defaultMode, setSearchParams]
  );
  const [searchSource, setSearchSource] = useState<"all" | "youtube" | "dailymotion">("all");
  const [searchResults, setSearchResults] = useState<SearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [busyUrl, setBusyUrl] = useState<string | null>(null);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);
  // 0.8.0 — vidéos des abonnements musicaux (liste principale du hub).
  const [audioVideos, setAudioVideos] = useState<VaultTubeVideo[]>(
    () => vaultTubeCache.audioVideos
  );

  const refresh = useCallback(() => {
    vaultTubeApi
      .listSubscriptions()
      .then((list) => {
        vaultTubeCache.subscriptions = list;
        setSubscriptions(list);
      })
      .catch(() => setSubscriptions([]));
    vaultTubeApi
      .listUserPlaylists()
      .then((list) => {
        vaultTubeCache.userPlaylists = list;
        setUserPlaylists(list);
      })
      .catch(() => setUserPlaylists([]));
  }, []);

  // FONCTIONNALITÉ (Phase 1) : pré-filtrage local sur `mode` — les
  // données ne changent pas, seul l'affichage est restreint.
  const visibleSubscriptions = useMemo(
    () => (defaultMode ? subscriptions.filter((s) => s.mode === defaultMode) : subscriptions),
    [subscriptions, defaultMode]
  );
  const visibleUserPlaylists = useMemo(
    () => (defaultMode ? userPlaylists.filter((p) => p.mode === defaultMode) : userPlaylists),
    [userPlaylists, defaultMode]
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  // 0.8.0 — charge les vidéos des abonnements du mode audio uniquement.
  useEffect(() => {
    if (defaultMode !== "audio") return;
    let alive = true;
    const subs = subscriptions.filter((s) => s.mode === "audio");
    if (subs.length === 0) {
      vaultTubeCache.audioVideos = [];
      setAudioVideos([]);
      return;
    }
    Promise.all(subs.map((s) => vaultTubeApi.listVideos(s.id).catch(() => [] as VaultTubeVideo[])))
      .then((lists) => {
        if (!alive) return;
        const flat = lists.flat();
        vaultTubeCache.audioVideos = flat;
        setAudioVideos(flat);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [subscriptions, defaultMode]);

  // Recherche debounced multi-sources
  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    // Mode musique : la recherche est faite par la page de résultats
    // (MusicSearchView, classée par catégories) — pas de recherche en double ici.
    if (defaultMode === "audio") {
      setSearchResults(null);
      return;
    }
    searchTimer.current = setTimeout(() => {
      setSearching(true);
      vaultTubeApi
        .search(q, searchSource)
        .then(setSearchResults)
        .catch(() => setSearchResults([]))
        .finally(() => setSearching(false));
    }, 500);
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
  }, [searchQuery, searchSource, defaultMode]);

  const handleAdd = async () => {
    const url = newUrl.trim();
    if (!url || adding) return;
    setAdding(true);
    setError(null);
    try {
      await addSubscriptionInMode(url, defaultMode);
      setNewUrl("");
      refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setAdding(false);
    }
  };

  // 0.8.0 — suivi par URL fourni directement par le hub musique.
  // 0.7.9 : l'abonnement est créé DANS le mode de la page (audio pour Musique) —
  // sinon une playlist YouTube ordinaire restait en mode vidéo et n'apparaissait
  // jamais dans « Abonnements ». Renvoie `false` en cas d'échec.
  const handleFollowUrl = async (url: string): Promise<boolean> => {
    setAdding(true);
    setError(null);
    try {
      await addSubscriptionInMode(url, defaultMode);
      refresh();
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setAdding(false);
    }
  };

  // Image d'une playlist locale : `file` = nouvelle image (recadrée en carré), `null` = la retirer.
  const handleSetPlaylistCover = async (id: string, file: File | null) => {
    try {
      const image = file ? await squareJpegDataUrl(file) : null;
      await vaultTubeApi.setUserPlaylistCover(Number(id), image);
      vaultTubeApi.listUserPlaylists().then(setUserPlaylists).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCreatePlaylist = async () => {
    const name = newPlaylist.trim();
    if (!name) return;
    await vaultTubeApi.createUserPlaylist(name, newPlaylistMode);
    setNewPlaylist("");
    refresh();
  };

  const handleRefresh = async (id: number) => {
    setBusyId(id);
    try {
      await vaultTubeApi.refreshSubscription(id);
      refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (id: number) => {
    if (!window.confirm(t("aetherfy.vaultTube.confirmDeleteSub"))) return;
    await vaultTubeApi.removeSubscription(id);
    refresh();
  };

  const handleDeletePlaylistFromGrid = async (id: number, name: string) => {
    if (!window.confirm(t("aetherfy.vaultTube.confirmDeletePlaylist", { name }))) return;
    await vaultTubeApi.deleteUserPlaylist(id);
    refresh();
  };

  // Lecture « Tout lire » façon Spotify
  const handlePlayAllSub = async (sub: VaultTubeSubscription) => {
    const vids = await vaultTubeApi.listVideos(sub.id);
    if (vids.length === 0) return;
    playQueue(
      vids.map((v, i) => ({
        id: v.id || i + 1,
        title: v.title,
        path: watchUrl(v.source, v.youtube_id),
        libraryId: -1,
        mode: sub.mode,
        thumbnail:
          v.thumbnail_url ??
          (v.source === "youtube" ? `https://i.ytimg.com/vi/${v.youtube_id}/hqdefault.jpg` : undefined),
        youtubeId: v.source === "youtube" ? v.youtube_id : undefined,
        channel: artistFromChannel(v.channel) ?? artistFromChannel(sub.name) ?? sub.name,
      })),
      0
    );
  };

  const handlePlayAllPlaylist = async (p: UserPlaylist) => {
    const items = await vaultTubeApi.listUserPlaylistItems(p.id);
    if (items.length === 0) return;
    playQueue(
      items.map((it, i) => ({
        id: it.id || i + 1,
        title: it.title,
        path: watchUrl(it.source, it.youtube_id),
        libraryId: -1,
        mode: p.mode,
        thumbnail:
          it.thumbnail_url ??
          (it.source === "youtube" ? `https://i.ytimg.com/vi/${it.youtube_id}/hqdefault.jpg` : undefined),
        youtubeId: it.source === "youtube" ? it.youtube_id : undefined,
        channel: artistFromChannel(it.channel) ?? it.channel ?? undefined,
      })),
      0
    );
  };

  const handleSearchPlayVideo = (r: SearchResult) => {
    playQueue([{ id: 0, title: r.title, path: r.url, libraryId: -1, mode: "video" }], 0);
  };

  const handleSearchFollow = async (r: SearchResult) => {
    setBusyUrl(r.url);
    setError(null);
    try {
      await addSubscriptionInMode(r.url, defaultMode);
      refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusyUrl(null);
    }
  };

  const handleSearchPreviewPlaylist = (r: SearchResult) => {
    const m = r.url.match(/[?&]list=([^&]+)/);
    if (m) navigate(`/vaulttube/playlist/${m[1]}${defaultMode ? `?mode=${defaultMode}` : ""}`);
  };

  /* ────────────────────────────────────────────────────────────────
     0.8.0 — MODE AUDIO : hub premium MusicHub.
     Retour anticipé : tout ce qui suit (ancien rendu) reste réservé
     aux modes "video" et mixte, strictement inchangés.
     ──────────────────────────────────────────────────────────────── */
  if (defaultMode === "audio") {
    const searchingNow = searching;
    const resultVideos =
      searchResults !== null ? searchResults.filter((r) => r.kind === "video") : null;

    // 0.8.0 — décrit une piste UNE seule fois (artiste déduit du titre,
    // pochette HD + repli) pour que LISTE, FILE, HUB et LECTEUR
    // partagent exactement les mêmes données.
    const describe = (item: SearchResult | VaultTubeVideo, isResult: boolean) => {
      const r = isResult ? (item as SearchResult) : null;
      const v = isResult ? null : (item as VaultTubeVideo);
      const source = isResult ? r!.source : v!.source;
      const ytId = source === "youtube" ? (isResult ? r!.id : v!.youtube_id) : null;
      const covers = youtubeCovers(
        source,
        ytId,
        isResult ? r!.thumbnail_url : v!.thumbnail_url
      );
      // Artiste = chaîne YouTube qui publie la piste ; à défaut (piste pas encore resynchronisée),
      // déduit du titre ; sinon vide (jamais « AetherFy »).
      const artist =
        artistFromChannel(isResult ? r!.channel : v!.channel) ??
        guessArtist(isResult ? r!.title : v!.title, "");
      return { r, v, source, ytId, covers, artist };
    };

    const tracks: MusicTrack[] = (resultVideos ?? audioVideos).map((item) => {
      const isResult = resultVideos !== null;
      const d = describe(item, isResult);
      return {
        id: isResult ? `${d.r!.source}:${d.r!.id}` : String(d.v!.id ?? d.v!.youtube_id),
        title: isResult ? d.r!.title : d.v!.title,
        artist: d.artist,
        duration: formatDuration(isResult ? d.r!.duration_seconds : d.v!.duration_seconds),
        cover: d.covers.cover,
        coverFallback: d.covers.coverFallback,
        source: toMusicSource(d.source),
      };
    });

    // File de lecture : transporte pochette HD + artiste + id YouTube
    // → l'overlay immersif et la mini-barre affichent EXACTEMENT la
    // même image et le même nom que la liste MusicHub.
    // `PlayableMedia` attend `string | undefined` (pas `null`) pour
    // `youtubeId` → conversion explicite.
    const queueItems = (resultVideos ?? audioVideos).map((item, i) => {
      const isResult = resultVideos !== null;
      const d = describe(item, isResult);
      return {
        id: isResult ? i + 1 : d.v!.id || i + 1,
        title: isResult ? d.r!.title : d.v!.title,
        path: isResult ? d.r!.url : watchUrl(d.v!.source, d.v!.youtube_id),
        libraryId: -1,
        mode: "audio" as PlaybackMode,
        // `PlayableMedia` attend `string | undefined` (pas `null`)
        // pour `thumbnail` et `youtubeId` → conversions explicites.
        thumbnail: d.covers.cover ?? undefined,
        youtubeId: d.ytId ?? undefined,
        channel: d.artist,
      };
    });

    const playlists: MusicPlaylist[] = visibleUserPlaylists.map((p) => ({
      id: String(p.id),
      name: p.name,
      cover: p.cover_image ?? null,
      previews: p.preview_thumbnails ?? [],
      count: p.item_count,
      local: true,
    }));

    const musicSubs: MusicSubscription[] = visibleSubscriptions.map((s) => ({
      id: String(s.id),
      name: s.name,
      cover: s.thumbnail_url,
      kind: s.kind === "playlist" ? "playlist" : "channel",
    }));

    // Piste en cours : reprise de la pochette/artiste de la liste si le
    // titre correspond, sinon déduction directe depuis currentMedia.
    const currentBase = currentMedia && currentMedia.mode === "audio" ? currentMedia : null;
    let currentTrack: MusicTrack | null = null;
    if (currentBase) {
      const match = tracks.find((t) => t.title === currentBase.title) ?? null;
      const ytId =
        currentBase.youtubeId ??
        (currentBase.path.match(/[?&]v=([^&]+)/)?.[1] ?? null);
      const covers = youtubeCovers(
        currentBase.path.includes("dailymotion") ? "dailymotion" : "youtube",
        ytId,
        currentBase.thumbnail ?? null
      );
      currentTrack = {
        id: match?.id ?? String(currentBase.id),
        title: currentBase.title,
        artist: match?.artist ?? artistFromChannel(currentBase.channel) ?? guessArtist(currentBase.title, ""),
        duration: formatDuration(duration > 0 ? duration : null),
        cover: match?.cover ?? covers.cover,
        coverFallback: match?.coverFallback ?? covers.coverFallback,
        source: match?.source ?? "youtube",
      };
    }

    const playFromIndex = (index: number) => {
      if (queueItems.length === 0) return;
      playQueue(queueItems, Math.max(0, Math.min(index, queueItems.length - 1)));
    };

    return (
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        {error && (
          <div
            style={{
              padding: "9px 12px",
              borderRadius: 8,
              background: "rgba(239,68,68,.12)",
              color: "#fca5a5",
              fontSize: 13,
            }}
          >
            {error}
          </div>
        )}
        <MusicHub
          tracks={tracks}
          playlists={playlists}
          subscriptions={musicSubs}
          current={currentTrack}
          playing={isPlaying}
          queue={tracks.filter((tr) => tr.id !== currentTrack?.id).slice(0, 12)}
          query={searchQuery}
          onQuery={setSearchQuery}
          searchView={
            searchQuery.trim() ? (
              <MusicSearchView
                query={searchQuery}
                onFollow={handleFollowUrl}
                followedPlaylistIds={followedPlaylistIds(subscriptions, "audio")}
              />
            ) : null
          }
          following={adding}
          onPlayTrack={(id) => {
            const index = tracks.findIndex((tr) => tr.id === id);
            if (index >= 0) playFromIndex(index);
          }}
          onPlayTrackIds={(ids) => {
            const wanted = new Set(ids);
            const selected = queueItems.filter((_, idx) => {
              const tr = tracks[idx];
              return tr && wanted.has(tr.id);
            });
            if (selected.length > 0) playQueue(selected, 0);
          }}
          onPlayAll={() => playFromIndex(0)}
          onShuffle={() => {
            if (queueItems.length === 0) return;
            const shuffled = [...queueItems].sort(() => Math.random() - 0.5);
            playQueue(shuffled, 0);
          }}
          onToggleLike={(id, fallbackTrack) => {
            const target =
              fallbackTrack ??
              tracks.find((tr) => tr.id === id) ??
              (currentTrack?.id === id ? currentTrack : undefined);
            if (!target) return;
            toggleMusicLike(activeProfile?.id ?? null, {
              id: target.id,
              title: target.title,
              artist: target.artist,
              cover: target.cover ?? target.coverFallback ?? null,
            });
          }}
          onCreatePlaylist={(name) => {
            void vaultTubeApi.createUserPlaylist(name, "audio").then(() => refresh());
          }}
          onOpenPlaylist={(id) => navigate(`/vaulttube/myplaylist/${id}`)}
          onOpenSubscription={(id) => navigate(`/vaulttube/${id}`)}
          onFollowUrl={handleFollowUrl}
          onBack={() => (searchQuery.trim() ? setSearchQuery("") : navigate("/vaulttube"))}
          onSetPlaylistCover={handleSetPlaylistCover}
          onDeletePlaylist={(id, name) => void handleDeletePlaylistFromGrid(Number(id), name)}
          onDeleteSubscription={(id) => void handleRemove(Number(id))}
          onTogglePlay={togglePlay}
          onNext={playNext}
          onPrev={playPrevious}
          onSeek={seek}
          onOpenFullscreen={openImmersive}
          shuffleActive={shuffleEnabled}
        />
        {searchingNow && (
          <p style={{ fontSize: 12, color: "var(--color-text-muted, #9a9aa3)" }}>{t("aetherfy.vaultTube.searching")}</p>
        )}
      </div>
    );
  }

  return (
    <div>
      {/* En-tête moderne (même langage que l'accueil). Le mot-symbole
          « AetherFy » garde la police Major Mono Display ; « Vidéo »
          reste dans la police de titres.
          0.8.0 : le mode audio retourne plus haut (MusicHub) — il n'y a
          donc plus AUCUNE comparaison « audio » ici (code mort qui
          déclenchait TS2367). */}
      <ModernPageHeader
        icon={defaultMode === "video" ? <Video size={26} /> : <Radio size={26} />}
        tint={defaultMode === "video" ? "255, 46, 99" : "124, 92, 255"}
        kicker={
          defaultMode === "video"
            ? t("aetherfy.vaultTube.kickerVideo")
            : t("aetherfy.vaultTube.kickerMulti")
        }
        title={
          <>
            <span className="avm-brand-aetherfy">AetherFy</span>
            {defaultMode === "video" ? t("aetherfy.vaultTube.videoTitleSuffix") : ""}
          </>
        }
      />
      <div className="avm-hxp-search">
        {/* Recherche + sélecteur de source */}
        <div style={{ display: "flex", gap: 8, marginTop: 20, alignItems: "center" }}>
          <div style={{ position: "relative", flex: 1 }}>
            <Search
              size={15}
              style={{
                position: "absolute",
                left: 12,
                top: "50%",
                transform: "translateY(-50%)",
                color: "var(--color-text-muted, #9a9aa3)",
                pointerEvents: "none",
              }}
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t("aetherfy.vaultTube.searchPlaceholder")}
              style={{ ...inputStyle, paddingLeft: 34 }}
            />
          </div>
          {(["all", "youtube", "dailymotion"] as const).map((s) => (
            <button
              key={s}
              onClick={() => setSearchSource(s)}
              style={{
                padding: "7px 13px",
                borderRadius: 999,
                border: `1px solid ${searchSource === s ? "var(--color-accent, #7c5cff)" : "#2a2a32"}`,
                background: searchSource === s ? "rgba(124,92,255,.18)" : "transparent",
                color: searchSource === s ? "#c4b5ff" : "var(--color-text-muted, #9a9aa3)",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              {s === "all" ? t("aetherfy.vaultTube.sourceAll") : s === "youtube" ? "YouTube" : "Dailymotion"}
            </button>
          ))}
          {searching && (
            <span style={{ fontSize: 12, color: "var(--color-text-muted, #9a9aa3)" }}>…</span>
          )}
        </div>
      </div>
      {/* Résultats de recherche */}
      {searchResults !== null && (
        <div
          style={{
            background: "#16161c",
            border: "1px solid rgba(255,255,255,.06)",
            borderRadius: 10,
            padding: 12,
            marginTop: 16,
          }}
        >
          <div
            style={{
              fontSize: 12,
              color: "var(--color-text-muted, #9a9aa3)",
              marginBottom: 10,
              textTransform: "uppercase",
              letterSpacing: 0.5,
            }}
          >
            {t("aetherfy.vaultTube.searchCountFor", { count: searchResults.length, query: searchQuery })}
          </div>
          {searchResults.length === 0 ? (
            <p style={{ fontSize: 13, color: "var(--color-text-muted, #9a9aa3)", margin: 0 }}>
              {t("aetherfy.vaultTube.noSearchResult")}
            </p>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              {searchResults.map((r) => (
                <div
                  key={`${r.source}-${r.kind}-${r.id}`}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    padding: 8,
                    borderRadius: 8,
                    transition: "background .15s ease",
                  }}
                  onMouseEnter={(e) => (e.currentTarget.style.background = "rgba(255,255,255,0.04)")}
                  onMouseLeave={(e) => (e.currentTarget.style.background = "transparent")}
                >
                  <div
                    style={{
                      width: 64,
                      height: 48,
                      borderRadius: 6,
                      overflow: "hidden",
                      background: "#000",
                      flexShrink: 0,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                    }}
                  >
                    {r.thumbnail_url ? (
                      <img
                        src={r.thumbnail_url}
                        alt=""
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                      />
                    ) : r.kind === "channel" ? (
                      <UserCircle2 size={28} style={{ color: "#555" }} />
                    ) : r.kind === "playlist" ? (
                      <ListVideo size={22} style={{ color: "#555" }} />
                    ) : (
                      <Play size={18} style={{ color: "#555" }} />
                    )}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 3 }}>
                      <SourceBadge source={r.source} />
                      <span
                        style={{
                          fontSize: 13,
                          fontWeight: 600,
                          whiteSpace: "nowrap",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                        }}
                      >
                        {r.title}
                      </span>
                    </div>
                    <div style={{ fontSize: 11, color: "var(--color-text-muted, #9a9aa3)" }}>
                      {r.kind === "video" && r.channel && <>{r.channel}</>}
                      {r.kind === "video" && r.duration_seconds !== null && (
                        <>
                          {r.channel ? " · " : ""}
                          {formatDuration(r.duration_seconds)}
                        </>
                      )}
                      {r.kind === "playlist" && r.video_count !== null && t("aetherfy.vaultTube.playlistsCardCount", { count: r.video_count })}
                      {r.kind === "channel" && t("aetherfy.vaultTube.channelKind")}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 6 }} onClick={(e) => e.stopPropagation()}>
                    {r.kind === "video" && (
                      <>
                        <Button
                          variant="secondary"
                          onClick={() => handleSearchPlayVideo(r)}
                          style={{ padding: "5px 10px", fontSize: 12 }}
                        >
                          <Play size={12} style={{ marginRight: 4, verticalAlign: "text-bottom" }} />
                          {t("aetherfy.vaultTube.play")}
                        </Button>
                        <Button
                          variant="secondary"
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
                          style={{ padding: "5px 10px", fontSize: 12 }}
                        >
                          <ListVideo size={12} style={{ marginRight: 4, verticalAlign: "text-bottom" }} />
                          {t("aetherfy.vaultTube.playlist")}
                        </Button>
                      </>
                    )}
                    {r.kind === "playlist" && (
                      <>
                        <Button
                          variant="secondary"
                          onClick={() => handleSearchPreviewPlaylist(r)}
                          style={{ padding: "5px 10px", fontSize: 12 }}
                        >
                          {t("aetherfy.vaultTube.view")}
                        </Button>
                        <Button
                          onClick={() => void handleSearchFollow(r)}
                          disabled={busyUrl === r.url}
                          style={{ padding: "5px 10px", fontSize: 12 }}
                        >
                          <Plus size={12} style={{ marginRight: 4, verticalAlign: "text-bottom" }} />
                          {t("aetherfy.vaultTube.follow")}
                        </Button>
                      </>
                    )}
                    {r.kind === "channel" && (
                      <Button
                        onClick={() => void handleSearchFollow(r)}
                        disabled={busyUrl === r.url}
                        style={{ padding: "5px 10px", fontSize: 12 }}
                      >
                        <Plus size={12} style={{ marginRight: 4, verticalAlign: "text-bottom" }} />
                        {busyUrl === r.url ? t("aetherfy.vaultTube.adding") : t("aetherfy.vaultTube.follow")}
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {/* Mes playlists (locales) */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8 }}>
        <div style={sectionTitle}>{t("aetherfy.vaultTube.myPlaylists")}</div>
        <input
          value={newPlaylist}
          onChange={(e) => setNewPlaylist(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void handleCreatePlaylist()}
          placeholder={t("aetherfy.vaultTube.newPlaylistPlaceholder")}
          style={{ ...inputStyle, maxWidth: 220 }}
        />
        <Button
          variant="secondary"
          onClick={() => void handleCreatePlaylist()}
          disabled={!newPlaylist.trim()}
        >
          {t("aetherfy.vaultTube.create")}
        </Button>
      </div>
      <div style={gridStyle}>
        {visibleUserPlaylists.map((p) => (
          <AetherCard
            key={p.id}
            title={p.name}
            subtitle={t("aetherfy.vaultTube.localSubtitle", { count: p.item_count })}
            image={null}
            onOpen={() => navigate(`/vaulttube/myplaylist/${p.id}`)}
            onPlayAll={() => void handlePlayAllPlaylist(p)}
            onRemove={() => void handleDeletePlaylistFromGrid(p.id, p.name)}
          />
        ))}
        {visibleUserPlaylists.length === 0 && (
          <p style={{ fontSize: 13, color: "var(--color-text-muted, #9a9aa3)" }}>
            {defaultMode
              ? t("aetherfy.vaultTube.emptyPlaylistsMode")
              : t("aetherfy.vaultTube.emptyPlaylistsAll")}
          </p>
        )}
      </div>
      {/* Abonnements (chaînes + playlists suivies, toutes sources) */}
      <div style={sectionTitle}>{t("aetherfy.vaultTube.subscriptions")}</div>
      <div style={gridStyle}>
        {visibleSubscriptions.map((sub) => (
          <AetherCard
            key={sub.id}
            title={sub.name}
            subtitle={sub.kind === "playlist" ? t("aetherfy.vaultTube.followedPlaylist") : t("aetherfy.vaultTube.followedChannel")}
            image={sub.thumbnail_url}
            source={sub.source}
            onOpen={() => navigate(`/vaulttube/${sub.id}`)}
            onPlayAll={() => void handlePlayAllSub(sub)}
            onRemove={() => void handleRemove(sub.id)}
          />
        ))}
        {visibleSubscriptions.length === 0 && (
          <p style={{ fontSize: 13, color: "var(--color-text-muted, #9a9aa3)" }}>
            {defaultMode
              ? t("aetherfy.vaultTube.emptySubsMode")
              : t("aetherfy.vaultTube.emptySubsAll")}
          </p>
        )}
      </div>
      {/* Ajout par URL */}
      <div style={{ display: "flex", gap: 8, marginTop: 26 }}>
        <input
          type="text"
          value={newUrl}
          onChange={(e) => setNewUrl(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void handleAdd()}
          placeholder={t("aetherfy.vaultTube.followUrlPlaceholder")}
          style={inputStyle}
          disabled={adding}
        />
        <Button onClick={() => void handleAdd()} disabled={adding || !newUrl.trim()}>
          <Plus size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
          {adding ? t("aetherfy.vaultTube.adding") : t("aetherfy.vaultTube.follow")}
        </Button>
      </div>
      {error && (
        <div
          style={{
            padding: "9px 12px",
            borderRadius: 8,
            background: "rgba(239,68,68,.12)",
            color: "#fca5a5",
            marginTop: 16,
            fontSize: 13,
          }}
        >
          {error}
        </div>
      )}
      {pickerVideo && (
        <VaultTubePlaylistPicker video={pickerVideo} onClose={() => setPickerVideo(null)} mode={defaultMode} />
      )}
    </div>
  );
}