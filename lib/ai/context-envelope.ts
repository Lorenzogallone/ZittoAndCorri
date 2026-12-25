import "server-only";

import { skiForPrompt } from "@/lib/metrics/ski";
import type { SupabaseClient } from "@supabase/supabase-js";
import { computeATLCTL } from "@/lib/metrics/load";
import { calibratePaces, type PaceCalibrationEntry } from "@/lib/metrics/pace-calibration";
import { hrZones } from "@/lib/metrics/zones";
import { predictRaces } from "@/lib/metrics/predict";
import { enduranceBase, goalRaceRange, predictionReference } from "@/lib/metrics/race-prediction";
import type {
  Activity,
  CoachMemory,
  CoachMessage,
  Goal,
  PlannedWorkout,
  Profile,
  RacePredict,
  ATLCTLResult,
  PlanProposal,
} from "@/lib/types";
import { missingAiContextSections } from "@/lib/ai/context-contract";
import { getZeppDashboard } from "@/lib/zepp/data";
import { getEffectiveHrConfig } from "@/lib/zepp/effective-hr";
import { intervalsOneLine } from "@/lib/intervals-text";
import { planCalendar, type CalendarDay } from "@/lib/ai/plan-calendar";
import { CALENDAR_FULL_DAYS, calendarEnd, planLimit } from "@/lib/plan/horizon";
import { currentSession } from "@/lib/coach-session";
import { withoutFailedMessages } from "@/lib/coach-failures";
import { withProposalExpiry } from "@/lib/plan/proposal-expiry";
import { splitContextJson } from "@/lib/ai/prompt-cache";

export type AiContextPurpose = "chat" | "plan" | "evaluation";
export type DataOrigin = "measured" | "user" | "derived" | "estimated";

type ContextActivity = Pick<
  Activity,
  | "id"
  | "source"
  | "started_at"
  | "type"
  | "sport"
  | "distance_m"
  | "duration_s"
  | "moving_time_s"
  | "avg_pace_s_km"
  | "avg_hr"
  | "max_hr"
  | "elevation_gain_m"
  | "rpe"
  | "rpe_source"
  | "source_title"
  | "notes"
  | "time_in_zone"
  | "splits"
  | "avg_cadence_spm"
  | "hr_drift_pct"
  | "calories"
  | "pace_check"
  | "best_efforts"
  | "intervals"
  | "ski"
>;

type ContextActivityForAi = Omit<ContextActivity, "intervals" | "ski"> & {
  /** Ski day in one line: descents, lifts, stops. Only on ski activities. */
  ski?: string;
  /** Recognized repeats, in one line: the full table goes only in the evaluation. */
  intervals: string | null;
  data_origin: {
    device_metrics: DataOrigin;
    pace_zones_drift_splits: "derived";
    /** Actual vs expected pace in the segments with a target of the same-day session. */
    pace_check: "derived" | null;
    intervals: "derived" | null;
    rpe: DataOrigin | null;
    source_title: "measured" | null;
    notes: "user" | null;
  };
};

