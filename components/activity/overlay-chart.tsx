"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useMeasuredWidth } from "@/components/charts/chart-utils";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/format";
import { useSegmentSelection } from "@/components/activity/segment-selection";
import { axisRange, smoothSeries } from "@/lib/chart-scale";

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
  /** Moving average over this many seconds, against sensor noise. */
  smoothS: number;
}

const pace = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, "0")}`;

// Spans are generous on purpose: an easy run at 158–165 bpm must read as a
// steady line, not as a mountain range.
const SPECS: Record<Key, SeriesSpec> = {
  hr: { color: "var(--viz-2)", format: (v) => `${Math.round(v)}`, minSpan: 40, smoothS: 10 },
  pace: { color: "var(--viz-1)", format: pace, invert: true, trim: true, minSpan: 90, smoothS: 30 },
  // Cadence arrives in steps of 2 spm and sampled every ~20 s: a long window turns the stairs into a line.
  cadence: { color: "var(--chart-3)", format: (v) => `${Math.round(v)}`, trim: true, minSpan: 30, smoothS: 60 },
  elevation: { color: "var(--muted-foreground)", format: (v) => `${Math.round(v)}`, area: true, minSpan: 80, smoothS: 20 },
};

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

/** Summary shown in the legend when not scrubbing. */
function summary(key: Key, points: Point[]): string {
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
 * elevation profile, on the same time axis (moving time). The legend under the
 * chart shows the averages, and the values under the finger while scrubbing;
 * tapping a legend item highlights that series.
 */
export function OverlayChart({
  series,
}: {
  series: Partial<Record<Key, Point[] | null>>;
}) {
  const t = useTranslations("activities.overlay");
  const { ref, width } = useMeasuredWidth<HTMLDivElement>();
  const [cursor, setCursor] = useState<number | null>(null);
  const [focus, setFocus] = useState<Key | null>(null);
  const { segments, selected } = useSegmentSelection();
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
    const points = smoothSeries(series[key]!, spec.smoothS);
    const { min, max } = axisRange(points.map((p) => p.v), { trim: spec.trim, minSpan: spec.minSpan, minPad: key === "elevation" ? 5 : 1 });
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
    return { key, spec, points, y, d, fill, gap, summary: summary(key, points) };
  });
  // Elevation underneath, lines on top in lane order.
  const layers = [...drawn].sort((a, b) => Number(!a.spec.area) - Number(!b.spec.area));

  const pick = (clientX: number, rect: DOMRect) =>
    setCursor(t0 + Math.min(1, Math.max(0, (clientX - rect.left - PAD.left) / Math.max(1, innerW))) * span);
  const readings = new Map(
    cursor == null ? [] : drawn.map((line) => [line.key, nearest(line.points, cursor, line.gap)] as const),
  );
  const dim = (key: Key) => focus != null && focus !== key;
  // Labels are about 45 px wide: none may touch 0:00 or the total time.
  const ticks = timeTicks(span).filter((tick) => x(t0 + tick) > PAD.left + 40 && x(t0 + tick) < PAD.left + innerW - 64);

  return (
    <div>
      <div ref={ref} className="relative" style={{ height: HEIGHT }}>
        {width > 0 && (
          <svg
            width={width}
            height={HEIGHT}
            className="touch-pan-y select-none overflow-visible"
            onPointerMove={(event) => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
            onPointerDown={(event) => pick(event.clientX, event.currentTarget.getBoundingClientRect())}
            onPointerLeave={() => setCursor(null)}
            onPointerCancel={() => setCursor(null)}
            role="img"
            aria-label={t("chartAria", { series: available.map((key) => t(`series.${key}`).toLowerCase()).join(", ") })}
          >
            {/* Time grid: faint verticals, like a route profile. */}
            {ticks.map((tick) => (
              <g key={tick}>
                <line x1={x(t0 + tick)} x2={x(t0 + tick)} y1={PAD.top} y2={bottom} stroke="var(--border)" strokeWidth={1} opacity={0.6} />
                <text x={x(t0 + tick)} y={HEIGHT - 5} textAnchor="middle" className="fill-muted-foreground text-micro tabular-nums">{formatDuration(tick)}</text>
              </g>
            ))}
            <line x1={PAD.left} x2={PAD.left + innerW} y1={bottom} y2={bottom} stroke="var(--border)" strokeWidth={1} />
            {/* Intervals as faint bands; the segment chosen in the card more marked. */}
            {segments
              .filter((segment) => segment.kind === "work" || segment.index === selected)
              .map((segment) => {
                const left = x(Math.max(t0, segment.movingStart));
                const right = x(Math.min(t1, segment.movingEnd));
                const active = segment.index === selected;
                return right > left ? (
                  <rect
                    key={segment.index}
                    x={left}
                    y={PAD.top}
                    width={right - left}
                    height={innerH}
                    fill={active ? "var(--foreground)" : "var(--viz-1)"}
                    opacity={active ? 0.1 : 0.06}
                    rx={2}
                  />
                ) : null;
              })}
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
        <p className="mb-1.5 text-micro text-muted-foreground tabular-nums">
          {cursor == null ? t("average") : t("at", { time: formatDuration(cursor - t0) })}
        </p>
        <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${available.length}, minmax(0, 1fr))` }}>
          {drawn
            .slice()
            .sort((a, b) => LEGEND.indexOf(a.key) - LEGEND.indexOf(b.key))
            .map(({ key, spec, summary: rest }) => {
              const point = readings.get(key);
              const value = cursor == null ? rest : point ? spec.format(point.v) : "—";
              return (
                <button
                  key={key}
                  type="button"
                  aria-pressed={focus === key}
                  onClick={() => setFocus((current) => (current === key ? null : key))}
                  className={cn(
                    "pressable -mx-1 flex min-h-11 flex-col items-start rounded-lg px-1 py-1 text-left outline-none transition-opacity duration-200 focus-visible:ring-3 focus-visible:ring-ring/30 motion-reduce:transition-none",
                    dim(key) && "opacity-40",
                  )}
                >
                  <span className="flex items-center gap-1.5 text-micro text-muted-foreground">
                    <span className={cn("h-0.5 w-3 rounded-full", focus === key && "h-1")} style={{ background: spec.color }} aria-hidden />
                    {t(`series.${key}`)}
                  </span>
                  <span className="mt-0.5 whitespace-nowrap text-body font-semibold tabular-nums">
                    {value}
                    <span className="ml-0.5 text-micro font-normal text-muted-foreground">{t(`unit.${key}`)}</span>
                  </span>
                </button>
              );
            })}
        </div>
      </div>
    </div>
  );
}
