import { useMemo, useState } from "react";
import { BarChart3, Clock3, Disc3, Play, TrendingUp, Users } from "lucide-react";
import { useI18n } from "../../i18n";
import {
  computeMusicStats,
  type MusicPlayEntry,
  type StatsRange,
} from "./musicStats";

export interface MusicStatsViewProps {
  plays: MusicPlayEntry[];
  onPlayTrackId?: (id: string, title: string) => void;
  onSearchArtist?: (artist: string) => void;
}

const RANGES: StatsRange[] = ["today", "week", "month", "all"];

function formatListeningDuration(
  seconds: number,
  t: ReturnType<typeof useI18n>["t"],
): string {
  const totalMin = Math.round(seconds / 60);
  if (totalMin < 60) {
    return t("aetherfy.musicHub.stats.minutesShort", { min: Math.max(0, totalMin) });
  }
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return t("aetherfy.musicHub.stats.hoursMinutes", { h, min });
}

function ListeningClockSvg({ buckets }: { buckets: number[] }) {
  const maxVal = Math.max(1, ...buckets);
  const cx = 110;
  const cy = 110;
  const innerR = 34;
  const maxBar = 58;

  return (
    <svg
      viewBox="0 0 220 220"
      className="avm-stats-clock-svg"
      role="img"
      aria-label="24h clock"
    >
      <circle cx={cx} cy={cy} r={innerR + maxBar + 4} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="1" />
      <circle cx={cx} cy={cy} r={innerR + maxBar * 0.5} fill="none" stroke="rgba(255,255,255,0.05)" strokeDasharray="3 4" strokeWidth="1" />
      <circle cx={cx} cy={cy} r={innerR} fill="rgba(255,255,255,0.03)" stroke="rgba(255,255,255,0.1)" strokeWidth="1" />

      {buckets.map((val, hour) => {
        const angleDeg = hour * 15 - 90;
        const angleRad = (angleDeg * Math.PI) / 180;
        const ratio = val / maxVal;
        const len = val > 0 ? Math.max(6, ratio * maxBar) : 4;
        const x1 = cx + Math.cos(angleRad) * (innerR + 4);
        const y1 = cy + Math.sin(angleRad) * (innerR + 4);
        const x2 = cx + Math.cos(angleRad) * (innerR + 4 + len);
        const y2 = cy + Math.sin(angleRad) * (innerR + 4 + len);
        const opacity = val > 0 ? 0.35 + ratio * 0.65 : 0.14;
        return (
          <line
            key={hour}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={val > 0 ? "rgb(var(--mh-cover-rgb, 124, 92, 255))" : "rgba(255,255,255,0.25)"}
            strokeOpacity={opacity}
            strokeWidth={val > 0 ? 5.5 : 2.5}
            strokeLinecap="round"
          />
        );
      })}

      {/* Repères 0h / 6h / 12h / 18h */}
      <text x={cx} y={14} textAnchor="middle" className="avm-clock-label">0h</text>
      <text x={208} y={cy + 4} textAnchor="end" className="avm-clock-label">6h</text>
      <text x={cx} y={214} textAnchor="middle" className="avm-clock-label">12h</text>
      <text x={12} y={cy + 4} textAnchor="start" className="avm-clock-label">18h</text>
    </svg>
  );
}

