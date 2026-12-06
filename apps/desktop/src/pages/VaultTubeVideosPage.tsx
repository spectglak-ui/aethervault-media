import { useCallback, useEffect, useMemo, useState, type CSSProperties } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ListPlus, ListVideo, RefreshCw } from "lucide-react";
import { Button } from "@aethervault/ui-kit";
import {
  vaultTubeApi,
  videoThumb,
  watchUrl,
  type VaultTubeSubscription,
  type VaultTubeVideo,
} from "../features/vaulttube/api";
import { usePlayerCore } from "../player/PlayerContext";
import { artistFromChannel } from "../features/vaulttube/artist";
import { VaultTubeVideoGrid } from "./VaultTubeVideoGrid";
import { VaultTubeTrackList } from "./VaultTubeTrackList";
import { VaultTubePlaylistPicker, type PickableVideo } from "../components/VaultTubePlaylistPicker";
import "./pages.css";
import { useGoBack } from "../hooks/useGoBack";
import { useI18n } from "../i18n";

type SortKey = "recent" | "old" | "alpha";

const selectStyle: CSSProperties = {
  background: "#131318",
  border: "1px solid #2a2a32",
  borderRadius: 8,
  color: "#e8e8ec",
  padding: "8px 10px",
  fontSize: 13,
  outline: "none",
};

/** 0.4.0 — Vidéos d'un abonnement : tri, playlists liées, lecture en un
 * clic. Phase 3 : chaque élément de la file porte `mode` → la vue
 * immersive (audio Spotify / vidéo YouTube) s'ouvre automatiquement. */
