import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft, Volume2, VolumeX, Maximize, Minimize, Pause, Play, Radio, Tv,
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
  const { play, stop, togglePlay, isPlaying, volume, muted, setVolumeLevel, toggleMuted, lastError } = usePlayer();
  const [channel, setChannel] = useState<TvChannel | null>(null);
  const [channels, setChannels] = useState<TvChannel[]>([]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [localFs, setLocalFs] = useState(false);

  const playRef = useRef(play);
  playRef.current = play;
  const stopRef = useRef(stop);
  stopRef.current = stop;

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

  useEffect(() => {
    if (!channel) return;
    playRef.current({
      id: -(1000 + channel.id),
      title: channel.name,
      path: channel.url,
      libraryId: -1,
    });
  }, [channel]);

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
            gap: 12,
            padding: "0 0 12px",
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
                background: "rgba(0,0,0,.72)",
                color: "#fb7185",
                fontSize: 13,
                textAlign: "center",
                padding: 24,
                zIndex: 5,
              }}
            >
              <div>
                <div style={{ fontWeight: 700, marginBottom: 6 }}>
                  {t("socialTv.tv.streamUnavailable")}
                </div>
                <div style={{ color: "#93a8af" }}>
                  {t("socialTv.tv.streamUnavailableDesc")}
                </div>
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
          <div className="afy-playlist__head">
            <div>
              <div className="afy-playlist__title">{t("socialTv.tv.zappingTitle")}</div>
              <div className="afy-playlist__sub">
                {t("socialTv.tv.channelCount", { count: channels.length })}
              </div>
            </div>
          </div>
          <div className="afy-playlist__list">
            {channels.map((c) => {
              const isActive = c.id === channel.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  className={`afy-playlist-item${isActive ? " afy-playlist-item--active" : ""}`}
                  onClick={() => navigate(`/tv/watch/${c.id}`)}
                >
                  <div className="afy-playlist-item__thumb" style={{ display: "flex", alignItems: "center", justifyContent: "center" }}>
                    {c.logo_url ? (
                      <img
                        onError={(e) => { (e.currentTarget as HTMLImageElement).style.visibility = "hidden"; }}
                        src={c.logo_url} alt="" style={{ objectFit: "contain" }}
                      />
                    ) : (
                      <Tv size={16} style={{ color: "#93a8af" }} />
                    )}
                  </div>
                  <div className="afy-playlist-item__info">
                    <div className="afy-playlist-item__title">{c.name}</div>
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