import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  Check,
  Clapperboard,
  Images,
  ImageUp,
  ListPlus,
  RotateCcw,
  Search,
  Volume2,
  VolumeX,
  Youtube,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { loadYouTubeApi } from "../features/trailer/youtubeApi";
import { Menu, CheckMenuItem } from "@tauri-apps/api/menu";
import { Button, EmptyState, IconButton, Modal, PageHeader } from "@aethervault/ui-kit";
import type { TitleDetails } from "@aethervault/shared-types";
import {
  titleApi,
  type TitlePosterCatalog,
  type TitleTrailerCatalog,
  type TmdbPosterOption,
  type TmdbSearchCandidate,
  type YoutubeTrailerSearchResult,
} from "../features/title/api";
import { useAnimatedBackdropActive } from "../hooks/useAnimatedBackdropActive";
import { libraryApi } from "../features/library/api";
import { PersonalizableImage } from "../features/personalization/PersonalizableImage";
import { CastRow, GenreRow } from "../components/TitleRows";
import { TitleUserPanel } from "../features/userlists/TitleUserPanel";
import { TitleWatchPanel } from "../features/watchState/TitleWatchPanel";
import { usePlayer } from "../player/PlayerContext";
import { translate, useI18n } from "../i18n";
import { assetUrl } from "../lib/assetUrl";
import "./pages.css";

/** `"5432 s"` → `"1 h 30 min"` — registre différent de `formatTime`
 * (player/formatTime.ts) : celui-ci affiche une durée totale à l'échelle
 * d'une page de navigation. */
function formatDuration(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.round((totalSeconds % 3600) / 60);
  if (hours === 0) return translate("library.titleDetail.durationMinutes", { minutes });
  return translate("library.titleDetail.durationHours", {
    hours,
    minutes: String(minutes).padStart(2, "0"),
  });
}

/**
 * Page d'un Titre (doc §6.3).
 * 0.6.0 : (a) ORDRE CORRIGÉ — `trailerMode` déclaré AVANT `trailerActive`
 * (l'ordre inverse provoquait un ReferenceError au rendu) ;
 * (b) rangées « Distribution » (acteurs cliquables → page Personne) et
 * « Du même genre » en bas de page (composants partagés TitleRows).
 */
