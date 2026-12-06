import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, Plus } from "lucide-react";
import { Button } from "@aethervault/ui-kit";
import { vaultTubeApi, type PlaybackMode, type VaultTubeVideo } from "../features/vaulttube/api";
import { addSubscriptionInMode } from "../features/vaulttube/followMode";
import { usePlayerCore } from "../player/PlayerContext";
import { artistFromChannel } from "../features/vaulttube/artist";
import { useGoBack } from "../hooks/useGoBack";
import { VaultTubeVideoGrid } from "./VaultTubeVideoGrid";
import { VaultTubePlaylistPicker, type PickableVideo } from "../components/VaultTubePlaylistPicker";
import { useI18n } from "../i18n";
import "./pages.css";

/** 0.4.0 — Aperçu d'une playlist NON suivie : vidéos chargées en direct
 * via yt-dlp, lecture immédiate, et « Suivre » pour l'ajouter. */
export function VaultTubePlaylistPreviewPage() {
  const { t } = useI18n();
  const { playlistId } = useParams<{ playlistId: string }>();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // L'espace d'où l'on vient (`?mode=audio` depuis Musique, `?mode=video` depuis Vidéo) : la
  // playlist est suivie DANS cet espace, puis on y retourne.
  const asked = params.get("mode");
  const mode: PlaybackMode | undefined = asked === "audio" || asked === "video" ? asked : undefined;
  const goBack = useGoBack(mode === "audio" ? "/vaulttube/music" : "/aetherfy");
  const { playQueue } = usePlayerCore();
  const [videos, setVideos] = useState<VaultTubeVideo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [following, setFollowing] = useState(false);
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);
  const url = `https://www.youtube.com/playlist?list=${playlistId ?? ""}`;

  useEffect(() => {
    setVideos(null);
    setError(null);
    vaultTubeApi
      .previewVideos(url)
      .then(setVideos)
      .catch((e) => {
        setError(String(e));
        setVideos([]);
      });
  }, [url]);

  const handleFollow = async () => {
    setFollowing(true);
    try {
      await addSubscriptionInMode(url, mode);
      navigate(mode === "audio" ? "/vaulttube/music" : mode === "video" ? "/aetherfy" : "/vaulttube");
    } catch (e) {
      setError(String(e));
      setFollowing(false);
    }
  };

  const handlePlay = (clicked: VaultTubeVideo) => {
    const list = videos ?? [];
    const queue = list.map((v, i) => ({
      id: i + 1,
      title: v.title,
      path: `https://www.youtube.com/watch?v=${v.youtube_id}`,
      libraryId: -1,
      mode: mode === "audio" ? ("audio" as const) : undefined,
      thumbnail: v.thumbnail_url ?? `https://i.ytimg.com/vi/${v.youtube_id}/hqdefault.jpg`,
      youtubeId: v.youtube_id,
      channel: artistFromChannel(v.channel) ?? v.channel ?? undefined,
    }));
    const index = list.findIndex((v) => v.youtube_id === clicked.youtube_id);
    if (index !== -1) playQueue(queue, index);
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 18 }}>
        <Button variant="secondary" onClick={goBack}>
          <ArrowLeft size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
          {t("aetherfy.vaultTube.previewBack")}
        </Button>
        <div style={{ flex: 1, fontSize: 20, fontWeight: 700 }}>
          {videos === null ? t("aetherfy.vaultTube.previewLoading") : t("aetherfy.vaultTube.previewTitle", { count: videos.length })}
        </div>
        <Button onClick={() => void handleFollow()} disabled={following}>
          <Plus size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
          {following ? t("aetherfy.vaultTube.adding") : t("aetherfy.vaultTube.previewFollow")}
        </Button>
      </div>

      {error && (
        <div
          style={{
            padding: "9px 12px",
            borderRadius: 8,
            background: "rgba(239,68,68,.12)",
            color: "#fca5a5",
            marginBottom: 16,
            fontSize: 13,
          }}
        >
          {error}
        </div>
      )}

      {videos !== null && videos.length === 0 && !error && (
        <p style={{ color: "var(--color-text-muted, #9a9aa3)", textAlign: "center", padding: 40 }}>
          {t("aetherfy.vaultTube.previewEmpty")}
        </p>
      )}

      {videos !== null && (
        <VaultTubeVideoGrid
          videos={videos}
          onPlay={handlePlay}
          onAddToPlaylist={(v) =>
                        setPickerVideo({
              youtube_id: v.youtube_id,
              title: v.title,
              thumbnail_url: v.thumbnail_url,
              duration_seconds: v.duration_seconds,
              channel: null,
              source: v.source,
            })
          }
        />
      )}
      {pickerVideo && (
        <VaultTubePlaylistPicker video={pickerVideo} onClose={() => setPickerVideo(null)} mode={mode} />
      )}
    </div>
  );
}