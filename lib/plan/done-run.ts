// What a card shows of a run already done: its numbers, its route drawn small
// and the coach's sentence about it. Used where the plan meets the run: the
// home after today's run and the page of a session that was run.

import type { SupabaseClient } from "@supabase/supabase-js";
import { isMissingColumn } from "@/lib/derived";
import { projectRoute } from "@/lib/route-path";
import { shortVerdict } from "@/lib/short-verdict";
import type { Activity, GpsPoint, WorkoutType } from "@/lib/types";

/** Box the route is drawn in (SVG units = CSS px). */
export const TRACE_W = 116;
export const TRACE_H = 92;

export interface DoneRun {
  id: string;
  startedAt: string;
  distanceM: number;
  durationS: number;
  paceSKm: number | null;
  /** Route projected into the TRACE_W × TRACE_H box, when the run has GPS. */
  trace: { d: string; end: [number, number] } | null;
  /** The coach's sentence about the run; null while it is not there yet. */
  verdict: string | null;
  /** The comment is being written. */
  analyzing: boolean;
  /** The session the plan had for it, when the card should say so. */
  planned: { type: WorkoutType; meters: number } | null;
}

export type DoneRunSource = Pick<Activity, "id" | "started_at" | "sport" | "distance_m" | "duration_s" | "moving_time_s" | "avg_pace_s_km">;

/** At most `max` points, evenly spread, always with the last one. */
function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items;
  const step = (items.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, index) => items[Math.round(index * step)]);
}

/**
 * The coach's sentence: the headline written with the analysis or, for
 * analyses older than migration 0035, the first sentence of the comment.
 */
async function loadVerdict(supabase: SupabaseClient, activityId: string): Promise<string | null> {
  const latest = (columns: string) => supabase
    .from("evaluations")
    .select(columns)
    .eq("activity_id", activityId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<{ headline?: string | null; summary: string | null }>();
  let { data, error } = await latest("headline, summary");
  if (isMissingColumn(error)) ({ data, error } = await latest("summary"));
  if (error || !data) return null;
  return data.headline?.trim() || shortVerdict(data.summary);
}

export async function loadDoneRun(
  supabase: SupabaseClient,
  run: DoneRunSource,
  options: { planned?: DoneRun["planned"]; analyzing?: boolean } = {},
): Promise<DoneRun> {
  const [streamRes, verdict] = await Promise.all([
    supabase.from("activity_streams").select("gps_series").eq("activity_id", run.id).maybeSingle<{ gps_series: GpsPoint[] | null }>(),
    loadVerdict(supabase, run.id),
  ]);
  const points = projectRoute(thin(streamRes.data?.gps_series ?? [], 140), TRACE_W, TRACE_H, 6);
  const active = run.moving_time_s ?? run.duration_s;
  return {
    id: run.id,
    startedAt: run.started_at,
    distanceM: run.distance_m,
    durationS: active,
    // Pace only for runs: for other sports with a distance it would mean nothing.
    paceSKm: run.sport === "running" ? run.avg_pace_s_km ?? (run.distance_m > 0 ? Math.round(active / (run.distance_m / 1000)) : null) : null,
    trace: points.length >= 2
      ? { d: points.map(([x, y], index) => `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" "), end: points[points.length - 1] }
      : null,
    verdict,
    analyzing: Boolean(options.analyzing) && !verdict,
    planned: options.planned ?? null,
  };
}