export function TitleDetailPage() {
  const { key, titleId } = useParams<{ key: string; titleId: string }>();
  const navigate = useNavigate();
  const { t } = useI18n();
  const { play, currentMedia } = usePlayer();
  // FONCTIONNALITÉ : masque le fond IMAGE statique quand le fond animé
  // global est actif — jamais appliqué à la bande-annonce ci-dessous,
  // qui doit rester visible par-dessus le fond animé (demande explicite).
  const animatedBackdropActive = useAnimatedBackdropActive();
  const [title, setTitle] = useState<TitleDetails | null | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const [trailerKeys, setTrailerKeys] = useState<string[]>([]);
  const [trailerKeyIndex, setTrailerKeyIndex] = useState(0);
  const trailerKey = trailerKeys[trailerKeyIndex] ?? null;
  // 0.6.0 : déclaration AVANT trailerActive (sinon ReferenceError TDZ).
  const [trailerMode, setTrailerMode] = useState<"backdrop" | "trailer">(() => {
    try {
      return localStorage.getItem("avm-title-trailer-mode") === "trailer" ? "trailer" : "backdrop";
    } catch {
      return "backdrop";
    }
  });
  // Le fond bande-annonce est DÉSACTIVÉ pendant toute lecture ; la
  // préférence utilisateur (localStorage) revient après la lecture.
  const trailerActive = trailerMode === "trailer" && !currentMedia;
  const [trailerSound, setTrailerSound] = useState(false);
  const wallpaperRef = useRef<HTMLDivElement | null>(null);
  const trailerHostRef = useRef<HTMLDivElement | null>(null);
  const trailerPlayerRef = useRef<any>(null);
  const [trailerRect, setTrailerRect] = useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    if (!trailerActive || !trailerKey) return;
    const compute = () => {
      const el = wallpaperRef.current;
      if (!el) return;
      const { width, height } = el.getBoundingClientRect();
      if (width === 0 || height === 0) return;
      const ratio = 16 / 9;
      if (width / height > ratio) {
        setTrailerRect({ w: width, h: width / ratio });
      } else {
        setTrailerRect({ w: height * ratio, h: height });
      }
    };
    compute();
    window.addEventListener("resize", compute);
    return () => window.removeEventListener("resize", compute);
  }, [trailerActive, trailerKey]);

  useEffect(() => {
    if (!trailerActive || !trailerKey) return;
    let cancelled = false;
    void loadYouTubeApi().then((YT) => {
      if (cancelled || !trailerHostRef.current) return;
      trailerPlayerRef.current = new YT.Player(trailerHostRef.current, {
        width: "100%",
        height: "100%",
        videoId: trailerKey,
        playerVars: {
          autoplay: 1,
          controls: 0,
          disablekb: 1,
          fs: 0,
          iv_load_policy: 3,
          loop: 1,
          playlist: trailerKey,
          playsinline: 1,
          rel: 0,
          modestbranding: 1,
        },
        events: {
          onReady: (event: any) => {
            try {
              event.target.unloadModule("captions");
              event.target.unloadModule("cc");
            } catch {
              // best-effort
            }
            if (trailerSound) event.target.unMute();
            else event.target.mute();
            event.target.playVideo();
          },
          onError: () => {
            console.warn("[trailer] erreur de lecture, essai de la vidéo suivante");
            setTrailerKeyIndex((idx) => {
              const next = idx + 1;
              return next < trailerKeys.length ? next : idx;
            });
          },
        },
      });
    });
    return () => {
      cancelled = true;
      try {
        trailerPlayerRef.current?.destroy();
      } catch {
        // best-effort
      }
      trailerPlayerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trailerActive, trailerKey]);

  useEffect(() => {
    const player = trailerPlayerRef.current;
    if (!player) return;
    try {
      if (trailerSound) player.unMute();
      else player.mute();
    } catch {
      // best-effort
    }
  }, [trailerSound]);

  const refresh = useCallback(() => {
    if (!titleId) return;
    titleApi
      .getDetails(Number(titleId))
      .then(setTitle)
      .catch(() => setTitle(null));
  }, [titleId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // FONCTIONNALITÉ (correction manuelle de correspondance TMDB) : le
  // scan retient parfois une mauvaise source (homonymes, remakes...) —
  // ce dialogue permet de rechercher et d'appliquer manuellement le bon
  // identifiant TMDB, sans repasser par un rescan complet.
  const [tmdbModalOpen, setTmdbModalOpen] = useState(false);
  const [tmdbQuery, setTmdbQuery] = useState("");
  const [tmdbResults, setTmdbResults] = useState<TmdbSearchCandidate[]>([]);
  const [tmdbSearching, setTmdbSearching] = useState(false);
  const [tmdbApplyingId, setTmdbApplyingId] = useState<number | null>(null);
  const [tmdbError, setTmdbError] = useState<string | null>(null);
  const [trailerRefreshNonce, setTrailerRefreshNonce] = useState(0);

  // Sélecteur d'affiches TMDB disponibles pour ce titre (Film/Série/Anime/Doc).
  const [posterModalOpen, setPosterModalOpen] = useState(false);
  const [posterCatalog, setPosterCatalog] = useState<TitlePosterCatalog | null>(null);
  const [posterLoading, setPosterLoading] = useState(false);
  const [posterApplyingPath, setPosterApplyingPath] = useState<string | null>(null);
  const [posterError, setPosterError] = useState<string | null>(null);
  const [posterLangFilter, setPosterLangFilter] = useState<string>("all");

  // Sélecteur de bande-annonce YouTube (TMDB + recherche YouTube + URL/ID direct).
  const [trailerModalOpen, setTrailerModalOpen] = useState(false);
  const [trailerCatalog, setTrailerCatalog] = useState<TitleTrailerCatalog | null>(null);
  const [trailerLoading, setTrailerLoading] = useState(false);
  const [trailerApplying, setTrailerApplying] = useState<string | null>(null);
  const [trailerModalError, setTrailerModalError] = useState<string | null>(null);
  const [trailerQuery, setTrailerQuery] = useState("");
  const [ytSearchResults, setYtSearchResults] = useState<YoutubeTrailerSearchResult[]>([]);
  const [ytSearching, setYtSearching] = useState(false);

  const openPosterModal = async () => {
    if (!title) return;
    setPosterModalOpen(true);
    setPosterLoading(true);
    setPosterError(null);
    setPosterLangFilter("all");
    try {
      const cat = await titleApi.listTmdbPosters(title.id);
      setPosterCatalog(cat);
    } catch (err) {
      setPosterError(err instanceof Error ? err.message : t("library.titleDetail.posterApplyErr"));
    } finally {
      setPosterLoading(false);
    }
  };

  const applyTmdbPoster = async (opt: TmdbPosterOption) => {
    if (!title) return;
    setPosterApplyingPath(opt.file_path);
    setPosterError(null);
    try {
      await titleApi.setTmdbPoster(title.id, opt.file_path);
      setPosterModalOpen(false);
      refresh();
    } catch (err) {
      setPosterError(err instanceof Error ? err.message : t("library.titleDetail.posterApplyErr"));
    } finally {
      setPosterApplyingPath(null);
    }
  };

  const openTrailerModal = async () => {
    if (!title) return;
    setTrailerModalOpen(true);
    setTrailerLoading(true);
    setTrailerModalError(null);
    setTrailerQuery(`${title.name}${title.year ? ` ${title.year}` : ""} trailer`);
    setYtSearchResults([]);
    try {
      const cat = await titleApi.listTrailerOptions(title.id);
      setTrailerCatalog(cat);
    } catch (err) {
      setTrailerModalError(err instanceof Error ? err.message : t("library.titleDetail.trailerErr"));
    } finally {
      setTrailerLoading(false);
    }
  };

  const applyTrailerChoice = async (keyOrUrl: string | null) => {
    if (!title) return;
    setTrailerApplying(keyOrUrl ?? "__reset__");
    setTrailerModalError(null);
    try {
      const saved = await titleApi.setCustomTrailer(title.id, keyOrUrl);
      setTrailerCatalog((prev) => (prev ? { ...prev, selected_key: saved } : prev));
      setTrailerRefreshNonce((n) => n + 1);
      if (saved) {
        setTrailerMode("trailer");
        try {
          localStorage.setItem("avm-title-trailer-mode", "trailer");
        } catch {
          // best-effort
        }
      }
      setTrailerModalOpen(false);
    } catch (err) {
      setTrailerModalError(err instanceof Error ? err.message : t("library.titleDetail.trailerErr"));
    } finally {
      setTrailerApplying(null);
    }
  };

  const runYoutubeTrailerSearch = async () => {
    const q = trailerQuery.trim();
    if (!q) return;
    setYtSearching(true);
    setTrailerModalError(null);
    try {
      const results = await titleApi.searchYoutubeTrailers(q);
      setYtSearchResults(results);
    } catch (err) {
      setTrailerModalError(err instanceof Error ? err.message : t("library.titleDetail.trailerErr"));
    } finally {
      setYtSearching(false);
    }
  };

  const runTmdbSearch = useCallback(
    async (query: string) => {
      if (!title || !query.trim()) return;
      setTmdbSearching(true);
      setTmdbError(null);
      try {
        const results = await titleApi.searchTmdbMatches(title.kind, query.trim());
        setTmdbResults(results);
      } catch (err) {
        setTmdbError(err instanceof Error ? err.message : t("library.titleDetail.tmdbSearchErr"));
        setTmdbResults([]);
      } finally {
        setTmdbSearching(false);
      }
    },
    [title]
  );

  const openTmdbModal = () => {
    if (!title) return;
    setTmdbQuery(title.name);
    setTmdbResults([]);
    setTmdbError(null);
    setTmdbModalOpen(true);
    void runTmdbSearch(title.name);
  };

  const applyTmdbMatch = async (candidate: TmdbSearchCandidate) => {
    if (!title) return;
    setTmdbApplyingId(candidate.tmdb_id);
    setTmdbError(null);
    try {
      await titleApi.rematchTmdb(title.id, candidate.tmdb_id);
      setTmdbModalOpen(false);
      refresh();
    } catch (err) {
      setTmdbError(err instanceof Error ? err.message : t("library.titleDetail.tmdbApplyErr"));
    } finally {
      setTmdbApplyingId(null);
    }
  };

  // 0.5.1 : TMDB d'abord ; si injoignable, repli YouTube local (yt-dlp).
  const titleName = title?.name ?? null;
  useEffect(() => {
    if (!titleId) return;
    let alive = true;
    const fallback = async (): Promise<string[]> => {
      if (!titleName) return [];
      try {
        const id = await invoke<string | null>("player_find_trailer", { title: titleName });
        return id ? [id] : [];
      } catch {
        return [];
      }
    };
    invoke<string[]>("get_title_trailer", { titleId: Number(titleId) })
      .then(async (keys) => (keys && keys.length > 0 ? keys : fallback()))
      .catch(() => fallback())
      .then((keys) => {
        if (!alive) return;
        setTrailerKeys(keys);
        setTrailerKeyIndex(0);
      });
    return () => {
      alive = false;
    };
  }, [titleId, titleName, trailerRefreshNonce]);

  const handlePlay = async () => {
    if (!title || title.media_file_id === null) return;
    setStarting(true);
    try {
      const file = await libraryApi.getMediaFile(title.media_file_id);
      play({ id: file.id, title: title.name, path: file.path, libraryId: file.library_id });
    } catch (err) {
      console.warn("[title] lecture impossible :", err);
      window.alert(err instanceof Error ? err.message : t("library.titleDetail.playFailed"));
    } finally {
      setStarting(false);
    }
  };

  if (title === undefined) {
    return <p>{t("library.common.loading")}</p>;
  }
  if (title === null) {
    return (
      <EmptyState
        title={t("library.titleDetail.notFoundTitle")}
        description={t("library.titleDetail.notFoundDesc")}
      />
    );
  }

  const banner = assetUrl(title.banner);
  const poster = assetUrl(title.poster);
  const wallpaper = banner ?? poster;

  const handlePickWallpaper = async () => {
    try {
      const sourcePath = await categoryApiPick();
      if (!sourcePath) return;
      await titleApi.setBanner(title.id, sourcePath);
      refresh();
    } catch (err) {
      console.warn("[title] changement de fond impossible :", err);
    }
  };
  const handleResetWallpaper = async () => {
    try {
      await titleApi.setBanner(title.id, null);
      refresh();
    } catch (err) {
      console.warn("[title] réinitialisation du fond impossible :", err);
    }
  };

  /** Étape 8 : menu natif « Ajouter à une collection ». */
  const openCollectionsMenu = async () => {
    try {
      const [all, mine] = await Promise.all([
        titleApi.listCollections(),
        titleApi.listCollectionsForTitle(title.id),
      ]);
      if (all.length === 0) {
        const name = window.prompt(t("library.titleDetail.firstCollectionPrompt"));
        if (name && name.trim().length > 0) {
          await titleApi.createCollection(name.trim());
        }
        return;
      }
      const items = await Promise.all(
        all.map((collection) =>
          CheckMenuItem.new({
            text: collection.name,
            checked: mine.includes(collection.id),
            action: () => {
              const call = mine.includes(collection.id)
                ? titleApi.removeFromCollection(collection.id, title.id)
                : titleApi.addToCollection(collection.id, title.id);
              void call;
            },
          })
        )
      );
      const menu = await Menu.new({ items });
      await menu.popup();
    } catch {
      // best-effort
    }
  };

  return (
    <div className="avm-title-page">
      {trailerActive && trailerKey ? (
        <div
          ref={wallpaperRef}
          className="avm-title-page__wallpaper avm-title-page__wallpaper--video"
          aria-hidden="true"
          style={{ overflow: "hidden" }}
        >
          <div
            style={{
              position: "absolute",
              top: "26%",
              left: "50%",
              minWidth: "100%",
              minHeight: "100%",
              width: "auto",
              height: "auto",
              transform: "translate(-50%, -50%) scale(1.15)",
              pointerEvents: "none",
            }}
          >
            <div ref={trailerHostRef} style={{ width: "100vw", height: "56.25vw", maxHeight: "177.78vh", maxWidth: "320vh" }} />
          </div>
          <div className="avm-title-page__wallpaper-overlay" />
        </div>
      ) : (
        // FONCTIONNALITÉ : variante image uniquement — la bande-annonce
        // ci-dessus (autre branche) reste toujours affichée, elle.
        wallpaper && !animatedBackdropActive && (
          <div className="avm-title-page__wallpaper" aria-hidden="true">
            <img src={wallpaper} alt="" />
            <div className="avm-title-page__wallpaper-overlay" />
          </div>
        )
      )}
      <div className="avm-title-page__wallpaper-actions">
        <IconButton label={t("library.titleDetail.addToCollection")} onClick={() => void openCollectionsMenu()}>
          <ListPlus size={16} />
        </IconButton>
        <IconButton label={t("library.titleDetail.changeBackdrop")} onClick={() => void handlePickWallpaper()}>
          <ImageUp size={16} />
        </IconButton>
        <IconButton label={t("library.titleDetail.fixTmdb")} onClick={openTmdbModal}>
          <Search size={16} />
        </IconButton>
        <IconButton label={t("library.titleDetail.chooseTmdbPoster")} onClick={() => void openPosterModal()}>
          <Images size={16} />
        </IconButton>
        <IconButton label={t("library.titleDetail.chooseTrailer")} onClick={() => void openTrailerModal()}>
          <Youtube size={16} />
        </IconButton>
        {title.banner_is_custom && (
          <IconButton
            label={t("library.titleDetail.resetAutoBackdrop")}
            onClick={() => void handleResetWallpaper()}
          >
            <RotateCcw size={16} />
          </IconButton>
        )}
        {trailerKey && (
          <IconButton
            label={
              trailerMode === "trailer"
                ? t("library.titleDetail.backToImage")
                : t("library.titleDetail.trailerInBg")
            }
            onClick={() => {
              const next = trailerMode === "trailer" ? "backdrop" : "trailer";
              setTrailerMode(next);
              try {
                localStorage.setItem("avm-title-trailer-mode", next);
              } catch {
                // best-effort
              }
            }}
          >
            <Clapperboard size={16} />
          </IconButton>
        )}
        {trailerKey && trailerActive && (
          <IconButton
            label={trailerSound ? t("library.titleDetail.muteTrailer") : t("library.titleDetail.unmuteTrailer")}
            onClick={() => setTrailerSound((s) => !s)}
          >
            {trailerSound ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </IconButton>
        )}
      </div>
      <div className="avm-title-page__header">
        <div className="avm-title-page__poster">
          <PersonalizableImage
            src={poster}
            alt=""
            variant="poster"
            isCustom={title.poster_is_custom}
            onPickTmdb={() => void openPosterModal()}
            tmdbLabel={t("library.titleDetail.chooseTmdbPoster")}
            onPick={async (sourcePath) => {
              try {
                await titleApi.setPoster(title.id, sourcePath);
                refresh();
              } catch (err) {
                console.warn("[title] changement d'affiche impossible :", err);
              }
            }}
            onReset={async () => {
              try {
                await titleApi.setPoster(title.id, null);
                refresh();
              } catch (err) {
                console.warn("[title] réinitialisation de l'affiche impossible :", err);
              }
            }}
          />
        </div>
        <div className="avm-title-page__info">
          <PageHeader
            title={title.name}
            description={[
              title.year,
              title.duration_seconds ? formatDuration(title.duration_seconds) : null,
              title.rating ? `★ ${title.rating.toFixed(1)}` : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          />
          {title.description && <p className="avm-title-page__description">{title.description}</p>}
          {title.genres.length > 0 && (
            <div className="avm-title-page__chips">
              {title.genres.map((genre) => (
                <span key={genre} className="avm-badge">
                  {genre}
                </span>
              ))}
            </div>
          )}
          <TitleUserPanel titleId={title.id} />
          {title.directors.length > 0 && (
            <p>
              <strong>{t("library.titleDetail.directors")}</strong> {title.directors.join(", ")}
            </p>
          )}
          {title.cast.length > 0 && (
            <p>
              <strong>{t("library.titleDetail.cast")}</strong>{" "}
              {title.cast
                .map((credit) =>
                  credit.character_name ? `${credit.name} (${credit.character_name})` : credit.name
                )
                .join(", ")}
            </p>
          )}
          {title.studios.length > 0 && (
            <p>
              <strong>{t("library.titleDetail.studios")}</strong> {title.studios.join(", ")}
            </p>
          )}
          {/* 0.7.9 : statut À voir / En cours / Vu, lecture « intelligente »
              (reprise, épisode suivant) et marquage manuel. */}
          <TitleWatchPanel
            title={title}
            categoryKey={key ?? ""}
            starting={starting}
            onPlayMovie={handlePlay}
          />
        </div>
      </div>
      {title.technical &&
        (title.technical.resolutions.length > 0 ||
          title.technical.codecs.length > 0 ||
          title.technical.audio_langs.length > 0 ||
          title.technical.subtitle_langs.length > 0) && (
          <div className="avm-title-page__technical">
            <h3>{t("library.titleDetail.technicalTitle")}</h3>
            <div className="avm-title-page__technical-grid">
              {title.technical.resolutions.length > 0 && (
                <div>
                  <span className="avm-technical-label">{t("library.titleDetail.resolution")}</span>
                  <div className="avm-technical-chips">
                    {title.technical.resolutions.map((res) => (
                      <span key={res} className="avm-badge avm-badge--info">
                        {res}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {title.technical.codecs.length > 0 && (
                <div>
                  <span className="avm-technical-label">{t("library.titleDetail.videoCodec")}</span>
                  <div className="avm-technical-chips">
                    {title.technical.codecs.map((codec) => (
                      <span key={codec} className="avm-badge avm-badge--info">
                        {codec.toUpperCase()}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {title.technical.audio_langs.length > 0 && (
                <div>
                  <span className="avm-technical-label">{t("library.titleDetail.audio")}</span>
                  <div className="avm-technical-chips">
                    {title.technical.audio_langs.map((lang) => (
                      <span key={lang} className="avm-badge">
                        {lang.toUpperCase()}
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {title.technical.subtitle_langs.length > 0 && (
                <div>
                  <span className="avm-technical-label">{t("library.titleDetail.subtitles")}</span>
                  <div className="avm-technical-chips">
                    {title.technical.subtitle_langs.map((lang) => (
                      <span key={lang} className="avm-badge">
                        {lang.toUpperCase()}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      {title.kind === "series" && (
        <section className="avm-title-page__seasons">
          <h2>{t("library.titleDetail.seasonsTitle")}</h2>
          {title.seasons.length === 0 ? (
            <EmptyState
              title={t("library.titleDetail.noEpisodesTitle")}
              description={t("library.titleDetail.noEpisodesDesc")}
            />
          ) : (
            <ul className="avm-media-list">
              {title.seasons.map((season) => (
                <li
                  key={season.id}
                  className="avm-media-list__item avm-media-list__item--playable"
                  onClick={() => navigate(`/category/${key}/title/${titleId}/season/${season.id}`)}
                >
                  <span>
                    {season.name ??
                      t("library.titleDetail.seasonFallback", { num: season.season_number })}
                  </span>
                  <span className="avm-card__subtitle">
                    {t("library.titleDetail.episodeCount", { count: season.episode_count })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {/* 0.6.0 : rangées Distribution + Du même genre (zone basse). */}
            <CastRow titleId={title.id} />
      <GenreRow titleId={title.id} categoryKey={key ?? ""} />

      {/* FONCTIONNALITÉ : correction manuelle de correspondance TMDB. */}
      {/* `portal` : la fiche force `position: relative` sur ses enfants directs, ce qui sortait
          le panneau du centre de la fenêtre pour le poser en bas de la page. */}
      <Modal
        portal
        open={tmdbModalOpen}
        onClose={() => setTmdbModalOpen(false)}
        title={t("library.titleDetail.tmdbModalTitle")}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12, minWidth: 360 }}>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              type="text"
              value={tmdbQuery}
              onChange={(e) => setTmdbQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void runTmdbSearch(tmdbQuery);
              }}
              placeholder={t("library.titleDetail.tmdbPlaceholder")}
              style={{
                flex: 1,
                padding: "8px 10px",
                borderRadius: 6,
                border: "1px solid rgba(255,255,255,.18)",
                background: "#111",
                color: "#fff",
              }}
            />
            <Button
              variant="secondary"
              onClick={() => void runTmdbSearch(tmdbQuery)}
              disabled={tmdbSearching || !tmdbQuery.trim()}
            >
              {t("library.titleDetail.tmdbSearchBtn")}
            </Button>
          </div>
          {tmdbError && (
            <p style={{ color: "#ff6b6b", fontSize: 13, margin: 0 }}>{tmdbError}</p>
          )}
          {tmdbSearching ? (
            <p style={{ fontSize: 13, color: "var(--color-text-muted, #9a9aa3)" }}>
              {t("library.titleDetail.tmdbSearching")}
            </p>
          ) : tmdbResults.length === 0 ? (
            <p style={{ fontSize: 13, color: "var(--color-text-muted, #9a9aa3)" }}>
              {t("library.titleDetail.tmdbNoResults")}
            </p>
          ) : (
            <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8, maxHeight: 420, overflowY: "auto" }}>
              {tmdbResults.map((candidate) => (
                <li
                  key={candidate.tmdb_id}
                  style={{
                    display: "flex",
                    gap: 10,
                    padding: 8,
                    borderRadius: 8,
                    background: "#181818",
                    alignItems: "flex-start",
                  }}
                >
                  <div style={{ width: 46, height: 69, flexShrink: 0, borderRadius: 4, overflow: "hidden", background: "#000" }}>
                    {candidate.poster_url && (
                      <img src={candidate.poster_url} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                    )}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 13 }}>
                      {candidate.name} {candidate.year ? `(${candidate.year})` : ""}
                    </div>
                    {candidate.overview && (
                      <p
                        style={{
                          fontSize: 12,
                          color: "var(--color-text-muted, #9a9aa3)",
                          margin: "4px 0 0",
                          display: "-webkit-box",
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: "vertical",
                          overflow: "hidden",
                        }}
                      >
                        {candidate.overview}
                      </p>
                    )}
                  </div>
                  <Button
                    variant="secondary"
                    onClick={() => void applyTmdbMatch(candidate)}
                    disabled={tmdbApplyingId !== null}
                  >
                    {tmdbApplyingId === candidate.tmdb_id ? "…" : t("library.titleDetail.tmdbPickBtn")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Modal>

      {/* Sélecteur d'affiches disponibles sur TMDB */}
      <Modal
        portal
        size="lg"
        open={posterModalOpen}
        onClose={() => setPosterModalOpen(false)}
        title={t("library.titleDetail.posterModalTitle", { name: title.name })}
      >
        <div className="avm-picker-body">
          <div className="avm-picker-toolbar">
            <div className="avm-picker-chips">
              {(() => {
                const list = posterCatalog?.posters ?? [];
                const langs = Array.from(
                  new Set(list.map((p) => p.lang ?? "__textless__"))
                );
                return (
                  <>
                    <button
                      type="button"
                      className={`avm-picker-chip${posterLangFilter === "all" ? " is-active" : ""}`}
                      onClick={() => setPosterLangFilter("all")}
                    >
                      {t("library.titleDetail.posterFilterAll", { count: list.length })}
                    </button>
                    {langs.map((code) => (
                      <button
                        key={code}
                        type="button"
                        className={`avm-picker-chip${posterLangFilter === code ? " is-active" : ""}`}
                        onClick={() => setPosterLangFilter(code)}
                      >
                        {code === "__textless__"
                          ? t("library.titleDetail.posterFilterTextless")
                          : code.toUpperCase()}
                      </button>
                    ))}
                  </>
                );
              })()}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <Button
                variant="secondary"
                onClick={async () => {
                  const src = await categoryApiPick();
                  if (!src) return;
                  await titleApi.setPoster(title.id, src);
                  setPosterModalOpen(false);
                  refresh();
                }}
              >
                <ImageUp size={15} />
                <span>{t("library.titleDetail.posterPickLocal")}</span>
              </Button>
              {title.poster_is_custom && (
                <Button
                  variant="ghost"
                  onClick={async () => {
                    await titleApi.setPoster(title.id, null);
                    setPosterModalOpen(false);
                    refresh();
                  }}
                >
                  <RotateCcw size={15} />
                  <span>{t("library.titleDetail.posterReset")}</span>
                </Button>
              )}
            </div>
          </div>

          {posterError && (
            <p style={{ color: "#ff6b6b", fontSize: 13, margin: 0 }}>{posterError}</p>
          )}

          {posterLoading ? (
            <p style={{ fontSize: 13, color: "var(--color-text-muted)" }}>
              {t("library.titleDetail.posterLoading")}
            </p>
          ) : posterCatalog && !posterCatalog.has_tmdb_id ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" }}>
              <p style={{ fontSize: 13, color: "var(--color-text-muted)", margin: 0 }}>
                {t("library.titleDetail.posterMissingTmdb")}
              </p>
              <Button
                variant="primary"
                onClick={() => {
                  setPosterModalOpen(false);
                  openTmdbModal();
                }}
              >
                <Search size={15} />
                <span>{t("library.titleDetail.fixTmdb")}</span>
              </Button>
            </div>
          ) : posterCatalog && !posterCatalog.has_api_key ? (
            <p style={{ fontSize: 13, color: "var(--color-text-muted)", margin: 0 }}>
              {t("library.titleDetail.posterMissingKey")}
            </p>
          ) : (
            (() => {
              const filtered = (posterCatalog?.posters ?? []).filter((p) =>
                posterLangFilter === "all"
                  ? true
                  : (p.lang ?? "__textless__") === posterLangFilter
              );
              if (filtered.length === 0) {
                return (
                  <p style={{ fontSize: 13, color: "var(--color-text-muted)", margin: 0 }}>
                    {t("library.titleDetail.posterEmpty")}
                  </p>
                );
              }
              return (
                <div className="avm-poster-grid">
                  {filtered.map((opt) => (
                    <button
                      key={opt.file_path}
                      type="button"
                      className="avm-poster-choice"
                      disabled={posterApplyingPath !== null}
                      onClick={() => void applyTmdbPoster(opt)}
                    >
                      <img
                        className="avm-poster-choice__img"
                        src={opt.thumb_url}
                        alt=""
                        loading="lazy"
                      />
                      <div className="avm-poster-choice__meta">
                        <span className="avm-poster-choice__lang">
                          {posterApplyingPath === opt.file_path
                            ? "…"
                            : opt.lang
                              ? opt.lang
                              : t("library.titleDetail.posterFilterTextless")}
                        </span>
                        <span>
                          {opt.width && opt.height ? `${opt.width}×${opt.height}` : ""}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              );
            })()
          )}
        </div>
      </Modal>

      {/* Sélecteur de bande-annonce YouTube (TMDB + recherche YouTube + lien direct) */}
      <Modal
        portal
        size="md"
        open={trailerModalOpen}
        onClose={() => setTrailerModalOpen(false)}
        title={t("library.titleDetail.trailerModalTitle", { name: title.name })}
      >
        <div className="avm-picker-body">
          {trailerCatalog?.selected_key && (
            <div className="avm-picker-toolbar">
              <span style={{ fontSize: 13, color: "var(--color-accent, #7c5cff)", fontWeight: 600 }}>
                {t("library.titleDetail.trailerCurrentCustom", { key: trailerCatalog.selected_key })}
              </span>
              <Button
                variant="ghost"
                disabled={trailerApplying !== null}
                onClick={() => void applyTrailerChoice(null)}
              >
                <RotateCcw size={14} />
                <span>{t("library.titleDetail.trailerAutoReset")}</span>
              </Button>
            </div>
          )}

          <div className="avm-picker-input-row">
            <input
              type="text"
              className="avm-picker-input"
              value={trailerQuery}
              onChange={(e) => setTrailerQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") void runYoutubeTrailerSearch();
              }}
              placeholder={t("library.titleDetail.trailerSearchPlaceholder")}
            />
            {(trailerQuery.includes("youtube.com") ||
              trailerQuery.includes("youtu.be/") ||
              /^[A-Za-z0-9_-]{11}$/.test(trailerQuery.trim())) && (
              <Button
                variant="primary"
                disabled={trailerApplying !== null}
                onClick={() => void applyTrailerChoice(trailerQuery)}
              >
                <Check size={15} />
                <span>{t("library.titleDetail.trailerApplyUrlBtn")}</span>
              </Button>
            )}
            <Button
              variant="secondary"
              disabled={ytSearching || !trailerQuery.trim()}
              onClick={() => void runYoutubeTrailerSearch()}
            >
              <Search size={15} />
              <span>{t("library.titleDetail.trailerSearchBtn")}</span>
            </Button>
          </div>

          {trailerModalError && (
            <p style={{ color: "#ff6b6b", fontSize: 13, margin: 0 }}>{trailerModalError}</p>
          )}

          {ytSearching && (
            <p style={{ fontSize: 13, color: "var(--color-text-muted)", margin: 0 }}>
              {t("library.titleDetail.trailerSearching")}
            </p>
          )}

          {ytSearchResults.length > 0 && (
            <>
              <h3 className="avm-picker-section-title">
                {t("library.titleDetail.trailerYtHeading")}
              </h3>
              <ul className="avm-trailer-list">
                {ytSearchResults.map((item) => {
                  const isActive =
                    trailerCatalog?.selected_key === item.key ||
                    (!trailerCatalog?.selected_key && trailerKey === item.key);
                  return (
                    <li
                      key={`yt-${item.key}`}
                      className={`avm-trailer-item${isActive ? " is-selected" : ""}`}
                    >
                      <img
                        className="avm-trailer-item__thumb"
                        src={`https://i.ytimg.com/vi/${item.key}/hqdefault.jpg`}
                        alt=""
                        loading="lazy"
                      />
                      <div className="avm-trailer-item__info">
                        <div className="avm-trailer-item__name" title={item.title}>
                          {item.title}
                        </div>
                        <div className="avm-trailer-item__sub">
                          {item.channel && <span>{item.channel}</span>}
                          {item.duration_seconds !== null && (
                            <span>· {Math.floor(item.duration_seconds / 60)}:{String(item.duration_seconds % 60).padStart(2, "0")}</span>
                          )}
                        </div>
                      </div>
                      <Button
                        variant={isActive ? "primary" : "secondary"}
                        disabled={trailerApplying !== null}
                        onClick={() => void applyTrailerChoice(item.key)}
                      >
                        {trailerApplying === item.key
                          ? "…"
                          : isActive
                            ? t("library.titleDetail.trailerActiveBtn")
                            : t("library.titleDetail.trailerPickBtn")}
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}

          <h3 className="avm-picker-section-title">
            {t("library.titleDetail.trailerTmdbHeading")}
          </h3>

          {trailerLoading ? (
            <p style={{ fontSize: 13, color: "var(--color-text-muted)", margin: 0 }}>
              {t("library.titleDetail.trailerLoading")}
            </p>
          ) : (trailerCatalog?.tmdb_options.length ?? 0) === 0 ? (
            <p style={{ fontSize: 13, color: "var(--color-text-muted)", margin: 0 }}>
              {t("library.titleDetail.trailerEmpty")}
            </p>
          ) : (
            <ul className="avm-trailer-list">
              {trailerCatalog!.tmdb_options.map((opt) => {
                const isActive =
                  trailerCatalog?.selected_key === opt.key ||
                  (!trailerCatalog?.selected_key && trailerKey === opt.key);
                return (
                  <li
                    key={`tmdb-${opt.key}`}
                    className={`avm-trailer-item${isActive ? " is-selected" : ""}`}
                  >
                    <img
                      className="avm-trailer-item__thumb"
                      src={`https://i.ytimg.com/vi/${opt.key}/hqdefault.jpg`}
                      alt=""
                      loading="lazy"
                    />
                    <div className="avm-trailer-item__info">
                      <div className="avm-trailer-item__name" title={opt.name}>
                        {opt.name}
                      </div>
                      <div className="avm-trailer-item__sub">
                        <span>{opt.video_type}</span>
                        {opt.official && <span>· {t("library.titleDetail.trailerOfficial")}</span>}
                        {opt.lang && <span>· {opt.lang.toUpperCase()}</span>}
                      </div>
                    </div>
                    <Button
                      variant={isActive ? "primary" : "secondary"}
                      disabled={trailerApplying !== null}
                      onClick={() => void applyTrailerChoice(opt.key)}
                    >
                      {trailerApplying === opt.key
                        ? "…"
                        : isActive
                          ? t("library.titleDetail.trailerActiveBtn")
                          : t("library.titleDetail.trailerPickBtn")}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Modal>
    </div>
  );
}

/** Indirection pour conserver l'import categoryApi uniquement si présent
 * dans ton projet (pickImage). */
import { categoryApi } from "../features/category/api";
async function categoryApiPick(): Promise<string | null> {
  return categoryApi.pickImage();
}