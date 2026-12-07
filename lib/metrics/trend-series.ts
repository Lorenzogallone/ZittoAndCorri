// Series for the «Andamento» chart, built on the server from the full streams
// (moving time). Smoothing happens here, at full resolution, and only then the
// series are thinned out for the client: averaging after thinning would only
// see one point every ~20 s and leave the steps of a 2 spm cadence in place.

import { smoothSeries, type ChartPoint } from "../chart-scale.ts";

export type TrendKey = "hr" | "pace" | "elevation" | "cadence";

/** Moving-average window per series, in seconds. */
export const TREND_SMOOTH_S: Record<TrendKey, number> = {
  hr: 10,
  // On top of the 30 s window the pace is already computed on.
  pace: 20,
  // Cadence arrives in steps of 2 spm: a long window turns the stairs into a line.
  cadence: 60,
  elevation: 20,
};

/** Points sent to the client per series: enough for a 400 px wide chart. */
const MAX_POINTS = 360;

export interface TrendSeries {
  hr: ChartPoint[] | null;
  pace: ChartPoint[] | null;
  elevation: ChartPoint[] | null;
  cadence: ChartPoint[] | null;
  /** Distance covered (m) over moving time: the km shown while scrubbing. */
  distance: ChartPoint[] | null;
}

/** Thins a series to at most maxPoints, keeping the last point (the end of the run). */
export function thin<T>(points: T[], maxPoints = MAX_POINTS): T[] {
  if (points.length <= maxPoints) return points;
  const step = Math.ceil(points.length / maxPoints);
  const out = points.filter((_, i) => i % step === 0);
  if (out[out.length - 1] !== points[points.length - 1]) out.push(points[points.length - 1]);
  return out;
}

function prepare(points: ChartPoint[] | null | undefined, windowS: number): ChartPoint[] | null {
  const valid = (points ?? []).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v));
  if (valid.length < 2) return null;
  return thin(smoothSeries(valid, windowS)).map((p) => ({ t: p.t, v: Math.round(p.v * 10) / 10 }));
}

export function buildTrendSeries(input: {
  hr?: Array<{ t: number; bpm: number }> | null;
  elevation?: Array<{ t: number; ele?: number | null }> | null;
  pace?: ChartPoint[] | null;
  cadence?: ChartPoint[] | null;
  distance?: Array<{ t: number; d: number }> | null;
}): TrendSeries {
  return {
    hr: prepare(input.hr?.map((p) => ({ t: p.t, v: p.bpm })), TREND_SMOOTH_S.hr),
    pace: prepare(input.pace, TREND_SMOOTH_S.pace),
    elevation: prepare(
      input.elevation?.filter((p) => p.ele != null).map((p) => ({ t: p.t, v: p.ele! })),
      TREND_SMOOTH_S.elevation,
    ),
    cadence: prepare(input.cadence, TREND_SMOOTH_S.cadence),
    distance: prepare(input.distance?.map((p) => ({ t: p.t, v: p.d })), 0),
  };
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
