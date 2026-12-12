import Link from "next/link";
import { ChevronRight, Clock, Flag, Route, ThermometerSun } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { intlLocale, type Locale } from "@/i18n/config";
import { cn } from "@/lib/utils";
import { WorkoutGraph } from "@/components/workout-graph";
import { DayStateIcon } from "@/components/day-state-icon";
import { planRecovery } from "@/app/plan/actions";
import { TYPE_COLORS, TYPE_DOTS, typeLabel } from "@/lib/activity-meta";
import { workoutHeadline } from "@/lib/workout-guide";
import { workoutStepsOrLegacy } from "@/lib/workout-steps";
import { estimateWorkout } from "@/lib/workout-estimate";
import { plannedMeters } from "@/lib/plan/planned-distance";
import { relativeDayLabel } from "@/lib/local-date";
import { sessionPlacement } from "@/lib/plan/day-sessions";
import type { DayView } from "@/lib/plan/day-status";
import type { HeatInfo } from "@/lib/weather";
import type { PlannedWorkout } from "@/lib/types";

const kmNumber = (meters: number, locale: Locale) => (meters / 1000).toLocaleString(intlLocale(locale), { maximumFractionDigits: 1 });
const kmText = (meters: number, locale: Locale) => `${kmNumber(meters, locale)} km`;
const WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

// Hero card title: it is the visual H1 of the home.
const HEADLINE = "font-display text-display font-bold tracking-tight text-balance tabular-nums";

type WeekDay = DayView<PlannedWorkout, { id: string; started_at: string; sport: string; distance_m: number }>;

/** A day of the strip opens its session (or run); several, or none, the day view. */
function weekDayHref(day: WeekDay): string {
  const workouts = day.workouts.filter((workout) => workout.status !== "skipped");
  if (workouts.length === 1) return `/plan/${workouts[0].id}`;
  if (!workouts.length && day.activities.length === 1) return `/activities/${day.activities[0].id}`;
  return `/plan/day/${day.date}`;
}

/** Under the day: the planned session (type dot and km), or the km run on a free day. */
function WeekDayLabel({ day }: { day: WeekDay }) {
  const locale = useLocale() as Locale;
  const workout = day.workouts.find((candidate) => candidate.status !== "skipped");
  if (workout) {
    const meters = day.workouts.reduce((sum, candidate) => sum + (candidate.status === "skipped" ? 0 : plannedMeters(candidate)), 0);
    return (
      <span className="flex h-3.5 items-center gap-1 text-micro font-medium tabular-nums text-muted-foreground">
        <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", TYPE_DOTS[workout.type])} />
        {meters > 0 && kmNumber(meters, locale)}
      </span>
    );
  }
  const run = day.activities.filter((activity) => activity.sport === "running").reduce((sum, activity) => sum + activity.distance_m, 0);
  return <span className="h-3.5 text-micro tabular-nums text-muted-foreground">{run > 0 ? kmNumber(run, locale) : ""}</span>;
}

interface Props {
  next: PlannedWorkout | null;
  /** The other sessions on the same day as the next one, in order; done = already run today. */
  sameDay: Array<{ workout: PlannedWorkout; done: boolean }>;
  /** How many sessions that day has (to say "morning", "right after"…). */
  sessionsThatDay: number;
  today: string;
  heat: HeatInfo | null;
  week: WeekDay[];
  race: { name: string; date: string } | null;
  /** A run just done takes the top spot: the next session shrinks to one row. */
  compact?: boolean;
}

/** Type pill, coloured like the rest of the app. */
function TypePill({ type }: { type: PlannedWorkout["type"] }) {
  const tl = useTranslations("labels");
  return <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-caption font-semibold", TYPE_COLORS[type])}>{typeLabel(tl, type)}</span>;
}