export interface AiContextEnvelope {
  meta: {
    purpose: AiContextPurpose;
    as_of: string;
    today: string;
    timezone: "Europe/Rome";
    locale: "it-IT";
    language: "it";
    prompt_version: "coach-v3";
    data_freshness: {
      queried_at: string;
      detailed_history_from: string;
      aggregate_history_from: string;
    };
  };
  athlete: {
    display_name: string | null;
    birthdate: string | null;
    max_hr: { value: number | null; origin: "zepp" | "user" | null };
    resting_hr: { value: number | null; origin: "zepp" | "user" | null };
    hr_zones: { value: ReturnType<typeof hrZones>; origin: "zepp" | "derived" | null };
  };
  goal: (Pick<Goal, "id" | "race_name" | "race_date" | "distance_m" | "target_time_s"> & {
    /** "race" with a race date, "general" = open-ended improvement without a date. */
    kind: "race" | "general";
    days_remaining: number | null;
    weeks_remaining: number | null;
    origin: "user";
  }) | null;
  training_state: {
    load: {
      load7: number;
      atl: number;
      ctl: number;
      tsb: number;
      baseline7: number | null;
      load_ratio: number | null;
      status: ATLCTLResult["status"];
      confidence: ATLCTLResult["confidence"];
      origin: "derived";
      rpe_estimates_used: number;
    };
    load_before_focus_activity: {
      load7: number;
      atl: number;
      ctl: number;
      tsb: number;
      baseline7: number | null;
      load_ratio: number | null;
      status: ATLCTLResult["status"];
      confidence: ATLCTLResult["confidence"];
      origin: "derived";
      rpe_estimates_used: number;
    } | null;
    windows: Record<"7d" | "28d" | "42d", {
      running_distance_m: number;
      running_duration_s: number;
      all_sports_duration_s: number;
      activities: number;
      origin: "derived";
    }>;
    plan_comparison: {
      method: "infer_from_dates_and_activity_data";
      note: string;
    };
    predictions: (RacePredict & { origin: "derived"; reference_activity_id: string }) | null;
    /** Honest range for the goal race (or the half): preferred over the Riegel predictions. */
    race_range: {
      distance_m: number;
      optimistic_s: number;
      central_s: number;
      prudent_s: number;
      start_pace_s_km: [number, number];
      goal_fit: "inside" | "too_fast" | "too_slow" | null;
      explanation: string;
      advice: string;
      reference: { meters: number; time_s: number; started_at: string; activity_id: string };
      endurance: { weekly_km: number; longest_m: number };
      origin: "derived";
      note: string;
    } | null;
    zepp: {
      connected: true;
      last_sync_at: string | null;
      readiness: {
        score: number | null;
        status: string | null;
        confidence: "low" | "medium" | "high";
        available: boolean;
        origin: "zepp_assisted" | "wellness" | "internal";
      };
      latest: {
        date: string;
        training_load: number | null;
        vo2_max: number | null;
        recovery_raw: number | null;
        sleep_score: number | null;
        sleep_total_min: number | null;
        sleep_deep_min: number | null;
        sleep_start_min: number | null;
        sleep_end_min: number | null;
        nap_total_min: number | null;
        nap_count: number | null;
        resting_hr: number | null;
        daily_max_hr: number | null;
        stress_avg: number | null;
        stress_last_week: number[] | null;
        spo2_avg: number | null;
        spo2_min: number | null;
        pai_total: number | null;
        pai_today: number | null;
        steps: number | null;
        step_target: number | null;
        calories: number | null;
        calorie_target: number | null;
        stand_hours: number | null;
        stand_target: number | null;
        hr_zone_ranges: number[] | null;
        physical_profile: Record<string, unknown> | null;
        origin: "zepp";
      } | null;
      daily_14d: Array<{
        date: string;
        training_load: number | null;
        vo2_max: number | null;
        recovery_raw: number | null;
        sleep_score: number | null;
        sleep_total_min: number | null;
        sleep_deep_min: number | null;
        nap_total_min: number | null;
        resting_hr: number | null;
        daily_max_hr: number | null;
        stress_avg: number | null;
        spo2_avg: number | null;
        pai_today: number | null;
        steps: number | null;
        calories: number | null;
        stand_hours: number | null;
        origin: "zepp";
      }>;
      note: string;
    } | null;
    /** Sleep, resting HR and HRV per day (Intervals.icu, migration 0025). */
    wellness: {
      readiness: {
        score: number | null;
        status: string | null;
        confidence: "low" | "medium" | "high";
        available: boolean;
        origin: "zepp_assisted" | "wellness" | "internal";
        components: Array<{ key: string; score: number; weight: number; detail: string }>;
      };
      daily_14d: Array<{
        date: string;
        sleep_min: number | null;
        sleep_score: number | null;
        resting_hr: number | null;
        hrv_rmssd_ms: number | null;
        spo2: number | null;
        steps: number | null;
        origin: "intervals" | "zepp" | "manual";
      }>;
      note: string;
    } | null;
  };
  history: {
    detailed_21d: ContextActivityForAi[];
    /** Runs excluded from totals and load (last 60 days), with the reason: the coach knows them but does not sum them. */
    excluded_runs: Array<{ id: string; date: string; sport: string; km: number | null; minutes: number; reason: string | null; origin: "user" }>;
    weekly_12w: Array<{
      week_start: string;
      running_distance_m: number;
      running_duration_s: number;
      other_sports_duration_s: number;
      sessions: number;
      average_rpe: number | null;
      origin: "derived";
    }>;
  };
  pace_hr_calibration: Array<PaceCalibrationEntry & { origin: "derived" }> | null;
  current_plan: {
    /**
     * From 7 days ago to the last planned session (at least 27 days ahead), with
     * the locked days; after the first four weeks only days with something.
     */
    calendar: CalendarDay[];
    /** Full detail of the sessions in the next 14 days. */
    upcoming_14d: PlannedWorkout[];
    recent_14d: Array<Pick<PlannedWorkout, "date" | "type" | "status">>;
  };
  memories: Array<Pick<CoachMemory, "id" | "category" | "content" | "valid_from" | "valid_until" | "source" | "source_message_id" | "confidence">>;
  conversation: {
    summary: string | null;
    /** Recent chat (without the automatic comments on runs), oldest first. */
    recent_messages: Array<Pick<CoachMessage, "id" | "role" | "kind" | "content" | "created_at">>;
    /** Latest plan-change proposals and what the athlete did with them. */
    proposals: Array<{ created_at: string; summary: string; status: string; days: string[] }>;
  };
  evaluations: Array<{ summary: string; details: string[]; created_at: string; activity_id: string; origin: "derived" }>;
  focus_activity: ContextActivityForAi | null;
  missing_data: string[];
}

