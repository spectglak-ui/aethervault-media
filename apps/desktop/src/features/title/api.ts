import { invoke, Channel } from "@tauri-apps/api/core";
import type {
  EpisodeSummary,
  FacetCounts,
  SagaStatus,
  SearchFacets,
  SmartCollection,
  TitleDetails,
  TitleSearchQuery,
  TitleSearchResult,
  TitleSummary,
} from "@aethervault/shared-types";

/** Rangée « Continuer à regarder » (Étape 8). */
export interface ContinueWatchingItem {
  mediaFileId: number;
  path: string;
  libraryId: number;
  titleId: number;
  titleName: string;
  kind: string;
  categoryKey: string;
  poster: string | null;
  label: string;
  positionSeconds: number;
  durationSeconds: number;
}

export interface CollectionRecord {
  id: number;
  name: string;
  description: string | null;
  count: number;
}

/** Time Capsule (Étape 8). */
export interface WatchStats {
  totalHours: number;
  sessionCount: number;
  uniqueTitles: number;
  uniqueGenres: number;
}
export interface WatchSession {
  titleId: number;
  titleName: string;
  categoryKey: string;
  poster: string | null;
  positionSeconds: number;
  endedAt: string;
}

/** 0.6.0 : acteur d'un titre (crédits TMDB). */
export interface PersonCredit {
  person_id: number;
  name: string;
  character: string | null;
  profile_path: string | null;
}
/** 0.6.0 : fiche personne. */
export interface PersonInfo {
  name: string;
  biography: string | null;
  profile_path: string | null;
}
export const personApi = {
  credits: (titleId: number) => invoke<PersonCredit[]>("get_title_cast", { titleId }),
  person: (personId: number) => invoke<PersonInfo>("get_person", { personId }),
  titles: (personId: number) => invoke<TitleSummary[]>("list_person_titles", { personId }),
};

/** FONCTIONNALITÉ (correction manuelle de correspondance TMDB). */
export interface TmdbSearchCandidate {
  tmdb_id: number;
  name: string;
  year: number | null;
  overview: string | null;
  poster_url: string | null;
}

export interface TmdbPosterOption {
  file_path: string;
  thumb_url: string;
  full_url: string;
  lang: string | null;
  width: number | null;
  height: number | null;
  vote_average: number | null;
}

export interface TitlePosterCatalog {
  has_tmdb_id: boolean;
  has_api_key: boolean;
  tmdb_id: number | null;
  posters: TmdbPosterOption[];
}

export interface TmdbTrailerOption {
  key: string;
  name: string;
  video_type: string;
  official: boolean;
  lang: string | null;
}

export interface TitleTrailerCatalog {
  has_tmdb_id: boolean;
  has_api_key: boolean;
  selected_key: string | null;
  tmdb_options: TmdbTrailerOption[];
}

export interface YoutubeTrailerSearchResult {
  key: string;
  title: string;
  channel: string | null;
  duration_seconds: number | null;
}

export const titleApi = {
  listByCategory: (categoryId: number) =>
    invoke<TitleSummary[]>("list_titles_by_category", { categoryId }),
  getDetails: (titleId: number) => invoke<TitleDetails>("get_title_details", { titleId }),
  listEpisodes: (seasonId: number) => invoke<EpisodeSummary[]>("list_episodes", { seasonId }),
  setPoster: (titleId: number, sourcePath: string | null) =>
    invoke<void>("set_title_poster", { titleId, sourcePath }),
  setBanner: (titleId: number, sourcePath: string | null) =>
    invoke<void>("set_title_banner", { titleId, sourcePath }),
  remove: (titleId: number) => invoke<void>("delete_title", { titleId }),
  recent: () => invoke<TitleSummary[]>("list_recent_titles"),
  hero: () => invoke<TitleDetails | null>("get_home_hero"),
    /** Accueil (Étape 8) : rangée « Continuer à regarder ». */
  continueWatching: () => invoke<ContinueWatchingItem[]>("list_continue_watching"),
  /** Collections (Étape 8). */
  createCollection: (name: string) => invoke<number>("create_collection", { name }),
  listCollections: () => invoke<CollectionRecord[]>("list_collections"),
  deleteCollection: (id: number) => invoke<void>("delete_collection", { id }),
  addToCollection: (collectionId: number, titleId: number) =>
    invoke<void>("add_to_collection", { collectionId, titleId }),
  removeFromCollection: (collectionId: number, titleId: number) =>
    invoke<void>("remove_from_collection", { collectionId, titleId }),
  listCollectionTitles: (collectionId: number) =>
    invoke<TitleSummary[]>("list_collection_titles", { collectionId }),
  listCollectionsForTitle: (titleId: number) => invoke<number[]>("list_collections_for_title", { titleId }),
  search: (query: Partial<TitleSearchQuery>) =>
    invoke<TitleSearchResult[]>("search_titles", { query }),
  facets: () => invoke<SearchFacets>("search_facets"),
  /** Compteurs de facettes pour les filtres (liste vide = catalogue public). */
  facetCounts: (categoryKeys: string[]) =>
    invoke<FacetCounts>("search_facet_counts", { categoryKeys }),
  /** Collections intelligentes (saga, genre, réalisateur, acteur, studio, décennie, qualité…). */
  smartCollections: () => invoke<SmartCollection[]>("list_smart_collections"),
  smartCollectionTitles: (kind: string, key: string) =>
    invoke<TitleSummary[]>("list_smart_collection_titles", { kind, key }),
  sagaStatus: () => invoke<SagaStatus>("get_saga_status"),
  detectSagas: () => invoke<boolean>("detect_sagas"),
      /** Time Capsule (Étape 8). */
  watchStats: () => invoke<WatchStats>("get_watch_stats"),
  topGenres: (limit = 6) => invoke<[string, number][]>("get_top_genres", { limit }),
  topTitles: (limit = 12) => invoke<TitleSummary[]>("get_top_titles", { limit }),
  watchSessions: (from: string, to: string) =>
    invoke<WatchSession[]>("get_watch_sessions", { from, to }),
  similar: (titleId: number, limit = 12) =>
    invoke<TitleSummary[]>("list_similar_titles", { titleId, limit }),
  recordWatch: (mediaFileId: number, positionSeconds: number, durationSeconds: number) =>
    invoke<void>("record_watch", { mediaFileId, positionSeconds, durationSeconds }),
  /** FONCTIONNALITÉ : correction manuelle de correspondance TMDB. */
  searchTmdbMatches: (kind: string, query: string) =>
    invoke<TmdbSearchCandidate[]>("search_tmdb_matches", { kind, query }),
  rematchTmdb: (titleId: number, tmdbId: number) =>
    invoke<void>("rematch_title_tmdb", { titleId, tmdbId }),
  /** Choix d'une affiche parmi les posters TMDB disponibles. */
  listTmdbPosters: (titleId: number) =>
    invoke<TitlePosterCatalog>("list_title_tmdb_posters", { titleId }),
  setTmdbPoster: (titleId: number, filePath: string) =>
    invoke<void>("set_title_tmdb_poster", { titleId, filePath }),
  /** Choix de la bande-annonce YouTube (TMDB, recherche YouTube ou URL). */
  listTrailerOptions: (titleId: number) =>
    invoke<TitleTrailerCatalog>("list_title_trailer_options", { titleId }),
  setCustomTrailer: (titleId: number, youtubeKeyOrUrl: string | null) =>
    invoke<string | null>("set_title_trailer", { titleId, youtubeKeyOrUrl }),
  searchYoutubeTrailers: (query: string) =>
    invoke<YoutubeTrailerSearchResult[]>("player_search_trailers", { query }),
};