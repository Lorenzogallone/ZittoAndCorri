import "server-only";

// From the sessions written by the model to a proposal the athlete confirms:
// one path for the chat and for the analysis after a run. Sessions are cleaned
// (dates, types, steps), compared with the real calendar (only what changes,
// never days already run) and saved with a snapshot of the days they touch.
// Long plans: the weekly outline is expanded into sessions here.

import type { SupabaseClient } from "@supabase/supabase-js";
import { DAY_PARTS, WORKOUT_TYPES, type ProposedWorkout } from "@/lib/types";
import { normalizeWorkoutSteps } from "@/lib/workout-steps";
import { withoutEasyWarmups } from "@/lib/plan/easy-steps";
import { insertPlanProposal } from "@/lib/plan/proposals";
import { diffAgainstCalendar } from "@/lib/plan/proposal-calendar";
import { discardedPlanNote, workoutDiscardReason, type DiscardReason } from "@/lib/plan/proposal-notes";
import { expansionChunks, planLimit, restDaysInRanges, type OutlineWeek } from "@/lib/plan/horizon";
import { addDays } from "@/lib/local-date";
import { generateAi } from "@/lib/ai/llm";
import type { AiConfig } from "@/lib/ai/credentials";
import type { AiUsage } from "@/lib/ai/usage";
import { buildPlanExpansionPrompt, planExpansionSchema, planExpansionSchemaZod } from "@/lib/ai/prompt";
import type { Locale } from "@/i18n/config";

/** How many days back a run-less session can be removed (moved or skipped). */
export const REMOVE_LOOKBACK_DAYS = 14;
/** Below this time left the outline is not expanded: the reply comes first. */
const MIN_EXPANSION_MS = 75_000;

export function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function cleanWorkout(workout: ProposedWorkout, start: string, end: string, goalId: string | null) {
  const date = workout.date.slice(0, 10);
  if (!isIsoDate(date) || date < start || date > end || !WORKOUT_TYPES.includes(workout.type)) return null;
  const positive = (value: number | null) =>
    typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  const hr = positive(workout.target_hr_bpm);
  const workoutSteps = withoutEasyWarmups(workout.type, normalizeWorkoutSteps(workout.workout_steps));
  if (!workoutSteps.length) return null;
  return {
    goal_id: goalId,
    date,
    type: workout.type,
    target_distance_m: positive(workout.target_distance_m),
    target_pace_s_km: positive(workout.target_pace_s_km),
    target_duration_s: positive(workout.target_duration_s),
    target_hr_bpm: hr != null && hr >= 80 && hr <= 220 ? hr : null,
    workout_steps: workoutSteps,
    description: workout.description?.trim() || null,
    focus: workout.focus?.trim() || null,
    // Order within the day and linkage are normalized when compared with the calendar.
    day_part: workout.day_part && DAY_PARTS.includes(workout.day_part) ? workout.day_part : null,
    chained: workout.chained === true,
  };
}

function dayLabel(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("it-IT", { weekday: "long", day: "numeric", timeZone: "UTC" });
}

function longDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("it-IT", { day: "numeric", month: "long", timeZone: "UTC" });
}

export interface PreparedProposal {
  diff: Awaited<ReturnType<typeof diffAgainstCalendar<NonNullable<ReturnType<typeof cleanWorkout>>>>>;
  /** Markdown lines for the athlete (days not touched, sessions discarded), or "". */
  note: string;
}

/**
 * Cleans what the model proposed and keeps only what really changes. The
 * window is the whole plan horizon (lib/plan/horizon.ts): from today to a year.
 */
export async function prepareCoachProposal(
  admin: SupabaseClient,
  input: {
    userId: string;
    today: string;
    goalId: string | null;
    workouts: ProposedWorkout[];
    /** Items in the raw reply, to count those discarded by validation. */
    rawWorkouts: number;
    removeDates: string[];
    rawRemoveDates: number;
  },
): Promise<PreparedProposal> {
  const start = input.today;
  const end = planLimit(start);
  const discarded: DiscardReason[] = Array.from(
    { length: Math.max(0, input.rawWorkouts - input.workouts.length) },
    () => "invalid" as const,
  );
  const proposed = input.workouts.flatMap((workout) => {
    const cleaned = cleanWorkout(workout, start, end, input.goalId);
    if (cleaned) return [cleaned];
    discarded.push(workoutDiscardReason(workout, start, end, WORKOUT_TYPES, normalizeWorkoutSteps(workout.workout_steps).length) ?? "no_steps");
    return [];
  });
  const removeDates = input.removeDates.filter(isIsoDate);
  const discardedNote = discardedPlanNote({ workouts: discarded, removeDates: Math.max(0, input.rawRemoveDates - removeDates.length) });
  // Only what really changes, never past or already-run days.
  const diff = await diffAgainstCalendar(admin, input.userId, start, end, proposed, removeDates, REMOVE_LOOKBACK_DAYS);
  const lockedNote = diff.locked.length
    ? `_Non ho toccato ${diff.locked.map(dayLabel).join(", ")}: ${diff.locked.length === 1 ? "è un giorno già corso o troppo indietro" : "sono giorni già corsi o troppo indietro"}._`
    : proposed.length && !diff.touched.length
      ? "_Nessuna modifica da confermare: il piano di quei giorni è già così._"
      : "";
  return { diff, note: [lockedNote, discardedNote].filter(Boolean).join("\n\n") };
}

