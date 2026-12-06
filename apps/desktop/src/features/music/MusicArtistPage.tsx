import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { AlbumCard } from "./AlbumCard";
import { errorMessage, musicApi, type MusicAlbum } from "./api";
import { useGoBack } from "../../hooks/useGoBack";
import { useI18n } from "../../i18n";
import "./music.css";

const SECTIONS: {
  kind: string;
  labelKey:
    | "aetherfy.music.sectionAlbums"
    | "aetherfy.music.sectionEps"
    | "aetherfy.music.sectionSingles";
}[] = [
  { kind: "album", labelKey: "aetherfy.music.sectionAlbums" },
  { kind: "ep", labelKey: "aetherfy.music.sectionEps" },
  { kind: "single", labelKey: "aetherfy.music.sectionSingles" },
];

/** Fiche artiste : discographie (albums, EP, singles) classée du plus récent au plus ancien. */
export function MusicArtistPage() {
  const { t } = useI18n();
  const { artistId = "" } = useParams();
  const goBack = useGoBack("/vaulttube/music");
  const [albums, setAlbums] = useState<MusicAlbum[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setAlbums(null);
    setError(null);
    musicApi
      .artistAlbums(artistId)
      .then((list) => {
        if (!cancelled) setAlbums(list);
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e, t("aetherfy.music.discographyUnavailable")));
      });
    return () => {
      cancelled = true;
    };
  }, [artistId, t]);

  const artistName = albums?.find((a) => a.artist)?.artist ?? t("aetherfy.music.artistFallback");

  return (
    <div className="avm-music-page">
      <button type="button" className="avm-music-back" onClick={goBack}>
        <ArrowLeft size={16} aria-hidden="true" /> {t("aetherfy.music.back")}
      </button>
      <h1 className="avm-music-page__title">{artistName}</h1>

      {!albums && !error && <div className="avm-music-empty">{t("aetherfy.music.loadingDiscography")}</div>}
      {error && (
        <div className="avm-music-empty">
          <div className="avm-music-empty__title">{error}</div>
        </div>
      )}
      {albums && albums.length === 0 && (
        <div className="avm-music-empty">
          <div className="avm-music-empty__title">{t("aetherfy.music.noReleases")}</div>
        </div>
      )}
      {albums &&
        SECTIONS.map(({ kind, labelKey }) => {
          const list = albums.filter((a) => a.kind === kind);
          if (list.length === 0) return null;
          return (
            <section key={kind} className="avm-music-section">
              <h2 className="avm-music-section__title">{t(labelKey)}</h2>
              <div className="avm-music-grid">
                {list.map((album) => (
                  <AlbumCard key={album.id} album={album} showArtist={false} />
                ))}
              </div>
            </section>
          );
        })}
    </div>
  );
}
