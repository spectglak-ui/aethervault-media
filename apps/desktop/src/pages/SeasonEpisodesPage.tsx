import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "react-router-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Eye, EyeOff, Film, LayoutGrid, LayoutList, Play, ScanLine } from "lucide-react";
import { AVM_EASE, AvmActivePill } from "../components/motionTransitions";
import { Button, EmptyState, PageHeader } from "@aethervault/ui-kit";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { EpisodeSummary, PlayableMedia, TitleDetails } from "@aethervault/shared-types";
import { titleApi } from "../features/title/api";
import { libraryApi } from "../features/library/api";
import { usePlayer } from "../player/PlayerContext";
import { assetUrl } from "../lib/assetUrl";
import { CastRow, GenreRow } from "../components/TitleRows";
import { WatchProgressBar, WatchStateBadge } from "../features/watchState/WatchStateBadge";
import { useMediaWatchStates } from "../features/watchState/useWatchStates";
import { watchStateApi } from "../features/watchState/api";
import { translate, useI18n } from "../i18n";
import "./pages.css";

/**
 * Liste des épisodes d'une Saison (doc §6.3, §6.7).
 * 0.6.0 : rangées « Distribution » + « Du même genre » en bas de page.
 */
export function SeasonEpisodesPage() {
  const { key: categoryKey, titleId, seasonId } = useParams<{
  key: string;
  titleId: string;
  seasonId: string;
}>();
  const { t } = useI18n();
  const { playQueue } = usePlayer();
  const [title, setTitle] = useState<TitleDetails | null>(null);
  const [episodes, setEpisodes] = useState<EpisodeSummary[] | null>(null);
  // Statut de visionnage de chaque épisode (À voir / En cours / Vu) + avancement.
  const watchStates = useMediaWatchStates(
    episodes
      ? episodes.flatMap((e) => (e.media_file_id !== null ? [e.media_file_id] : []))
      : null
  );
  // `?play=<id d'épisode>` : lancé depuis « Continuer » de la page du titre.
  const [searchParams, setSearchParams] = useSearchParams();
  const autoPlayDoneRef = useRef(false);
  const [starting, setStarting] = useState<number | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detectStatus, setDetectStatus] = useState<string | null>(null);
  const [detectProgress, setDetectProgress] = useState<{ done: number; total: number } | null>(
    null
  );
  const titleIdRef = useRef<string | null>(null);
  titleIdRef.current = titleId ?? null;
  const [viewMode, setViewMode] = useState<"list" | "grid">(() => {
    try {
      return localStorage.getItem("avm-episode-view-mode") === "grid" ? "grid" : "list";
    } catch {
      return "list";
    }
  });
  const selectViewMode = (mode: "list" | "grid") => {
    setViewMode(mode);
    try {
      localStorage.setItem("avm-episode-view-mode", mode);
    } catch {
      /* best-effort */
    }
  };

  useEffect(() => {
    let u1: (() => void) | undefined;
    let u2: (() => void) | undefined;
    void listen<{ processed: number; total: number; current: string }>(
      "credits:progress",
      (e) => {
        setDetectProgress({ done: e.payload.processed, total: e.payload.total });
        setDetectStatus(
          translate("library.season.detectProgress", {
            done: Math.min(e.payload.processed + 1, e.payload.total),
            total: e.payload.total,
            current: e.payload.current,
          })
        );
      }
    ).then((fn) => (u1 = fn));
    void listen<{ found: number }>("credits:done", (e) => {
      if (titleIdRef.current) {
        try {
          localStorage.setItem(`avm-credits-analyzed-${titleIdRef.current}`, "1");
        } catch {
          // ignore
        }
      }
      setDetecting(false);
      setDetectProgress(null);
      setDetectStatus(translate("library.season.detectDone", { found: e.payload.found }));
    }).then((fn) => (u2 = fn));
    return () => {
      u1?.();
      u2?.();
    };
  }, []);

  const handleDetect = () => {
    if (!titleId) return;
    setDetecting(true);
    setDetectStatus(t("library.season.detectStart"));
    void invoke("detect_credits", { titleId: Number(titleId) }).catch(() => {
      setDetecting(false);
      setDetectStatus(t("library.season.detectFailed"));
    });
  };

  useEffect(() => {
    if (!titleId || !episodes || episodes.length < 2 || detecting) return;
    try {
      if (localStorage.getItem(`avm-credits-analyzed-${titleId}`)) return;
    } catch {
      return;
    }
    const withFiles = episodes.filter((e) => e.media_file_id !== null);
    if (withFiles.length < 2) return;
    const firstId = withFiles[0].media_file_id as number;
    void invoke<{ segments: unknown[] }>("get_media_segment_context", {
      mediaFileId: firstId,
    })
      .then((ctx) => {
        if ((ctx?.segments?.length ?? 0) > 0) {
          try {
            localStorage.setItem(`avm-credits-analyzed-${titleId}`, "1");
          } catch {
            // ignore
          }
          return;
        }
        setDetecting(true);
        setDetectStatus(t("library.season.detectAuto"));
        void invoke("detect_credits", { titleId: Number(titleId) }).catch(() => {
          setDetecting(false);
          setDetectStatus(t("library.season.detectFailed"));
        });
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [titleId, episodes]);

  const refresh = useCallback(() => {
    if (!titleId || !seasonId) return;
    titleApi.getDetails(Number(titleId)).then(setTitle).catch(() => setTitle(null));
    titleApi
      .listEpisodes(Number(seasonId))
      .then(setEpisodes)
      .catch(() => setEpisodes([]));
  }, [titleId, seasonId]);

  useEffect(() => {
    refresh();
  }, [refresh]);
  
    // 0.8.1 (patch 62, option B) : les vignettes de CETTE saison sont
  // demandées à l'ouverture de la page — TMDB d'abord (une requête pour
  // toute la saison, zéro lecture du disque des médias), puis secours local
  // uniquement pour les épisodes que TMDB n'a pas illustrés. Jamais en lot
  // au scan : le disque ne travaille que si tu regardes la saison.
  // La commande est idempotente côté backend : si tous les épisodes ont
  // déjà une vignette, elle sort sans réseau ni disque.
  useEffect(() => {
    if (!seasonId) return;
    void libraryApi.fetchSeasonStills(Number(seasonId)).catch(() => {});
  }, [seasonId]);

  // Le backend émet cet événement après la passe TMDB, puis après le
  // secours local : on recharge la liste pour afficher les images — et les
  // vrais titres, synopsis et durées d'épisodes — dès qu'ils arrivent.
  useEffect(() => {
    const unlisten = listen<{ season_id: number }>("season:stills-updated", (event) => {
      if (String(event.payload.season_id) === seasonId) refresh();
    });
    return () => {
      unlisten.then((stop) => stop());
    };
  }, [seasonId, refresh]);

  const season = title?.seasons.find((candidate) => String(candidate.id) === seasonId);
  const seasonLabel = season
    ? season.name ?? t("library.titleDetail.seasonFallback", { num: season.season_number })
    : "";

  const handlePlay = async (clickedEpisode: EpisodeSummary) => {
    if (!episodes || !title) return;
    setStarting(clickedEpisode.id);
    try {
      const resolved = await Promise.all(
        episodes.map(async (episode) => {
          if (episode.media_file_id === null) return null;
          const file = await libraryApi.getMediaFile(episode.media_file_id);
          const media: PlayableMedia = {
            id: file.id,
            title: episode.name
              ? `${title.name} — ${episode.name}`
              : `${title.name} — ${t("library.season.episodeFallback", { num: episode.episode_number })}`,
            path: file.path,
            libraryId: file.library_id,
          };
          return { episodeId: episode.id, media };
        })
      );
      const items = resolved.filter(
        (entry): entry is { episodeId: number; media: PlayableMedia } => entry !== null
      );
      const startIndex = items.findIndex((entry) => entry.episodeId === clickedEpisode.id);
      if (startIndex !== -1) {
        playQueue(
          items.map((entry) => entry.media),
          startIndex
        );
      }
    } finally {
      setStarting(null);
    }
  };

  useEffect(() => {
    const wanted = searchParams.get("play");
    if (!wanted || !episodes || !title || autoPlayDoneRef.current) return;
    autoPlayDoneRef.current = true;
    setSearchParams({}, { replace: true });
    const episode = episodes.find((candidate) => String(candidate.id) === wanted);
    if (episode && episode.media_file_id !== null) void handlePlay(episode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, episodes, title]);

  const toggleSeen = (episode: EpisodeSummary) => {
    if (episode.media_file_id === null) return;
    const seen = watchStates[episode.media_file_id]?.status === "done";
    void watchStateApi.setMediaStatus(episode.media_file_id, seen ? "todo" : "done").catch(() => {});
  };

  return (
    <div>
      <PageHeader
        title={title ? `${title.name}${seasonLabel ? ` — ${seasonLabel}` : ""}` : t("library.season.episodesFallback")}
      />
      <div className="avm-episode-toolbar">
        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
          <Button variant="secondary" onClick={handleDetect} disabled={detecting}>
            <ScanLine size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
            {detecting ? t("library.season.detecting") : t("library.season.detectCredits")}
          </Button>
          {detectStatus && <span className="avm-settings-muted">{detectStatus}</span>}
        </div>
        <div className="avm-view-switch" role="group" aria-label={t("library.season.episodesFallback")}>
          <button
            type="button"
            className={`avm-view-switch__btn avm-motion-tab${viewMode === "list" ? " is-active" : ""}`}
            onClick={() => selectViewMode("list")}
            aria-pressed={viewMode === "list"}
            title={t("library.season.viewList")}
          >
            {viewMode === "list" && <AvmActivePill layoutId="avm-ep-view-pill" variant="switch" />}
            <LayoutList size={15} />
            <span>{t("library.season.viewList")}</span>
          </button>
          <button
            type="button"
            className={`avm-view-switch__btn avm-motion-tab${viewMode === "grid" ? " is-active" : ""}`}
            onClick={() => selectViewMode("grid")}
            aria-pressed={viewMode === "grid"}
            title={t("library.season.viewGrid")}
          >
            {viewMode === "grid" && <AvmActivePill layoutId="avm-ep-view-pill" variant="switch" />}
            <LayoutGrid size={15} />
            <span>{t("library.season.viewGrid")}</span>
          </button>
        </div>
      </div>
      {detecting && detectProgress && detectProgress.total > 0 && (
        <div
          style={{
            height: 6,
            borderRadius: 3,
            background: "var(--color-surface-hover, #26262d)",
            overflow: "hidden",
            margin: "0 0 12px",
          }}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round((detectProgress.done / detectProgress.total) * 100)}
        >
          <div
            style={{
              width: `${Math.min(100, Math.round((detectProgress.done / detectProgress.total) * 100))}%`,
              height: "100%",
              background: "var(--color-accent, #7c5cff)",
              transition: "width 0.25s ease",
            }}
          />
        </div>
      )}
      {episodes === null && <p>{t("library.common.loading")}</p>}
      {episodes !== null && episodes.length === 0 && (
        <EmptyState
          title={t("library.season.emptyTitle")}
          description={t("library.season.emptyDesc")}
        />
      )}
      {episodes !== null && episodes.length > 0 && (
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={viewMode}
            className="avm-panel-enter"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.1, ease: AVM_EASE } }}
            transition={{ duration: 0.14, ease: AVM_EASE }}
          >
            {viewMode === "list" ? (
              <ul className="avm-media-list avm-stagger-group">
          {episodes.map((episode) => {
            const still = assetUrl(episode.still);
            const watch =
              episode.media_file_id !== null ? watchStates[episode.media_file_id] : undefined;
            const epTitle =
              episode.name ?? t("library.season.episodeFallback", { num: episode.episode_number });
            return (
              <li
                key={episode.id}
                className="avm-media-list__item avm-media-list__item--playable avm-episode-row"
                onClick={() => handlePlay(episode)}
              >
                <div className="avm-episode-row__thumb-wrap">
                  {still ? (
                    <img src={still} alt="" className="avm-episode-row__still" loading="lazy" />
                  ) : (
                    <div className="avm-episode-row__still avm-episode-still--empty">
                      <Film size={24} />
                    </div>
                  )}
                  <span className="avm-episode-thumb__play">
                    <Play size={16} fill="currentColor" />
                  </span>
                </div>
                <div className="avm-episode-row__info">
                  <div className="avm-episode-row__head">
                    <strong className="avm-episode-row__title">
                      {episode.episode_number}. {epTitle}
                    </strong>
                    {episode.media_file_id !== null && (
                      <span style={{ display: "inline-flex", gap: 6, flexShrink: 0 }}>
                        <WatchStateBadge status={watch?.status ?? "todo"} />
                        {watch?.status === "todo" && (
                          <span className="avm-badge avm-badge--info">{t("library.season.available")}</span>
                        )}
                      </span>
                    )}
                  </div>
                  {episode.description && (
                    <span className="avm-episode-row__desc">{episode.description}</span>
                  )}
                  {watch?.status === "in_progress" && <WatchProgressBar ratio={watch.progress_ratio} />}
                </div>
                {episode.media_file_id !== null && (
                  <button
                    type="button"
                    className="avm-watchtoggle"
                    title={watch?.status === "done" ? t("library.watchState.markUnseen") : t("library.watchState.markSeen")}
                    aria-label={watch?.status === "done" ? t("library.watchState.markUnseen") : t("library.watchState.markSeen")}
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleSeen(episode);
                    }}
                  >
                    {watch?.status === "done" ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                )}
                <Play size={16} style={{ opacity: starting === episode.id ? 0.5 : 1, flexShrink: 0 }} />
              </li>
            );
          })}
              </ul>
            ) : (
              <div className="avm-episode-grid avm-stagger-group">
          {episodes.map((episode) => {
            const still = assetUrl(episode.still);
            const watch =
              episode.media_file_id !== null ? watchStates[episode.media_file_id] : undefined;
            const epTitle =
              episode.name ?? t("library.season.episodeFallback", { num: episode.episode_number });
            return (
              <div
                key={episode.id}
                role="button"
                tabIndex={0}
                className="avm-episode-card"
                onClick={() => handlePlay(episode)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    void handlePlay(episode);
                  }
                }}
              >
                <div className="avm-episode-card__thumb-wrap">
                  {still ? (
                    <img src={still} alt="" className="avm-episode-card__still" loading="lazy" />
                  ) : (
                    <div className="avm-episode-card__still avm-episode-still--empty">
                      <Film size={28} />
                    </div>
                  )}
                  <span className="avm-episode-thumb__play">
                    <Play size={20} fill="currentColor" />
                  </span>
                  {episode.media_file_id !== null && (
                    <div className="avm-episode-card__badges">
                      <WatchStateBadge status={watch?.status ?? "todo"} />
                      {watch?.status === "todo" && (
                        <span className="avm-badge avm-badge--info">{t("library.season.available")}</span>
                      )}
                    </div>
                  )}
                  {episode.media_file_id !== null && (
                    <button
                      type="button"
                      className="avm-watchtoggle avm-episode-card__eye"
                      title={watch?.status === "done" ? t("library.watchState.markUnseen") : t("library.watchState.markSeen")}
                      aria-label={watch?.status === "done" ? t("library.watchState.markUnseen") : t("library.watchState.markSeen")}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleSeen(episode);
                      }}
                    >
                      {watch?.status === "done" ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  )}
                  {watch?.status === "in_progress" && (
                    <div className="avm-episode-card__progress">
                      <WatchProgressBar ratio={watch.progress_ratio} />
                    </div>
                  )}
                </div>
                <div className="avm-episode-card__body">
                  <div className="avm-episode-card__title">
                    {episode.episode_number}. {epTitle}
                  </div>
                  {episode.description && (
                    <p className="avm-episode-card__desc">{episode.description}</p>
                  )}
                </div>
              </div>
            );
          })}
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      )}
      {/* 0.6.0 : rangées Distribution + Du même genre (zone basse). */}
      {titleId && <CastRow titleId={Number(titleId)} />}
      {titleId && <GenreRow titleId={Number(titleId)} categoryKey={categoryKey ?? ""} />}
    </div>
  );
}