const PROPOSAL_STATUS: Record<string, string> = {
  pending: "in attesa di conferma",
  applied: "applicata dall'atleta",
  rejected: "rifiutata dall'atleta",
  stale: "superata",
  expired: "scaduta senza conferma (non più applicabile)",
};

/** Days touched by a proposal (new sessions + emptied days). */
function proposalDays(proposal: PlanProposal): string[] {
  const days = new Set<string>([
    ...proposal.workouts.map((w) => w.date),
    ...(proposal.remove_dates ?? []),
  ]);
  return [...days].sort();
}

/**
 * Chat to give to the coach: up to 40 messages within a text budget, the most
 * recent; each plan proposal carries its outcome.
 */
function selectConversation(
  messages: Array<Pick<CoachMessage, "id" | "role" | "kind" | "content" | "created_at" | "plan_proposal_id">>,
  proposals: PlanProposal[],
): Pick<AiContextEnvelope["conversation"], "recent_messages" | "proposals"> {
  const byId = new Map(proposals.map((p) => [p.id, p]));
  const picked: AiContextEnvelope["conversation"]["recent_messages"] = [];
  let budget = 20_000;
  for (const message of messages) {
    let content = message.content.length > 1_800 ? `${message.content.slice(0, 1_800)}…` : message.content;
    const proposal = message.plan_proposal_id ? byId.get(message.plan_proposal_id) : null;
    if (proposal) content += `\n[Proposta di piano ${PROPOSAL_STATUS[proposal.status] ?? proposal.status}: ${proposal.summary} (giorni ${proposalDays(proposal).join(", ")})]`;
    if (picked.length >= 8 && budget - content.length < 0) break;
    budget -= content.length;
    picked.push({ id: message.id, role: message.role, kind: message.kind, content, created_at: message.created_at });
    if (picked.length >= 40) break;
  }
  return {
    recent_messages: picked.reverse(),
    proposals: proposals.slice(0, 8).map((p) => ({
      created_at: p.created_at,
      summary: p.summary,
      status: PROPOSAL_STATUS[p.status] ?? p.status,
      days: proposalDays(p),
    })),
  };
}

