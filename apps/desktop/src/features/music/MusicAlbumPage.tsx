import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, Disc3, Play } from "lucide-react";
import { TrackRow } from "./TrackRow";
import { errorMessage, musicApi, type MusicAlbumDetail } from "./api";
import { usePlayTrack } from "./usePlayTrack";
import { useGoBack } from "../../hooks/useGoBack";
import { useI18n } from "../../i18n";
import "./music.css";

/** Page d'un album : pochette, informations et liste des pistes. */
export function MusicAlbumPage() {
  const { t } = useI18n();
  const { albumId = "" } = useParams();
  const goBack = useGoBack("/vaulttube/music");
  const [detail, setDetail] = useState<MusicAlbumDetail | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const { play, busyId, error: playError } = usePlayTrack();

  useEffect(() => {
    let cancelled = false;
    setDetail(undefined);
    setError(null);
    musicApi
      .albumTracks(albumId)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e, t("aetherfy.music.albumUnavailable")));
      });
    return () => {
      cancelled = true;
    };
  }, [albumId, t]);

  const totalMs = detail?.tracks.reduce((sum, t) => sum + (t.duration_ms ?? 0), 0) ?? 0;

  const kindMap: Record<string, string> = {
    album: t("aetherfy.music.albumKinds.album"),
    ep: t("aetherfy.music.albumKinds.ep"),
    single: t("aetherfy.music.albumKinds.single"),
    autre: t("aetherfy.music.albumKinds.autre"),
  };

  return (
    <div className="avm-music-page">
      <button type="button" className="avm-music-back" onClick={goBack}>
        <ArrowLeft size={16} aria-hidden="true" /> {t("aetherfy.music.back")}
      </button>

      {detail === undefined && !error && <div className="avm-music-empty">{t("aetherfy.music.loadingAlbum")}</div>}
      {error && (
        <div className="avm-music-empty">
          <div className="avm-music-empty__title">{error}</div>
        </div>
      )}
      {detail === null && (
        <div className="avm-music-empty">
          <div className="avm-music-empty__title">{t("aetherfy.music.albumTracksUnknown")}</div>
        </div>
      )}

      {detail && (
        <>
          <header className="avm-music-album-head">
            <span className="avm-music-cover avm-music-cover--hero">
              <Disc3 size={48} aria-hidden="true" />
              <img
                src={detail.album.cover_url}
                alt=""
                onError={(e) => {
                  e.currentTarget.style.display = "none";
                }}
              />
            </span>
            <div>
              <div className="avm-music-hint">
                {kindMap[detail.album.kind] ?? t("aetherfy.music.albumKinds.album")}
                {detail.album.secondary_types.length > 0 ? ` · ${detail.album.secondary_types.join(", ")}` : ""}
              </div>
              <h1 className="avm-music-page__title">{detail.album.title}</h1>
              <div className="avm-music-hint">
                {detail.album.artist_id ? (
                  <Link to={`/vaulttube/music/artist/${detail.album.artist_id}`}>{detail.album.artist}</Link>
                ) : (
                  detail.album.artist
                )}
                {detail.album.year ? ` · ${detail.album.year}` : ""}
                {` · ${t(detail.tracks.length > 1 ? "aetherfy.music.tracksMany" : "aetherfy.music.tracksOne", {
                  count: detail.tracks.length,
                })}`}
                {totalMs > 0 ? ` · ${Math.round(totalMs / 60000)} min` : ""}
              </div>
              {detail.tracks.length > 0 && (
                <button
                  type="button"
                  className="avm-music-playall"
                  onClick={() => void play(detail.tracks[0], detail.tracks)}
                >
                  <Play size={16} aria-hidden="true" /> {t("aetherfy.music.listen")}
                </button>
              )}
            </div>
          </header>

          {playError && <div className="avm-music-error">{playError}</div>}

          <div className="avm-music-tracks">
            {detail.tracks.map((track) => (
              <TrackRow
                key={`${track.position}-${track.id}`}
                track={track}
                busy={busyId === track.id}
                numbered
                hideAlbum
                onPlay={(tr) => void play(tr, detail.tracks)}
              />
            ))}
          </div>
          {detail.tracks.length > 0 && (
            <p className="avm-music-hint">
              {t("aetherfy.music.albumTrackHint")}
            </p>
          )}
        </>
      )}
    </div>
  );
}