export function MusicStatsView({
  plays,
  onPlayTrackId,
  onSearchArtist,
}: MusicStatsViewProps) {
  const { t, locale } = useI18n();
  const [range, setRange] = useState<StatsRange>("week");

  const stats = useMemo(() => computeMusicStats(plays, range), [plays, range]);

  const peakHour = useMemo(() => {
    let bestIdx = -1;
    let bestVal = 0;
    stats.hourlyBuckets.forEach((v, i) => {
      if (v > bestVal) {
        bestVal = v;
        bestIdx = i;
      }
    });
    return bestIdx;
  }, [stats.hourlyBuckets]);

  const maxWeekSeconds = Math.max(1, ...stats.weekdayBars.map((b) => b.seconds));

  const formatWeekday = (ms: number) =>
    new Date(ms).toLocaleDateString(locale === "fr" ? "fr-FR" : "en-US", {
      weekday: "short",
    });

  return (
    <div className="avm-stats-view">
      <div className="avm-stats-header">
        <div>
          <h2 className="avm-mh-title">{t("aetherfy.musicHub.stats.title")}</h2>
          <p className="avm-stats-sub">{t("aetherfy.musicHub.stats.subtitle")}</p>
        </div>
        <div className="avm-mh-pills" role="tablist">
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              role="tab"
              aria-selected={range === r}
              className={`avm-mh-pill${range === r ? " is-active" : ""}`}
              onClick={() => setRange(r)}
            >
              {t(`aetherfy.musicHub.ranges.${r}`)}
            </button>
          ))}
        </div>
      </div>

      <div className="avm-stats-kpis">
        <div className="avm-stats-kpi">
          <Clock3 size={16} className="avm-stats-kpi-icon" />
          <div className="avm-stats-kpi-val">
            {formatListeningDuration(stats.totalSeconds, t)}
          </div>
          <div className="avm-stats-kpi-lbl">{t("aetherfy.musicHub.stats.totalTime")}</div>
        </div>
        <div className="avm-stats-kpi">
          <Play size={16} className="avm-stats-kpi-icon" />
          <div className="avm-stats-kpi-val">{stats.totalPlays}</div>
          <div className="avm-stats-kpi-lbl">{t("aetherfy.musicHub.stats.totalPlays")}</div>
        </div>
        <div className="avm-stats-kpi">
          <Disc3 size={16} className="avm-stats-kpi-icon" />
          <div className="avm-stats-kpi-val">{stats.uniqueTracks}</div>
          <div className="avm-stats-kpi-lbl">{t("aetherfy.musicHub.stats.uniqueTracks")}</div>
        </div>
        <div className="avm-stats-kpi">
          <TrendingUp size={16} className="avm-stats-kpi-icon" />
          <div className="avm-stats-kpi-val">
            {formatListeningDuration(stats.avgPerDaySeconds, t)}
          </div>
          <div className="avm-stats-kpi-lbl">{t("aetherfy.musicHub.stats.avgPerDay")}</div>
        </div>
      </div>

      {stats.totalPlays === 0 ? (
        <div className="avm-mh-empty avm-stats-empty">{t("aetherfy.musicHub.stats.empty")}</div>
      ) : (
        <>
          <div className="avm-stats-charts">
            <div className="avm-stats-panel">
              <div className="avm-stats-panel-head">
                <span className="avm-stats-panel-title">
                  {t("aetherfy.musicHub.stats.clockTitle")}
                </span>
                <span className="avm-mh-sub">
                  {peakHour >= 0
                    ? t("aetherfy.musicHub.stats.clockPeak", { hour: peakHour })
                    : t("aetherfy.musicHub.stats.clockEmpty")}
                </span>
              </div>
              <div className="avm-stats-clock-wrap">
                <ListeningClockSvg buckets={stats.hourlyBuckets} />
              </div>
            </div>

            <div className="avm-stats-panel">
              <div className="avm-stats-panel-head">
                <span className="avm-stats-panel-title">
                  <BarChart3 size={15} /> {t("aetherfy.musicHub.stats.weeklyTitle")}
                </span>
              </div>
              <div className="avm-stats-bars">
                {stats.weekdayBars.map((bar) => {
                  const pct = bar.seconds > 0 ? Math.max(8, Math.round((bar.seconds / maxWeekSeconds) * 100)) : 3;
                  const mins = Math.round(bar.seconds / 60);
                  return (
                    <div
                      key={bar.dayKey}
                      className="avm-stats-bar-col"
                      title={`${formatWeekday(bar.dateMs)} — ${mins} min (${bar.plays})`}
                    >
                      <span className="avm-stats-bar-val">{mins > 0 ? `${mins}m` : ""}</span>
                      <div className="avm-stats-bar-track">
                        <div
                          className={`avm-stats-bar-fill${bar.seconds > 0 ? " has-data" : ""}`}
                          style={{ height: `${pct}%` }}
                        />
                      </div>
                      <span className="avm-stats-bar-lbl">{formatWeekday(bar.dateMs)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="avm-stats-lists">
            <div className="avm-stats-panel">
              <div className="avm-stats-panel-head">
                <span className="avm-stats-panel-title">
                  {t("aetherfy.musicHub.stats.topTracksTitle")}
                </span>
              </div>
              <div className="avm-stats-top-list">
                {stats.topTracks.map((tr, idx) => (
                  <button
                    key={tr.id}
                    type="button"
                    className="avm-stats-top-row"
                    onClick={() => onPlayTrackId?.(tr.id, tr.title)}
                  >
                    <span className="avm-stats-rank">{idx + 1}</span>
                    {tr.cover ? (
                      <img src={tr.cover} alt="" className="avm-stats-thumb" />
                    ) : (
                      <div className="avm-stats-thumb avm-stats-thumb-ph">
                        <Disc3 size={14} />
                      </div>
                    )}
                    <div className="avm-stats-row-meta">
                      <span className="avm-stats-row-title">{tr.title}</span>
                      <span className="avm-stats-row-sub">{tr.artist}</span>
                    </div>
                    <span className="avm-stats-row-count">
                      {tr.plays === 1
                        ? t("aetherfy.musicHub.stats.playsOne", { count: tr.plays })
                        : t("aetherfy.musicHub.stats.playsMany", { count: tr.plays })}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="avm-stats-panel">
              <div className="avm-stats-panel-head">
                <span className="avm-stats-panel-title">
                  <Users size={15} /> {t("aetherfy.musicHub.stats.topArtistsTitle")}
                </span>
              </div>
              <div className="avm-stats-top-list">
                {stats.topArtists.map((ar, idx) => (
                  <button
                    key={ar.artist}
                    type="button"
                    className="avm-stats-top-row"
                    onClick={() => onSearchArtist?.(ar.artist)}
                  >
                    <span className="avm-stats-rank">{idx + 1}</span>
                    {ar.cover ? (
                      <img src={ar.cover} alt="" className="avm-stats-thumb is-round" />
                    ) : (
                      <div className="avm-stats-thumb is-round avm-stats-thumb-ph">
                        {ar.artist.slice(0, 1).toUpperCase()}
                      </div>
                    )}
                    <div className="avm-stats-row-meta">
                      <span className="avm-stats-row-title">{ar.artist}</span>
                      <span className="avm-stats-row-sub">
                        {formatListeningDuration(ar.seconds, t)}
                      </span>
                    </div>
                    <span className="avm-stats-row-count">
                      {ar.plays === 1
                        ? t("aetherfy.musicHub.stats.playsOne", { count: ar.plays })
                        : t("aetherfy.musicHub.stats.playsMany", { count: ar.plays })}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
