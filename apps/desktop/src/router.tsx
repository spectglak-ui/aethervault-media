import { lazy, Suspense, type ReactNode } from "react";
import { TvPage } from "./pages/TvPage";
import { createHashRouter, Navigate, useLocation, useRouteError } from "react-router-dom";
import { AppShell } from "./layout/AppShell";
import { HomePage } from "./pages/HomePage";
import { CategoryPage } from "./pages/CategoryPage";
import { TitleDetailPage } from "./pages/TitleDetailPage";
import { SeasonEpisodesPage } from "./pages/SeasonEpisodesPage";
import { LibraryPage } from "./pages/LibraryPage";
import { LibraryDetailPage } from "./pages/LibraryDetailPage";
import { SearchPage } from "./pages/SearchPage";
import { CollectionsPage } from "./pages/CollectionsPage";
import { WatchlistPage } from "./pages/WatchlistPage";
import { SharePage } from "./pages/SharePage";
import { ProfilesPage } from "./pages/ProfilesPage";
import { VaultTubePage } from "./pages/VaultTubePage";
import { AetherFyGatewayPage } from "./pages/AetherFyGatewayPage";
import { VaultTubeVideosPage } from "./pages/VaultTubeVideosPage";
import { VaultTubePlaylistsPage } from "./pages/VaultTubePlaylistsPage";
import { VaultTubePlaylistPreviewPage } from "./pages/VaultTubePlaylistPreviewPage";
import { VaultTubeUserPlaylistPage } from "./pages/VaultTubeUserPlaylistPage";
import { PersonPage } from "./pages/PersonPage";
import { ReadingHomePage } from "./pages/ReadingHomePage";
import { ReadingLibraryPage } from "./pages/ReadingLibraryPage";
import { AetherFyShell } from "./features/aetherfy/AetherFyShell";
import { AetherFyHomePage } from "./features/aetherfy/AetherFyHomePage";
import { AetherFySubscriptionPage } from "./features/aetherfy/AetherFySubscriptionPage";
import { AetherFyChannelPlaylistPage } from "./features/aetherfy/AetherFyChannelPlaylistPage";
import { MusicSearchTabs } from "./features/music/MusicSearchTabs";
import { MusicArtistPage } from "./features/music/MusicArtistPage";
import { MusicAlbumPage } from "./features/music/MusicAlbumPage";
import { ProvidersPage } from "./pages/ProvidersPage";
import {
  AetherFyTrendingPage,
  AetherFyLivePage,
  AetherFyMusicPage,
  AetherFySubscriptionsPage,
  AetherFyLibraryPage,
  AetherFyUserPlaylistPage,
  AetherFyHistoryPage,
  AetherFyWatchLaterPage,
  AetherFyLikedPage,
} from "./features/aetherfy/AetherFyPages";
import "./features/aetherfy/aetherfy.css";

const TvWatchPage = lazy(() =>
  import("./pages/TvWatchPage").then((m) => ({ default: m.TvWatchPage })),
);
const PrivatePage = lazy(() =>
  import("./pages/PrivatePage").then((m) => ({ default: m.PrivatePage })),
);
const PrivateAlbumPage = lazy(() =>
  import("./pages/PrivateAlbumPage").then((m) => ({ default: m.PrivateAlbumPage })),
);
const PrivateImageLibraryPage = lazy(() =>
  import("./pages/PrivateImageLibraryPage").then((m) => ({ default: m.PrivateImageLibraryPage })),
);
const PrivateVideoLibraryPage = lazy(() =>
  import("./pages/PrivateVideoLibraryPage").then((m) => ({ default: m.PrivateVideoLibraryPage })),
);
const StatsPage = lazy(() =>
  import("./pages/StatsPage").then((m) => ({ default: m.StatsPage })),
);
const SettingsPage = lazy(() =>
  import("./pages/SettingsPage").then((m) => ({ default: m.SettingsPage })),
);
const ExperimentalPlayerPage = lazy(() =>
  import("./pages/ExperimentalPlayerPage").then((m) => ({ default: m.ExperimentalPlayerPage })),
);
const ReadingBookPage = lazy(() =>
  import("./pages/ReadingBookPage").then((m) => ({ default: m.ReadingBookPage })),
);
const AetherFyWatchPage = lazy(() =>
  import("./features/aetherfy/AetherFyWatchPage").then((m) => ({ default: m.AetherFyWatchPage })),
);
const RoulettePage = lazy(() =>
  import("./pages/RoulettePage").then((m) => ({ default: m.RoulettePage })),
);
const TorrentProvidersPage = lazy(() =>
  import("./pages/TorrentProvidersPage").then((m) => ({ default: m.TorrentProvidersPage })),
);

