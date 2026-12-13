import { useCallback, useEffect, useRef, useState } from "react";
import type { PlayableMedia } from "@aethervault/shared-types";
import { usePlayerCore } from "../../player/PlayerContext";
import { watchUrl } from "../vaulttube/api";
import { errorMessage, musicApi, type MusicTrack } from "./api";
import { useI18n } from "../../i18n";

/**
 * Lance un titre du catalogue dans le lecteur audio : retrouve la bonne vidéo
 * YouTube (version audio officielle, durée cohérente — le choix est mémorisé pour
 * la fois suivante) puis envoie la file complète (album ou résultats) au lecteur.
 *
 * - Non bloquant : cliquer un autre titre pendant une résolution annule l'attente
 *   du précédent (dernier clic prioritaire).
 * - Les autres pistes de la liste restent en file avec leurs métadonnées et sont
 *   pré-résolues en arrière-plan par `PlayerContext` avant l'enchaînement.
 */
export function usePlayTrack() {
  const { t } = useI18n();
  const { playQueue } = usePlayerCore();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reqGenRef = useRef(0);

  useEffect(() => {
    return () => {
      reqGenRef.current += 1;
    };
  }, []);

  const play = useCallback(
    async (track: MusicTrack, contextList?: MusicTrack[]) => {
      const gen = ++reqGenRef.current;
      setBusyId(track.id);
      setError(null);
      try {
        const resolution = await musicApi.resolveTrack(track);
        if (gen !== reqGenRef.current) return;

        const list = contextList && contextList.length > 0 ? contextList : [track];
        const startIdx = Math.max(
          0,
          list.findIndex((item) => item.id === track.id)
        );
        const queue: PlayableMedia[] = list.map((item, idx) => {
          const isClicked = idx === startIdx;
          return {
            id: idx + 1,
            title: item.artist ? `${item.title} — ${item.artist}` : item.title,
            path: isClicked ? watchUrl("youtube", resolution.video_id) : "",
            libraryId: -1,
            mode: "audio" as const,
            thumbnail:
              item.cover_url ||
              (isClicked
                ? `https://i.ytimg.com/vi/${resolution.video_id}/hqdefault.jpg`
                : undefined),
            youtubeId: isClicked ? resolution.video_id : undefined,
            channel: item.artist || undefined,
            resolveTrack: isClicked
              ? undefined
              : {
                  id: item.id,
                  artist: item.artist,
                  title: item.title,
                  duration_ms: item.duration_ms,
                },
          };
        });

        playQueue(queue, startIdx);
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
