"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Minus, Plus } from "lucide-react";
import { useMeasuredWidth } from "@/components/charts/chart-utils";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/format";
import { useSegmentSelection, useTrendCursor } from "@/components/activity/segment-selection";
import { axisRange, clampWindow, windowTicks, zoomWindow, type TimeWindow } from "@/lib/chart-scale";
import { valueAt, type TrendPause } from "@/lib/metrics/trend-series";
import type { PaceTarget } from "@/lib/metrics/pace-targets";
import type { HrZones } from "@/lib/metrics/zones";
import type { ZoneKey } from "@/lib/types";
import { segmentToneKey, toneLabel, TONES, type ToneKey } from "@/lib/step-tones";

type Point = { t: number; v: number };
type Key = "hr" | "pace" | "speed" | "elevation" | "cadence";

interface SeriesSpec {
  color: string;
  format: (value: number) => string;
  /** Inverted axis: for pace, higher = faster. */
  invert?: boolean;
  /** Drawn as a background area (elevation, like the route profile). */
  area?: boolean;
  /** Extreme values clipped: a skipped GPS point must not squash the line. */
  trim?: boolean;
  /** Smallest vertical range, in the series' unit: small changes stay small. */
  minSpan: number;
}

const pace = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

// Series arrive already smoothed (lib/metrics/trend-series). Spans are
// generous on purpose: an easy run at 158–165 bpm must read as a steady line.
const SPECS: Record<Key, SeriesSpec> = {
  // Trimmed: the first warm-up minutes at 100 bpm must not squash the run into a thin strip.
  hr: { color: "var(--viz-2)", format: (v) => `${Math.round(v)}`, trim: true, minSpan: 40 },
  pace: { color: "var(--viz-1)", format: pace, invert: true, trim: true, minSpan: 90 },
  // Not trimmed: the peaks are the point.
  speed: { color: "var(--viz-1)", format: (v) => `${Math.round(v)}`, minSpan: 30 },
  cadence: { color: "var(--chart-3)", format: (v) => `${Math.round(v)}`, trim: true, minSpan: 30 },
  elevation: { color: "var(--muted-foreground)", format: (v) => `${Math.round(v)}`, area: true, minSpan: 80 },
};

/** Same colours as the zones card. */
const ZONE_FILL: Record<ZoneKey, string> = {
  z1: "fill-sky-400",
  z2: "fill-emerald-400",
  z3: "fill-amber-400",
  z4: "fill-orange-500",
  z5: "fill-rose-500",
};
/** The same colours as swatches, for the key under the chart. */
const ZONE_BG: Record<ZoneKey, string> = {
  z1: "bg-sky-400",
  z2: "bg-emerald-400",
  z3: "bg-amber-400",
  z4: "bg-orange-500",
  z5: "bg-rose-500",
};
const ZONE_ORDER: ZoneKey[] = ["z1", "z2", "z3", "z4", "z5"];

/**
 * Segments tinted behind the lines: the efforts of a structured session. Recoveries
 * stay clear (the gaps between the bands): gray would blend with elevation and pauses.
 */
const TINTED = new Set(["work", "steady", "descent"]);

/** Lines from top to bottom, each in its own lane; elevation is the background. */
const LINES: Key[] = ["speed", "pace", "hr", "cadence"];
/** Legend order. */
const LEGEND: Key[] = ["speed", "pace", "hr", "cadence", "elevation"];

const HEIGHT = 220;
/** Zoom controls: 44 pt touch targets, small marks. */
const ZOOM_ICON = "pressable inline-flex size-11 items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/30 disabled:opacity-30";
const ZOOM_TEXT = "pressable inline-flex min-h-11 items-center rounded-full px-2 text-micro font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/30";
const PAD = { top: 10, right: 4, bottom: 22, left: 4 };
/** Share of the height the elevation profile may take, from the bottom. */
const ELEVATION_SHARE = 0.45;
/** Lanes overlap a little: lines get more room without touching in practice. */
const LANE_OVERLAP = 0.12;
/** A press shorter and stiller than this is a tap: it selects the km (or repeat). */
const TAP_MS = 350;
const TAP_PX = 6;
/** Shorter stops are the watch's own recording rhythm, not a pause worth marking. */
const MIN_PAUSE_S = 5;
/** A target further than this from the run doesn't stretch the pace axis. */
const TARGET_REACH_S = 60;
/** Narrowest zoom: a minute of run across the whole chart. */
const MIN_ZOOM_S = 60;
/** Pinch below this finger distance (px) is too noisy to scale on. */
const PINCH_MIN_PX = 24;