function withSuspense(node: ReactNode) {
  return <Suspense fallback={null}>{node}</Suspense>;
}

/**
Routeur "hash" (#/...) plutôt que "browser" : évite d'avoir à configurer
un fallback serveur pour les routes profondes dans une application desktop
packagée, où il n'y a pas de vrai serveur HTTP derrière chaque chemin.
Depuis l'Étape 4, la navigation principale suit la hiérarchie de la doc
§6.7 (Accueil → Catégorie → Titre → Saison → Épisode) plutôt que l'ancien
`/library` générique — conservé sous `/libraries` comme vue
d'administration transverse (voir `LibraryPage`), plus comme point
d'entrée principal.
0.7.2 : le lecteur de livre (`/reading/book/:id`) est déclaré HORS de
`AppShell` : route immersive plein écran, sans sidebar ni TopBar (le
fond animé global `AppBackdrop` reste visible — il est monté au-dessus
du routeur dans `App.tsx`). L'import mort `BookReaderPage` a été
supprimé (fichier absent du dossier `features/reader`).
*/
/** L'ancienne page « Explorer » n'existe plus : ses liens (`/explore?q=…`)
    arrivent sur la recherche avancée, paramètres conservés. */
function ExploreRedirect() {
  const { search } = useLocation();
  return <Navigate to={`/search${search}`} replace />;
}

function RouteErrorFallback() {
  const error = useRouteError();
  const detail = error instanceof Error ? error.message : String(error ?? "");
  return (
    <div
      style={{
        minHeight: "65vh",
        display: "grid",
        placeItems: "center",
        padding: 32,
        color: "#eef0f7",
        textAlign: "center",
      }}
    >
      <div
        style={{
          maxWidth: 460,
          padding: 24,
          borderRadius: 16,
          background: "rgba(18, 20, 30, 0.86)",
          border: "1px solid rgba(255, 255, 255, 0.12)",
          display: "grid",
          gap: 12,
          justifyItems: "center",
        }}
      >
        <h2 style={{ margin: 0, fontSize: "1.15rem" }}>
          Chargement de la page interrompu
        </h2>
        <p style={{ margin: 0, fontSize: "0.88rem", opacity: 0.78 }}>
          {detail || "Le module de cette page n'a pas pu être chargé."}
        </p>
        <div style={{ display: "flex", gap: 10 }}>
          <button
            type="button"
            className="avm-btn avm-btn--primary"
            onClick={() => window.location.reload()}
          >
            Recharger
          </button>
          <button
            type="button"
            className="avm-btn avm-btn--secondary"
            onClick={() => {
              window.location.hash = "#/";
              window.location.reload();
            }}
          >
            Accueil
          </button>
        </div>
      </div>
    </div>
  );
}

