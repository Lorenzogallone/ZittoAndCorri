"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { GpsPoint } from "@/lib/types";
import { Info, Loader2 } from "lucide-react";
import { PACE_SCALE, paceGradientStops } from "@/lib/metrics/pace-colors";
import { alongFractions, cubicBezier, partsRamp, pointAlong, revealUpTo } from "@/lib/route-reveal";

interface ActivityMapClientProps {
  gpsSeries: GpsPoint[];
  /**
   * Inside the activity card, above the static preview: fills the
   * frame, shows only once the map is ready and pans with two fingers (with one
   * finger the page scrolls). onFail falls back to the preview if WebGL gives out.
   */
  embedded?: boolean;
  onFail?: () => void;
  /** Session segments with their colour (like the Repeats card): they replace the pace colours. */
  parts?: RoutePart[] | null;
  /** Segment chosen in the card: highlighted, the others dimmed. */
  selected?: number | null;
  /** Point under the cursor of the Trend chart: [lon, lat]. */
  cursor?: [number, number] | null;
  /**
   * Time (ms) the route takes to draw itself, a dot leading the line, once the
   * map is on screen. 0 (default) shows the whole route at once.
   */
  introMs?: number;
  /** The map is loaded and about to show. */
  onReady?: () => void;
  /** The drawing has reached the end (or was cut short by a choice): it is not played again. */
  onIntroEnd?: () => void;
}

/** The map fades in over the preview (300 ms): the drawing starts when it is fully there. */
const INTRO_START_MS = 520;
/**
 * The line's gradient is a texture of 256 steps: half a step ahead, so the tip
 * of the line sits under the dot instead of trailing it.
 */
const INTRO_LEAD = 1 / 512;
/** Same curve as the static drawing (.trace-draw). */
const introEase = cubicBezier(0.45, 0.05, 0.25, 1);
const PARTS_OPACITY = ["match", ["get", "emphasis"], 0, 0.35, 1] as unknown as maplibregl.ExpressionSpecification;

/** Segment to colour on the route (seconds from the start, real clock of the GPS points). */
export interface RoutePart {
  index: number;
  start: number;
  end: number;
  color: string;
}

/**
 * Credits required by OpenFreeMap, OpenMapTiles and OpenStreetMap (attributionControl
 * is off): folded into a small ⓘ that opens them, like MapLibre's compact attribution.
 */
function MapCredits() {
  const t = useTranslations("activities.map");
  const [open, setOpen] = useState(false);
  return (
    <div className="absolute left-1 top-1 flex max-w-[calc(100%-4rem)] items-start">
      <button
        type="button"
        aria-label={t("credits")}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="pressable flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/30"
      >
        <span className="flex size-5 items-center justify-center rounded-full bg-background/85">
          <Info className="size-3.5" aria-hidden />
        </span>
      </button>
      {open && (
        <span className="mt-1.5 rounded-lg bg-background/85 px-2 py-0.5 text-micro leading-tight text-muted-foreground">
          <a href="https://openfreemap.org" target="_blank" rel="noreferrer">OpenFreeMap</a>{" "}
          <a href="https://www.openmaptiles.org/" target="_blank" rel="noreferrer">© OpenMapTiles</a>{" "}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap</a>
        </span>
      )}
    </div>
  );
}

