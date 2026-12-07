"use client";

import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useMeasuredWidth } from "@/components/charts/chart-utils";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/format";
import { useSegmentSelection, useTrendCursor } from "@/components/activity/segment-selection";
import { axisRange } from "@/lib/chart-scale";
import { valueAt, type TrendPause } from "@/lib/metrics/trend-series";
import type { PaceTarget } from "@/lib/metrics/pace-targets";
import type { HrZones } from "@/lib/metrics/zones";
import type { ZoneKey } from "@/lib/types";
import { segmentToneKey, toneLabel, TONES, type ToneKey } from "@/lib/step-tones";

type Point = { t: number; v: number };
type Key = "hr" | "pace" | "elevation" | "cadence";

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

/** Segments tinted behind the lines: the parts of a structured session, not warm-up, cool-down or km. */
const TINTED = new Set(["work", "steady", "recovery"]);

/** Lines from top to bottom, each in its own lane; elevation is the background. */
const LINES: Key[] = ["pace", "hr", "cadence"];
/** Legend order. */
const LEGEND: Key[] = ["pace", "hr", "cadence", "elevation"];

const HEIGHT = 220;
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

/** Time ticks every 5/10/15/20/30/60 minutes, at most five. */
function timeTicks(span: number): number[] {
  const step = [300, 600, 900, 1200, 1800, 3600, 7200].find((s) => span / s <= 5) ?? 7200;
  const ticks: number[] = [];
  for (let t = step; t < span; t += step) ticks.push(t);
  return ticks;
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
  /** The run's elevation gain, shown in the legend at rest. */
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
  const available = LEGEND.filter((key) => (series[key]?.length ?? 0) >= 2);
  if (!available.length) return null;

  const all = available.flatMap((key) => series[key]!);
  const t0 = Math.min(...all.map((p) => p.t));
  const t1 = Math.max(...all.map((p) => p.t));
  const span = Math.max(1, t1 - t0);
  const innerW = Math.max(0, width - PAD.left - PAD.right);
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const bottom = PAD.top + innerH;
  const x = (time: number) => PAD.left + ((time - t0) / span) * innerW;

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
    const d = points
      .map((p, i) => `${i === 0 || p.t - points[i - 1].t > gap ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`)
      .join(" ");
    const fill = spec.area
      ? `${d} L${x(points[points.length - 1].t).toFixed(1)},${bottom} L${x(points[0].t).toFixed(1)},${bottom} Z`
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
        const left = x(Math.max(t0, target.from));
        const right = x(Math.min(t1, target.to));
        const fast = target.min ?? target.max;
        const slow = target.max ?? target.min;
        if (fast == null || slow == null || right <= left) return [];
        const top = paceLine.y(fast);
        const bottom = paceLine.y(slow);
        return [{ left, right, top: Math.min(top, bottom), height: Math.max(1.5, Math.abs(bottom - top)) }];
      })
    : [];
  const marks = pauses.filter((pause) => pause.s >= MIN_PAUSE_S && pause.t > t0 && pause.t < t1);
  const pauseNear = (time: number) => marks.find((pause) => Math.abs(pause.t - time) <= Math.max(15, span / 100));

  const timeAt = (clientX: number, rect: DOMRect) =>
    t0 + Math.min(1, Math.max(0, (clientX - rect.left - PAD.left) / Math.max(1, innerW))) * span;
  const segmentAt = (time: number) => segments.find((segment) => time >= segment.movingStart && time < segment.movingEnd);
  const onPointerDown = (event: PointerEvent<SVGSVGElement>) => {
    press.current = { x: event.clientX, at: event.timeStamp };
    setCursor(timeAt(event.clientX, event.currentTarget.getBoundingClientRect()));
  };
  const onPointerUp = (event: PointerEvent<SVGSVGElement>) => {
    const start = press.current;
    press.current = null;
    if (!start || Math.abs(event.clientX - start.x) > TAP_PX || event.timeStamp - start.at > TAP_MS) return;
    const segment = segmentAt(timeAt(event.clientX, event.currentTarget.getBoundingClientRect()));
    if (segment) toggle(segment.index);
  };
  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const step = (event.shiftKey ? 5 : 1) * Math.max(10, span / 60);
    const from = cursor ?? t0;
    const moves: Record<string, number> = {
      ArrowRight: Math.min(t1, from + step),
      ArrowLeft: Math.max(t0, from - step),
      Home: t0,
      End: t1,
    };
    if (event.key in moves) setCursor(moves[event.key]);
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
  // Labels are about 45 px wide: none may touch 0:00 or the total time.
  const ticks = timeTicks(span).filter((tick) => x(t0 + tick) > PAD.left + 40 && x(t0 + tick) < PAD.left + innerW - 64);

  // Key for what sits behind the lines: session parts, target pace, zones, pauses.
  const tones = [...new Set(
    segments
      .filter((segment) => TINTED.has(segment.kind) && segment.movingEnd > t0 && segment.movingStart < t1)
      .map((segment) => segmentToneKey(segment)),
  )] as ToneKey[];
  const hasKey = tones.length > 0 || targetBands.length > 0 || zoneBands.length > 0 || marks.length > 0;

  const legend = LEGEND.flatMap((key) => {
    const line = drawn.find((l) => l.key === key);
    if (!line) return [];
    const point = readings.get(key);
    // At rest elevation shows the gain: an average height says nothing about a run.
    const gain = cursor == null && key === "elevation" && elevationGain != null;
    const value = cursor == null ? (gain ? `+${elevationGain}` : line.average) : point ? line.spec.format(point.v) : "—";
    // While scrubbing the heart rate also says its zone.
    const zone = key === "hr" && point && hrZones ? zoneOf(point.v, hrZones) : null;
    const unit = zone ? `${t(`unit.${key}`)} · ${zone.toUpperCase()}` : t(`unit.${key}`);
    return [{ key, color: line.spec.color, label: t(gain ? "series.elevationGain" : `series.${key}`), value, unit }];
  });

  return (
    <div>
      <div ref={ref} className="relative" style={{ height: HEIGHT }}>
        {width > 0 && (
          <svg
            width={width}
            height={HEIGHT}
            tabIndex={0}
            className="touch-pan-y select-none overflow-visible rounded-md outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring/40"
            onPointerMove={(event) => setCursor(timeAt(event.clientX, event.currentTarget.getBoundingClientRect()))}
            onPointerDown={onPointerDown}
            onPointerUp={onPointerUp}
            onPointerLeave={() => setCursor(null)}
            onPointerCancel={() => {
              press.current = null;
              setCursor(null);
            }}
            onKeyDown={onKeyDown}
            onBlur={() => setCursor(null)}
            role="slider"
            aria-label={t("chartAria", { series: available.map((key) => t(`series.${key}`).toLowerCase()).join(", ") })}
            aria-valuemin={0}
            aria-valuemax={Math.round(span)}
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
                const base = segment.kind === "recovery" ? 0.05 : 0.1;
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
            <text x={PAD.left} y={HEIGHT - 5} className="fill-muted-foreground text-micro">0:00</text>
            <text x={PAD.left + innerW} y={HEIGHT - 5} textAnchor="end" className="fill-muted-foreground text-micro tabular-nums">{formatDuration(span)}</text>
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
          </svg>
        )}
      </div>

      {/* Legend and readout in one: averages at rest, the values under the finger while scrubbing. */}
      <div className="mt-3 border-t border-border pt-2.5">
        <p className="mb-1.5 text-micro text-muted-foreground tabular-nums">{caption}</p>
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
