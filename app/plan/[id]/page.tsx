import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { intlLocale, type Locale } from "@/i18n/config";
import { Plus } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { AppShell } from "@/components/app-shell";
import { Section } from "@/components/section";
import { WorkoutGraph } from "@/components/workout-graph";
import { WorkoutSteps } from "@/components/workout-steps";
import { HeatNote } from "@/components/heat-note";
import { MoveWorkout } from "@/components/plan/move-workout";
import { AdaptSheet } from "@/components/plan/adapt-sheet";
import { RacePacingCard } from "@/components/plan/race-pacing";
import { updateWorkoutStatus } from "../actions";
import { DeleteWorkoutButton } from "./delete-workout-button";
import { RunDoneCard } from "@/components/home/run-done-card";
import { Button } from "@/components/ui/button";
import { loadDoneRun } from "@/lib/plan/done-run";
import { activeDuration } from "@/lib/format";
import { typeLabel } from "@/lib/activity-meta";
import { workoutTypeGuide, workoutHeadline } from "@/lib/workout-guide";
import { workoutStepsOrLegacy } from "@/lib/workout-steps";
import { estimateWorkout } from "@/lib/workout-estimate";
import { plannedMeters } from "@/lib/plan/planned-distance";
import { addDays, daysBetween, relativeDayLabel, romeDay } from "@/lib/local-date";
import { adjustStepsForHeat } from "@/lib/metrics/heat";
import { enduranceBase, goalRaceRange, predictionReference, predictTimeRange } from "@/lib/metrics/race-prediction";
import { heatForDates } from "@/lib/weather";
import type { Activity, Goal, PlannedWorkout } from "@/lib/types";
import { matchPlan, matchWindow, withinWindow } from "@/lib/plan/match-activities";

interface Props {
  params: Promise<{ id: string }>;
}

const kmText = (meters: number, locale: Locale) => `${(meters / 1000).toLocaleString(intlLocale(locale), { maximumFractionDigits: 1 })} km`;

