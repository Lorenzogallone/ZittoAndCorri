// A day on the slopes: descents, lifts and stops told apart from the recording.
// The watch adds everything up (the lifts too: kilometres and metres climbed),
// so the numbers that matter to a skier have to be measured here. Pure functions.

import { cumulativeDistance } from "./geo.ts";

/** Bump when the algorithm changes: saved summaries are recomputed on the next visit. */
export const SKI_VERSION = 1;

export type SkiSegmentKind = "descent" | "lift" | "climb";

export interface SkiSegment {
  kind: SkiSegmentKind;
  /** Descent number (1-based), null for lifts and climbs. */
  number: number | null;
  /** Seconds from the start, real clock (like the GPS points). */
  start: number;
  end: number;
  distance_m: number;
  /** Altitude lost (descent) or gained (lift, climb), in metres. */
  vertical_m: number;
  /** Seconds actually moving: stops along the slope excluded. */
  moving_s: number;
  /** Average speed while moving, km/h. */
  avg_kmh: number;
  /** Top speed held for about ten seconds, km/h. */
  max_kmh: number;
  /** Average gradient, %. */
  slope_pct: number | null;
  avg_hr: number | null;
  max_hr: number | null;
}

/** The totals, saved on the activity: list, share image and coach read these. */
export interface SkiSummary {
  version: number;
  descents: number;
  descent_distance_m: number;
  descent_vertical_m: number;
  descent_time_s: number;
  lifts: number;
  lift_time_s: number;
  lift_vertical_m: number;
  /** Climbed on own legs (skins): the only real climbing effort. */
  climb_time_s: number;
  climb_vertical_m: number;
  /** Everything else: queues, breaks, lunch, stops on the slope. */
  stopped_time_s: number;
  max_kmh: number;
  avg_kmh: number;
  max_altitude_m: number;
  min_altitude_m: number;
}

export interface SkiAnalysis {
  summary: SkiSummary;
  segments: SkiSegment[];
}

/** Cross-country and snowshoes share the "ski" sport but have no descents to count. */
export const isNordic = (title: string | null | undefined): boolean =>
  /cross.?country|nordic|snowshoe|fondo|ciaspol/i.test(title ?? "");

/**
 * Title that a day on the slopes must not keep: the watch's own label ("alpineSkiing /
 * backcountry") or an automatic name with the wrong sport ("Morning Sci di fondo").
 */
export const isWrongSkiTitle = (title: string | null | undefined): boolean =>
  /^alpineSkiing\b/.test(title ?? "") || isNordic(title);

interface SkiStreams {
  gps?: Array<{ t: number; lat: number; lon: number; ele?: number | null }> | null;
  distance?: Array<{ t: number; d: number }> | null;
  hr?: Array<{ t: number; bpm: number }> | null;
}

/** Seconds on each side over which the vertical speed is read. */
const RATE_HALF_S = 20;
/** Vertical speed (m/s) that means going up or down; slower is altimeter drift. */
const UP_RATE = 0.08;
const DOWN_RATE = -0.15;
/** Smaller changes are bumps along the way, not a descent or a lift. */
const MIN_VERTICAL_M = 25;
/** A longer flat splits two pieces going the same way (lunch halfway down). */
const MAX_FLAT_S = 600;
/** Going up the limit is shorter: a lift rarely stops for long, while the altimeter drifts up during a break. */
const MAX_FLAT_UP_S = 120;
/** Nobody climbs on skins faster than this (m/s): it's a lift. About 1,600 m/h. */
const LIFT_RATE = 0.45;
/** Drag lifts on gentle slopes: slow vertically, but faster than anyone walks uphill. */
const LIFT_SPEED = 1.7;
/** Climb (m) of a lift that can't be mistaken for a short steep ramp. */
const CLEAR_LIFT_M = 100;
/** Below this (m/s) the skier is standing. */
const MOVING_SPEED = 1;
/** Going up is slower: on skins 2 km/h is already a good pace. */
const MOVING_UP_SPEED = 0.3;
/** Speed window: a single GPS jump must not become the record of the day. */
const SPEED_WINDOW_S = 10;
/** Faster than this between two GPS points is a glitch (m/s, about 145 km/h). */
const MAX_GPS_SPEED = 40;