/** Point closest to t (sorted series), if not too far away. */
function nearest(points: Point[], t: number, tolerance: number): Point | null {
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const candidates = [points[lo - 1], points[lo]].filter((p): p is Point => !!p);
  const best = candidates.sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
  return best && Math.abs(best.t - t) <= tolerance ? best : null;
}

/** HR zone of a heart rate, null below Z1. */
function zoneOf(bpm: number, zones: HrZones): ZoneKey | null {
  return [...ZONE_ORDER].reverse().find((zone) => bpm >= zones.lower[zone]) ?? null;
}

/** Average shown in the legend when not scrubbing. */
function average(key: Key, points: Point[]): string {
  const values = points.map((p) => p.v);
  // Average pace is distance over time: the mean of speeds, not of paces.
  if (key === "pace") return pace(values.length / values.reduce((sum, v) => sum + 1 / v, 0));
  return SPECS[key].format(values.reduce((sum, v) => sum + v, 0) / values.length);
}

/**
 * Run trend: pace, heart rate and cadence each in its own lane over the
 * elevation profile, on the same time axis (moving time), with the HR zones
 * behind the heart rate. The legend shows the averages, and the values under
 * the finger while scrubbing; tapping a legend item highlights that series,
 * tapping the chart selects the km (or repeat) under the finger.
 */