export const router = createHashRouter([
  {
    element: <AppShell />,
    errorElement: <RouteErrorFallback />,
    children: [
	  { path: "/tv", element: <TvPage /> },
      { path: "/tv/watch/:id", element: withSuspense(<TvWatchPage />) },
      { path: "/", element: <HomePage /> },
      { path: "/reading", element: <ReadingHomePage /> },
      { path: "/reading/library/:id", element: <ReadingLibraryPage /> },
      { path: "/category/:key", element: <CategoryPage /> },
      { path: "/category/:key/title/:titleId", element: <TitleDetailPage /> },
      {
        path: "/category/:key/title/:titleId/season/:seasonId",
        element: <SeasonEpisodesPage />,
      },
      { path: "/private", element: withSuspense(<PrivatePage />) },
      { path: "/private/videos/:id", element: withSuspense(<PrivateVideoLibraryPage />) },
      { path: "/private/images/:id", element: withSuspense(<PrivateImageLibraryPage />) },
      // Tuile « AetherFy » de l'accueil : page de transition Vidéo / Musique.
      // `VaultTubePage` reste utilisée par `/vaulttube/video` et `/vaulttube/music`.
      { path: "/vaulttube", element: <AetherFyGatewayPage /> },
      { path: "/vaulttube/video", element: <VaultTubePage defaultMode="video" /> },
      { path: "/vaulttube/music", element: <VaultTubePage defaultMode="audio" /> },
      { path: "/vaulttube/music/artist/:artistId", element: <MusicArtistPage /> },
      { path: "/vaulttube/music/album/:albumId", element: <MusicAlbumPage /> },
      { path: "/vaulttube/:id", element: <VaultTubeVideosPage /> },
      { path: "/vaulttube/playlist/:playlistId", element: <VaultTubePlaylistPreviewPage /> },
      { path: "/vaulttube/:id/playlists", element: <VaultTubePlaylistsPage /> },
      { path: "/vaulttube/myplaylist/:id", element: <VaultTubeUserPlaylistPage /> },
	  { path: "/providers", element: <ProvidersPage /> },
      {
        path: "/private/images/:libraryId/albums/:folderId",
        element: withSuspense(<PrivateAlbumPage />),
      },
      { path: "/libraries", element: <LibraryPage /> },
      { path: "/libraries/:id", element: <LibraryDetailPage /> },
      { path: "/search", element: <SearchPage /> },
      // Ancienne page « Explorer » : redirige vers la recherche avancée (liens et favoris existants).
      { path: "/explore", element: <ExploreRedirect /> },
      { path: "/collections", element: <CollectionsPage /> },
      { path: "/watchlist", element: <WatchlistPage /> },
      { path: "/roulette", element: withSuspense(<RoulettePage />) },
      { path: "/torrent-providers", element: withSuspense(<TorrentProvidersPage />) },
      { path: "/share", element: <SharePage /> },
      { path: "/stats", element: withSuspense(<StatsPage />) },
      { path: "/profiles", element: <ProfilesPage /> },
      { path: "/settings", element: withSuspense(<SettingsPage />) },
      { path: "/person/:personId", element: <PersonPage /> },
      {
        path: "/experimental-player",
        element: withSuspense(<ExperimentalPlayerPage />),
      },
      {
        path: "/aetherfy",
        element: <AetherFyShell />,
        children: [
          { index: true, element: <AetherFyHomePage /> },
          { path: "watch/:videoId", element: withSuspense(<AetherFyWatchPage />) },
          { path: "subscription/:id", element: <AetherFySubscriptionPage /> },
          { path: "yt-playlist/:ytId", element: <AetherFyChannelPlaylistPage /> },
          { path: "playlist-preview", element: <AetherFyChannelPlaylistPage /> },
          { path: "trending", element: <AetherFyTrendingPage /> },
          { path: "subscriptions", element: <AetherFySubscriptionsPage /> },
          { path: "library", element: <AetherFyLibraryPage /> },
          { path: "playlist/:id", element: <AetherFyUserPlaylistPage /> },
          { path: "history", element: <AetherFyHistoryPage /> },
          { path: "watch-later", element: <AetherFyWatchLaterPage /> },
          { path: "liked", element: <AetherFyLikedPage /> },
          { path: "music", element: <AetherFyMusicPage /> },
          { path: "music/artist/:artistId", element: <MusicArtistPage /> },
          { path: "music/album/:albumId", element: <MusicAlbumPage /> },
          { path: "live", element: <AetherFyLivePage /> },
          { path: "search", element: <MusicSearchTabs /> },
        ],
      },
    ],
  },
  // 0.7.2 : lecteur de livre immersif — rendu HORS AppShell : ni sidebar,
  // ni TopBar, ni aucun élément de l'interface générale ne transparaît
  // sous la scène de lecture transparente.
  { path: "/reading/book/:id", element: withSuspense(<ReadingBookPage />) },
]);