/** Saves the proposal and links it to the message that presents it. */
export async function saveCoachProposal(
  admin: SupabaseClient,
  input: { userId: string; summary: string | null; prepared: PreparedProposal; sourceMessageId: string | null; messageId: string },
): Promise<string> {
  const { diff } = input.prepared;
  const proposalId = await insertPlanProposal(admin, {
    userId: input.userId,
    // Without plan_summary the proposal must not be lost: generic summary.
    summary: input.summary?.trim() || "Modifiche al piano proposte dal coach.",
    touched: diff.touched,
    workouts: diff.workouts,
    removeDates: diff.removeDates,
    changes: diff.changes,
    sourceMessageId: input.sourceMessageId,
  });
  const { error } = await admin.from("coach_messages").update({ plan_proposal_id: proposalId }).eq("id", input.messageId).eq("user_id", input.userId);
  if (error) throw error;
  return proposalId;
}

export interface ExpandedPlan {
  workouts: ProposedWorkout[];
  rawWorkouts: number;
  /** Planned days of the expanded weeks left without sessions: they become rest. */
  removeDates: string[];
  usage: AiUsage[];
  /** Markdown line when part of the outline could not be expanded, or "". */
  note: string;
}

/**
 * Long plan: turns the weekly outline into detailed sessions with parallel
 * calls of two weeks each, within the time left for the reply. What fails is
 * left out of the proposal and said in one line; the rest is never lost.
 */
export async function expandPlanOutline(input: {
  context: { stable: string; variable: string };
  ai: AiConfig;
  locale: Locale;
  today: string;
  request: string;
  planSummary: string;
  outline: OutlineWeek[];
  detailed: ProposedWorkout[];
  /** Days with sessions on the calendar (to clear the expanded weeks). */
  plannedDates: string[];
  deadlineAt: number;
}): Promise<ExpandedPlan> {
  const empty: ExpandedPlan = { workouts: [], rawWorkouts: 0, removeDates: [], usage: [], note: "" };
  const { chunks, droppedFrom } = expansionChunks({
    today: input.today,
    outline: input.outline,
    detailedDates: input.detailed.map((workout) => workout.date.slice(0, 10)),
  });
  if (!chunks.length) return empty;
  const stopNote = (from: string) =>
    `_Ho dettagliato il piano fino al ${longDate(addDays(from, -1))}: per le settimane successive chiedimi di continuare._`;
  if (input.deadlineAt - Date.now() < MIN_EXPANSION_MS) return { ...empty, note: stopNote(chunks[0].from) };

  const lastDetailed = [...input.detailed]
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-5)
    .map((workout) => `${workout.date} ${workout.type}${workout.target_distance_m ? ` ${Math.round(workout.target_distance_m / 100) / 10} km` : ""}`);
  const results = await Promise.allSettled(chunks.map((chunk, index) => {
    const previousWeek = index > 0 ? chunks[index - 1].weeks.at(-1) : null;
    return generateAi(
      buildPlanExpansionPrompt(input.context, {
        request: input.request,
        planSummary: input.planSummary,
        from: chunk.from,
        to: chunk.to,
        weeks: chunk.weeks,
        before: index === 0 ? lastDetailed : previousWeek ? [`settimana dal ${previousWeek.week_start}: ${previousWeek.sessions}`] : [],
      }, input.locale),
      planExpansionSchema,
      input.ai,
      "coach",
      input.deadlineAt,
      { parse: (raw) => ({ parsed: planExpansionSchemaZod.parse(raw), raw: Array.isArray((raw as { workouts?: unknown } | null)?.workouts) ? (raw as { workouts: unknown[] }).workouts.length : 0 }) },
    );
  }));

  // A gap in the middle would leave the old plan between two new blocks:
  // only the weeks before the first failure (or the cut) are kept.
  let until = droppedFrom;
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") continue;
    const chunk = chunks[index];
    console.error("expandPlanOutline:", chunk.from, result.reason instanceof Error ? result.reason.message : result.reason);
    if (!until || chunk.from < until) until = chunk.from;
  }
  const expanded: ExpandedPlan = { ...empty, workouts: [], usage: [] };
  const kept: Array<{ from: string; to: string }> = [];
  for (const [index, result] of results.entries()) {
    const chunk = chunks[index];
    if (result.status !== "fulfilled") continue;
    expanded.usage.push(result.value.usage);
    if (until && chunk.from >= until) continue;
    const { parsed, raw } = result.value.data;
    // Only the days of this chunk: the others belong to another call.
    const inRange = parsed.workouts.filter((workout) => workout.date >= chunk.from && workout.date <= chunk.to);
    expanded.workouts.push(...inRange);
    expanded.rawWorkouts += raw - (parsed.workouts.length - inRange.length);
    kept.push(chunk);
  }
  if (until) expanded.note = stopNote(until);
  expanded.removeDates = restDaysInRanges(kept, input.plannedDates, expanded.workouts.map((workout) => workout.date));
  return expanded;
}
