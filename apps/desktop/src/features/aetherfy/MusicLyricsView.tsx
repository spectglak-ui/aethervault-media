import { useEffect, useMemo, useRef, useState } from "react";
import { Disc3, Loader2, Music2 } from "lucide-react";
import { musicApi, type MusicLyrics } from "../music/api";
import { useI18n } from "../../i18n";
import { findActiveLyricIndex, formatLrcTime, parseLrc } from "./lrc";

export interface MusicLyricsViewProps {
  title: string | null | undefined;
  artist: string | null | undefined;
  durationSec?: number;
  position: number;
  onSeek?: (seconds: number) => void;
  compact?: boolean;
  /** Style immersif (texte plus grand centré pour l'overlay plein écran). */
  immersive?: boolean;
}

export function MusicLyricsView({
  title,
  artist,
  durationSec,
  position,
  onSeek,
  compact = false,
  immersive = false,
}: MusicLyricsViewProps) {
  const { t } = useI18n();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [data, setData] = useState<MusicLyrics | null>(null);
  const activeRef = useRef<HTMLButtonElement | HTMLDivElement | null>(null);
  const manualScrollUntilRef = useRef(0);

  const cleanTitle = (title ?? "").trim();
  const cleanArtist = (artist ?? "").trim();

  useEffect(() => {
    if (!cleanTitle) {
      setData(null);
      setError(false);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(false);

    const timer = window.setTimeout(() => {
      void musicApi
        .getLyrics(cleanTitle, cleanArtist, durationSec ? durationSec * 1000 : null)
        .then((res) => {
          if (cancelled) return;
          setData(res);
        })
        .catch(() => {
          if (cancelled) return;
          setError(true);
          setData(null);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cleanTitle, cleanArtist, durationSec]);

  const syncedLines = useMemo(() => parseLrc(data?.syncedLyrics), [data?.syncedLyrics]);
  const plainLines = useMemo(() => {
    if (!data?.plainLyrics || syncedLines.length > 0) return [];
    return data.plainLyrics
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l, i, arr) => l.length > 0 || (i > 0 && arr[i - 1] !== ""));
  }, [data?.plainLyrics, syncedLines.length]);

  const activeIdx = useMemo(
    () => findActiveLyricIndex(syncedLines, position),
    [syncedLines, position],
  );

  // Défilement doux uniquement lors d'un changement de ligne active (pas à chaque tick).
  useEffect(() => {
    if (activeIdx < 0) return;
    if (Date.now() < manualScrollUntilRef.current) return;
    activeRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [activeIdx]);

  if (!cleanTitle) {
    return (
      <div className="avm-lyrics-empty">
        <Music2 size={22} />
        <span>{t("aetherfy.musicHub.nothingPlaying")}</span>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="avm-lyrics-empty">
        <Loader2 size={20} className="avm-spin" />
        <span>
          {immersive ? t("aetherfy.musicPlayer.lyricsLoading") : t("aetherfy.musicHub.lyricsLoading")}
        </span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="avm-lyrics-empty">
        <Music2 size={20} />
        <span>{t("aetherfy.musicHub.lyricsError")}</span>
      </div>
    );
  }

  if (data?.instrumental && syncedLines.length === 0 && plainLines.length === 0) {
    return (
      <div className="avm-lyrics-empty">
        <Disc3 size={22} />
        <span>
          {immersive
            ? t("aetherfy.musicPlayer.lyricsInstrumental")
            : t("aetherfy.musicHub.lyricsInstrumental")}
        </span>
      </div>
    );
  }

  if (syncedLines.length === 0 && plainLines.length === 0) {
    return (
      <div className="avm-lyrics-empty">
        <Music2 size={20} />
        <span>
          {immersive
            ? t("aetherfy.musicPlayer.lyricsEmpty")
            : t("aetherfy.musicHub.lyricsUnavailable")}
        </span>
      </div>
    );
  }

  const isSynced = syncedLines.length > 0;

  return (
    <div
      className={`avm-lyrics-root${compact ? " is-compact" : ""}${immersive ? " is-immersive" : ""}`}
      onWheel={() => {
        manualScrollUntilRef.current = Date.now() + 4500;
      }}
    >
      <div className="avm-lyrics-meta">
        <span className={`avm-lyrics-badge${isSynced ? " is-synced" : ""}`}>
          {isSynced
            ? immersive
              ? t("aetherfy.musicPlayer.lyricsSyncedBadge")
              : t("aetherfy.musicHub.lyricsSyncedBadge")
            : immersive
              ? t("aetherfy.musicPlayer.lyricsPlainBadge")
              : t("aetherfy.musicHub.lyricsPlainBadge")}
        </span>
        {isSynced && onSeek && (
          <span className="avm-lyrics-hint">
            {immersive
              ? t("aetherfy.musicPlayer.lyricsHintSeek")
              : t("aetherfy.musicHub.lyricsClickToSeek")}
          </span>
        )}
      </div>

      <div className="avm-lyrics-scroll">
        {isSynced
          ? syncedLines.map((line, i) => {
              const isActive = i === activeIdx;
              const isPast = activeIdx >= 0 && i < activeIdx;
              return (
                <button
                  key={`${line.time}-${i}`}
                  type="button"
                  ref={isActive ? (el) => { activeRef.current = el; } : undefined}
                  onClick={() => onSeek?.(line.time)}
                  disabled={!onSeek}
                  className={`avm-lyric-line${isActive ? " is-active" : ""}${isPast ? " is-past" : ""}`}
                >
                  {!immersive && (
                    <span className="avm-lyric-ts">{formatLrcTime(line.time)}</span>
                  )}
                  <span className="avm-lyric-txt">{line.text}</span>
                </button>
              );
            })
          : plainLines.map((line, i) => (
              <div key={i} className="avm-lyric-plain">
                {line}
              </div>
            ))}
      </div>
    </div>
  );
}