export default async function PlannedWorkoutPage({ params }: Props) {
  const t = await getTranslations("plan");
  const tl = await getTranslations("labels");
  const locale = (await getLocale()) as Locale;
  const { id } = await params;
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: workout } = await supabase
    .from("planned_workouts")
    .select("*")
    .eq("id", id)
    .eq("user_id", user.id)
    .maybeSingle<PlannedWorkout>();
  if (!workout) notFound();

  const today = romeDay();
  // Sessions and runs around the day: the session counts as done even with a run
  // up to two days before or after (matchPlan).
  const range = matchWindow(workout.date);
  const [{ data: goal }, { data: dayActivities }, { data: dayWorkouts }, heat] = await Promise.all([
    supabase
      .from("goals")
      .select("race_date, distance_m, target_time_s")
      .eq("user_id", user.id)
      .eq("is_active", true)
      .maybeSingle<Pick<Goal, "race_date" | "distance_m" | "target_time_s">>(),
    supabase
      .from("activities")
      .select("id, started_at, type, sport, distance_m, duration_s, moving_time_s, avg_pace_s_km")
      .eq("user_id", user.id)
      .is("excluded_at", null)
      .gte("started_at", `${addDays(range.from, -1)}T12:00:00`)
      .lte("started_at", `${addDays(range.to, 1)}T12:00:00`)
      .order("started_at")
      .returns<Array<Pick<Activity, "id" | "started_at" | "type" | "sport" | "distance_m" | "duration_s" | "moving_time_s" | "avg_pace_s_km">>>(),
    supabase
      .from("planned_workouts")
      .select("*")
      .eq("user_id", user.id)
      .gte("date", range.from)
      .lte("date", range.to)
      .returns<PlannedWorkout[]>(),
    workout.status === "planned" && workout.type !== "cross"
      ? heatForDates(supabase, user.id, [workout.date]).then((map) => map.get(workout.date) ?? null)
      : Promise.resolve(null),
  ]);

  const baseSteps = workoutStepsOrLegacy(workout.workout_steps, workout);
  const hot = heat && heat.pct > 0 ? heat : null;
  const steps = hot ? adjustStepsForHeat(baseSteps, hot.pct) : baseSteps;
  const headline = workoutHeadline(steps, locale);
  const estimate = estimateWorkout(steps);
  const meters = plannedMeters({ ...workout, workout_steps: steps });
  const seconds = workout.target_duration_s ?? estimate.seconds;
  const fastestPace = steps
    .flatMap((step) => [step.pace_min_s_km, step.pace_max_s_km])
    .filter((pace): pace is number => pace != null)
    .sort((a, b) => a - b)[0] ?? null;
  // Marked done by hand, before runs were matched to sessions on their own.
  const markedByHand = workout.status === "completed";
  // With several sessions and runs on the same day, the run that most resembles
  // this session (not necessarily the first of the day).
  // If there is none, a run of the same type up to two days before or after.
  const nearbyWorkouts = dayWorkouts?.some((w) => w.id === workout.id) ? dayWorkouts : [...(dayWorkouts ?? []), workout];
  const matchedId = matchPlan(
    nearbyWorkouts.map((w) => ({ ...w, workout_steps: workoutStepsOrLegacy(w.workout_steps, w) })),
    withinWindow(dayActivities ?? [], range),
  ).get(workout.id);
  const doneActivity = (dayActivities ?? []).find((activity) => activity.id === matchedId);
  // The session and the run that covered it live on the same page: the run's
  // card (route, numbers, the coach's sentence) opens the run itself.
  const doneRun = doneActivity ? await loadDoneRun(supabase, doneActivity) : null;
  let doneLabel: string | null = null;
  if (doneActivity) {
    const day = romeDay(doneActivity.started_at);
    const label = relativeDayLabel(day, today, locale);
    doneLabel = t("detail.doneAt", {
      // «Oggi/Ieri» are capitalised on their own: lower case inside the sentence.
      day: Math.abs(daysBetween(today, day)) <= 1 ? label.toLowerCase() : label,
      time: new Date(doneActivity.started_at).toLocaleTimeString(intlLocale(locale), { hour: "numeric", minute: "2-digit", timeZone: "Europe/Rome" }),
    });
  }
  // A past session with no run: nothing to tick by hand, the way in is logging the run.
  const missed = !doneActivity && !markedByHand && workout.status !== "skipped" && workout.date < today;

  // Race strategy: target time if it is the goal race, otherwise prediction.
  const isGoalRace = goal?.race_date === workout.date;
  let race: { distance: number; target: number; source: "goal" | "prediction"; advice?: string } | null = null;
  if (workout.type === "race" || isGoalRace) {
    const distance = isGoalRace ? goal!.distance_m : meters;
    const goalTarget = isGoalRace ? goal?.target_time_s ?? null : null;
    if (distance > 0) {
      const { data: recent } = await supabase
        .from("activities")
        .select("id, sport, started_at, distance_m, duration_s, moving_time_s, best_efforts, hr_drift_pct, intervals")
        .eq("user_id", user.id)
        .eq("sport", "running")
        .is("excluded_at", null)
        .gte("started_at", `${addDays(today, -120)}T00:00:00`)
        .returns<Array<Pick<Activity, "id" | "sport" | "started_at" | "distance_m" | "duration_s" | "moving_time_s" | "best_efforts" | "hr_drift_pct" | "intervals">>>();
      const reference = predictionReference((recent ?? []).map((activity) => ({ ...activity, active_s: activeDuration(activity) })));
      const base = enduranceBase(recent ?? [], today);
      if (goalTarget) {
        // Target time, but with the honest starting pace of the
        // prediction alongside: the same advice shown in the profile.
        const advice = reference ? goalRaceRange(reference, base, { distance_m: distance, target_time_s: goalTarget }, today, await getTranslations("metrics"), locale).advice_text : undefined;
        race = { distance, target: goalTarget, source: "goal", advice };
      } else if (reference) {
        // Central estimate of the range: accounts for volume and long run, not just Riegel.
        race = { distance, target: predictTimeRange(reference, distance, base, today).central_s, source: "prediction" };
      }
    } else if (goalTarget) {
      race = { distance, target: goalTarget, source: "goal" };
    }
  }

  const summary = [
    meters > 0 ? `${workout.target_distance_m ? "" : "≈ "}${kmText(meters, locale)}` : null,
    seconds ? `${Math.round(seconds / 60)} min` : null,
    workout.target_hr_bpm ? `♥ ≤ ${workout.target_hr_bpm}` : null,
  ].filter(Boolean).join(" · ");

  return (
    <AppShell backHref="/plan" backLabel={t("title")} hideTabBar wide>
      {/* Desktop: session title and chart on the left, below the
          directions (in two columns from 2xl); on the right the completed run and actions.
          On phone the groups do not generate boxes (contents) and the page is one
          column in this order, except the run that covered the session: it comes
          right under the title (negative `order`), before the session's own chart. */}
      <div className="flex flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_1fr_auto] lg:gap-x-8 2xl:grid-cols-[minmax(0,1fr)_24rem] 3xl:gap-x-10">
      <div className="contents lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:block">
      <header className="-order-2 mb-5 lg:order-none">
        <p className="text-caption text-muted-foreground first-letter:uppercase">
          {relativeDayLabel(workout.date, today, locale)} · {typeLabel(tl, workout.type)}
          {workout.adapted_from && workout.status !== "skipped" && ` · ${t("detail.lightened")}`}
        </p>
        <h1 className="mt-1 font-display text-display font-bold tabular-nums tracking-tight text-balance">
          {headline ?? (meters > 0 ? kmText(meters, locale) : typeLabel(tl, workout.type))}
        </h1>
        {summary && <p className="mt-2 text-caption text-muted-foreground tabular-nums">{summary}</p>}
        {workout.status === "skipped" && <p className="mt-2 text-caption font-medium text-muted-foreground">{t("detail.paused")}</p>}
      </header>

      {steps.length > 0 && <WorkoutGraph steps={steps} type={workout.type} className="mb-6" />}
      {hot && <div className="mb-6"><HeatNote heat={hot} referencePace={fastestPace} /></div>}
      </div>

      <div className="contents lg:col-start-2 lg:row-start-1 lg:block">

      {doneRun && (
        <div className="-order-1 mb-6 lg:order-none">
          <RunDoneCard run={doneRun} label={doneLabel ?? undefined} heading={false} />
        </div>
      )}
      {missed && (
        <div className="surface -order-1 mb-6 p-4 lg:order-none">
          <p className="text-body font-medium">{t("detail.missed.title")}</p>
          <p className="mt-1 text-caption text-muted-foreground">{t("detail.missed.text")}</p>
          <Button asChild variant="outline" className="mt-3 w-full">
            <Link href="/activities/new"><Plus size={16} aria-hidden="true" /> {t("detail.missed.action")}</Link>
          </Button>
        </div>
      )}
      </div>

      <div className="contents lg:col-start-1 lg:row-start-3 lg:block 2xl:columns-2 2xl:gap-x-8 2xl:[&>*]:break-inside-avoid">

      {workout.description && (
        <Section title={t("detail.sections.what")}>
          <p className="text-sm leading-relaxed text-foreground/90">{workout.description}</p>
        </Section>
      )}

      {steps.length > 0 && (
        <Section title={t("detail.sections.how")}>
          <WorkoutSteps steps={steps} type={workout.type} />
        </Section>
      )}

      {workout.focus && (
        <Section title={t("detail.sections.focus")}>
          <p className="text-sm leading-relaxed text-foreground/90">{workout.focus}</p>
        </Section>
      )}

      {race && <RacePacingCard distance_m={race.distance} target_s={race.target} source={race.source} advice={race.advice} heatPct={hot?.pct ?? 0} />}

      <details className="group mb-8 text-sm">
        <summary className="cursor-pointer list-none text-muted-foreground">
          {t.rich("detail.typeGuide", {
            type: typeLabel(tl, workout.type).toLowerCase(),
            read: (chunks) => <span className="text-primary">{chunks}</span>,
          })}
        </summary>
        <p className="mt-2 leading-relaxed text-foreground/90">{workoutTypeGuide(tl, workout.type)}</p>
      </details>
      </div>

      <div className="contents lg:col-start-2 lg:row-start-2 lg:block lg:self-start">

      {/* No «mark as done»: a session is done when its run arrives (matched on
          its own, even a day or two off). What is left to decide by hand is
          moving it or easing it, while it is still to do. */}
      {!doneActivity && !markedByHand && workout.status !== "skipped" && workout.date >= today && (
        <>
          <div className="grid grid-cols-2 gap-2">
            <MoveWorkout id={workout.id} date={workout.date} today={today} />
            <AdaptSheet variant="inline" />
          </div>
          <p className="mt-3 text-center text-caption text-muted-foreground">{t("detail.autoDone")}</p>
        </>
      )}
      {/* Marked by hand in the past, with no run behind it: it can still be undone. */}
      {markedByHand && !doneActivity && (
        <form action={updateWorkoutStatus} className="flex items-center justify-between gap-3 rounded-2xl bg-muted/60 px-4 py-3">
          <input type="hidden" name="id" value={workout.id} />
          <input type="hidden" name="status" value="planned" />
          <p className="text-caption text-muted-foreground">{t("detail.markedByHand")}</p>
          <Button type="submit" variant="ghost" size="sm">{t("detail.undoMark")}</Button>
        </form>
      )}

      <div className="mt-6">
        <DeleteWorkoutButton workoutId={workout.id} />
      </div>
      </div>
      </div>
    </AppShell>
  );
}
