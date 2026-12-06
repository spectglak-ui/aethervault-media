export interface LrcLine {
  time: number;
  text: string;
}

const TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;

/**
 * Parse un texte au format LRC standard (`[mm:ss.xx] Paroles`) en lignes triées.
 * Gère plusieurs horodatages sur une même ligne et ignore les balises méta (`[ar:...]`).
 */
export function parseLrc(raw: string | null | undefined): LrcLine[] {
  if (!raw) return [];
  const lines: LrcLine[] = [];

  for (const rawLine of raw.split(/\r?\n/)) {
    const timestamps: number[] = [];
    TIMESTAMP_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TIMESTAMP_RE.exec(rawLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fracRaw = match[3] ?? "";
      let frac = 0;
      if (fracRaw.length === 1) frac = Number(fracRaw) / 10;
      else if (fracRaw.length === 2) frac = Number(fracRaw) / 100;
      else if (fracRaw.length === 3) frac = Number(fracRaw) / 1000;
      if (Number.isFinite(minutes) && Number.isFinite(seconds)) {
        timestamps.push(minutes * 60 + seconds + frac);
      }
    }
    if (timestamps.length === 0) continue;

    const text = rawLine.replace(TIMESTAMP_RE, "").trim();
    if (!text) continue;

    for (const time of timestamps) {
      lines.push({ time, text });
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return lines;
}

/**
 * Recherche dichotomique de la ligne active pour une position donnée (en secondes).
 */
export function findActiveLyricIndex(lines: LrcLine[], positionSeconds: number): number {
  if (lines.length === 0) return -1;
  const target = positionSeconds + 0.15;
  if (target < lines[0].time) return -1;

  let lo = 0;
  let hi = lines.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= target) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

export function formatLrcTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}
