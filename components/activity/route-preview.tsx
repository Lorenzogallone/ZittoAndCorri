"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { mapView } from "@/lib/route-path";
import { PACE_SCALE, pointSpeedColors } from "@/lib/metrics/pace-colors";
import { useSegmentSelection, useTrendCursor } from "@/components/activity/segment-selection";
import type { RoutePart } from "@/components/activity-map-client";
import { segmentToneKey, toneLabel, TONES, type ToneKey } from "@/lib/step-tones";
import type { GpsPoint } from "@/lib/types";
import { cn } from "@/lib/utils";

// Interactive (WebGL) map by default, but only when the card is on screen
// and with limited memory: on standalone iOS a heavy map makes the PWA
// reload. Below it sits a static preview (the route on a plain background,
// same Web Mercator projection) that shows immediately and stays if WebGL
// fails to start. The map comes first, then the route draws itself on it. No raster tiles: we found no free keyless source with a dark variant
// at @2x, and CARTO's now answer with an «API key required» watermark.
const ActivityMapClient = dynamic(() => import("@/components/activity-map-client"), { ssr: false });

const W = 340;
const H = 236;
/** Time the dot takes to run the whole track, on the map or on the preview (seconds). */
const DRAW_TIME = 3;
/** The preview's own drawing starts this long after it takes over (seconds). */
const DRAW_DELAY = 0.2;
/** The page slides in first (420 ms): the map starts loading when it has landed (ms). */
const MAP_AFTER = 460;
/** How long the drawing waits for the map before the preview draws it instead (ms). */
const MAP_WAIT = 4000;

/**
 * Who draws the route when the run opens. "wait": the map is loading, only the
 * faint shape shows. "map": the map is there and draws it. "preview": the map
 * is late, failed, or motion is reduced, so the static preview does (and the
 * map, if it arrives later, shows the whole route at once).
 */
type Drawing = "wait" | "map" | "preview";

function useDrawing(failed: boolean) {
  const [drawing, setDrawing] = useState<Drawing>("wait");
  const [settled, setSettled] = useState(false);
  // The route is drawn once per visit: after that it is simply there, whatever
  // happens to the map later (a lost WebGL context, a rebuild after a refresh).
  const [over, setOver] = useState(false);
  useEffect(() => {
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const settle = setTimeout(() => setSettled(true), still ? 0 : MAP_AFTER);
    const giveUp = setTimeout(() => setDrawing((now) => (now === "wait" ? "preview" : now)), still ? 0 : MAP_WAIT);
    return () => {
      clearTimeout(settle);
      clearTimeout(giveUp);
    };
  }, []);
  // A map that gives up leaves the drawing to the preview, whenever it happens.
  const mode: Drawing = failed ? "preview" : drawing;
  useEffect(() => {
    if (mode !== "preview" || over) return;
    const timer = setTimeout(() => setOver(true), (DRAW_DELAY + DRAW_TIME) * 1000 + 300);
    return () => clearTimeout(timer);
  }, [mode, over]);
  // Stable: the map is rebuilt when its callbacks change, and this card
  // re-renders on every move of the chart cursor.
  const onMapReady = useCallback(() => setDrawing((now) => (now === "wait" ? "map" : now)), []);
  const onIntroEnd = useCallback(() => setOver(true), []);
  return { mode, over, settled, onMapReady, onIntroEnd };
}

/** Mounts the WebGL map when the box is near the screen. */
function useNearViewport<T extends Element>() {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node || near) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { rootMargin: "200px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);
  return [ref, near] as const;
}

/**
 * Route coloured by segment (intervals) or by speed on an interactive map, with a static preview below.
 * On opening the map loads first, then the route draws itself on it from start
 * to finish in its colours, a dot leading the line. If the map is late or fails,
 * the preview draws the route the same way.
 */
