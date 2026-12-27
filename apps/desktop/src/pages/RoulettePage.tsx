import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import {
  Check,
  CheckSquare,
  Dices,
  ExternalLink,
  Search as SearchIcon,
  SlidersHorizontal,
  Square,
} from "lucide-react";
import { Button, EmptyState } from "@aethervault/ui-kit";
import type { Category, TitleSearchQuery, TitleSummary } from "@aethervault/shared-types";
import { ModernPageHeader, PAGE_TINTS } from "../components/ModernPageHeader";
import { TitleRoulette } from "../components/TitleRoulette";
import { categoryApi } from "../features/category/api";
import { titleApi } from "../features/title/api";
import { TitleUserBadges } from "../features/userlists/TitleUserBadges";
import { useTitleUserStates } from "../features/userlists/useTitleUserStates";
import { useTitleWatchStates } from "../features/watchState/useWatchStates";
import { type WatchState } from "../features/watchState/api";
import { ActiveFilterChips, TitleFilters } from "../features/search/TitleFilters";
import { useFacetCounts } from "../features/search/useFacetCounts";
import { countActiveFilters, emptyQuery, isQueryActive } from "../features/search/queryParams";
import { assetUrl } from "../lib/assetUrl";
import { playOrOpenTitle } from "../lib/playOrOpenTitle";
import { usePlayer } from "../player/PlayerContext";
import { useI18n } from "../i18n";
import "./pages.css";
import "../features/search/search.css";

const ROULETTE_CATEGORY_KEYS = new Set(["movies", "series", "anime", "animes", "documentaries"]);
const SELECTION_STORAGE_KEY = "avm-roulette-selected-ids";

type SortKey =
  | "name_asc"
  | "name_desc"
  | "year_desc"
  | "year_asc"
  | "rating_desc"
  | "category"
  | "status";

type StatusFilter = "all" | WatchState;

const STATUS_ORDER: Record<WatchState, number> = {
  todo: 0,
  in_progress: 1,
  done: 2,
};

function loadStoredSelection(): Set<number> {
  try {
    const raw = localStorage.getItem(SELECTION_STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is number => typeof v === "number" && Number.isFinite(v)));
  } catch {
    return new Set();
  }
}

function saveStoredSelection(ids: Set<number>): void {
  try {
    localStorage.setItem(SELECTION_STORAGE_KEY, JSON.stringify(Array.from(ids)));
  } catch {
    // best-effort
  }
}

/**
 * Catégorie « Roulette » multi-univers : réunit Films, Séries, Anime et
 * Documentaires, propose recherche textuelle + filtres multicritères + tri,
 * permet de composer sa sélection personnalisée et lance le tirage au sort.
 */