export function OverlayChart({
  series,
  distance = null,
  hrZones = null,
  elevationGain = null,
  paceTargets = [],
  pauses = [],
}: {
  series: Partial<Record<Key, Point[] | null>>;
  /** Distance covered (m) over moving time, for the km while scrubbing. */
  distance?: Point[] | null;
  hrZones?: HrZones | null;
  /** The run's elevation gain, shown in the legend at rest (negative: metres skied down). */
  elevationGain?: number | null;
  /** The planned session's target pace, as a band in the pace lane. */
  paceTargets?: PaceTarget[];
  /** Watch pauses on moving time, marked on the time axis. */
  pauses?: TrendPause[];
}) {
  const t = useTranslations("activities.overlay");
  const tl = useTranslations("labels");
  const locale = useLocale();
  const { ref, width } = useMeasuredWidth<HTMLDivElement>();
  const [cursor, setLocalCursor] = useState<number | null>(null);
  const shared = useTrendCursor();
  // Local for the chart, shared so the map can follow with a dot.
  const setCursor = (value: number | null) => {
    setLocalCursor(value);
    shared.setCursor(value);
  };
  const [focus, setFocus] = useState<Key | null>(null);
  const press = useRef<{ x: number; at: number } | null>(null);
  const { segments, selected, toggle } = useSegmentSelection();
  // Zoom: null = the whole run. Pinch on the phone, ⌘/ctrl + wheel or
  // trackpad pinch on the computer, + and − buttons everywhere.
  const [view, setView] = useState<TimeWindow | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const pointers = useRef(new Map<number, number>());
  const pinch = useRef<{ dist: number; view: TimeWindow; anchor: number } | null>(null);
  /** A two-finger gesture is (or was, until every finger lifts) in progress: no scrub, no tap. */
  const gesturing = useRef(false);
  const safari = useRef<{ scale: number } | null>(null);
  const zoomedRef = useRef(false);
  useEffect(() => {
    zoomedRef.current = view != null;
  }, [view]);
  const clipId = `trend-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const mounted = width > 0;
  // Time range of the run, for the native listeners (the same one the drawing uses).
  const times = Object.values(series).flatMap((points) => (points && points.length >= 2 ? [points[0].t, points[points.length - 1].t] : []));
  const runFrom = times.length ? Math.min(...times) : 0;
  const runTo = times.length ? Math.max(...times) : 0;

  // Native, non-passive listeners: React's onWheel can't stop the page scroll.
  useEffect(() => {
    const svg = svgRef.current;
    if (!mounted || !svg) return;
    if (runTo - runFrom <= 0) return;
    /** Share of the plot width at clientX (0 = left edge of the lines). */
    const ratioAt = (clientX: number) => {
      const rect = svg.getBoundingClientRect();
      return Math.min(1, Math.max(0, (clientX - rect.left - PAD.left) / Math.max(1, rect.width - PAD.left - PAD.right)));
    };
    const apply = (next: (current: TimeWindow) => TimeWindow) =>
      setView((current) => {
        const window = clampWindow(next(current ?? { from: runFrom, to: runTo }), runFrom, runTo, MIN_ZOOM_S);
        return window.to - window.from >= runTo - runFrom - 0.5 ? null : window;
      });
    const zoomAt = (clientX: number, factor: number) => {
      const ratio = ratioAt(clientX);
      apply((current) => zoomWindow(current, current.from + ratio * (current.to - current.from), factor, runFrom, runTo, MIN_ZOOM_S));
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        // ⌘/ctrl + wheel, and the trackpad pinch in Chrome and Firefox.
        event.preventDefault();
        zoomAt(event.clientX, Math.exp(event.deltaY * 0.01));
      } else if (zoomedRef.current && Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
        // Zoomed in: a sideways swipe on the trackpad moves along the run.
        event.preventDefault();
        const share = event.deltaX / Math.max(1, svg.getBoundingClientRect().width);
        apply((current) => ({ from: current.from + share * (current.to - current.from), to: current.to + share * (current.to - current.from) }));
      }
    };
    // Safari (macOS and iOS) sends its own pinch events: they must not zoom the page.
    type GestureLike = Event & { scale: number; clientX: number };
    const onGestureStart = (event: Event) => {
      event.preventDefault();
      safari.current = { scale: 1 };
    };
    const onGestureChange = (event: Event) => {
      event.preventDefault();
      const gesture = event as GestureLike;
      // On the phone the pointers already drive the pinch.
      if (!safari.current || pointers.current.size >= 2 || !gesture.scale) return;
      const factor = safari.current.scale / gesture.scale;
      safari.current.scale = gesture.scale;
      zoomAt(gesture.clientX, factor);
    };
    const onGestureEnd = (event: Event) => {
      event.preventDefault();
      safari.current = null;
    };
    svg.addEventListener("wheel", onWheel, { passive: false });
    svg.addEventListener("gesturestart", onGestureStart);
    svg.addEventListener("gesturechange", onGestureChange);
    svg.addEventListener("gestureend", onGestureEnd);
    return () => {
      svg.removeEventListener("wheel", onWheel);
      svg.removeEventListener("gesturestart", onGestureStart);
      svg.removeEventListener("gesturechange", onGestureChange);
      svg.removeEventListener("gestureend", onGestureEnd);
    };
  }, [mounted, runFrom, runTo]);

  const available = LEGEND.filter((key) => (series[key]?.length ?? 0) >= 2);
  if (!available.length) return null;

  const all = available.flatMap((key) => series[key]!);
  const t0 = Math.min(...all.map((p) => p.t));
  const t1 = Math.max(...all.map((p) => p.t));
  const span = Math.max(1, t1 - t0);
  const innerW = Math.max(0, width - PAD.left - PAD.right);
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const bottom = PAD.top + innerH;
  // Visible window: the axis, bands and marks follow it; the vertical
  // ranges stay those of the whole run, so the lanes don't jump while zooming.
  const win = view ? clampWindow(view, t0, t1, MIN_ZOOM_S) : { from: t0, to: t1 };
  const vt0 = win.from;
  const vt1 = win.to;
  const vspan = Math.max(1, vt1 - vt0);
  const zoomed = vspan < span - 0.5;
  const x = (time: number) => PAD.left + ((time - vt0) / vspan) * innerW;
  const setWindow = (next: TimeWindow | null) => {
    if (!next) return setView(null);
    const window = clampWindow(next, t0, t1, MIN_ZOOM_S);
    setView(window.to - window.from >= span - 0.5 ? null : window);
  };

  // Lanes: lines share the height top to bottom; without elevation they get all of it.
  const lines = LINES.filter((key) => available.includes(key));
  const hasElevation = available.includes("elevation");
  const linesH = innerH * (hasElevation ? 1 - ELEVATION_SHARE * 0.5 : 1);
  const laneH = linesH / Math.max(1, lines.length);
  const lane = (key: Key): { top: number; height: number } => {
    if (key === "elevation") return { top: bottom - innerH * ELEVATION_SHARE, height: innerH * ELEVATION_SHARE };
    const i = lines.indexOf(key);
    const grow = laneH * LANE_OVERLAP;
    return { top: PAD.top + i * laneH - (i > 0 ? grow : 0), height: laneH + (i > 0 ? grow : 0) + (i < lines.length - 1 ? grow : 0) };
  };

  const drawn = available.map((key) => {
    const spec = SPECS[key];
    const points = series[key]!;
    let { min, max } = axisRange(points.map((p) => p.v), { trim: spec.trim, minSpan: spec.minSpan, minPad: key === "elevation" ? 5 : 1 });
    if (key === "pace") {
      // The target band stays in view when it is near the run: "a bit slower than planned" must show.
      for (const value of paceTargets.flatMap((target) => [target.min, target.max])) {
        if (value == null || value < min - TARGET_REACH_S || value > max + TARGET_REACH_S) continue;
        min = Math.min(min, value - 5);
        max = Math.max(max, value + 5);
      }
    }
    const { top, height } = lane(key);
    const y = (v: number) => {
      const ratio = (Math.min(max, Math.max(min, v)) - min) / (max - min || 1);
      return top + height * (spec.invert ? ratio : 1 - ratio);
    };
    // Breaks (walking without pace, sensor gaps): new segment.
    const steps = points.slice(1).map((p, i) => p.t - points[i].t).sort((a, b) => a - b);
    const gap = Math.max(10, (steps[Math.floor(steps.length / 2)] ?? 1) * 4);
    // Only the points in view (plus a margin): the rest is clipped anyway.
    const margin = gap + vspan * 0.02;
    const shown = zoomed ? points.filter((p) => p.t >= vt0 - margin && p.t <= vt1 + margin) : points;
    const d = shown
      .map((p, i) => `${i === 0 || p.t - shown[i - 1].t > gap ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`)
      .join(" ");
    const fill = spec.area && shown.length >= 2
      ? `${d} L${x(shown[shown.length - 1].t).toFixed(1)},${bottom} L${x(shown[0].t).toFixed(1)},${bottom} Z`
      : null;
    return { key, spec, points, min, max, y, d, fill, gap, average: average(key, points) };
  });
  // Elevation underneath, lines on top in lane order.
  const layers = [...drawn].sort((a, b) => Number(!a.spec.area) - Number(!b.spec.area));
  const dim = (key: Key) => focus != null && focus !== key;

  // HR zones as faint bands, only inside the heart rate's own range.
  const hrLine = drawn.find((line) => line.key === "hr");
  const zoneBands = hrLine && hrZones
    ? ZONE_ORDER.map((zone, i) => {
        const from = Math.max(hrLine.min, hrZones.lower[zone]);
        const upper = i < ZONE_ORDER.length - 1 ? hrZones.lower[ZONE_ORDER[i + 1]] : Math.max(hrZones.max_hr, hrLine.max);
        const to = Math.min(hrLine.max, upper);
        return to > from ? { zone, top: hrLine.y(to), bottom: hrLine.y(from) } : null;
      }).filter((band): band is { zone: ZoneKey; top: number; bottom: number } => band != null)
    : [];

  // Target pace bands, in the pace lane only.
  const paceLine = drawn.find((line) => line.key === "pace");
  const targetBands = paceLine
    ? paceTargets.flatMap((target) => {
        const left = x(Math.max(vt0, target.from));
        const right = x(Math.min(vt1, target.to));
        const fast = target.min ?? target.max;
        const slow = target.max ?? target.min;
        if (fast == null || slow == null || right <= left) return [];
        const top = paceLine.y(fast);
        const bottom = paceLine.y(slow);
        return [{ left, right, top: Math.min(top, bottom), height: Math.max(1.5, Math.abs(bottom - top)) }];
      })
    : [];
  const marks = pauses.filter((pause) => pause.s >= MIN_PAUSE_S && pause.t > vt0 && pause.t < vt1);
  const pauseNear = (time: number) => marks.find((pause) => Math.abs(pause.t - time) <= Math.max(15, vspan / 100));

  const timeAt = (clientX: number, rect: DOMRect) =>
    vt0 + Math.min(1, Math.max(0, (clientX - rect.left - PAD.left) / Math.max(1, innerW))) * vspan;
  const segmentAt = (time: number) => segments.find((segment) => time >= segment.movingStart && time < segment.movingEnd);
  const releasePointer = (id: number) => {
    pointers.current.delete(id);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) gesturing.current = false;
  };
  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    if (event.pointerType !== "mouse") pointers.current.set(event.pointerId, event.clientX);
    if (pointers.current.size >= 2) {
      // Second finger: a pinch starts, the scrub and the tap stop.
      const [a, b] = [...pointers.current.values()];
      const rect = event.currentTarget.getBoundingClientRect();
      pinch.current = { dist: Math.max(PINCH_MIN_PX, Math.abs(a - b)), view: win, anchor: timeAt((a + b) / 2, rect) };
      gesturing.current = true;
      press.current = null;
      setCursor(null);
      return;
    }
    press.current = { x: event.clientX, at: event.timeStamp };
    setCursor(timeAt(event.clientX, event.currentTarget.getBoundingClientRect()));
  };
  const onPointerMove = (event: PointerEvent<SVGSVGElement>) => {
    if (pointers.current.has(event.pointerId)) pointers.current.set(event.pointerId, event.clientX);
    const start = pinch.current;
    if (start && pointers.current.size >= 2) {
      // The time that was between the fingers stays between them: spreading
      // zooms in, moving both fingers slides along the run.
      const [a, b] = [...pointers.current.values()];
      const rect = event.currentTarget.getBoundingClientRect();
      const width = (start.view.to - start.view.from) * (start.dist / Math.max(PINCH_MIN_PX, Math.abs(a - b)));
      const clamped = Math.min(span, Math.max(MIN_ZOOM_S, width));
      const ratio = Math.min(1, Math.max(0, ((a + b) / 2 - rect.left - PAD.left) / Math.max(1, innerW)));
      const from = start.anchor - ratio * clamped;
      setWindow({ from, to: from + clamped });
      return;
    }
    if (gesturing.current) return;
    setCursor(timeAt(event.clientX, event.currentTarget.getBoundingClientRect()));
  };
  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    releasePointer(event.pointerId);
    const start = press.current;
    press.current = null;
    if (!start || Math.abs(event.clientX - start.x) > TAP_PX || event.timeStamp - start.at > TAP_MS) return;
    const segment = segmentAt(timeAt(event.clientX, event.currentTarget.getBoundingClientRect()));
    if (segment) toggle(segment.index);
  };
  const zoomBy = (factor: number, anchor = cursor ?? (vt0 + vt1) / 2) =>
    setWindow(zoomWindow(win, anchor, factor, t0, t1, MIN_ZOOM_S));
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const step = (event.shiftKey ? 5 : 1) * Math.max(10, vspan / 60);
    const from = cursor ?? vt0;
    const moves: Record<string, number> = {
      ArrowRight: Math.min(vt1, from + step),
      ArrowLeft: Math.max(vt0, from - step),
      Home: vt0,
      End: vt1,
    };
    if (event.key in moves) setCursor(moves[event.key]);
    else if (event.key === "+" || event.key === "=") zoomBy(0.5);
    else if (event.key === "-") zoomBy(2);
    else if (event.key === "0") setWindow(null);
    else if (event.key === "Escape") setCursor(null);
    else if ((event.key === "Enter" || event.key === " ") && cursor != null) {
      const segment = segmentAt(cursor);
      if (segment) toggle(segment.index);
    } else return;
    event.preventDefault();
  };

  const readings = new Map(
    cursor == null ? [] : drawn.map((line) => [line.key, nearest(line.points, cursor, line.gap)] as const),
  );
  const km = cursor != null && distance?.length ? valueAt(distance, cursor) : null;
  const kmLabel = km == null
    ? null
    : new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(km / 1000);
  const near = cursor == null ? null : pauseNear(cursor);
  const caption = cursor == null
    ? t("average")
    : [
        kmLabel ? t("atKm", { time: formatDuration(cursor - t0), km: kmLabel }) : t("at", { time: formatDuration(cursor - t0) }),
        near ? t("pause", { duration: near.s < 60 ? `${Math.round(near.s)} s` : formatDuration(near.s) }) : null,
      ].filter(Boolean).join(" · ");
  // Labels are about 45 px wide: none may touch the times at the edges.
  const ticks = windowTicks(win, t0).filter((tick) => x(t0 + tick) > PAD.left + 40 && x(t0 + tick) < PAD.left + innerW - 64);
  const chosen = segments.find((segment) => segment.index === selected) ?? null;
  const chosenWindow = chosen
    ? (() => {
        const pad = Math.max(20, (chosen.movingEnd - chosen.movingStart) * 0.15);
        return clampWindow({ from: chosen.movingStart - pad, to: chosen.movingEnd + pad }, t0, t1, MIN_ZOOM_S);
      })()
    : null;
  /** The chosen segment is not what's on screen yet: offer to zoom on it. */
  const canZoomChosen = chosenWindow != null && (!zoomed || Math.abs(chosenWindow.from - vt0) > 1 || Math.abs(chosenWindow.to - vt1) > 1);

  // Key for what sits behind the lines: session parts, target pace, zones, pauses.
  const tones = [...new Set(
    segments
      .filter((segment) => TINTED.has(segment.kind) && segment.movingEnd > vt0 && segment.movingStart < vt1)
      .map((segment) => segmentToneKey(segment)),
  )] as ToneKey[];
  const hasKey = tones.length > 0 || targetBands.length > 0 || zoneBands.length > 0 || marks.length > 0;

  const legend = LEGEND.flatMap((key) => {
    const line = drawn.find((l) => l.key === key);
    if (!line) return [];
    const point = readings.get(key);
    // At rest elevation shows the gain: an average height says nothing about a run.
    const gain = cursor == null && key === "elevation" && elevationGain != null;
    // Average speed over a ski day would count lifts and queues: at rest the top one.
    const top = cursor == null && key === "speed";
    const value = cursor == null
      ? gain ? `${elevationGain < 0 ? "−" : "+"}${Math.abs(elevationGain)}` : top ? line.spec.format(Math.max(...line.points.map((p) => p.v))) : line.average
      : point ? line.spec.format(point.v) : "—";
    // While scrubbing the heart rate also says its zone.
    const zone = key === "hr" && point && hrZones ? zoneOf(point.v, hrZones) : null;
    const unit = zone ? `${t(`unit.${key}`)} · ${zone.toUpperCase()}` : t(`unit.${key}`);
    return [{ key, color: line.spec.color, label: t(gain ? "series.elevationGain" : top ? "series.speedMax" : `series.${key}`), value, unit }];
  });

  return (
    <div>
      <div ref={ref} className="relative" style={{ height: HEIGHT }}>
        {width > 0 && (
          <svg
            ref={svgRef}
            width={width}
            height={HEIGHT}
            tabIndex={0}
            className="touch-pan-y select-none overflow-visible rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring/40"
            onPointerMove={onPointerMove}
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
            onPointerLeave={() => setCursor(null)}
            onPointerCancel={(event) => {
              releasePointer(event.pointerId);
              press.current = null;
              setCursor(null);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => setCursor(null)}
            role="slider"
            aria-label={t("chartAria", { series: available.map((key) => t(`series.${key}`).toLowerCase()).join(", ") })}
            aria-valuemin={Math.round(vt0 - t0)}
            aria-valuemax={Math.round(vt1 - t0)}
            aria-valuenow={Math.round((cursor ?? t0) - t0)}
            aria-valuetext={[caption, ...legend.map((item) => `${item.label} ${item.value} ${item.unit}`)].join(", ")}
          >
            {/* HR zones behind everything, in the heart rate lane only. */}
            {zoneBands.map((band) => (
              <rect
                key={band.zone}
                x={PAD.left}
                y={band.top}
                width={innerW}
                height={band.bottom - band.top}
                className={cn(ZONE_FILL[band.zone], "transition-opacity duration-200 motion-reduce:transition-none")}
                opacity={dim("hr") ? 0.03 : 0.1}
              />
            ))}
            {/* Zone names only with the heart rate in focus: otherwise they sit on the line. */}
            {focus === "hr" && zoneBands.filter((band) => band.bottom - band.top >= 11).map((band) => (
              <text
                key={`label-${band.zone}`}
                x={PAD.left + innerW - 2}
                y={(band.top + band.bottom) / 2 + 3.5}
                textAnchor="end"
                className="fill-muted-foreground text-micro font-medium"
                stroke="var(--card)"
                strokeWidth={3}
                paintOrder="stroke"
              >
                {band.zone.toUpperCase()}
              </text>
            ))}
            <defs>
              <clipPath id={clipId}>
                <rect x={PAD.left} y={0} width={innerW} height={HEIGHT} />
              </clipPath>
            </defs>
            <g clipPath={`url(#${clipId})`}>
            {/* Target pace of the planned session: a band (or a line) in the pace lane. */}
            {targetBands.map((band, i) => (
              <rect
                key={`target-${i}`}
                x={band.left}
                y={band.top}
                width={band.right - band.left}
                height={band.height}
                fill="var(--viz-1)"
                fillOpacity={dim("pace") ? 0.04 : 0.12}
                stroke="var(--viz-1)"
                strokeOpacity={dim("pace") ? 0.15 : 0.55}
                strokeWidth={1}
                strokeDasharray="3 3"
                className="transition-opacity duration-200 motion-reduce:transition-none"
              />
            ))}
            {/* Time grid: faint verticals, like a route profile. */}
            {ticks.map((tick) => (
              <g key={tick}>
                <line x1={x(t0 + tick)} x2={x(t0 + tick)} y1={PAD.top} y2={bottom} stroke="var(--border)" strokeWidth={1} opacity={0.6} />
                <text x={x(t0 + tick)} y={HEIGHT - 5} textAnchor="middle" className="fill-muted-foreground text-micro tabular-nums">{formatDuration(tick)}</text>
              </g>
            ))}
            <line x1={PAD.left} x2={PAD.left + innerW} y1={bottom} y2={bottom} stroke="var(--border)" strokeWidth={1} />
            {/* Intervals as faint bands; the segment chosen in the card more marked. */}
            {/* Repeats and recoveries in the colours of the map and the Repeats card; km only when chosen. */}
            {segments
              .filter((segment) => TINTED.has(segment.kind) || segment.index === selected)
              .map((segment) => {
                const left = x(Math.max(t0, segment.movingStart));
                const right = x(Math.min(t1, segment.movingEnd));
                const active = segment.index === selected;
                const tinted = TINTED.has(segment.kind);
                const base = 0.1;
                return right > left ? (
                  <rect
                    key={segment.index}
                    x={left}
                    y={PAD.top}
                    width={right - left}
                    height={innerH}
                    fill={tinted ? TONES[segmentToneKey(segment)].hex : "var(--foreground)"}
                    opacity={active ? (tinted ? 0.22 : 0.1) : selected != null ? base / 2 : base}
                    rx={2}
                  />
                ) : null;
              })}
            {/* Watch pauses: removed from the time axis, marked where they happened. */}
            {marks.map((pause) => (
              <g key={`pause-${pause.t}`} opacity={0.7}>
                <line x1={x(pause.t)} x2={x(pause.t)} y1={PAD.top + 8} y2={bottom} stroke="var(--muted-foreground)" strokeWidth={1} strokeDasharray="2 3" />
                <rect x={x(pause.t) - 3.5} y={PAD.top - 1} width={2.5} height={7} rx={0.5} fill="var(--muted-foreground)" />
                <rect x={x(pause.t) + 1} y={PAD.top - 1} width={2.5} height={7} rx={0.5} fill="var(--muted-foreground)" />
              </g>
            ))}
            </g>
            <text x={PAD.left} y={HEIGHT - 5} className="fill-muted-foreground text-micro tabular-nums">{formatDuration(vt0 - t0)}</text>
            <text x={PAD.left + innerW} y={HEIGHT - 5} textAnchor="end" className="fill-muted-foreground text-micro tabular-nums">{formatDuration(vt1 - t0)}</text>
            <g clipPath={`url(#${clipId})`}>
            {layers.map(({ key, spec, d, fill }) => (
              <g key={key} className="transition-opacity duration-200 motion-reduce:transition-none" opacity={dim(key) ? 0.2 : 1}>
                {fill && <path d={fill} fill={spec.color} opacity={0.16} />}
                <path
                  d={d}
                  fill="none"
                  stroke={spec.color}
                  strokeWidth={spec.area ? 1 : focus === key ? 2.25 : 1.5}
                  strokeOpacity={spec.area ? 0.45 : 1}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              </g>
            ))}
            {cursor != null && (
              <g>
                <line x1={x(cursor)} x2={x(cursor)} y1={PAD.top} y2={bottom} stroke="var(--foreground)" strokeWidth={1} opacity={0.35} />
                {layers.map(({ key, spec, y }) => {
                  const point = readings.get(key);
                  return point && !dim(key) ? (
                    <circle key={key} cx={x(point.t)} cy={y(point.v)} r={3.5} fill={spec.color} stroke="var(--card)" strokeWidth={2} />
                  ) : null;
                })}
              </g>
            )}
            </g>
          </svg>
        )}
      </div>

      {/* Legend and readout in one: averages at rest, the values under the finger while scrubbing. */}
      <div className="mt-3 border-t border-border pt-2.5">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-micro text-muted-foreground tabular-nums">{caption}</p>
          <div className="-my-3 -mr-2 flex shrink-0 items-center">
            {/* One text action at a time, so the caption keeps its room on a phone. */}
            {canZoomChosen ? (
              <button type="button" onClick={() => setWindow(chosenWindow)} className={ZOOM_TEXT}>
                {t("zoom.segment")}
              </button>
            ) : zoomed && (
              <button type="button" onClick={() => setWindow(null)} className={ZOOM_TEXT}>
                {t("zoom.reset")}
              </button>
            )}
            <button type="button" onClick={() => zoomBy(2)} disabled={!zoomed} aria-label={t("zoom.out")} className={ZOOM_ICON}>
              <Minus className="size-4" aria-hidden />
            </button>
            <button type="button" onClick={() => zoomBy(0.5)} disabled={vspan <= MIN_ZOOM_S + 0.5} aria-label={t("zoom.in")} className={ZOOM_ICON}>
              <Plus className="size-4" aria-hidden />
            </button>
          </div>
        </div>
        <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${legend.length}, minmax(0, 1fr))` }}>
          {legend.map(({ key, color, label, value, unit }) => (
            <button
              key={key}
              type="button"
              aria-pressed={focus === key}
              onClick={() => setFocus((current) => (current === key ? null : key))}
              className={cn(
                "pressable -mx-1 flex min-h-11 min-w-0 flex-col items-start rounded-lg px-1 py-1 text-left outline-none transition-opacity duration-200 focus-visible:ring-3 focus-visible:ring-ring/30 motion-reduce:transition-none",
                dim(key) && "opacity-40",
              )}
            >
              <span className="flex max-w-full items-center gap-1.5 text-micro text-muted-foreground">
                <span className={cn("h-0.5 w-3 shrink-0 rounded-full", focus === key && "h-1")} style={{ background: color }} aria-hidden />
                <span className="truncate">{label}</span>
              </span>
              <span className="mt-0.5 whitespace-nowrap text-body font-semibold tabular-nums">
                {value}
                <span className="ml-0.5 text-micro font-normal text-muted-foreground">{unit}</span>
              </span>
            </button>
          ))}
        </div>
        {hasKey && (
          <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-micro text-muted-foreground">
            {tones.map((tone) => (
              <li key={tone} className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-3 rounded-sm opacity-50" style={{ background: TONES[tone].hex }} aria-hidden />
                {toneLabel(tl, tone)}
              </li>
            ))}
            {targetBands.length > 0 && (
              <li className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-3 rounded-sm border border-dashed" style={{ borderColor: "var(--viz-1)" }} aria-hidden />
                {t("key.target")}
              </li>
            )}
            {zoneBands.length > 0 && (
              <li className="inline-flex items-center gap-1.5">
                <span className="flex h-2.5 w-3 flex-col-reverse overflow-hidden rounded-sm opacity-60" aria-hidden>
                  {ZONE_ORDER.map((zone) => <span key={zone} className={cn("flex-1", ZONE_BG[zone])} />)}
                </span>
                {focus === "hr" ? t("key.zones") : t("key.zonesHint")}
              </li>
            )}
            {marks.length > 0 && (
              <li className="inline-flex items-center gap-1.5">
                <span className="inline-flex h-2.5 w-3 justify-center gap-0.5" aria-hidden>
                  <span className="w-0.5 rounded-full bg-muted-foreground" />
                  <span className="w-0.5 rounded-full bg-muted-foreground" />
                </span>
                {t("key.pause")}
              </li>
            )}
          </ul>
        )}
      </div>
    </div>
  );
}