export function VaultTubeVideosPage() {
  const { t, locale } = useI18n();
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { playQueue } = usePlayerCore();
  const [pickerVideo, setPickerVideo] = useState<PickableVideo | null>(null);
  const [subscription, setSubscription] = useState<VaultTubeSubscription | null>(null);
  const [videos, setVideos] = useState<VaultTubeVideo[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [sort, setSort] = useState<SortKey>("recent");

  const refresh = useCallback(() => {
    if (!id) return;
    const sid = Number(id);
    void Promise.all([vaultTubeApi.listSubscriptions(), vaultTubeApi.listVideos(sid)]).then(
      ([subs, vids]) => {
        setSubscription(subs.find((s) => s.id === sid) ?? null);
        setVideos(vids);
      }
    );
  }, [id]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Retour : page précédente, sinon l'accueil de l'espace (Musique ou Vidéo) de l'abonnement.
  const goBack = useGoBack(subscription?.mode === "audio" ? "/vaulttube/music" : "/vaulttube/video");

  const sorted = useMemo(() => {
  const arr = [...videos];
  if (sort === "recent") {
    // Ordre YouTube original : les vidéos les plus récentes dans la
    // playlist/chaîne sont insérées en premier lors de la sync (id décroissant).
    arr.sort((a, b) => b.id - a.id);
  } else if (sort === "old") {
    // Ordre YouTube inversé : les vidéos les plus anciennes dans la
    // playlist/chaîne (id croissant).
    arr.sort((a, b) => a.id - b.id);
  } else {
    // Alphabétique par titre
    arr.sort((a, b) => a.title.localeCompare(b.title, locale));
  }
  return arr;
}, [videos, sort, locale]);

  const handleRefresh = async () => {
    if (!id) return;
    setRefreshing(true);
    try {
      await vaultTubeApi.refreshSubscription(Number(id));
      refresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handlePlay = (clicked: VaultTubeVideo) => {
    const queue = sorted.map((v, i) => ({
      id: v.id || i + 1,
      title: v.title,
      path: watchUrl(v.source, v.youtube_id),
      libraryId: -1,
      mode: v.mode,
      thumbnail:
        v.thumbnail_url ??
        (v.source === "youtube" ? `https://i.ytimg.com/vi/${v.youtube_id}/hqdefault.jpg` : undefined),
      youtubeId: v.source === "youtube" ? v.youtube_id : undefined,
      channel:
        artistFromChannel(v.channel) ??
        artistFromChannel(subscription?.name) ??
        subscription?.name ??
        undefined,
    }));
    const index = sorted.findIndex((v) => v.youtube_id === clicked.youtube_id);
    if (index !== -1) playQueue(queue, index);
  };

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 18 }}>
        <Button variant="secondary" onClick={goBack}>
          <ArrowLeft size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
          {t("common.back")}
        </Button>
        {subscription?.thumbnail_url ? (
          <img
            src={subscription.thumbnail_url}
            alt=""
            style={{ width: 40, height: 40, borderRadius: "50%", objectFit: "cover" }}
          />
        ) : (
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: "50%",
              background: "linear-gradient(135deg, var(--color-accent, #7c5cff), #4c3a99)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontWeight: 700,
              color: "#fff",
            }}
          >
            {(subscription?.name ?? "?").charAt(0).toUpperCase()}
          </div>
        )}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 20, fontWeight: 700 }}>
            {subscription?.name ?? t("aetherfy.vaultTube.videosLoading")}
          </div>
          <div
            style={{
              fontSize: 12,
              color: subscription?.mode === "audio" ? "#1db954" : "var(--color-text-muted, #9a9aa3)",
            }}
          >
            {videos.length} {subscription?.mode === "audio" ? t("aetherfy.vaultTube.tracksCountLabel") : t("aetherfy.vaultTube.videosCountLabel")}
          </div>
        </div>
        <select
          value={sort}
          onChange={(e) => setSort(e.target.value as SortKey)}
          style={selectStyle}
          title={t("aetherfy.vaultTube.sortVideosTitle")}
        >
          <option value="recent">{t("aetherfy.vaultTube.sortRecent")}</option>
          <option value="old">{t("aetherfy.vaultTube.sortOld")}</option>
          <option value="alpha">{t("aetherfy.vaultTube.sortAlpha")}</option>
        </select>
        <Button variant="secondary" onClick={() => navigate(`/vaulttube/${id}/playlists`)}>
          <ListVideo size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
          {t("aetherfy.vaultTube.playlistsBtn")}
        </Button>
        <Button variant="secondary" onClick={() => void handleRefresh()} disabled={refreshing}>
          <RefreshCw size={14} style={{ marginRight: 6, verticalAlign: "text-bottom" }} />
          {refreshing ? t("aetherfy.vaultTube.syncingBtn") : t("aetherfy.vaultTube.refreshBtn")}
        </Button>
      </div>

      {sorted.length === 0 && !refreshing && (
        <p style={{ color: "var(--color-text-muted, #9a9aa3)", textAlign: "center", padding: 40 }}>
          {t("aetherfy.vaultTube.videosEmpty")}
        </p>
      )}

      {/* FONCTIONNALITÉ (refonte UI AetherFy, Phase 2) : une chaîne ou
          playlist suivie en mode musique s'affiche en liste dense façon
          Spotify plutôt qu'en grille de vignettes 16:9 — auparavant les
          DEUX modes partageaient la même grille, même en mode musique.
          Le mode vidéo garde `VaultTubeVideoGrid`, inchangée. */}
      {subscription?.mode === "audio" ? (
        <VaultTubeTrackList
          items={sorted.map((v, i) => ({
            key: `${v.youtube_id}-${i}`,
            title: v.title,
            subtitle: subscription?.name ?? null,
            thumbnailUrl: videoThumb(v),
            durationSeconds: v.duration_seconds,
          }))}
          onPlay={(index) => handlePlay(sorted[index])}
          renderActions={(index) => (
            <button
              title={t("aetherfy.vaultTube.addToPlaylistTitle")}
              style={{ background: "transparent", border: "none", cursor: "pointer", color: "var(--color-text-muted, #9a9aa3)", padding: 6, display: "inline-flex" }}
              onClick={() =>
                setPickerVideo({
                  youtube_id: sorted[index].youtube_id,
                  title: sorted[index].title,
                  thumbnail_url: sorted[index].thumbnail_url,
                  duration_seconds: sorted[index].duration_seconds,
                  channel: null,
                  source: sorted[index].source,
                })
              }
            >
              <ListPlus size={15} />
            </button>
          )}
        />
      ) : (
        <VaultTubeVideoGrid
          videos={sorted}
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
        <VaultTubePlaylistPicker video={pickerVideo} onClose={() => setPickerVideo(null)} mode={subscription?.mode} />
      )}
    </div>
  );
}