function NextWorkout({ next, today, heat, sessionsThatDay, compact }: Pick<Props, "next" | "today" | "heat" | "sessionsThatDay" | "compact">) {
  const t = useTranslations("home.today");
  const tl = useTranslations("labels");
  const locale = useLocale() as Locale;
  if (!next) {
    return (
      <div className="surface-hero p-5">
        <p className="eyebrow">{t("nextWorkout")}</p>
        <h1 className="mt-2 font-display text-title font-bold tracking-tight">{t("noWorkout")}</h1>
        <Link
          href={`/?${new URLSearchParams({ prompt: t("planPrompt") })}`}
          className="mt-4 inline-flex items-center gap-1 rounded-full bg-primary py-2 pl-4 pr-3 text-caption font-semibold text-primary-foreground transition-transform active:scale-95"
        >
          {t("askPlan")} <ChevronRight size={16} />
        </Link>
      </div>
    );
  }
  const steps = workoutStepsOrLegacy(next.workout_steps, next);
  const meters = plannedMeters({ ...next, workout_steps: steps });
  const seconds = next.target_duration_s ?? estimateWorkout(steps).seconds;
  const headline = workoutHeadline(steps, locale) ?? (meters > 0 ? kmText(meters, locale) : typeLabel(tl, next.type));
  const when = [relativeDayLabel(next.date, today, locale), sessionPlacement(tl, next, sessionsThatDay)].filter(Boolean).join(" · ");

  if (compact) {
    return (
      <Link href={`/plan/${next.id}`} className="surface flex items-center gap-3 px-4 py-3 transition-transform active:scale-[0.99]">
        <div className="min-w-0 flex-1">
          <p className="eyebrow truncate">{t("nextOn", { when })}</p>
          <h1 className="mt-1 truncate text-heading font-semibold tabular-nums">
            {typeLabel(tl, next.type)} · {headline}
          </h1>
        </div>
        {steps.length > 0 && <WorkoutGraph steps={steps} type={next.type} size="sm" className="w-20 shrink-0" />}
        <ChevronRight size={16} className="shrink-0 text-muted-foreground/60" />
      </Link>
    );
  }

  return (
    <Link href={`/plan/${next.id}`} className="surface-hero block p-5 transition-transform active:scale-[0.99]">
      <div className="flex items-center justify-between gap-3">
        <p className="eyebrow truncate">{when}</p>
        <div className="flex shrink-0 items-center gap-2">
          {heat && heat.pct > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-hero-foreground/10 px-2 py-0.5 text-caption font-medium tabular-nums" title={t("heatAdjusted")}>
              <ThermometerSun size={14} className="text-amber-600 dark:text-amber-300" /> {heat.temp_c}°
            </span>
          )}
          <TypePill type={next.type} />
        </div>
      </div>
      <h1 className={cn("mt-3", HEADLINE)}>{headline}</h1>
      {steps.length > 0 && <WorkoutGraph steps={steps} type={next.type} size="sm" onDark className="mt-4" />}
      <div className="mt-4 flex items-center gap-4 text-caption text-hero-muted tabular-nums">
        {meters > 0 && (
          <span className="inline-flex items-center gap-1.5"><Route size={14} /> ≈ {kmText(meters, locale)}</span>
        )}
        {seconds > 0 && (
          <span className="inline-flex items-center gap-1.5"><Clock size={14} /> {Math.round(seconds / 60)} min</span>
        )}
        <span className="ml-auto inline-flex items-center gap-0.5 font-semibold text-primary">
          {t("details")} <ChevronRight size={14} />
        </span>
      </div>
    </Link>
  );
}

function RaceCard({ race, next, today }: { race: NonNullable<Props["race"]>; next: PlannedWorkout | null; today: string }) {
  const t = useTranslations("home.today");
  const eyebrow = (text: string) => (
    <p className="eyebrow flex items-center gap-1.5">
      <Flag size={14} strokeWidth={2.4} className="shrink-0 text-primary" /> {text}
    </p>
  );
  if (race.date === today) {
    return (
      <Link href={next ? `/plan/${next.id}` : "/plan"} className="surface-hero block p-5 transition-transform active:scale-[0.99]">
        <div className="flex items-center justify-between gap-3">
          {eyebrow(t("raceToday"))}
          <ChevronRight size={18} className="shrink-0 text-hero-muted" />
        </div>
        <h1 className={cn("mt-2 line-clamp-2", HEADLINE)}>{race.name}</h1>
        <p className="mt-2 text-body text-hero-muted">{t("goodLuck")}</p>
      </Link>
    );
  }
  return (
    <form action={planRecovery} className="surface-hero p-5">
      {eyebrow(t("raceAfter"))}
      <h1 className={cn("mt-2 line-clamp-2", HEADLINE)}>{race.name}</h1>
      <p className="mt-2 text-body text-hero-muted">{t("recoveryText")}</p>
      <button type="submit" className="mt-4 rounded-full bg-primary px-4 py-2 text-caption font-semibold text-primary-foreground transition-transform active:scale-95">
        {t("planRecovery")}
      </button>
    </form>
  );
}

