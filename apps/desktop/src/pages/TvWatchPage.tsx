import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Maximize,
  Minimize,
  Pause,
  Play,
  Radio,
  RotateCw,
  Star,
  Tv,
  Volume2,
  VolumeX,
} from "lucide-react";
import { tvApi, type TvChannel } from "../features/tv/api";
import { usePlayer } from "../player/PlayerContext";
import { PlayerSurface } from "../player/PlayerSurface";
import { playerApi } from "../features/player/api";
import { useI18n } from "../i18n";

export function TvWatchPage() {
  const { t } = useI18n();
  const { id } = useParams<{ id: string }>();
  const channelId = Number(id);
  const navigate = useNavigate();
  const location = useLocation();
  const {
    play,
    stop,
    togglePlay,
    isPlaying,
    volume,
    muted,
    setVolumeLevel,
    toggleMuted,
    lastError,
    dismissError,
  } = usePlayer();
  const [channel, setChannel] = useState<TvChannel | null>(null);
  const [channels, setChannels] = useState<TvChannel[]>([]);
  const [zappingFilter, setZappingFilter] = useState("");
  const [retrySeed, setRetrySeed] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [localFs, setLocalFs] = useState(false);

  const playRef = useRef(play);
  playRef.current = play;
  const stopRef = useRef(stop);
  stopRef.current = stop;
  const dismissErrorRef = useRef(dismissError);
  dismissErrorRef.current = dismissError;

  const killTvRef = useRef(() => {});
  killTvRef.current = () => {
    void playerApi.stop().catch(() => {});
    stopRef.current();
  };

  useEffect(() => {
    let cancelled = false;
    tvApi
      .listChannels()
      .then((list) => {
        if (cancelled) return;
        setChannels(list);
        setChannel(list.find((c) => c.id === channelId) ?? null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [channelId]);

  const startChannelPlayback = useCallback((ch: TvChannel) => {
    dismissErrorRef.current();
    playRef.current({
      id: -(1000 + ch.id),
      title: ch.name,
      path: ch.url,
      libraryId: -1,
      mode: "tv",
    });
  }, []);

  useEffect(() => {
    if (!channel) return;
    startChannelPlayback(channel);
  }, [channel, retrySeed, startChannelPlayback]);

  useEffect(() => {
    return () => {
      killTvRef.current();
    };
  }, []);

  useEffect(() => {
    if (location.pathname.startsWith("/tv/watch")) return;
    killTvRef.current();
  }, [location.pathname]);

  useEffect(() => {
    const onChange = () => setLocalFs(document.fullscreenElement === wrapRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleLocalFs = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void wrapRef.current?.requestFullscreen();
  };

  const filteredChannels = useMemo(() => {
    const q = zappingFilter.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter((c) =>
      `${c.name} ${c.group_name ?? ""}`.toLowerCase().includes(q)
    );
  }, [channels, zappingFilter]);

  const currentIdx = useMemo(
    () => (channel ? channels.findIndex((c) => c.id === channel.id) : -1),
    [channels, channel]
  );

  const stepChannel = (delta: number) => {
    if (channels.length === 0 || currentIdx < 0) return;
    const nextIdx = (currentIdx + delta + channels.length) % channels.length;
    navigate(`/tv/watch/${channels[nextIdx].id}`);
  };

  const toggleFavorite = async () => {
    if (!channel) return;
    try {
      const next = await tvApi.toggleFavorite(channel.id);
      setChannel((prev) => (prev ? { ...prev, is_favorite: next } : null));
      setChannels((prev) =>
        prev.map((c) => (c.id === channel.id ? { ...c, is_favorite: next } : c))
      );
    } catch {
      // ignore
    }
  };

  if (!channel) {
    return <div className="afy-loader">{t("socialTv.tv.loadingChannel")}</div>;
  }

  return (
    <div className="afy-watch">
      <div className="afy-watch__primary">
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 10,
            padding: "0 0 12px",
            flexWrap: "wrap",
          }}
        >
          <button
            type="button"
            className="afy-btn-secondary"
            onClick={async () => {
              killTvRef.current();
              await new Promise((r) => window.setTimeout(r, 100));
              navigate("/tv");
            }}
          >
            <ArrowLeft size={14} /> {t("socialTv.tv.channelsBackBtn")}
          </button>
          <div style={{ fontSize: 18, fontWeight: 800, color: "#eaf3f4" }}>{channel.name}</div>
          <span className="afy-card__live-dot" style={{ position: "static" }}>
            {t("socialTv.tv.liveBadge")}
          </span>
          <button
            type="button"
            className="afy-btn-secondary"
            style={{
              marginLeft: "auto",
              color: channel.is_favorite ? "#fbbf24" : undefined,
            }}
            onClick={() => void toggleFavorite()}
            title={
              channel.is_favorite
                ? t("socialTv.tv.removeFavoriteTitle")
                : t("socialTv.tv.addFavoriteTitle")
            }
          >
            <Star size={14} fill={channel.is_favorite ? "currentColor" : "none"} />
          </button>
          {channels.length > 1 && (
            <>
              <button
                type="button"
                className="afy-btn-secondary"
                onClick={() => stepChannel(-1)}
                title={t("socialTv.tv.prevChannelTitle")}
              >
                <ChevronLeft size={15} />
              </button>
              <button
                type="button"
                className="afy-btn-secondary"
                onClick={() => stepChannel(1)}
                title={t("socialTv.tv.nextChannelTitle")}
              >
                <ChevronRight size={15} />
              </button>
            </>
          )}
        </div>
        <div className="afy-player-wrap" ref={wrapRef}>
          <PlayerSurface />
          {lastError && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                background: "rgba(0,0,0,.78)",
                color: "#fb7185",
                fontSize: 13,
                textAlign: "center",
                padding: 24,
                zIndex: 5,
              }}
            >
              <div style={{ maxWidth: 420, display: "grid", gap: 10, justifyItems: "center" }}>
                <div style={{ fontWeight: 700 }}>{t("socialTv.tv.streamUnavailable")}</div>
                <div style={{ color: "#93a8af" }}>{t("socialTv.tv.streamUnavailableDesc")}</div>
                <div style={{ color: "#cbd5e1", fontSize: 12, opacity: 0.75 }}>{lastError}</div>
                <button
                  type="button"
                  className="afy-btn-primary"
                  onClick={() => setRetrySeed((n) => n + 1)}
                >
                  <RotateCw size={14} /> {t("socialTv.tv.retryStreamBtn")}
                </button>
              </div>
            </div>
          )}
          <div className="afy-controls afy-controls--visible">
            <div className="afy-controls__row">
              <button
                type="button"
                className="afy-controls__btn"
                onClick={togglePlay}
                title={isPlaying ? t("socialTv.playerExtra.pauseTitle") : t("socialTv.playerExtra.playTitle")}
              >
                {isPlaying ? <Pause size={18} /> : <Play size={18} />}
              </button>
              <span className="afy-controls__time">
                <Radio size={14} style={{ verticalAlign: "text-bottom" }} /> {t("socialTv.tv.liveLabel")}
              </span>
              <span style={{ flex: 1 }} />
              <button
                type="button"
                className="afy-controls__btn"
                onClick={toggleMuted}
                title={muted ? t("socialTv.playerExtra.unmute") : t("socialTv.playerExtra.mute")}
              >
                {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
              <input
                type="range"
                className="afy-controls__vol"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => setVolumeLevel(Number(e.target.value))}
              />
              <button
                type="button"
                className="afy-controls__btn"
                onClick={toggleLocalFs}
                title={t("socialTv.tv.fullscreenTitle")}
              >
                {localFs ? <Minimize size={16} /> : <Maximize size={16} />}
              </button>
            </div>
          </div>
        </div>
      </div>
      <aside className="afy-watch__aside">
        <div className="afy-playlist">
          <div className="afy-playlist__head" style={{ display: "grid", gap: 8 }}>
            <div>
              <div className="afy-playlist__title">{t("socialTv.tv.zappingTitle")}</div>
              <div className="afy-playlist__sub">
                {t("socialTv.tv.channelCount", { count: filteredChannels.length })}
              </div>
            </div>
            <input
              type="text"
              className="avm-settings-input"
              value={zappingFilter}
              onChange={(e) => setZappingFilter(e.target.value)}
              placeholder={t("socialTv.tv.zappingSearchPlaceholder")}
              style={{ width: "100%", fontSize: 12, padding: "6px 10px" }}
            />
          </div>
          <div className="afy-playlist__list">
            {filteredChannels.map((c) => {
              const isActive = c.id === channel.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`afy-playlist-item${isActive ? " afy-playlist-item--active" : ""}`}
                  onClick={() => navigate(`/tv/watch/${c.id}`)}
                >
                  <div
                    className="afy-playlist-item__thumb"
                    style={{ display: "flex", alignItems: "center", justifyContent: "center" }}
                  >
                    {c.logo_url ? (
                      <img
                        onError={(e) => {
                          (e.currentTarget as HTMLImageElement).style.visibility = "hidden";
                        }}
                        src={c.logo_url}
                        alt=""
                        style={{ objectFit: "contain" }}
                      />
                    ) : (
                      <Tv size={16} style={{ color: "#93a8af" }} />
                    )}
                  </div>
                  <div className="afy-playlist-item__info">
                    <div className="afy-playlist-item__title">
                      {c.is_favorite ? "★ " : ""}
                      {c.name}
                    </div>
                    <div className="afy-playlist-item__channel">
                      {c.group_name ?? t("socialTv.tv.uncategorized")}
                      {isActive && ` ${t("socialTv.tv.onAirSuffix")}`}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </aside>
    </div>
  );
}