function romeDate(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function shiftDate(iso: string, days: number): string {
  return new Date(new Date(`${iso}T12:00:00Z`).getTime() + days * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function activeSeconds(a: Pick<Activity, "duration_s" | "moving_time_s">): number {
  return a.moving_time_s ?? a.duration_s;
}

function bestReference(activities: ContextActivity[]): ContextActivity | null {
  let best: ContextActivity | null = null;
  let bestEquivalent = Number.POSITIVE_INFINITY;
  for (const a of activities) {
    if (a.sport !== "running" || a.distance_m < 1000 || activeSeconds(a) <= 0) continue;
    const equivalent10k = activeSeconds(a) * (10_000 / a.distance_m) ** 1.06;
    if (equivalent10k < bestEquivalent) {
      bestEquivalent = equivalent10k;
      best = a;
    }
  }
  return best;
}

function windowStats(activities: ContextActivity[], since: string) {
  const selected = activities.filter((a) => a.started_at.slice(0, 10) >= since);
  const running = selected.filter((a) => a.sport === "running");
  return {
    running_distance_m: running.reduce((sum, a) => sum + a.distance_m, 0),
    running_duration_s: running.reduce((sum, a) => sum + activeSeconds(a), 0),
    all_sports_duration_s: selected.reduce((sum, a) => sum + activeSeconds(a), 0),
    activities: selected.length,
    origin: "derived" as const,
  };
}

function mondayOf(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - day + 1);
  return d.toISOString().slice(0, 10);
}

function weeklyHistory(activities: ContextActivity[]) {
  const weeks = new Map<string, ContextActivity[]>();
  for (const a of activities) {
    const key = mondayOf(a.started_at.slice(0, 10));
    weeks.set(key, [...(weeks.get(key) ?? []), a]);
  }
  return [...weeks.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([week_start, rows]) => {
      const running = rows.filter((a) => a.sport === "running");
      const other = rows.filter((a) => a.sport !== "running");
      const rpes = rows.flatMap((a) => (a.rpe == null ? [] : [a.rpe]));
      return {
        week_start,
        running_distance_m: running.reduce((s, a) => s + a.distance_m, 0),
        running_duration_s: running.reduce((s, a) => s + activeSeconds(a), 0),
        other_sports_duration_s: other.reduce((s, a) => s + activeSeconds(a), 0),
        sessions: rows.length,
        average_rpe: rpes.length
          ? Math.round((rpes.reduce((s, value) => s + value, 0) / rpes.length) * 10) / 10
          : null,
        origin: "derived" as const,
      };
    });
}

function activityForAi(activity: ContextActivity): ContextActivityForAi {
  const rpeOrigin: DataOrigin | null = activity.rpe == null
    ? null
    : activity.rpe_source === "fit"
      ? "measured"
      : activity.rpe_source === "user"
        ? "user"
        : activity.rpe_source === "api"
          ? "measured"
          : "estimated";
  const { intervals, ski, ...rest } = activity;
  const skiLine = skiForPrompt(ski);
  const intervalsLine = intervalsOneLine(intervals);
  return {
    ...rest,
    intervals: intervalsLine,
    ...(skiLine ? { ski: skiLine } : {}),
    data_origin: {
      device_metrics: activity.source === "manual" ? "user" : "measured",
      pace_zones_drift_splits: "derived",
      pace_check: activity.pace_check ? "derived" : null,
      intervals: intervalsLine ? "derived" : null,
      rpe: rpeOrigin,
      source_title: activity.source_title ? "measured" : null,
      notes: activity.notes ? "user" : null,
    },
  };
}

const CONTEXT_ACTIVITY_COLUMNS = "id, source, started_at, type, sport, distance_m, duration_s, moving_time_s, avg_pace_s_km, avg_hr, max_hr, elevation_gain_m, rpe, rpe_source, source_title, notes, time_in_zone, splits, avg_cadence_spm, hr_drift_pct, calories";

/**
 * Recent activities for the context. If migration 0018 is not yet
 * applied (pace_check column missing) it falls back to the historical columns,
 * so the coach keeps working.
 */
async function contextActivities(supabase: SupabaseClient, userId: string, since: string) {
  const query = (columns: string) => supabase
    .from("activities")
    .select(columns)
    .eq("user_id", userId)
    .gte("started_at", `${since}T00:00:00`)
    .is("excluded_at", null)
    .order("started_at")
    .returns<ContextActivity[]>();
  const latest = await query(`${CONTEXT_ACTIVITY_COLUMNS}, pace_check, best_efforts, intervals, ski`);
  if (latest.error?.code !== "42703") return latest;
  // Migration 0036 (ski) not yet run.
  const full = await query(`${CONTEXT_ACTIVITY_COLUMNS}, pace_check, best_efforts, intervals`);
  if (full.error?.code !== "42703") return full;
  // Migration 0022 (intervals) or 0018 (pace_check) not yet run.
  const result = await query(`${CONTEXT_ACTIVITY_COLUMNS}, pace_check, best_efforts`);
  if (result.error?.code === "42703") return query(CONTEXT_ACTIVITY_COLUMNS);
  return result;
}

export async function buildAiContext(
  supabase: SupabaseClient,
  userId: string,
  purpose: AiContextPurpose,
  options?: { activityId?: string },
): Promise<AiContextEnvelope> {
  const now = new Date();
  const today = romeDate(now);
  const since90 = shiftDate(today, -90);
  const since21 = shiftDate(today, -20);
  const since14 = shiftDate(today, -13);
  const until14 = shiftDate(today, 13);
  const calendarFrom = shiftDate(today, -7);
  // The whole future plan, within the year (lib/plan/horizon.ts): the coach must
  // see week 10 of a plan it wrote to change or extend it.
  const planTo = planLimit(today);

  const [
    { data: authUserData, error: authUserError },
    { data: profile, error: profileError },
    { data: goal, error: goalError },
    { data: activities, error: activitiesError },
    { data: planRows, error: planError },
    { data: memories, error: memoriesError },
    { data: messages, error: messagesError },
    { data: state, error: stateError },
    { data: evaluations, error: evaluationsError },
    { data: proposalRows, error: proposalsError },
  ] = await Promise.all([
    supabase.auth.admin.getUserById(userId),
    supabase.from("profiles").select("birthdate, max_hr, resting_hr").eq("id", userId).maybeSingle<Pick<Profile, "birthdate" | "max_hr" | "resting_hr">>(),
    supabase.from("goals").select("id, race_name, race_date, distance_m, target_time_s").eq("user_id", userId).eq("is_active", true).maybeSingle<Pick<Goal, "id" | "race_name" | "race_date" | "distance_m" | "target_time_s">>(),
    contextActivities(supabase, userId, since90),
    supabase.from("planned_workouts").select("*").eq("user_id", userId).gte("date", since14).lte("date", planTo).order("date").returns<PlannedWorkout[]>(),
    supabase.from("coach_memories").select("id, category, content, valid_from, valid_until, source, source_message_id, confidence").eq("user_id", userId).eq("is_active", true).or(`valid_until.is.null,valid_until.gte.${today}`).order("created_at").returns<Array<Pick<CoachMemory, "id" | "category" | "content" | "valid_from" | "valid_until" | "source" | "source_message_id" | "confidence">>>(),
    supabase.from("coach_messages").select("id, role, kind, content, created_at, plan_proposal_id, metadata").eq("user_id", userId).neq("kind", "activity_feedback").order("created_at", { ascending: false }).limit(80).returns<Array<Pick<CoachMessage, "id" | "role" | "kind" | "content" | "created_at" | "plan_proposal_id" | "metadata">>>(),
    supabase.from("coach_state").select("conversation_summary").eq("user_id", userId).maybeSingle<{ conversation_summary: string | null }>(),
    supabase.from("evaluations").select("summary, details, created_at, activity_id").eq("user_id", userId).order("created_at", { ascending: false }).limit(5).returns<Array<{ summary: string | null; details: string[] | null; created_at: string; activity_id: string }>>(),
    supabase.from("plan_proposals").select("*").eq("user_id", userId).order("created_at", { ascending: false }).limit(10).returns<PlanProposal[]>(),
  ]);
  // Excluded runs (migration 0026): without the column the list stays empty.
  const { data: excludedRows } = await supabase
    .from("activities")
    .select("id, started_at, sport, distance_m, duration_s, moving_time_s, excluded_reason")
    .eq("user_id", userId)
    .not("excluded_at", "is", null)
    .gte("started_at", `${shiftDate(today, -60)}T00:00:00`)
    .order("started_at", { ascending: false })
    .returns<Array<{ id: string; started_at: string; sport: string; distance_m: number; duration_s: number; moving_time_s: number | null; excluded_reason: string | null }>>();
  const excluded = excludedRows ?? [];

  const queryErrors = [
    authUserError, profileError, goalError, activitiesError, planError,
    memoriesError, messagesError, stateError, evaluationsError, proposalsError,
  ].filter((error): error is NonNullable<typeof error> => error != null);
  if (queryErrors.length) {
    throw new Error(`Contesto AI non disponibile: ${queryErrors.map((error) => error.message).join("; ")}`);
  }

  const acts = activities ?? [];
  const plan = planRows ?? [];
  const recent = plan.filter((w) => w.date < today).map((w) => ({ date: w.date, type: w.type, status: w.status }));
  const upcoming = plan.filter((w) => w.date >= today && w.date <= until14);
  const calendarTo = calendarEnd(today, plan.map((w) => w.date));
  const calendar = planCalendar({
    today,
    from: calendarFrom,
    to: calendarTo,
    compactAfter: shiftDate(today, CALENDAR_FULL_DAYS - 1),
    workouts: plan.filter((w) => w.date >= calendarFrom),
    activities: acts
      .filter((a) => romeDate(new Date(a.started_at)) >= calendarFrom)
      .map((a) => ({ day: romeDate(new Date(a.started_at)), sport: a.sport, distance_m: a.distance_m, seconds: activeSeconds(a) })),
  });
  // After "New chat" the coach sees only the current conversation and its proposals.
  const session = currentSession(messages ?? []);
  // Questions left unanswered (failed send) do not enter the history:
  // the coach must not answer old questions nor see them twice.
  // Expired pending proposals reach the coach as "expired".
  const conversation = selectConversation(
    withoutFailedMessages(session.messages, now.getTime()),
    withProposalExpiry(
      (proposalRows ?? []).filter((p) => !session.startedAt || p.created_at > session.startedAt),
      today,
      now.getTime(),
    ),
  );
  const profileConfig = await getEffectiveHrConfig(supabase, userId, profile ?? null);
  const best = bestReference(acts);
  const focusActivity = options?.activityId
    ? acts.find((candidate) => candidate.id === options.activityId) ?? null
    : null;
  const predictions = best
    ? { ...predictRaces({ distance_m: best.distance_m, duration_s: activeSeconds(best) }, goal?.distance_m), origin: "derived" as const, reference_activity_id: best.id }
    : null;
  // Same range as the profile (lib/metrics/race-prediction), here on the runs of the last 90 days.
  const rangeReference = predictionReference(acts.map((a) => ({ ...a, best_efforts: a.best_efforts ?? null, active_s: activeSeconds(a) })));
  const rangeBase = enduranceBase(acts, today);
  const rangeGoal = rangeReference
    ? goalRaceRange(rangeReference, rangeBase, { distance_m: goal?.distance_m ?? 21_097, target_time_s: goal?.target_time_s ?? null }, today)
    : null;
  const raceRange = rangeReference && rangeGoal
    ? {
        distance_m: rangeGoal.range.target_m,
        optimistic_s: rangeGoal.range.optimistic_s,
        central_s: rangeGoal.range.central_s,
        prudent_s: rangeGoal.range.prudent_s,
        start_pace_s_km: [rangeGoal.advice.fast_s_km, rangeGoal.advice.slow_s_km] as [number, number],
        goal_fit: rangeGoal.advice.goal_fit,
        explanation: rangeGoal.explanation,
        advice: rangeGoal.advice_text,
        reference: rangeReference,
        endurance: rangeBase,
        origin: "derived" as const,
        note: "Quando parli di tempo o passo gara usa questa forbice e start_pace_s_km, non predictions (Riegel puro, ignora volume e lungo). Dai sempre la forbice, non un tempo secco.",
      }
    : null;
  const load = computeATLCTL(
    acts.map((a) => ({
      started_at: a.started_at,
      duration_s: activeSeconds(a),
      rpe: a.rpe,
      avg_hr: a.avg_hr,
      time_in_zone: a.time_in_zone,
      sport: a.sport,
    })),
    today,
    profileConfig,
  );
  const zepp = await getZeppDashboard(supabase, userId, load);
  const activitiesBeforeFocus = focusActivity
    ? acts.filter((activity) => activity.started_at < focusActivity.started_at)
    : [];
  const loadBeforeFocus = focusActivity
    ? computeATLCTL(
        activitiesBeforeFocus.map((activity) => ({
          started_at: activity.started_at,
          duration_s: activeSeconds(activity),
          rpe: activity.rpe,
          avg_hr: activity.avg_hr,
          time_in_zone: activity.time_in_zone,
          sport: activity.sport,
        })),
        focusActivity.started_at.slice(0, 10),
        profileConfig,
      )
    : null;
  const calibration = calibratePaces(acts, profileConfig)?.map((entry) => ({
    ...entry,
    origin: "derived" as const,
  })) ?? null;
  const missing: string[] = [];
  if (!profileConfig.max_hr) missing.push("max_hr");
  if (!profileConfig.resting_hr) missing.push("resting_hr");
  if (acts.length === 0) missing.push("training_history");
  if (acts.some((a) => a.rpe == null)) missing.push("rpe_on_some_activities");

  const raceDate = goal?.race_date ? new Date(`${goal.race_date}T12:00:00Z`) : null;
  const daysRemaining = raceDate
    ? Math.max(0, Math.ceil((raceDate.getTime() - new Date(`${today}T12:00:00Z`).getTime()) / 86_400_000))
    : null;

  return {
    meta: {
      purpose,
      as_of: now.toISOString(),
      today,
      timezone: "Europe/Rome",
      locale: "it-IT",
      language: "it",
      prompt_version: "coach-v3",
      data_freshness: {
        queried_at: now.toISOString(),
        detailed_history_from: since21,
        aggregate_history_from: since90,
      },
    },
    athlete: {
      display_name: typeof authUserData.user?.user_metadata?.full_name === "string"
        ? authUserData.user.user_metadata.full_name
        : typeof authUserData.user?.user_metadata?.name === "string"
          ? authUserData.user.user_metadata.name
          : null,
      birthdate: profile?.birthdate ?? null,
      max_hr: { value: profileConfig.max_hr, origin: profileConfig.max_hr_source },
      resting_hr: { value: profileConfig.resting_hr, origin: profileConfig.resting_hr_source },
      hr_zones: { value: hrZones(profileConfig), origin: profileConfig.zones_source },
    },
    goal: goal ? { ...goal, kind: goal.race_date ? "race" : "general", days_remaining: daysRemaining, weeks_remaining: daysRemaining == null ? null : Math.ceil(daysRemaining / 7), origin: "user" } : null,
    training_state: {
      load: {
        load7: load.load7,
        atl: load.atl,
        ctl: load.ctl,
        tsb: load.tsb,
        baseline7: load.baseline7,
        load_ratio: load.load_ratio,
        status: load.status,
        confidence: load.confidence,
        origin: "derived",
        rpe_estimates_used: load.sources.estimated,
      },
      load_before_focus_activity: loadBeforeFocus ? {
        load7: loadBeforeFocus.load7,
        atl: loadBeforeFocus.atl,
        ctl: loadBeforeFocus.ctl,
        tsb: loadBeforeFocus.tsb,
        baseline7: loadBeforeFocus.baseline7,
        load_ratio: loadBeforeFocus.load_ratio,
        status: loadBeforeFocus.status,
        confidence: loadBeforeFocus.confidence,
        origin: "derived",
        rpe_estimates_used: loadBeforeFocus.sources.estimated,
      } : null,
      windows: {
        "7d": windowStats(acts, shiftDate(today, -6)),
        "28d": windowStats(acts, shiftDate(today, -27)),
        "42d": windowStats(acts, shiftDate(today, -41)),
      },
      plan_comparison: {
        method: "infer_from_dates_and_activity_data",
        note: "Piano e attività non hanno collegamenti espliciti: deduci quanto è stato svolto confrontando date, distanza, durata, passo, HR e note; non usare lo status come prova di aderenza.",
      },
      predictions,
      race_range: raceRange,
      zepp: zepp?.connection?.enabled ? {
        connected: true,
        last_sync_at: zepp.connection.last_sync_at,
        readiness: {
          score: zepp.readiness.score,
          status: zepp.readiness.status,
          confidence: zepp.readiness.confidence,
          available: zepp.readiness.available,
          origin: zepp.readiness.source,
        },
        latest: zepp.latest ? {
          date: zepp.latest.date,
          training_load: zepp.latest.training_load,
          vo2_max: zepp.latest.vo2_max,
          recovery_raw: zepp.latest.recovery_raw,
          sleep_score: zepp.latest.sleep_score,
          sleep_total_min: zepp.latest.sleep_total_min,
          sleep_deep_min: zepp.latest.sleep_deep_min,
          sleep_start_min: zepp.latest.sleep_start_min,
          sleep_end_min: zepp.latest.sleep_end_min,
          nap_total_min: zepp.latest.nap_total_min,
          nap_count: zepp.latest.nap_count,
          resting_hr: zepp.latest.resting_hr,
          daily_max_hr: zepp.latest.max_hr,
          stress_avg: zepp.latest.stress_avg,
          stress_last_week: zepp.latest.stress_last_week,
          spo2_avg: zepp.latest.spo2_avg,
          spo2_min: zepp.latest.spo2_min,
          pai_total: zepp.latest.pai_total,
          pai_today: zepp.latest.pai_today,
          steps: zepp.latest.steps,
          step_target: zepp.latest.step_target,
          calories: zepp.latest.calories,
          calorie_target: zepp.latest.calorie_target,
          stand_hours: zepp.latest.stand_hours,
          stand_target: zepp.latest.stand_target,
          hr_zone_ranges: zepp.latest.hr_zone_ranges,
          physical_profile: zepp.latest.device_profile,
          origin: "zepp",
        } : null,
        daily_14d: zepp.recent.slice(0, 14).map((day) => ({
          date: day.date,
          training_load: day.training_load,
          vo2_max: day.vo2_max,
          recovery_raw: day.recovery_raw,
          sleep_score: day.sleep_score,
          sleep_total_min: day.sleep_total_min,
          sleep_deep_min: day.sleep_deep_min,
          nap_total_min: day.nap_total_min,
          resting_hr: day.resting_hr,
          daily_max_hr: day.max_hr,
          stress_avg: day.stress_avg,
          spo2_avg: day.spo2_avg,
          pai_today: day.pai_today,
          steps: day.steps,
          calories: day.calories,
          stand_hours: day.stand_hours,
          origin: "zepp" as const,
        })),
        note: "Dati salute e recupero dal dispositivo; non sono attività e non vanno sommati una seconda volta al carico interno.",
      } : null,
      wellness: zepp && zepp.wellness.length ? {
        readiness: {
          score: zepp.readiness.score,
          status: zepp.readiness.status,
          confidence: zepp.readiness.confidence,
          available: zepp.readiness.available,
          origin: zepp.readiness.source,
          components: zepp.readiness.components.map((part) => ({ key: part.key, score: part.score, weight: part.weight, detail: part.detail })),
        },
        daily_14d: zepp.wellness.slice(0, 14).map((day) => ({
          date: day.date,
          sleep_min: day.sleep_secs != null ? Math.round(day.sleep_secs / 60) : null,
          sleep_score: day.sleep_score,
          resting_hr: day.resting_hr,
          hrv_rmssd_ms: day.hrv,
          spo2: day.spo2,
          steps: day.steps,
          origin: day.source,
        })),
        note: "Dati notturni dall'orologio via Intervals.icu. HRV (rMSSD) sotto la propria mediana e FC a riposo sopra indicano recupero incompleto: valuta una seduta più leggera.",
      } : null,
    },
    history: {
      detailed_21d: acts.filter((a) => a.started_at.slice(0, 10) >= since21).map(activityForAi),
      excluded_runs: excluded.map((a) => ({
        id: a.id,
        date: romeDate(new Date(a.started_at)),
        sport: a.sport,
        km: a.distance_m > 0 ? Math.round(a.distance_m / 100) / 10 : null,
        minutes: Math.round((a.moving_time_s ?? a.duration_s) / 60),
        reason: a.excluded_reason,
        origin: "user" as const,
      })),
      weekly_12w: weeklyHistory(acts),
    },
    pace_hr_calibration: calibration,
    current_plan: { calendar, upcoming_14d: upcoming, recent_14d: recent },
    memories: memories ?? [],
    conversation: { summary: state?.conversation_summary ?? null, ...conversation },
    evaluations: (evaluations ?? []).flatMap((e) => e.summary ? [{ summary: e.summary, details: e.details ?? [], created_at: e.created_at, activity_id: e.activity_id, origin: "derived" as const }] : []),
    focus_activity: focusActivity ? activityForAi(focusActivity) : null,
    missing_data: missing,
  };
}

export function serializeAiContext(context: AiContextEnvelope): string {
  const missing = missingAiContextSections(context);
  if (missing.length) throw new Error(`Contesto AI incompleto: ${missing.join(", ")}`);
  return JSON.stringify(context, null, 2);
}

/**
 * Chat context as two compact JSONs for the prompt cache: stable data
 * first, then date/time, conversation and the activity under review.
 */
export function serializeCoachContext(context: AiContextEnvelope): { stable: string; variable: string } {
  const missing = missingAiContextSections(context);
  if (missing.length) throw new Error(`Contesto AI incompleto: ${missing.join(", ")}`);
  return splitContextJson(context as unknown as Record<string, unknown>);
}
