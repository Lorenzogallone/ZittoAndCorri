// Series for the «Andamento» chart, built on the server from the full streams
// (moving time). Smoothing happens here, at full resolution, and only then the
// series are thinned out for the client: averaging after thinning would only
// see one point every ~20 s and leave the steps of a 2 spm cadence in place.

import { smoothSeries, type ChartPoint } from "../chart-scale.ts";

export type TrendKey = "hr" | "pace" | "speed" | "elevation" | "cadence";

/** Moving-average window per series, in seconds. */
export const TREND_SMOOTH_S: Record<TrendKey, number> = {
  hr: 10,
  // On top of the 30 s window the pace is already computed on (watch distance).
  pace: 20,
  // Already read over a ten-second window: more smoothing would eat the top speeds.
  speed: 0,
  // Cadence arrives in steps of 2 spm: a long window turns the stairs into a line.
  cadence: 60,
  elevation: 20,
};

/** Pace from GPS points only (no watch distance) wobbles for minutes: a longer window. */
const GPS_PACE_SMOOTH_S = 50;

/** Points sent to the client per series: enough for a 400 px wide chart. */
const MAX_POINTS = 360;

/** A ski day is long and its speed changes in seconds: one point every ~20 s over six hours. */
const SPEED_POINTS = 1000;

/** A watch pause on moving time: where it happened and how long it lasted. */
export interface TrendPause {
  /** Moving time at which the run stopped. */
  t: number;
  /** Seconds stopped (removed from the moving clock). */
  s: number;
}

export interface TrendSeries {
  hr: ChartPoint[] | null;
  pace: ChartPoint[] | null;
  /** Speed in km/h: ski days only. */
  speed?: ChartPoint[] | null;
  elevation: ChartPoint[] | null;
  cadence: ChartPoint[] | null;
  /** Distance covered (m) over moving time: the km shown while scrubbing. */
  distance: ChartPoint[] | null;
  /** Watch pauses, on moving time. */
  pauses: TrendPause[];
}

/** Thins a series to at most maxPoints, keeping the last point (the end of the run). */
export function thin<T>(points: T[], maxPoints = MAX_POINTS): T[] {
  if (points.length <= maxPoints) return points;
  const step = Math.ceil(points.length / maxPoints);
  const out = points.filter((_, i) => i % step === 0);
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

/** Thins a series keeping the highest point of each stretch: top speeds survive. */
export function thinPeaks(points: ChartPoint[], maxPoints: number): ChartPoint[] {
  if (points.length <= maxPoints) return points;
  const step = Math.ceil(points.length / maxPoints);
  const out: ChartPoint[] = [];
  for (let i = 0; i < points.length; i += step) {
    out.push(points.slice(i, i + step).reduce((top, point) => (point.v > top.v ? point : top)));
  }
  return out;
}

function prepare(
  points: ChartPoint[] | null | undefined,
  windowS: number,
  clean: (points: ChartPoint[]) => ChartPoint[] = (p) => p,
  reduce: (points: ChartPoint[]) => ChartPoint[] = thin,
): ChartPoint[] | null {
  const valid = (points ?? []).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v));
  if (valid.length < 2) return null;
  return reduce(smoothSeries(clean(valid), windowS)).map((p) => ({ t: p.t, v: Math.round(p.v * 10) / 10 }));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Despike options: see `despike`. */
const SPIKE = {
  /** Median window around each point, seconds. */
  windowS: 60,
  /** Smallest deviation that counts as a spike, s/km. */
  minDev: 20,
  /** Longer than this it is a real change of pace (a climb, a crossing), not GPS noise. */
  maxRunS: 12,
  /** No point this close to a pause or a gap is touched: slowing down to stop is real. */
  guardS: 30,
  /** A jump in time bigger than this is a gap (walking, stopped): the line already breaks there. */
  gapS: 10,
};