export function RoutePreview({ gps, className }: { gps: GpsPoint[]; className?: string }) {
  const t = useTranslations("activities.map");
  const tl = useTranslations("labels");
  const [ref, near] = useNearViewport<HTMLDivElement>();
  const [failed, setFailed] = useState(false);
  const { mode, over, settled, onMapReady, onIntroEnd } = useDrawing(failed);
  const maskId = useId();
  const onFail = useCallback(() => setFailed(true), []);
  const { segments: spans, selected } = useSegmentSelection();
  const { realCursor } = useTrendCursor();
  // With intervals the route takes the segment colours (like the card),
  // otherwise the pace colours. A segment chosen in the card stays in front.
  const parts = useMemo<Array<RoutePart & { tone: ToneKey }> | null>(() => {
    if (!spans.some((segment) => segment.kind === "work" || segment.kind === "descent")) return null;
    return spans.map((segment) => {
      const key = segmentToneKey(segment);
      return { index: segment.index, start: segment.start, end: segment.end, color: TONES[key].hex, tone: key };
    });
  }, [spans]);

  // Projection computed once: the chart's cursor re-renders this card on every finger move.
  const view = useMemo(() => mapView(gps, W, H, 18), [gps]);
  // GPS point under the chart's cursor (same clock as the points).
  const cursorIndex = useMemo(() => {
    if (realCursor == null || gps.length < 2) return null;
    let lo = 0;
    let hi = gps.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (gps[mid].t < realCursor) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && realCursor - gps[lo - 1].t < gps[lo].t - realCursor ? lo - 1 : lo;
  }, [gps, realCursor]);
  if (!view) return null;
  const { points } = view;
  const colors = parts ? null : pointSpeedColors(gps);
  const partAt = (t: number) => parts?.find((part) => t >= part.start && t < part.end) ?? null;
  const path = (slice: Array<[number, number]>) => slice.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

  // Chunks: one per segment with intervals, otherwise a few points with the pace colour.
  const pieces: Array<{ d: string; color: string; part: number | null }> = [];
  if (parts) {
    let from = 0;
    for (let i = 1; i <= points.length; i++) {
      const current = partAt(gps[from].t);
      if (i < points.length && partAt(gps[i].t) === current) continue;
      const slice = points.slice(from, Math.min(points.length, i + 1));
      if (slice.length >= 2) pieces.push({ d: path(slice), color: current?.color ?? TONES.easy.hex, part: current?.index ?? null });
      from = i;
    }
  } else {
    const chunk = Math.max(2, Math.ceil(points.length / 80));
    for (let start = 0; start < points.length - 1; start += chunk) {
      const mid = Math.min(points.length - 1, start + Math.floor(chunk / 2));
      pieces.push({ d: path(points.slice(start, Math.min(points.length, start + chunk + 1))), color: colors?.[mid] ?? PACE_SCALE.mid, part: null });
    }
  }
  const outline = path(points);
  const chosen = selected == null ? [] : pieces.filter((piece) => piece.part === selected);
  const legend = parts ? [...new Set(parts.map((part) => part.tone))] : [];
  const [startX, startY] = points[0];
  const [endX, endY] = points[points.length - 1];

  return (
    <div
      ref={ref}
      className={cn("relative w-full overflow-hidden bg-card", className)}
      role="region"
      aria-label={t("preview")}
      style={{ "--trace-time": `${DRAW_TIME}s`, "--trace-delay": `${DRAW_DELAY}s` } as React.CSSProperties}
    >
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" className="block h-auto w-full bg-muted/40 lg:h-96" aria-hidden>
        <defs>
          {/* One stroke that runs along the track uncovers the coloured pieces
              underneath: a CSS animation, so the chart cursor re-rendering this
              card does not restart it. */}
          <mask id={maskId} maskUnits="userSpaceOnUse" x={0} y={0} width={W} height={H}>
            <path
              d={outline}
              pathLength={1}
              fill="none"
              stroke="white"
              strokeWidth={16}
              strokeLinecap="round"
              strokeLinejoin="round"
              className={over ? undefined : mode === "preview" ? "trace-draw" : "trace-wait"}
            />
          </mask>
        </defs>
        {/* Nothing of the route shows ahead of the dot: the trail appears only where it has passed. */}
        <g mask={`url(#${maskId})`}>
        {/* Border in the card colour: the route stands out on the plain background. */}
        <path d={outline} fill="none" stroke="var(--card)" strokeOpacity={0.85} strokeWidth={7} strokeLinecap="round" strokeLinejoin="round" />
        {pieces.map((piece, index) => (
          <path
            key={index}
            d={piece.d}
            fill="none"
            stroke={piece.color}
            strokeOpacity={selected != null && piece.part !== selected ? 0.35 : 1}
            strokeWidth={4}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
        {chosen.map((piece, index) => (
          <g key={`s${index}`}>
            <path d={piece.d} fill="none" stroke="var(--card)" strokeWidth={10} strokeLinecap="round" strokeLinejoin="round" />
            <path d={piece.d} fill="none" stroke={piece.color} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" />
          </g>
        ))}
        </g>
        {/* While the map loads the frame stays empty: its start point would sit elsewhere. */}
        {(over || mode === "preview") && (
          <>
            <circle cx={startX} cy={startY} r={5} fill="#10b981" stroke="var(--card)" strokeWidth={2} />
            <circle cx={endX} cy={endY} r={5} fill="var(--foreground)" stroke="var(--card)" strokeWidth={2} className={over ? undefined : "trace-end"} />
          </>
        )}
        {/* The dot that leads the line, gone once it reaches the end. */}
        {mode === "preview" && !over && (
          <circle r={5.5} fill="var(--foreground)" stroke="var(--card)" strokeWidth={2.5} className="trace-head" style={{ offsetPath: `path("${outline}")` }} />
        )}
        {cursorIndex != null && (
          <circle cx={points[cursorIndex][0]} cy={points[cursorIndex][1]} r={6} fill="var(--viz-2)" stroke="var(--card)" strokeWidth={2.5} />
        )}
      </svg>
      {near && settled && !failed && (
        <ActivityMapClient
          gpsSeries={gps}
          embedded
          onFail={onFail}
          onReady={onMapReady}
          onIntroEnd={onIntroEnd}
          introMs={over || mode === "preview" ? 0 : DRAW_TIME * 1000}
          parts={parts}
          selected={selected}
          cursor={cursorIndex == null ? null : [gps[cursorIndex].lon, gps[cursorIndex].lat]}
        />
      )}
      {parts ? (
        <span className="pointer-events-none absolute bottom-2.5 left-2.5 inline-flex flex-wrap items-center gap-x-2 gap-y-1 rounded-full bg-background/90 px-2.5 py-1.5 text-micro font-medium text-muted-foreground">
          {legend.map((key) => (
            <span key={key} className="inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full" style={{ background: TONES[key].hex }} />
              {toneLabel(tl, key)}
            </span>
          ))}
        </span>
      ) : colors && (
        <span className="pointer-events-none absolute bottom-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-full bg-background/90 px-2.5 py-1.5 text-micro font-medium text-muted-foreground">
          {t("slow")}
          <span className="h-1.5 w-10 rounded-full" style={{ background: `linear-gradient(90deg, ${PACE_SCALE.slow}, ${PACE_SCALE.mid}, ${PACE_SCALE.fast})` }} />
          {t("fast")}
        </span>
      )}
    </div>
  );
}