export function RoulettePage() {
  const navigate = useNavigate();
  const { play } = usePlayer();
  const { locale, t, translateCategory } = useI18n();

  const [categories, setCategories] = useState<Category[]>([]);
  const [titles, setTitles] = useState<TitleSummary[] | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(loadStoredSelection);

  const [searchText, setSearchText] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<TitleSearchQuery>(() => emptyQuery());
  const [filteredIds, setFilteredIds] = useState<Set<number> | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [onlySelected, setOnlySelected] = useState(false);
  const [sort, setSort] = useState<SortKey>("name_asc");
  const [rouletteOpen, setRouletteOpen] = useState(false);

  const publicCategories = useMemo(
    () => categories.filter((c) => ROULETTE_CATEGORY_KEYS.has(c.key)),
    [categories],
  );
  const publicCategoryKeys = useMemo(
    () => publicCategories.map((c) => c.key),
    [publicCategories],
  );
  const categoryMap = useMemo(() => {
    const map = new Map<number, Category>();
    for (const c of publicCategories) map.set(c.id, c);
    return map;
  }, [publicCategories]);

  const loadAll = useCallback(async () => {
    try {
      const allCats = await categoryApi.list();
      setCategories(allCats);
      const targetCats = allCats.filter((c) => ROULETTE_CATEGORY_KEYS.has(c.key));
      if (targetCats.length === 0) {
        setTitles([]);
        return;
      }
      const lists = await Promise.all(targetCats.map((c) => titleApi.listByCategory(c.id)));
      const merged: TitleSummary[] = [];
      const seen = new Set<number>();
      for (const list of lists) {
        for (const item of list) {
          if (!seen.has(item.id)) {
            seen.add(item.id);
            merged.push(item);
          }
        }
      }
      setTitles(merged);
      setSelectedIds((prev) => {
        const next = new Set<number>();
        for (const id of prev) {
          if (seen.has(id)) next.add(id);
        }
        if (next.size !== prev.size) saveStoredSelection(next);
        return next;
      });
    } catch {
      setTitles([]);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const unlistenScan = listen("library:scan-complete", () => void loadAll());
    const unlistenMatch = listen("library:metadata-matched", () => void loadAll());
    return () => {
      void unlistenScan.then((stop) => stop());
      void unlistenMatch.then((stop) => stop());
    };
  }, [loadAll]);

  // Synchronise le champ de recherche texte rapide dans `filters.q`.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setFilters((prev) => ((prev.q ?? "") === searchText ? prev : { ...prev, q: searchText }));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [searchText]);

  const allIds = useMemo(() => (titles ? titles.map((item) => item.id) : null), [titles]);
  const userStates = useTitleUserStates(allIds);
  const watchStates = useTitleWatchStates(allIds);

  const facets = useFacetCounts([], filtersOpen);
  const activeFilterCount = countActiveFilters(filters);
  const filtersActive = isQueryActive(filters);

  useEffect(() => {
    if (!filtersActive) {
      setFilteredIds(null);
      return;
    }
    let cancelled = false;
    const timeout = window.setTimeout(() => {
      const scopedKeys =
        filters.category_keys.length > 0 ? filters.category_keys : publicCategoryKeys;
      titleApi
        .search({ ...filters, category_keys: scopedKeys })
        .then((found) => {
          if (!cancelled) setFilteredIds(new Set(found.map((result) => result.id)));
        })
        .catch(() => {
          if (!cancelled) setFilteredIds(new Set());
        });
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
    };
  }, [filters, filtersActive, publicCategoryKeys]);

  const visibleTitles = useMemo(() => {
    if (!titles) return null;
    const filtered = titles.filter((item) => {
      if (filteredIds && !filteredIds.has(item.id)) return false;
      if (statusFilter !== "all") {
        const st = watchStates[item.id]?.status ?? "todo";
        if (st !== statusFilter) return false;
      }
      if (onlySelected && !selectedIds.has(item.id)) return false;
      return true;
    });

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      switch (sort) {
        case "name_desc":
          return b.name.localeCompare(a.name, locale);
        case "year_desc":
          return (b.year ?? -1) - (a.year ?? -1) || a.name.localeCompare(b.name, locale);
        case "year_asc":
          return (a.year ?? 99999) - (b.year ?? 99999) || a.name.localeCompare(b.name, locale);
        case "rating_desc":
          return (
            (userStates[b.id]?.rating ?? -1) - (userStates[a.id]?.rating ?? -1) ||
            a.name.localeCompare(b.name, locale)
          );
        case "category": {
          const ca = categoryMap.get(a.category_id);
          const cb = categoryMap.get(b.category_id);
          const la = ca ? translateCategory(ca.key, ca.name) : "";
          const lb = cb ? translateCategory(cb.key, cb.name) : "";
          return la.localeCompare(lb, locale) || a.name.localeCompare(b.name, locale);
        }
        case "status": {
          const sa = watchStates[a.id]?.status ?? "todo";
          const sb = watchStates[b.id]?.status ?? "todo";
          return STATUS_ORDER[sa] - STATUS_ORDER[sb] || a.name.localeCompare(b.name, locale);
        }
        case "name_asc":
        default:
          return a.name.localeCompare(b.name, locale);
      }
    });
    return sorted;
  }, [
    titles,
    filteredIds,
    statusFilter,
    onlySelected,
    selectedIds,
    sort,
    locale,
    watchStates,
    userStates,
    categoryMap,
    translateCategory,
  ]);

  const selectedTitles = useMemo(
    () => (titles ?? []).filter((item) => selectedIds.has(item.id)),
    [titles, selectedIds],
  );

  const updateSelection = useCallback((updater: (prev: Set<number>) => Set<number>) => {
    setSelectedIds((prev) => {
      const next = updater(prev);
      saveStoredSelection(next);
      return next;
    });
  }, []);

  const toggleTitle = (id: number) => {
    updateSelection((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const selectAllVisible = () => {
    if (!visibleTitles) return;
    updateSelection((prev) => {
      const next = new Set(prev);
      for (const item of visibleTitles) next.add(item.id);
      return next;
    });
  };

  const selectTodoVisible = () => {
    if (!visibleTitles) return;
    updateSelection((prev) => {
      const next = new Set(prev);
      for (const item of visibleTitles) {
        if ((watchStates[item.id]?.status ?? "todo") === "todo") next.add(item.id);
      }
      return next;
    });
  };

  const clearSelection = () => {
    updateSelection(() => new Set());
  };

  const allVisibleSelected =
    !!visibleTitles &&
    visibleTitles.length > 0 &&
    visibleTitles.every((item) => selectedIds.has(item.id));

  const handleResetFilters = () => {
    setSearchText("");
    setFilters(emptyQuery());
    setStatusFilter("all");
    setOnlySelected(false);
  };

  const handleRoulettePlay = async (title: TitleSummary) => {
    setRouletteOpen(false);
    await playOrOpenTitle(title, categories, play, navigate);
  };

  return (
    <div>
      <ModernPageHeader
        icon={<Dices size={26} />}
        tint={PAGE_TINTS.roulette}
        kicker={t("library.roulettePage.kicker")}
        title={t("library.roulettePage.title")}
        description={t("library.roulettePage.description")}
        actions={
          <Button
            variant="primary"
            disabled={selectedTitles.length === 0}
            onClick={() => setRouletteOpen(true)}
          >
            <Dices size={16} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
            {t("library.roulette.launchButton", { count: selectedTitles.length })}
          </Button>
        }
      />

      <div className="avm-roulette-page__toolbar">
        <div className="avm-roulette-page__searchwrap">
          <SearchIcon size={16} className="avm-roulette-page__searchicon" aria-hidden="true" />
          <input
            type="search"
            className="avm-roulette-page__search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder={t("library.roulettePage.searchPlaceholder")}
            aria-label={t("library.roulettePage.searchPlaceholder")}
          />
        </div>

        <label className="avm-roulette-page__sort">
          <span>{t("library.roulettePage.sortLabel")}</span>
          <select
            className="avm-user-panel__select"
            value={sort}
            onChange={(e) => setSort(e.target.value as SortKey)}
          >
            <option value="name_asc">{t("library.roulettePage.sortNameAsc")}</option>
            <option value="name_desc">{t("library.roulettePage.sortNameDesc")}</option>
            <option value="year_desc">{t("library.roulettePage.sortYearDesc")}</option>
            <option value="year_asc">{t("library.roulettePage.sortYearAsc")}</option>
            <option value="rating_desc">{t("library.roulettePage.sortRatingDesc")}</option>
            <option value="category">{t("library.roulettePage.sortCategory")}</option>
            <option value="status">{t("library.roulettePage.sortStatus")}</option>
          </select>
        </label>

        <Button variant="secondary" onClick={() => setFiltersOpen((o) => !o)}>
          <span className="avm-filters-toggle">
            <SlidersHorizontal size={14} /> {t("library.category.filters")}
            {activeFilterCount > 0 && <span className="avm-filters-toggle__badge">{activeFilterCount}</span>}
          </span>
        </Button>
      </div>

      <div className="avm-roulette-page__subbar">
        <div className="avm-watchlist__tabs" role="tablist" aria-label={t("library.watchlist.statusAria")}>
          {(["all", "todo", "in_progress", "done"] as StatusFilter[]).map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={statusFilter === key}
              className={`avm-watchlist__tab${statusFilter === key ? " avm-watchlist__tab--active" : ""}`}
              onClick={() => setStatusFilter(key)}
            >
              {key === "all" ? t("library.watchlist.all") : t(`library.watchStatus.${key}` as const)}
            </button>
          ))}
        </div>

        <div className="avm-roulette-page__bulk">
          <button
            type="button"
            className={`avm-chip${onlySelected ? " avm-chip--active" : ""}`}
            onClick={() => setOnlySelected((v) => !v)}
          >
            {t("library.roulettePage.selectedOnly", { count: selectedIds.size })}
          </button>
          <Button
            variant="ghost"
            onClick={allVisibleSelected ? clearSelection : selectAllVisible}
            disabled={!visibleTitles || visibleTitles.length === 0}
          >
            {allVisibleSelected ? (
              <Square size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
            ) : (
              <CheckSquare size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
            )}
            {allVisibleSelected
              ? t("library.roulettePage.unselectAll")
              : t("library.roulettePage.selectAllVisible")}
          </Button>
          <Button
            variant="ghost"
            onClick={selectTodoVisible}
            disabled={!visibleTitles || visibleTitles.length === 0}
          >
            {t("library.roulettePage.selectTodo")}
          </Button>
          {selectedIds.size > 0 && (
            <Button variant="ghost" onClick={clearSelection}>
              {t("library.roulettePage.clearSelection")}
            </Button>
          )}
        </div>
      </div>

      <ActiveFilterChips
        query={filters}
        onChange={(patch) => setFilters((prev) => ({ ...prev, ...patch }))}
      />

      {titles !== null && visibleTitles !== null && (
        <p className="avm-settings-muted avm-roulette-page__summary">
          {t("library.roulettePage.summary", {
            shown: visibleTitles.length,
            total: titles.length,
            selected: selectedTitles.length,
          })}
        </p>
      )}

      <div className={filtersOpen ? "avm-category-layout" : undefined}>
        {filtersOpen && (
          <aside className="avm-category-layout__filters">
            <TitleFilters
              query={filters}
              onChange={(patch) => setFilters((prev) => ({ ...prev, ...patch }))}
              onReset={handleResetFilters}
              facets={facets}
              showMediaType={true}
            />
          </aside>
        )}

        <div>
          {visibleTitles === null ? (
            <p>{t("library.common.loading")}</p>
          ) : titles?.length === 0 ? (
            <EmptyState
              icon={<Dices size={32} />}
              title={t("library.roulettePage.emptyCatalogTitle")}
              description={t("library.roulettePage.emptyCatalogDesc")}
            />
          ) : visibleTitles.length === 0 ? (
            <EmptyState
              icon={<Dices size={32} />}
              title={t("library.roulettePage.noMatchTitle")}
              description={t("library.roulettePage.noMatchDesc")}
              action={<Button onClick={handleResetFilters}>{t("library.filters.reset")}</Button>}
            />
          ) : (
            <div className="avm-category-grid avm-category-grid--posters">
              {visibleTitles.map((item) => {
                const isSelected = selectedIds.has(item.id);
                const cat = categoryMap.get(item.category_id);
                const catLabel = cat ? translateCategory(cat.key, cat.name) : "";
                const poster = assetUrl(item.poster);
                return (
                  <div
                    key={item.id}
                    className={`avm-roulette-cardwrap${isSelected ? " avm-roulette-cardwrap--selected" : ""}`}
                  >
                    <button
                      type="button"
                      className="avm-explore-card avm-roulette-cardbtn"
                      aria-pressed={isSelected}
                      onClick={() => toggleTitle(item.id)}
                    >
                      <span
                        className={`avm-roulette-cardcheck${isSelected ? " avm-roulette-cardcheck--on" : ""}`}
                        aria-hidden="true"
                      >
                        {isSelected ? <Check size={14} strokeWidth={3} /> : null}
                      </span>
                      {poster ? (
                        <img src={poster} alt="" loading="lazy" />
                      ) : (
                        <div className="avm-card__placeholder" aria-hidden="true" />
                      )}
                      <span className="avm-explore-card__name">{item.name}</span>
                      <span className="avm-card__subtitle">
                        {[catLabel, item.year ? String(item.year) : ""].filter(Boolean).join(" · ")}
                      </span>
                    </button>
                    {cat && (
                      <button
                        type="button"
                        className="avm-roulette-cardopen"
                        title={t("library.roulettePage.openDetails")}
                        aria-label={t("library.roulettePage.openDetails")}
                        onClick={(e) => {
                          e.stopPropagation();
                          navigate(`/category/${cat.key}/title/${item.id}`);
                        }}
                      >
                        <ExternalLink size={13} />
                      </button>
                    )}
                    <TitleUserBadges state={userStates[item.id]} watch={watchStates[item.id]} />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {rouletteOpen && selectedTitles.length > 0 && (
        <TitleRoulette
          titles={selectedTitles}
          categoryName={t("library.roulettePage.title")}
          onClose={() => setRouletteOpen(false)}
          onPlay={(title) => void handleRoulettePlay(title)}
        />
      )}
    </div>
  );
}
