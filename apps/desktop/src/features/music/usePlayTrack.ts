import { useCallback, useEffect, useRef, useState } from "react";
import { usePlayerCore } from "../../player/PlayerContext";
import { watchUrl } from "../vaulttube/api";
import { errorMessage, musicApi, type MusicTrack } from "./api";
import { useI18n } from "../../i18n";

/**
 * Lance un titre du catalogue dans le lecteur audio : retrouve la bonne vidéo
 * YouTube (version audio officielle, durée cohérente — le choix est mémorisé pour
 * la fois suivante) puis l'envoie à la file de lecture.
 *
 * - Non bloquant : cliquer un autre titre pendant une résolution annule l'attente
 *   du précédent (dernier clic prioritaire).
 * - Pré-résout silencieusement le titre suivant d'une liste/album après 2,5 s.
 */
export function usePlayTrack() {
  const { t } = useI18n();
  const { playQueue } = usePlayerCore();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqGenRef = useRef(0);
  const prewarmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      reqGenRef.current += 1;
      if (prewarmTimerRef.current !== null) {
        window.clearTimeout(prewarmTimerRef.current);
      }
    };
  }, []);

  const play = useCallback(
    async (track: MusicTrack, contextList?: MusicTrack[]) => {
      const gen = ++reqGenRef.current;
      if (prewarmTimerRef.current !== null) {
        window.clearTimeout(prewarmTimerRef.current);
        prewarmTimerRef.current = null;
      }
      setBusyId(track.id);
      setError(null);
      try {
        const resolution = await musicApi.resolveTrack(track);
        if (gen !== reqGenRef.current) return;

        const queue = [
          {
            id: 0,
            title: track.artist ? `${track.title} — ${track.artist}` : track.title,
            path: watchUrl("youtube", resolution.video_id),
            libraryId: -1,
            mode: "audio" as const,
            thumbnail:
              track.cover_url ||
              `https://i.ytimg.com/vi/${resolution.video_id}/hqdefault.jpg`,
            youtubeId: resolution.video_id,
            channel: track.artist || undefined,
          },
        ];

        playQueue(queue, 0);

        // Pré-résolution silencieuse de la piste suivante d'un album/résultat
        // pour accélérer la prochaine lecture sans concurrencer le démarrage courant.
        if (contextList && contextList.length > 1) {
          const idx = contextList.findIndex((item) => item.id === track.id);
          const next = idx >= 0 && idx + 1 < contextList.length ? contextList[idx + 1] : null;
          if (next) {
            prewarmTimerRef.current = window.setTimeout(() => {
              if (gen !== reqGenRef.current) return;
              void musicApi.resolveTrack(next).catch(() => {});
            }, 2500);
          }
        }
      } catch (e) {
        if (gen !== reqGenRef.current) return;
        setError(errorMessage(e, t("aetherfy.music.resolveTrackFailed")));
      } finally {
        if (gen === reqGenRef.current) {
          setBusyId(null);
        }
      }
    },
    [playQueue, t]
  );

  return { play, busyId, error, clearError: () => setError(null) };
}
