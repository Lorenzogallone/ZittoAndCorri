"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { realTime, type TrendPause } from "@/lib/metrics/trend-series";

/** Segment of the session in time: real (for the map) and moving (for the chart). */
export interface SegmentTime {
  index: number;
  kind: string;
  variant: string | null;
  label: string;
  /** Seconds from the start, real clock (pauses included): like the GPS points. */
  start: number;
  end: number;
  /** The same instants on moving time: like the Trend chart. */
  movingStart: number;
  movingEnd: number;
}

interface Selection {
  segments: SegmentTime[];
  selected: number | null;
  toggle: (index: number) => void;
}

const SelectionContext = createContext<Selection>({ segments: [], selected: null, toggle: () => {} });

interface TrendCursor {
  /** Instant under the finger in the Trend chart, on moving time. */
  cursor: number | null;
  setCursor: (moving: number | null) => void;
  /** The same instant on the clock of the GPS points (pauses included), for the map. */
  realCursor: number | null;
}

const CursorContext = createContext<TrendCursor>({ cursor: null, setCursor: () => {}, realCursor: null });

/**
 * Segment chosen in the Intervals card, shared with chart and map; and the
 * chart's cursor, which the map follows with a dot. The cursor has its own
 * context: it changes on every finger move and only chart and map need it.
 */
export function SegmentSelectionProvider({ segments, pauses = [], children }: { segments: SegmentTime[]; pauses?: TrendPause[]; children: ReactNode }) {
  const [selected, setSelected] = useState<number | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const toggle = useCallback((index: number) => setSelected((current) => (current === index ? null : index)), []);
  // Stable while the finger moves: the km table doesn't re-render with the cursor.
  const selection = useMemo(() => ({ segments, selected, toggle }), [segments, selected, toggle]);
  const trendCursor = useMemo(
    () => ({ cursor, setCursor, realCursor: cursor == null ? null : realTime(cursor, pauses) }),
    [cursor, pauses],
  );
  return (
    <SelectionContext.Provider value={selection}>
      <CursorContext.Provider value={trendCursor}>{children}</CursorContext.Provider>
    </SelectionContext.Provider>
  );
}

export function useTrendCursor(): TrendCursor {
  return useContext(CursorContext);
}

export function useSegmentSelection(): Selection & { current: SegmentTime | null } {
  const value = useContext(SelectionContext);
  return { ...value, current: value.selected == null ? null : value.segments.find((s) => s.index === value.selected) ?? null };
}
