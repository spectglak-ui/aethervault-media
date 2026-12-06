import { Bookmark, Star } from "lucide-react";
import type { TitleUserState } from "./api";
import { WatchStateBadge } from "../watchState/WatchStateBadge";
import type { TitleWatchState } from "../watchState/api";
import { useI18n } from "../../i18n";

/**
 * Pastilles affichées sous une affiche : statut de visionnage automatique
 * (« À voir » / « En cours » / « Vu »), note personnelle (« ★ 4,5 ») et
 * marque-page si le titre est dans la watchlist. Le statut de la watchlist
 * n'est plus écrit en toutes lettres ici : il suit le statut automatique.
 */
export function TitleUserBadges({
  state,
  watch,
}: {
  state?: TitleUserState;
  watch?: TitleWatchState;
}) {
  const { locale, t } = useI18n();
  const rating = state?.rating ?? null;
  const inWatchlist = (state?.watch_status ?? null) !== null;
  if (rating === null && !inWatchlist && !watch) return null;
  const formattedRating = rating !== null
    ? locale === "en"
      ? rating.toFixed(1)
      : rating.toFixed(1).replace(".", ",")
    : null;
  return (
    <div className="avm-userbadges">
      {watch && <WatchStateBadge status={watch.status} watched={watch.watched} total={watch.total} />}
      {rating !== null && (
        <span className="avm-userbadges__rating" title={t("library.common.ratingOutOfFive", { rating })}>
          <Star size={13} aria-hidden="true" /> {formattedRating}
        </span>
      )}
      {inWatchlist && (
        <span className="avm-userbadges__watch" title={t("library.userPanel.inWatchlist")}>
          <Bookmark size={13} aria-hidden="true" />
        </span>
      )}
    </div>
  );
}