/** Longer than this (s) the clock in the file is wrong. */
const MAX_DAY_S = 48 * 3600;

/** One sample per second is plenty and keeps the windows simple. */
function resample(points: Array<{ t: number; v: number }>, from: number, to: number): number[] {
  const out: number[] = [];
  let i = 0;
  for (let t = from; t <= to; t++) {
    while (i < points.length - 2 && points[i + 1].t <= t) i++;
    const a = points[i];
    const b = points[Math.min(i + 1, points.length - 1)];
    const share = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
    out.push(a.v + (b.v - a.v) * share);
  }
  return out;
}

const clean = (points: Array<{ t: number; v: number }>) =>
  points.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v)).sort((a, b) => a.t - b.t);

/** After a break the watch can catch up hundreds of metres in a few seconds: those steps count as standing. */
function withoutJumps(track: Array<{ t: number; v: number }>): Array<{ t: number; v: number }> {
  let jumped = 0;
  return track.map((point, i) => {
    const prev = track[i - 1];
    if (prev && point.v - prev.v > MAX_GPS_SPEED * (point.t - prev.t)) jumped += point.v - prev.v;
    return { t: point.t, v: point.v - jumped };
  });
}

function distanceTrack(streams: SkiStreams): Array<{ t: number; v: number }> {
  if (streams.distance && streams.distance.length >= 10) return withoutJumps(clean(streams.distance.map((p) => ({ t: p.t, v: p.d }))));
  const gps = [...(streams.gps ?? [])].sort((a, b) => a.t - b.t);
  const total = cumulativeDistance(gps, MAX_GPS_SPEED);
  return gps.map((p, i) => ({ t: p.t, v: total[i] }));
}

/** Speed (m/s) at each second over a centred window. */
function speeds(distance: number[]): number[] {
  const half = SPEED_WINDOW_S / 2;
  return distance.map((_, i) => {
    const lo = Math.max(0, i - half);
    const hi = Math.min(distance.length - 1, i + half);
    return hi > lo ? Math.max(0, distance[hi] - distance[lo]) / (hi - lo) : 0;
  });
}

interface Piece { from: number; to: number; dir: 1 | -1 }

/** Stretches going up or down, bumps and short flats absorbed. */
function verticalPieces(ele: number[]): Piece[] {
  const last = ele.length - 1;
  const dirAt = (i: number): -1 | 0 | 1 => {
    const lo = Math.max(0, i - RATE_HALF_S);
    const hi = Math.min(last, i + RATE_HALF_S);
    const rate = (ele[hi] - ele[lo]) / Math.max(1, hi - lo);
    return rate >= UP_RATE ? 1 : rate <= DOWN_RATE ? -1 : 0;
  };
  const raw: Piece[] = [];
  for (let i = 0; i <= last; i++) {
    const dir = dirAt(i);
    if (dir === 0) continue;
    const open = raw[raw.length - 1];
    if (open && open.dir === dir && open.to === i - 1) open.to = i;
    else raw.push({ from: i, to: i, dir });
  }
  const change = (piece: Piece) => (ele[piece.to] - ele[piece.from]) * piece.dir;
  const join = (list: Piece[]): Piece[] => {
    const out: Piece[] = [];
    for (const piece of list) {
      const open = out[out.length - 1];
      const joins = open && open.dir === piece.dir && piece.from - open.to <= (piece.dir > 0 ? MAX_FLAT_UP_S : MAX_FLAT_S)
        // Going back by more than a bump in between: two different pieces.
        && (ele[open.to] - ele[piece.from]) * piece.dir < MIN_VERTICAL_M;
      if (joins) open.to = piece.to;
      else out.push({ ...piece });
    }
    return out;
  };
  // Bumps go first from the smallest, so a real piece broken by one closes again.
  let pieces = join(raw);
  for (;;) {
    let smallest = -1;
    for (let i = 0; i < pieces.length; i++) {
      if (change(pieces[i]) < MIN_VERTICAL_M && (smallest < 0 || change(pieces[i]) < change(pieces[smallest]))) smallest = i;
    }
    if (smallest < 0) return pieces;
    pieces = join(pieces.filter((_, i) => i !== smallest));
  }
}

