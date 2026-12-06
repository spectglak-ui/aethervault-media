import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bookmark, X } from "lucide-react";
import { EmptyState, IconButton } from "@aethervault/ui-kit";
import type { Category } from "@aethervault/shared-types";
import { ModernPageHeader, PAGE_TINTS } from "../components/ModernPageHeader";
import { StarRating } from "../components/StarRating";
import { categoryApi } from "../features/category/api";
import {
  userListsApi,
  type WatchStatus,
  type WatchlistEntry,
} from "../features/userlists/api";
import { assetUrl } from "../lib/assetUrl";
import { useI18n } from "../i18n";
import "./pages.css";

type StatusFilter = "all" | WatchStatus;
type SortKey = "added" | "rating" | "name";
const STATUS_KEYS: StatusFilter[] = ["all", "todo", "in_progress", "done"];
const WATCH_STATUS_KEYS: WatchStatus[] = ["todo", "in_progress", "done"];
const SORT_KEYS: SortKey[] = ["added", "rating", "name"];

/**
 * Watchlist du profil actif : titres « à voir », « en cours » et « vus »,
 * filtrables par statut et par catégorie, triables par date d'ajout, note ou
 * titre. Distincte des Collections (listes libres et globales). On y change le
 * statut et la note directement depuis chaque affiche.
 */
export function WatchlistPage() {
  const navigate = useNavigate();
  const { locale, t, translateCategory } = useI18n();
  const statusLabel = (k: StatusFilter) =>
    k === "all" ? t("library.watchlist.all") : t(`library.watchStatus.${k}` as const);
  const sortLabel = (k: SortKey) => {
    if (k === "added") return t("library.watchlist.sortAdded");
    if (k === "rating") return t("library.watchlist.sortRating");
    return t("library.watchlist.sortName");
  };
  const [entries, setEntries] = useState<WatchlistEntry[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [status, setStatus] = useState<StatusFilter>("all");
  const [categoryId, setCategoryId] = useState<number | null>(null);
  const [sort, setSort] = useState<SortKey>("added");
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    userListsApi
      .watchlistList()
      .then((rows) => {
        setEntries(rows);
        setError(null);
      })
      .catch((err) => {
        setEntries([]);
        setError(typeof err === "string" ? err : t("library.userPanel.loadErr"));
      });
  }, [t]);

  useEffect(() => {
    refresh();
    categoryApi.list().then(setCategories).catch(() => {});
  }, [refresh]);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
      refresh();
    } catch (err) {
      setError(typeof err === "string" ? err : err instanceof Error ? err.message : t("library.userPanel.actionErr"));
    }
  };

  // Catégories réellement présentes dans la watchlist (le filtre n'offre pas de choix vides).
  const presentCategories = useMemo(() => {
    const ids = new Set((entries ?? []).map((e) => e.title.category_id));
    return categories.filter((c) => ids.has(c.id));
  }, [entries, categories]);

  const inCategory = useMemo(
    () => (entries ?? []).filter((e) => categoryId === null || e.title.category_id === categoryId),
    [entries, categoryId]
  );

  const counts = useMemo(() => {
    const c: Record<StatusFilter, number> = { all: inCategory.length, todo: 0, in_progress: 0, done: 0 };
    for (const e of inCategory) c[e.status] += 1;
    return c;
  }, [inCategory]);

  const visible = useMemo(() => {
    const list = inCategory.filter((e) => status === "all" || e.status === status);
    const copy = [...list];
    if (sort === "rating") {
      // Les titres non notés passent après les notés.
      copy.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || a.title.name.localeCompare(b.title.name));
    } else if (sort === "name") {
      copy.sort((a, b) => a.title.name.localeCompare(b.title.name, locale));
    }
    return copy; // « added » : ordre renvoyé par le backend (ajout le plus récent d'abord)
  }, [inCategory, status, sort, locale]);

  const openTitle = (entry: WatchlistEntry) => {
    const category = categories.find((c) => c.id === entry.title.category_id);
    if (category) navigate(`/category/${category.key}/title/${entry.title.id}`);
  };

  return (
    <div>
      <ModernPageHeader
        icon={<Bookmark size={26} />}
        tint={PAGE_TINTS.watchlist}
        kicker={t("library.watchlist.kicker")}
        title={t("library.watchlist.title")}
        description={t("library.watchlist.description")}
      />

      <div className="avm-watchlist__bar">
        <div className="avm-watchlist__tabs" role="tablist" aria-label={t("library.watchlist.statusAria")}>
          {STATUS_KEYS.map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={status === key}
              className={`avm-watchlist__tab${status === key ? " avm-watchlist__tab--active" : ""}`}
              onClick={() => setStatus(key)}
            >
              {statusLabel(key)} <span className="avm-watchlist__count">{counts[key]}</span>
            </button>
          ))}
        </div>
        <div className="avm-watchlist__filters">
          <label>
            {t("library.watchlist.categoryLabel")}{" "}
            <select
              className="avm-user-panel__select"
              value={categoryId ?? ""}
              onChange={(e) => setCategoryId(e.target.value === "" ? null : Number(e.target.value))}
            >
              <option value="">{t("library.watchlist.allCategories")}</option>
              {presentCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {translateCategory(c.key, c.name)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("library.watchlist.sortByLabel")}{" "}
            <select
              className="avm-user-panel__select"
              value={sort}
              onChange={(e) => setSort(e.target.value as SortKey)}
            >
              {SORT_KEYS.map((k) => (
                <option key={k} value={k}>
                  {sortLabel(k)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error && <p className="avm-settings-error">{error}</p>}

      {entries === null ? (
        <p>{t("library.common.loading")}</p>
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<Bookmark size={32} />}
          title={t("library.watchlist.emptyTitle")}
          description={t("library.watchlist.emptyDesc")}
        />
      ) : visible.length === 0 ? (
        <EmptyState title={t("library.watchlist.noFilterTitle")} description={t("library.watchlist.noFilterDesc")} />
      ) : (
        <div className="avm-category-grid avm-category-grid--posters">
          {visible.map((entry) => (
            <div key={entry.title.id} className="avm-collections__cardwrap avm-watchlist__card">
              <button className="avm-explore-card" onClick={() => openTitle(entry)}>
                {assetUrl(entry.title.poster) ? (
                  <img src={assetUrl(entry.title.poster)} alt="" loading="lazy" />
                ) : (
                  <div className="avm-card__placeholder" aria-hidden="true" />
                )}
                <span className="avm-explore-card__name">{entry.title.name}</span>
              </button>
              <IconButton
                label={t("library.watchlist.removeLabel")}
                onClick={() => void run(() => userListsApi.watchlistRemove(entry.title.id))}
              >
                <X size={14} />
              </IconButton>
              <div className="avm-watchlist__controls">
                <select
                  className="avm-user-panel__select"
                  aria-label={t("library.watchlist.statusOfAria", { name: entry.title.name })}
                  value={entry.status}
                  onChange={(e) =>
                    void run(() =>
                      userListsApi.watchlistSetStatus(entry.title.id, e.target.value as WatchStatus)
                    )
                  }
                >
                  {WATCH_STATUS_KEYS.map((s) => (
                    <option key={s} value={s}>
                      {t(`library.watchStatus.${s}` as const)}
                    </option>
                  ))}
                </select>
                <StarRating
                  value={entry.rating}
                  size={16}
                  label={t("library.watchlist.ratingForAria", { name: entry.title.name })}
                  onChange={(next) => void run(() => userListsApi.setRating(entry.title.id, next))}
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
