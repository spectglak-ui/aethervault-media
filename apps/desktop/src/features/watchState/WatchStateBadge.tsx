import { Check, Eye, Play } from "lucide-react";
import type { WatchState } from "./api";
import { useI18n } from "../../i18n";
import "./watchState.css";

interface WatchStateBadgeProps {
  status: WatchState;
  /** Séries : épisodes vus / total (affichés pour « En cours »). */
  watched?: number;
  total?: number;
}

const ICONS = { todo: Eye, in_progress: Play, done: Check } as const;

/**
 * Petite annotation « À voir » / « En cours » / « Vu » (affiches, pages de
 * titre, listes d'épisodes). Pour une série « En cours », ajoute « 3/10 ».
 */
export function WatchStateBadge({ status, watched, total }: WatchStateBadgeProps) {
  const { t } = useI18n();
  const Icon = ICONS[status];
  const label = t(`library.watchState.${status}` as const);
  const isSeries = total !== undefined && total > 1;
  const showCount = status === "in_progress" && isSeries && watched !== undefined;
  const tooltip = isSeries
    ? t("library.watchState.seriesTooltip", { label, watched: watched ?? 0, total })
    : label;
  return (
    <span className={`avm-watchstate avm-watchstate--${status}`} title={tooltip}>
      <Icon size={12} aria-hidden="true" />
      {label}
      {showCount && <span className="avm-watchstate__count">{watched}/{total}</span>}
    </span>
  );
}

/** Fine barre de progression d'un média « En cours ». */
export function WatchProgressBar({ ratio }: { ratio: number | null | undefined }) {
  const { t } = useI18n();
  if (ratio === null || ratio === undefined) return null;
  const percent = Math.min(100, Math.max(0, Math.round(ratio * 100)));
  return (
    <div
      className="avm-watchprogress"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-label={t("library.watchState.progressAria")}
    >
      <div className="avm-watchprogress__bar" style={{ width: `${percent}%` }} />
    </div>
  );
}