export default function ActivityMapClient({ gpsSeries, embedded = false, onFail, parts = null, selected = null, cursor = null, introMs = 0, onReady, onIntroEnd }: ActivityMapClientProps) {
  const t = useTranslations("activities.map");
  const touchHelp = t("touchHelp");
  const windowsHelp = t("windowsHelp");
  const macHelp = t("macHelp");
  const zoomIn = t("zoomIn");
  const zoomOut = t("zoomOut");
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const cursorRef = useRef<maplibregl.Marker | null>(null);
  const [mapLoaded, setMapLoaded] = useState(false);
  const [colored, setColored] = useState(false);
  // False while the route is drawing itself: the segment layers wait for the end.
  const [revealed, setRevealed] = useState(false);
  const endIntroRef = useRef<(() => void) | null>(null);
  // Read when the map loads, never a reason to build it again: this card
  // re-renders on every move of the chart cursor.
  const latest = useRef({ introMs, onReady, onIntroEnd, parts });
  useEffect(() => {
    latest.current = { introMs, onReady, onIntroEnd, parts };
  });

  useEffect(() => {
    if (!mapContainerRef.current || gpsSeries.length < 2) return;

    // Detect the theme: the forced class (.dark/.light, set by the theme
    // init) takes priority; in auto mode it falls back to the system preference.
    const root = document.documentElement;
    const isDarkTheme = root.classList.contains("dark")
      ? true
      : root.classList.contains("light")
        ? false
        : window.matchMedia("(prefers-color-scheme: dark)").matches;

    // OpenFreeMap: free, no key, commercial use allowed (CARTO now wants a key).
    const styleUrl = `https://tiles.openfreemap.org/styles/${isDarkTheme ? "dark" : "positron"}`;

    const coordinates = gpsSeries.map((p) => [p.lon, p.lat] as [number, number]);
    const routeBounds = new maplibregl.LngLatBounds();
    coordinates.forEach((coord) => routeBounds.extend(coord));
    let introTimer: ReturnType<typeof setTimeout> | undefined;
    let introFrame = 0;

    // Initialize MapLibre Map
    // Contained memory: on iOS in a PWA a heavy WebGL map makes the page reload.
    // Without WebGL the constructor throws: the static preview stays and draws the route itself.
    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: mapContainerRef.current,
        style: styleUrl,
        // Already on the route: the first tiles to load are the ones to show.
        bounds: routeBounds,
        fitBoundsOptions: { padding: 40 },
        attributionControl: false,
        pixelRatio: Math.min(2, window.devicePixelRatio || 1),
        maxTileCacheSize: 40,
        fadeDuration: 0,
        refreshExpiredTiles: false,
        cooperativeGestures: embedded,
        locale: {
          "CooperativeGesturesHandler.MobileHelpText": touchHelp,
          "CooperativeGesturesHandler.WindowsHelpText": windowsHelp,
          "CooperativeGesturesHandler.MacHelpText": macHelp,
          "NavigationControl.ZoomIn": zoomIn,
          "NavigationControl.ZoomOut": zoomOut,
        },
        dragRotate: false,
        pitchWithRotate: false,
      });
    } catch (error) {
      console.warn("mappa:", error instanceof Error ? error.message.slice(0, 120) : error);
      onFail?.();
      return;
    }

    mapRef.current = map;
    map.on("error", (event) => console.error("mappa:", event.error?.message));
    // map.remove() loses the context on purpose: only a loss while the map is alive is a failure
    // (StrictMode and every effect re-run tear the map down and build it again).
    const onContextLost = () => onFail?.();
    const canvas = map.getCanvas();
    canvas.addEventListener("webglcontextlost", onContextLost, { once: true });

    // Add zoom controls
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

    map.on("load", () => {
      setMapLoaded(true);
      const { introMs: drawMs, onReady: ready, parts: partList } = latest.current;
      const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const intro = drawMs > 0 && !still;
      ready?.();

      // Fit bounds to display the full track with a nice padding
      map.fitBounds(routeBounds, {
        padding: { top: 40, bottom: 40, left: 40, right: 40 },
        animate: false,
      });

      // Route coloured by speed (yellow = slow, red = fast) when
      // the track has enough timing data, otherwise a single colour.
      const stops = paceGradientStops(gpsSeries);
      const paceRamp = stops ? (["interpolate", ["linear"], ["line-progress"], ...stops.flat()] as maplibregl.ExpressionSpecification) : undefined;
      map.addSource("route", {
        type: "geojson",
        lineMetrics: true,
        data: {
          type: "Feature",
          properties: {},
          geometry: {
            type: "LineString",
            coordinates: coordinates,
          },
        },
      });

      map.addLayer({
        id: "route-line",
        type: "line",
        source: "route",
        layout: {
          "line-join": "round",
          "line-cap": "round",
        },
        paint: stops
          ? {
              "line-width": 5,
              "line-opacity": 0.95,
              "line-gradient": paceRamp,
            }
          : {
              "line-color": PACE_SCALE.mid,
              "line-width": 5,
              "line-opacity": 0.9,
            },
      });
      setColored(Boolean(stops));

      // Session segments, with the Repeats card colours, above (and instead of) the pace.
      map.addSource("parts", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: "parts-casing",
        type: "line",
        source: "parts",
        filter: ["==", ["get", "emphasis"], 2],
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": "black", "line-opacity": intro ? 0 : 0.5, "line-width": 11 },
      });
      map.addLayer({
        id: "parts-line",
        type: "line",
        source: "parts",
        layout: { "line-join": "round", "line-cap": "round", "line-sort-key": ["get", "emphasis"] },
        paint: {
          "line-color": ["get", "color"],
          "line-opacity": intro ? 0 : PARTS_OPACITY,
          "line-width": ["match", ["get", "emphasis"], 2, 7, 5],
        },
      });

      // Create Custom Start Marker (Green circle)
      const startEl = document.createElement("div");
      startEl.className = "w-4.5 h-4.5 rounded-full border-2 border-white bg-emerald-500 shadow-lg";
      new maplibregl.Marker({ element: startEl }).setLngLat(coordinates[0]).addTo(map);

      // Create Custom End Marker (Red/Rose circle)
      const endEl = document.createElement("div");
      const endDot = document.createElement("div");
      endDot.className = "w-4.5 h-4.5 rounded-full border-2 border-white bg-rose-500 shadow-lg";
      endEl.append(endDot);
      const endMarker = new maplibregl.Marker({ element: endEl }).setLngLat(coordinates[coordinates.length - 1]);

      if (!intro) {
        endMarker.addTo(map);
        setRevealed(true);
        return;
      }

      setRevealed(false);
      // The route draws itself on the loaded map, a dot leading the line: the
      // colours are uncovered up to the dot, in the gradient of one layer
      // (the segments, when there are any, take over at the end).
      const along = alongFractions(gpsSeries);
      const colors = (partList?.length ? partsRamp(gpsSeries, along, partList) : null) ?? paceRamp ?? PACE_SCALE.mid;
      const uncover = (share: number) =>
        map.setPaintProperty("route-line", "line-gradient", revealUpTo(colors, share) as maplibregl.ExpressionSpecification, { validate: false });
      uncover(0);

      const headEl = document.createElement("div");
      headEl.className = "h-4 w-4 rounded-full border-[2.5px] border-white bg-foreground shadow-md";
      const head = new maplibregl.Marker({ element: headEl, subpixelPositioning: true }).setLngLat(coordinates[0]);

      // The dot moves when the map paints, not when the clock ticks: line and
      // dot reach the screen in the same frame.
      let share = 0;
      const follow = () => head.setLngLat(pointAlong(gpsSeries, along, share));

      let over = false;
      const finish = (pop: boolean) => {
        if (over) return;
        over = true;
        clearTimeout(introTimer);
        cancelAnimationFrame(introFrame);
        endIntroRef.current = null;
        map.off("render", follow);
        head.remove();
        map.setPaintProperty("route-line", "line-gradient", paceRamp, { validate: false });
        map.setPaintProperty("parts-casing", "line-opacity", 0.5);
        map.setPaintProperty("parts-line", "line-opacity", PARTS_OPACITY);
        endMarker.addTo(map);
        if (pop) {
          endDot.animate(
            [
              { opacity: 0, transform: "scale(0.4)" },
              { opacity: 1, transform: "scale(1.25)", offset: 0.6 },
              { opacity: 1, transform: "scale(1)" },
            ],
            { duration: 400, easing: "cubic-bezier(0.3, 0.7, 0.3, 1)" },
          );
        }
        setRevealed(true);
        latest.current.onIntroEnd?.();
      };
      endIntroRef.current = () => finish(false);

      introTimer = setTimeout(() => {
        head.addTo(map);
        map.on("render", follow);
        const began = performance.now();
        const frame = (now: number) => {
          const time = Math.min(1, (now - began) / drawMs);
          if (time >= 1) return finish(true);
          share = introEase(time);
          uncover(share + INTRO_LEAD);
          // The dot fades as the end point lands.
          headEl.style.opacity = time > 0.92 ? String((1 - time) / 0.08) : "1";
          introFrame = requestAnimationFrame(frame);
        };
        introFrame = requestAnimationFrame(frame);
      }, INTRO_START_MS);
    });

    // Cleanup map instance on component unmount
    return () => {
      clearTimeout(introTimer);
      cancelAnimationFrame(introFrame);
      endIntroRef.current = null;
      canvas.removeEventListener("webglcontextlost", onContextLost);
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
      }
    };
  }, [gpsSeries, embedded, onFail, touchHelp, windowsHelp, macHelp, zoomIn, zoomOut]);

  // Per-segment colours: updated when the choice in the card changes.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    const source = map.getSource("parts") as maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    const list = parts ?? [];
    // With segments the pace gradient is not visible: two colour scales together confuse.
    // While the route is drawing itself that layer is the one on screen: it stays.
    if (revealed && map.getLayer("route-line")) map.setLayoutProperty("route-line", "visibility", list.length ? "none" : "visible");
    const features = list.flatMap((part, i) => {
      // Up to the first point of the next segment: no gaps between segments.
      const end = list[i + 1]?.start ?? part.end;
      const coordinates = gpsSeries.filter((p) => p.t >= part.start && p.t <= end).map((p) => [p.lon, p.lat]);
      if (coordinates.length < 2) return [];
      const emphasis = selected == null ? 1 : selected === part.index ? 2 : 0;
      return [{ type: "Feature" as const, properties: { emphasis, color: part.color }, geometry: { type: "LineString" as const, coordinates } }];
    });
    source.setData({ type: "FeatureCollection", features });
  }, [parts, selected, mapLoaded, revealed, gpsSeries]);

  // A segment chosen while the route is still drawing: show it all at once.
  useEffect(() => {
    if (selected != null) endIntroRef.current?.();
  }, [selected]);

  // Dot following the Trend chart's cursor: one marker, moved, never recreated.
  const cursorLon = cursor?.[0];
  const cursorLat = cursor?.[1];
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapLoaded) return;
    if (cursorLon == null || cursorLat == null) {
      cursorRef.current?.remove();
      cursorRef.current = null;
      return;
    }
    if (!cursorRef.current) {
      const element = document.createElement("div");
      element.className = "h-4 w-4 rounded-full border-[2.5px] border-white shadow-md";
      element.style.background = "var(--viz-2)";
      cursorRef.current = new maplibregl.Marker({ element });
    }
    cursorRef.current.setLngLat([cursorLon, cursorLat]).addTo(map);
  }, [cursorLon, cursorLat, mapLoaded]);

  if (embedded) {
    return (
      <div className={`absolute inset-0 transition-opacity duration-300 motion-reduce:transition-none ${mapLoaded ? "opacity-100" : "pointer-events-none opacity-0"}`}>
        <div ref={mapContainerRef} className="h-full w-full" />
        <MapCredits />
      </div>
    );
  }

  return (
    <div className="relative w-full h-80 rounded-2xl overflow-hidden border border-border bg-muted/40">
      {!mapLoaded && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-muted-foreground bg-muted/50 z-10 backdrop-blur-xs">
          <Loader2 className="w-6 h-6 animate-spin text-primary" />
          <span className="text-xs font-medium">{t("loading")}</span>
        </div>
      )}
      <div ref={mapContainerRef} className="w-full h-full" />
      {mapLoaded && <MapCredits />}
      {colored && (
        <div className="pointer-events-none absolute bottom-2 left-2 flex items-center gap-1.5 rounded-full bg-background/85 px-2.5 py-1 text-micro font-medium text-muted-foreground backdrop-blur">
          {t("slow")}
          <span className="h-1.5 w-12 rounded-full" style={{ background: `linear-gradient(90deg, ${PACE_SCALE.slow}, ${PACE_SCALE.mid}, ${PACE_SCALE.fast})` }} />
          {t("fast")}
        </div>
      )}
    </div>
  );
}