/** The other sessions on the same day, compact under the hero card. */
function SameDaySessions({ sessions, sessionsThatDay }: { sessions: Props["sameDay"]; sessionsThatDay: number }) {
  const t = useTranslations("home.today");
  const tl = useTranslations("labels");
  const locale = useLocale() as Locale;
  if (!sessions.length) return null;
  return (
    <ul className="surface divide-y divide-border/60 px-4">
      {sessions.map(({ workout, done }) => {
        const steps = workoutStepsOrLegacy(workout.workout_steps, workout);
        const meters = plannedMeters({ ...workout, workout_steps: steps });
        const seconds = workout.target_duration_s ?? estimateWorkout(steps).seconds;
        const title = [typeLabel(tl, workout.type), workoutHeadline(steps, locale)].filter(Boolean).join(" · ");
        const meta = [
          done ? t("sessionDone") : sessionPlacement(tl, workout, sessionsThatDay),
          meters > 0 ? `≈ ${kmText(meters, locale)}` : null,
          seconds ? `${Math.round(seconds / 60)} min` : null,
        ].filter(Boolean).join(" · ");
        return (
          <li key={workout.id}>
            <Link href={`/plan/${workout.id}`} className="flex items-center gap-3 py-3 transition-transform active:scale-[0.99]">
              <DayStateIcon state={done ? "done" : "planned"} size="sm" />
              <div className="min-w-0 flex-1">
                <p className={cn("truncate text-body font-medium", done && "text-muted-foreground")}>{title}</p>
                {meta && <p className="mt-0.5 truncate text-caption text-muted-foreground tabular-nums">{meta}</p>}
              </div>
              <ChevronRight size={16} className="shrink-0 text-muted-foreground/60" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Home: the next session featured (hero card), the others on the same day and the week. */
export function TodayCard({ next, sameDay, sessionsThatDay, today, heat, week, race, compact = false }: Props) {
  const t = useTranslations("home.today");
  const locale = useLocale() as Locale;
  const planned = week.flatMap((day) => day.workouts).reduce((sum, workout) => sum + (workout.status === "skipped" ? 0 : plannedMeters(workout)), 0);
  const done = week.flatMap((day) => day.activities).filter((activity) => activity.sport === "running").reduce((sum, activity) => sum + activity.distance_m, 0);
  return (
    <div className="space-y-3">
      {race ? <RaceCard race={race} next={next} today={today} /> : <NextWorkout next={next} today={today} heat={heat} sessionsThatDay={sessionsThatDay} compact={compact} />}
      {!race && <SameDaySessions sessions={sameDay} sessionsThatDay={sessionsThatDay} />}

      <section className="surface px-4 pb-2 pt-3">
        <Link href="/plan" className="flex items-baseline justify-between gap-3 transition-opacity active:opacity-60">
          <span className="eyebrow inline-flex items-center gap-0.5">{t("thisWeek")} <ChevronRight size={12} strokeWidth={2.6} /></span>
          <span className="font-display text-heading font-bold tracking-tight tabular-nums">
            {kmNumber(done, locale)}
            {planned > 0 && <span className="text-muted-foreground"> / {kmNumber(planned, locale)}</span>}
            <span className="ml-1 font-sans text-caption font-medium tracking-normal text-muted-foreground">km</span>
          </span>
        </Link>
        {planned > 0 && (
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted" role="presentation">
            <div className="h-full rounded-full bg-primary transition-[width] duration-500" style={{ width: `${Math.min(100, Math.round((done / planned) * 100))}%` }} />
          </div>
        )}
        <ol className="mt-1.5 grid grid-cols-7">
          {week.map((day, index) => (
            <li key={day.date}>
              <Link
                href={weekDayHref(day)}
                aria-current={day.date === today ? "date" : undefined}
                className={cn("flex flex-col items-center gap-1 rounded-xl py-1.5 transition-transform active:scale-90", day.date === today && "bg-primary/8")}
              >
                <span className={cn("text-micro", day.date === today ? "font-semibold text-primary" : "text-muted-foreground")}>{t(`weekdays.${WEEKDAY_KEYS[index]}`)}</span>
                <DayStateIcon state={day.state} size="sm" />
                <WeekDayLabel day={day} />
              </Link>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