/**
 * Descents, lifts and climbs of a day on skis. Null when the recording has no
 * altitude or no descent: the activity then keeps the generic view.
 */
export function analyzeSki(streams: SkiStreams): SkiAnalysis | null {
  const altitude = clean((streams.gps ?? []).flatMap((p) => (p.ele == null ? [] : [{ t: p.t, v: p.ele }])));
  if (altitude.length < 60) return null;
  const track = distanceTrack(streams);
  if (track.length < 10) return null;
  const from = Math.floor(altitude[0].t);
  const to = Math.ceil(altitude[altitude.length - 1].t);
  // A wrong clock in the file must not allocate days of seconds.
  if (to - from < 60 || to - from > MAX_DAY_S) return null;

  const ele = resample(altitude, from, to);
  const distance = resample(track, from, to);
  const speed = speeds(distance);
  const hr = clean((streams.hr ?? []).map((p) => ({ t: p.t, v: p.bpm })));

  let descents = 0;
  const segments = verticalPieces(ele).map((piece): SkiSegment => {
    let { from: a, to: b } = piece;
    // The rate window opens the piece early and closes it late: trim the standing ends.
    const still = piece.dir > 0 ? MOVING_UP_SPEED : MOVING_SPEED;
    while (a < b && speed[a] < still) a++;
    while (b > a && speed[b] < still) b--;
    const slice = speed.slice(a, b + 1);
    const moving = Math.max(1, slice.filter((v) => v >= still).length);
    const meters = distance[b] - distance[a];
    const vertical = Math.abs(ele[b] - ele[a]);
    const kind: SkiSegmentKind = piece.dir < 0
      ? "descent"
      : vertical / moving >= LIFT_RATE || meters / moving >= LIFT_SPEED ? "lift" : "climb";
    const beats = hr.filter((p) => p.t >= from + a && p.t <= from + b).map((p) => p.v);
    // Along the slope to along the ground: the gradient is measured on the horizontal.
    const ground = Math.sqrt(Math.max(0, meters ** 2 - vertical ** 2));
    return {
      kind,
      number: kind === "descent" ? ++descents : null,
      start: from + a,
      end: from + b,
      distance_m: Math.round(meters),
      vertical_m: Math.round(vertical),
      moving_s: moving,
      avg_kmh: Math.round((meters / moving) * 36) / 10,
      max_kmh: Math.round(slice.reduce((max, v) => Math.max(max, v), 0) * 36) / 10,
      slope_pct: ground > 0 ? Math.round((vertical / ground) * 100) : null,
      avg_hr: beats.length ? Math.round(beats.reduce((sum, v) => sum + v, 0) / beats.length) : null,
      max_hr: beats.length ? beats.reduce((max, v) => Math.max(max, v), 0) : null,
    };
  });
  if (!descents) return null;

  const of = (kind: SkiSegmentKind) => segments.filter((segment) => segment.kind === kind);
  const sum = (list: SkiSegment[], value: (segment: SkiSegment) => number) => list.reduce((total, segment) => total + value(segment), 0);
  const [down, lifts, climbs] = [of("descent"), of("lift"), of("climb")];
  const downMeters = sum(down, (s) => s.distance_m);
  const downTime = sum(down, (s) => s.moving_s);
  // A stopped chairlift is still time on the lift.
  const liftTime = sum(lifts, (s) => s.end - s.start);
  const climbTime = sum(climbs, (s) => s.moving_s);
  return {
    segments,
    summary: {
      version: SKI_VERSION,
      descents,
      descent_distance_m: downMeters,
      descent_vertical_m: sum(down, (s) => s.vertical_m),
      descent_time_s: downTime,
      lifts: lifts.length,
      lift_time_s: liftTime,
      lift_vertical_m: sum(lifts, (s) => s.vertical_m),
      climb_time_s: climbTime,
      climb_vertical_m: sum(climbs, (s) => s.vertical_m),
      stopped_time_s: Math.max(0, to - from - downTime - liftTime - climbTime),
      max_kmh: down.reduce((max, s) => Math.max(max, s.max_kmh), 0),
      avg_kmh: Math.round((downMeters / downTime) * 36) / 10,
      max_altitude_m: Math.round(ele.reduce((max, v) => Math.max(max, v), -Infinity)),
      min_altitude_m: Math.round(ele.reduce((min, v) => Math.min(min, v), Infinity)),
    },
  };
}

