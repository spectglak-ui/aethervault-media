import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Compass, SlidersHorizontal } from "lucide-react";
import { Button, EmptyState } from "@aethervault/ui-kit";
import { ModernPageHeader, PAGE_TINTS } from "../components/ModernPageHeader";
import { Compass as ExploreIcon } from "lucide-react";
import type { Category, SearchFacets, TitleSearchQuery, TitleSearchResult } from "@aethervault/shared-types";
import { titleApi } from "../features/title/api";
import { categoryApi } from "../features/category/api";
import { useI18n } from "../i18n";
import { assetUrl } from "../lib/assetUrl";
import "./pages.css";

const PUBLIC_KEYS = ["movies", "series", "anime", "documentaries"];

const CURRENT_YEAR = new Date().getFullYear();

/** Étape 8 : presets « envie du moment » en un clic (construits sur les
 * critères existants du Search Engine — les filtres durée/note
 * arriveront avec l'extension backend dédiée). */
const MOOD_CHIPS: Array<{ labelKey: "library.search.moodRecent" | "library.search.mood2000s" | "library.search.mood90s" | "library.search.moodMovie" | "library.search.moodSeries"; patch: Partial<TitleSearchQuery> }> = [
  { labelKey: "library.search.moodRecent", patch: { year_from: CURRENT_YEAR - 2, year_to: null } },
  { labelKey: "library.search.mood2000s", patch: { year_from: 2000, year_to: 2009 } },
  { labelKey: "library.search.mood90s", patch: { year_from: 1990, year_to: 1999 } },
  { labelKey: "library.search.moodMovie", patch: { kinds: ["movie"] } },
  { labelKey: "library.search.moodSeries", patch: { kinds: ["series"] } },
];

function emptyQuery(q: string): TitleSearchQuery {
  return {
    q,
    category_keys: [],
    kinds: [],
    year_from: null,
    year_to: null,
    genres: [],
    sagas: [],          // ← 0.7.8 : champ obligatoire de TitleSearchQuery
    actor: null,
    director: null,
    resolutions: [],
    codecs: [],
    audio_langs: [],
  };
}

function isActive(query: TitleSearchQuery): boolean {
  return Boolean(
    (query.q ?? "").trim() ||
      (query.actor ?? "").trim() ||
      (query.director ?? "").trim() ||
      query.year_from !== null ||
      query.year_to !== null ||
      query.category_keys.length ||
      query.kinds.length ||
      query.genres.length ||
      query.sagas.length ||      // ← ajout
      query.resolutions.length ||
      query.codecs.length ||
      query.audio_langs.length
  );
}