/**
 * Removes GPS spikes from a pace series: points far from the local median
 * (Hampel filter) are replaced by it, but only if they form a short burst.
 * Sustained slowdowns stay, and nothing is touched near a pause or a gap,
 * so stopping at a crossing or walking a few steps still shows.
 */
export function despike(points: ChartPoint[], pauses: Array<{ t: number }> = []): ChartPoint[] {
  const n = points.length;
  if (n < 5) return points;
  const half = SPIKE.windowS / 2;
  const guarded = (t: number) => pauses.some((pause) => Math.abs(pause.t - t) <= SPIKE.guardS);
  const gaps: number[] = [];
  for (let i = 1; i < n; i++) if (points[i].t - points[i - 1].t > SPIKE.gapS) gaps.push(points[i - 1].t, points[i].t);
  const nearGap = (t: number) => gaps.some((g) => Math.abs(g - t) <= SPIKE.guardS);

  const med: number[] = new Array(n);
  const outlier: boolean[] = new Array(n).fill(false);
  let lo = 0;
  let hi = 0;
  for (let i = 0; i < n; i++) {
    while (points[lo].t < points[i].t - half) lo++;
    while (hi < n && points[hi].t <= points[i].t + half) hi++;
    const window = points.slice(lo, hi).map((p) => p.v);
    med[i] = median(window);
    const mad = median(window.map((v) => Math.abs(v - med[i]))) * 1.4826;
    outlier[i] = Math.abs(points[i].v - med[i]) > Math.max(SPIKE.minDev, 3 * mad)
      && !guarded(points[i].t) && !nearGap(points[i].t);
  }

  const out = points.map((p) => ({ ...p }));
  for (let i = 0; i < n; i++) {
    if (!outlier[i]) continue;
    let j = i;
    while (j + 1 < n && outlier[j + 1]) j++;
    if (points[j].t - points[i].t <= SPIKE.maxRunS) for (let k = i; k <= j; k++) out[k].v = med[k];
    i = j;
  }
  return out;
}

export function buildTrendSeries(input: {
  hr?: Array<{ t: number; bpm: number }> | null;
  elevation?: Array<{ t: number; ele?: number | null }> | null;
  pace?: ChartPoint[] | null;
  speed?: ChartPoint[] | null;
  cadence?: ChartPoint[] | null;
  distance?: Array<{ t: number; d: number }> | null;
  pauses?: TrendPause[] | null;
  /** Pace computed from GPS points, without the watch's distance stream. */
  paceFromGps?: boolean;
}): TrendSeries {
  const pauses = input.pauses ?? [];
  return {
    hr: prepare(input.hr?.map((p) => ({ t: p.t, v: p.bpm })), TREND_SMOOTH_S.hr),
    pace: prepare(input.pace, input.paceFromGps ? GPS_PACE_SMOOTH_S : TREND_SMOOTH_S.pace, (points) => despike(points, pauses)),
    ...(input.speed ? { speed: prepare(input.speed, TREND_SMOOTH_S.speed, undefined, (points) => thinPeaks(points, SPEED_POINTS)) } : {}),
    elevation: prepare(
      input.elevation?.filter((p) => p.ele != null).map((p) => ({ t: p.t, v: p.ele! })),
      TREND_SMOOTH_S.elevation,
    ),
    cadence: prepare(input.cadence, TREND_SMOOTH_S.cadence),
    distance: prepare(input.distance?.map((p) => ({ t: p.t, v: p.d })), 0),
    pauses,
  };
}

/** Real (clock) time from moving time: adds back the pauses before it. */
export function realTime(moving: number, pauses: TrendPause[]): number {
  return moving + pauses.reduce((sum, pause) => sum + (pause.t < moving ? pause.s : 0), 0);
}

/** Value at time t by linear interpolation (sorted series), null outside it. */
export function valueAt(points: ChartPoint[], t: number): number | null {
  if (!points.length || t < points[0].t || t > points[points.length - 1].t) return null;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  if (b.t === a.t) return a.v;
  return a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t);
}
