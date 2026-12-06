import { Eye, EyeOff, Play } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Button } from "@aethervault/ui-kit";
import type { TitleDetails } from "@aethervault/shared-types";
import { formatTime } from "../../player/formatTime";
import { WatchProgressBar, WatchStateBadge } from "./WatchStateBadge";
import { useMediaWatchStates, useResumeTarget, useTitleWatchStates } from "./useWatchStates";
import { watchStateApi, type WatchState } from "./api";
import { useI18n } from "../../i18n";
import "./watchState.css";

interface TitleWatchPanelProps {
  title: TitleDetails;
  /** Clé de catégorie de la route (`/category/:key/...`). */
  categoryKey: string;
  starting: boolean;
  /** Lecture du film (reprend automatiquement à la position sauvegardée). */
  onPlayMovie: () => void;
}

/**
 * Page d'un titre : statut de visionnage, bouton de lecture « intelligent »
 * (Lecture / Reprendre à 42:10 / Revoir pour un film ; Commencer / Reprendre /
 * Épisode suivant pour une série) et marquage manuel Vu / non vu.
 */
export function TitleWatchPanel({ title, categoryKey, starting, onPlayMovie }: TitleWatchPanelProps) {
  const navigate = useNavigate();
  const { t } = useI18n();
  const isMovie = title.kind === "movie";
  const movieFileId = isMovie ? title.media_file_id : null;
  const mediaStates = useMediaWatchStates(movieFileId !== null ? [movieFileId] : null);
  const titleStates = useTitleWatchStates([title.id]);
  const resume = useResumeTarget(isMovie ? null : title.id);

  const state = titleStates[title.id];
  const status: WatchState = state?.status ?? "todo";
  const media = movieFileId !== null ? mediaStates[movieFileId] : undefined;
  const hasMedia = isMovie ? movieFileId !== null : (state?.total ?? 0) > 0;

  const toggleSeen = () => {
    const next = status === "done" ? "todo" : "done";
    if (!isMovie && !window.confirm(
      next === "done"
        ? t("library.watchState.confirmSeriesSeen")
        : t("library.watchState.confirmSeriesUnseen")
    )) {
      return;
    }
    void watchStateApi.setTitleStatus(title.id, next).catch(() => {});
  };

  let playLabel = t("library.watchState.play");
  if (isMovie) {
    if (media?.status === "in_progress" && media.position_seconds) {
      playLabel = t("library.watchState.resumeAt", { time: formatTime(media.position_seconds) });
    } else if (status === "done") {
      playLabel = t("library.watchState.rewatch");
    }
  } else if (resume) {
    const episode = t("library.watchState.episodeCode", {
      season: resume.season_number,
      episode: resume.episode_number,
    });
    if (resume.status === "in_progress") {
      playLabel =
        resume.resume_seconds && resume.resume_seconds > 0
          ? t("library.watchState.resumeEpAt", { ep: episode, time: formatTime(resume.resume_seconds) })
          : t("library.watchState.resumeEp", { ep: episode });
    } else if ((state?.watched ?? 0) > 0) {
      playLabel = t("library.watchState.nextEp", { ep: episode });
    } else {
      playLabel = t("library.watchState.startEp", { ep: episode });
    }
  }

  const playDisabled = isMovie ? starting || movieFileId === null : !resume;

  return (
    <div className="avm-watchpanel-wrap">
      <div className="avm-watchpanel">
        <WatchStateBadge status={status} watched={state?.watched} total={state?.total} />
        {isMovie && media?.status === "in_progress" && (
          <div style={{ width: 120 }}>
            <WatchProgressBar ratio={media.progress_ratio} />
          </div>
        )}
        {!isMovie && state && state.total > 1 && (
          <span className="avm-watchpanel__hint">
            {t("library.watchState.episodesWatched", { watched: state.watched, total: state.total })}
          </span>
        )}
      </div>
      <div className="avm-watchpanel">
        {(isMovie || resume) && (
          <Button
            variant="primary"
            disabled={playDisabled}
            onClick={() => {
              if (isMovie) {
                onPlayMovie();
              } else if (resume) {
                navigate(
                  `/category/${categoryKey}/title/${title.id}/season/${resume.season_id}?play=${resume.episode_id}`
                );
              }
            }}
          >
            <Play size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
            {playLabel}
          </Button>
        )}
        {hasMedia && (
          <Button variant="secondary" onClick={toggleSeen}>
            {status === "done" ? (
              <EyeOff size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
            ) : (
              <Eye size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
            )}
            {status === "done" ? t("library.watchState.markUnseen") : t("library.watchState.markSeen")}
          </Button>
        )}
      </div>
    </div>
  );
}