/**
 * The analysis for an activity saved as ski. The title alone can't rule out the slopes
 * (Intervals names alpine days "Sci di fondo"): a nordic one counts only if nothing in
 * the data climbs like a lift.
 */
export function analyzeSkiActivity(streams: SkiStreams, title: string | null | undefined): SkiAnalysis | null {
  const analysis = analyzeSki(streams);
  if (!analysis || !isNordic(title)) return analysis;
  // Fast on gentle slopes is not enough here: that's also how one skates uphill.
  const onLift = analysis.segments.some((s) => s.kind === "lift" && s.vertical_m >= CLEAR_LIFT_M && s.vertical_m / s.moving_s >= LIFT_RATE);
  return onLift ? analysis : null;
}

/**
 * Speed (km/h) over time for the trend chart. Read on every second like the descents:
 * watches sample unevenly, and a window cut short would show peaks the table doesn't have.
 */
export function speedSeries(track: Array<{ t: number; d: number }>): Array<{ t: number; v: number }> {
  const points = withoutJumps(clean(track.map((p) => ({ t: p.t, v: p.d }))));
  if (points.length < 2) return [];
  const from = Math.floor(points[0].t);
  const to = Math.ceil(points[points.length - 1].t);
  if (to - from > MAX_DAY_S) return [];
  return speeds(resample(points, from, to)).map((v, i) => ({ t: from + i, v: v * 3.6 }));
}

/** Saved summary still valid (same algorithm version). */
export const skiUpToDate = (summary: SkiSummary | null | undefined): summary is SkiSummary => summary?.version === SKI_VERSION;

/** The day in words for the coach: the watch's totals alone read like a huge ski tour. */
export function skiForPrompt(summary: SkiSummary | null | undefined): string | null {
  if (!summary) return null;
  const minutes = (seconds: number) => `${Math.round(seconds / 60)} min`;
  const km = (meters: number) => `${(meters / 1000).toFixed(1)} km`;
  return [
    `Sci: ${summary.descents} discese, ${km(summary.descent_distance_m)} e ${summary.descent_vertical_m} m di dislivello in discesa, ${minutes(summary.descent_time_s)} effettivi sugli sci, velocità massima ${Math.round(summary.max_kmh)} km/h`,
    summary.lifts ? `${summary.lifts} risalite in impianto (${minutes(summary.lift_time_s)}, ${summary.lift_vertical_m} m): NON sono salita a piedi né fatica` : null,
    summary.climb_vertical_m ? `salita con le proprie gambe: ${summary.climb_vertical_m} m in ${minutes(summary.climb_time_s)}` : "nessuna salita con le proprie gambe: è sci in pista, non scialpinismo",
    `fermo o in coda ${minutes(summary.stopped_time_s)}`,
  ].filter(Boolean).join("; ") + ".";
}
