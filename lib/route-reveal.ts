// The route drawing itself on the map when a run opens: how far along the
// track each point is, where the leading dot sits, and the colours to uncover.
// Pure functions: the map component only feeds them the animation clock.

export interface RevealPoint {
  t: number;
  lat: number;
  lon: number;
}

export interface RevealPart {
  start: number;
  end: number;
  color: string;
}

export const CLEAR = "rgba(0,0,0,0)";

/**
 * Share of the route (0-1) covered at each point, measured on the map's own
 * projection (Web Mercator): the same scale as the map's line-progress, so the
 * dot stays on the tip of the line. All zeros when the track has no length.
 */
export function alongFractions(points: RevealPoint[]): number[] {
  const out = new Array<number>(points.length).fill(0);
  const y = (lat: number) => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) * 180) / Math.PI;
  for (let i = 1; i < points.length; i++) {
    const step = Math.hypot(points[i].lon - points[i - 1].lon, y(points[i].lat) - y(points[i - 1].lat));
    out[i] = out[i - 1] + (Number.isFinite(step) ? step : 0);
  }
  const total = out[out.length - 1] ?? 0;
  return total > 0 ? out.map((value) => value / total) : out;
}

/** Position [lon, lat] at a share of the route, between the two points around it. */
export function pointAlong(points: RevealPoint[], along: number[], share: number): [number, number] {
  const last = points.length - 1;
  if (share <= 0 || last < 1) return [points[0].lon, points[0].lat];
  if (share >= 1) return [points[last].lon, points[last].lat];
  let lo = 1;
  let hi = last;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (along[mid] < share) lo = mid + 1;
    else hi = mid;
  }
  const span = along[lo] - along[lo - 1];
  const k = span > 0 ? (share - along[lo - 1]) / span : 0;
  const a = points[lo - 1];
  const b = points[lo];
  return [a.lon + (b.lon - a.lon) * k, a.lat + (b.lat - a.lat) * k];
}

/**
 * Colours of the session segments along the route, as a step expression on
 * line-progress: each segment holds its colour up to the next one (no gaps),
 * nothing before the first or after the last. Null when no segment has points.
 */
export function partsRamp(points: RevealPoint[], along: number[], parts: RevealPart[]): unknown[] | null {
  const out: unknown[] = ["step", ["line-progress"], CLEAR];
  let last = -1;
  const push = (at: number, color: string) => {
    if (at <= last) return;
    out.push(at, color);
    last = at;
  };
  for (const part of parts) {
    const from = points.findIndex((point) => point.t >= part.start);
    if (from >= 0 && points[from].t <= part.end) push(along[from], part.color);
  }
  if (out.length === 3) return null;
  const end = parts[parts.length - 1].end;
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].t > end) continue;
    if (along[i] < 1) push(along[i], CLEAR);
    break;
  }
  return out;
}

/** The colours up to a share of the route, nothing beyond it. */
export function revealUpTo(colors: unknown, share: number): unknown[] {
  return ["case", ["<=", ["line-progress"], Math.min(1, Math.max(0, share))], colors, CLEAR];
}

/** A CSS cubic-bezier(x1, y1, x2, y2) as a function of time (0-1). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (time: number) => number {
  const at = (a: number, b: number, t: number) => 3 * a * (1 - t) * (1 - t) * t + 3 * b * (1 - t) * t * t + t * t * t;
  return (time) => {
    if (time <= 0) return 0;
    if (time >= 1) return 1;
    let lo = 0;
    let hi = 1;
    let t = time;
    for (let i = 0; i < 24; i++) {
      const x = at(x1, x2, t);
      if (Math.abs(x - time) < 1e-5) break;
      if (x < time) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return at(y1, y2, t);
  };
}