function toggle(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

/**
 * Explorateur / Search Engine (Étape 7) : recherche multicritère sur les
 * 4 catégories publiques (nom, nature, catégories, années, genres,
 * acteur, réalisateur, résolution, codec, langue audio). Débounce 300 ms,
 * facets distinctes chargées une fois, résultats en grille d'affiches
 * cliquables vers la page du Titre.
 */
export function ExplorePage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { t, translateCategory } = useI18n();
  const urlQuery = searchParams.get("q") ?? "";
  const [q, setQ] = useState(urlQuery);
  const [query, setQuery] = useState<TitleSearchQuery>(() => emptyQuery(urlQuery));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [results, setResults] = useState<TitleSearchResult[] | null>(null);
  const [facets, setFacets] = useState<SearchFacets | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [mood, setMood] = useState<number | null>(null);

  // La barre de recherche du haut arrive ici via /explore?q=…
  useEffect(() => {
    setQ(urlQuery);
    setQuery((prev) => ({ ...prev, q: urlQuery }));
  }, [urlQuery]);

  useEffect(() => {
    categoryApi
      .list()
      .then((list) => setCategories(list.filter((c) => PUBLIC_KEYS.includes(c.key))))
      .catch(() => {});
    titleApi.facets().then(setFacets).catch(() => {});
  }, []);

  const active = useMemo(() => isActive(query), [query]);

  useEffect(() => {
    if (!active) {
      setResults(null);
      return;
    }
    const handle = window.setTimeout(() => {
      titleApi
        .search(query)
        .then(setResults)
        .catch(() => setResults([]));
    }, 300);
    return () => window.clearTimeout(handle);
  }, [query, active]);

  const applyMood = (index: number) => {
    if (mood === index) {
      setMood(null);
      setQuery(emptyQuery(q));
      return;
    }
    setMood(index);
    setQuery({ ...emptyQuery(q), ...MOOD_CHIPS[index].patch });
  };

  const patch = (partial: Partial<TitleSearchQuery>) =>
    setQuery((prev) => ({ ...prev, ...partial }));

  return (
    <div>
      <ModernPageHeader
        icon={<ExploreIcon size={26} />}
        tint={PAGE_TINTS.explore}
        kicker={t("library.explore.kicker")}
        title={t("library.explore.title")}
        description={t("library.explore.description")}
      />
	        <div className="avm-explore-moods">
        {MOOD_CHIPS.map((chip, index) => (
          <button
            key={chip.labelKey}
            className={mood === index ? "avm-chip avm-chip--active" : "avm-chip"}
            onClick={() => applyMood(index)}
          >
            {t(chip.labelKey)}
          </button>
        ))}
      </div>
      <div className="avm-explore-bar">
        <input
          type="search"
          className="avm-explore-input"
          placeholder={t("library.explore.inputPlaceholder")}
          value={q}
          onChange={(event) => {
            setQ(event.target.value);
            patch({ q: event.target.value });
          }}
        />
        <Button variant="secondary" onClick={() => setFiltersOpen((open) => !open)}>
          <SlidersHorizontal size={14} /> {t("library.search.filtersBtn")}
        </Button>
      </div>

      {filtersOpen && (
        <div className="avm-explore-filters">
          <div className="avm-explore-filters__row">
            <span className="avm-explore-filters__label">{t("library.explore.kindLabel")}</span>
            <button className={query.kinds.includes("movie") ? "avm-chip avm-chip--active" : "avm-chip"} onClick={() => patch({ kinds: toggle(query.kinds, "movie") })}>{t("library.common.movie")}</button>
            <button className={query.kinds.includes("series") ? "avm-chip avm-chip--active" : "avm-chip"} onClick={() => patch({ kinds: toggle(query.kinds, "series") })}>{t("library.common.series")}</button>
          </div>
          <div className="avm-explore-filters__row">
            <span className="avm-explore-filters__label">{t("library.explore.categoriesLabel")}</span>
            {categories.map((category) => (
              <button
                key={category.key}
                className={query.category_keys.includes(category.key) ? "avm-chip avm-chip--active" : "avm-chip"}
                onClick={() => patch({ category_keys: toggle(query.category_keys, category.key) })}
              >
                {translateCategory(category.key, category.name)}
              </button>
            ))}
          </div>
          {facets && facets.genres.length > 0 && (
            <div className="avm-explore-filters__row">
              <span className="avm-explore-filters__label">{t("library.explore.genresLabel")}</span>
              {facets.genres.map((genre) => (
                <button
                  key={genre}
                  className={query.genres.includes(genre) ? "avm-chip avm-chip--active" : "avm-chip"}
                  onClick={() => patch({ genres: toggle(query.genres, genre) })}
                >
                  {genre}
                </button>
              ))}
            </div>
          )}
          <div className="avm-explore-filters__row">
            <span className="avm-explore-filters__label">{t("library.explore.yearsLabel")}</span>
            <input type="number" placeholder={t("library.explore.yearFromPlaceholder")} value={query.year_from ?? ""} onChange={(e) => patch({ year_from: e.target.value === "" ? null : Number(e.target.value) })} />
            <input type="number" placeholder={t("library.explore.yearToPlaceholder")} value={query.year_to ?? ""} onChange={(e) => patch({ year_to: e.target.value === "" ? null : Number(e.target.value) })} />
            <input type="text" placeholder={t("library.explore.actorPlaceholder")} value={query.actor ?? ""} onChange={(e) => patch({ actor: e.target.value })} />
            <input type="text" placeholder={t("library.explore.directorPlaceholder")} value={query.director ?? ""} onChange={(e) => patch({ director: e.target.value })} />
          </div>
          {facets && (
            <div className="avm-explore-filters__row">
              <span className="avm-explore-filters__label">{t("library.explore.technicalLabel")}</span>
              <select value={query.resolutions[0] ?? ""} onChange={(e) => patch({ resolutions: e.target.value === "" ? [] : [e.target.value] })}>
                <option value="">{t("library.explore.resolutionOption")}</option>
                {facets.resolutions.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
              <select value={query.codecs[0] ?? ""} onChange={(e) => patch({ codecs: e.target.value === "" ? [] : [e.target.value] })}>
                <option value="">{t("library.explore.codecOption")}</option>
                {facets.codecs.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <select value={query.audio_langs[0] ?? ""} onChange={(e) => patch({ audio_langs: e.target.value === "" ? [] : [e.target.value] })}>
                <option value="">{t("library.explore.audioLangOption")}</option>
                {facets.audio_langs.map((l) => <option key={l} value={l}>{l}</option>)}
              </select>
              <Button variant="ghost" onClick={() => { setQuery(emptyQuery(q)); }}>{t("library.explore.reset")}</Button>
            </div>
          )}
        </div>
      )}

      {active && results !== null && (
        <p className="avm-settings-muted">
          {t(results.length > 1 ? "library.common.resultsCountMany" : "library.common.resultsCountOne", {
            count: results.length,
          })}
        </p>
      )}
      {!active && (
        <EmptyState
          icon={<Compass size={32} />}
          title={t("library.search.emptyTitle")}
          description={t("library.explore.emptyDesc")}
        />
      )}
      {active && results !== null && results.length === 0 && (
        <EmptyState title={t("library.search.noResultTitle")} description={t("library.search.noResultDesc")} />
      )}
      {active && results !== null && results.length > 0 && (
        <div className="avm-category-grid avm-category-grid--posters">
          {results.map((result) => (
            <button
              key={`${result.category_key}-${result.id}`}
              className="avm-explore-card"
              onClick={() => navigate(`/category/${result.category_key}/title/${result.id}`)}
            >
              {result.poster ? (
                <img src={assetUrl(result.poster)} alt="" />
              ) : (
                <div className="avm-card__placeholder" aria-hidden="true" />
              )}
              <span className="avm-explore-card__name">{result.name}</span>
              <span className="avm-card__subtitle">
                {[
                  result.year !== null ? String(result.year) : null,
                  translateCategory(result.category_key, result.category_name),
                  result.kind === "movie" ? t("library.common.movie") : t("library.common.series"),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}