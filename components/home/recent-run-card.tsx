import Link from "next/link";
import { Check, ChevronRight, Sparkles } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { intlLocale, type Locale } from "@/i18n/config";
import { cn } from "@/lib/utils";
import { sportLabel, typeLabel } from "@/lib/activity-meta";
import { activeDuration, formatDuration } from "@/lib/format";
import { relativeDayLabel, romeDay } from "@/lib/local-date";
import { workoutHeadline } from "@/lib/workout-guide";
import { workoutStepsOrLegacy } from "@/lib/workout-steps";
import type { Activity, PlannedWorkout } from "@/lib/types";
import { DismissibleRun } from "./seen-run";

export type RecentRun = Pick<Activity, "id" | "started_at" | "sport" | "distance_m" | "duration_s" | "moving_time_s" | "avg_pace_s_km">;

interface Props {
  run: RecentRun;
  /** The planned session the run completed, if any. */
  workout: PlannedWorkout | null;
  /** First lines of the coach analysis, when ready. */
  summary: string | null;
  /** The analysis is being written right now. */
  analyzing: boolean;
  aiReady: boolean;
  today: string;
}

function Stat({ label, value, unit }: { label: string; value: string; unit?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-micro text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 truncate font-display text-title font-bold tracking-tight tabular-nums">
        {value}
        {unit && <span className="ml-0.5 font-sans text-caption font-medium tracking-normal text-muted-foreground">{unit}</span>}
      </dd>
    </div>
  );
}

/** Home, after a run: the run first, with a shortcut to the coach analysis. */
export function RecentRunCard({ run, workout, summary, analyzing, aiReady, today }: Props) {
  const t = useTranslations("home.recentRun");
  const tl = useTranslations("labels");
  const locale = useLocale() as Locale;
  const running = run.sport === "running";
  const seconds = activeDuration(run);
  const hasDistance = run.distance_m > 0;
  const time = new Date(run.started_at).toLocaleTimeString(intlLocale(locale), { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Rome" });
  const when = `${relativeDayLabel(romeDay(run.started_at), today, locale)} · ${time}`;
  const planned = workout
    ? [typeLabel(tl, workout.type), workoutHeadline(workoutStepsOrLegacy(workout.workout_steps, workout), locale)].filter(Boolean).join(" · ")
    : null;
  const pace = run.avg_pace_s_km ? `${Math.floor(run.avg_pace_s_km / 60)}:${String(Math.round(run.avg_pace_s_km % 60)).padStart(2, "0")}` : null;
  // The analysis opens the coach section (#nota opens the note field when there is none yet).
  const href = summary || analyzing || !aiReady ? `/activities/${run.id}` : `/activities/${run.id}#nota`;
  const action = summary ? t("readAnalysis") : analyzing ? t("analyzing") : aiReady ? t("analyze") : t("open");

  return (
    <DismissibleRun id={run.id} label={t("dismiss")}>
      <Link href={href} className="surface block p-4 transition-transform active:scale-[0.99]">
        <div className="flex items-center gap-3 pr-8">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
            <Check size={18} strokeWidth={3} />
          </span>
          <div className="min-w-0">
            <h2 className="eyebrow truncate">{running ? t("titleRun") : t("titleActivity", { sport: sportLabel(tl, run.sport) })}</h2>
            <p className="mt-0.5 truncate text-caption text-muted-foreground tabular-nums">
              {planned ? t("plannedDone", { when, workout: planned }) : when}
            </p>
          </div>
        </div>

        <dl className="mt-3 grid grid-cols-3 gap-3">
          {hasDistance && <Stat label={t("distance")} value={(run.distance_m / 1000).toLocaleString(intlLocale(locale), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} unit="km" />}
          <Stat label={t("time")} value={formatDuration(seconds)} />
          {hasDistance && running && pace && <Stat label={t("pace")} value={pace} unit="/km" />}
        </dl>

        <div className={cn("mt-3 flex items-center gap-2.5 rounded-xl bg-primary/10 px-3 py-2.5 text-primary", analyzing && !summary && "animate-pulse")}>
          <Sparkles size={16} className="shrink-0" />
          <div className="min-w-0 flex-1">
            {summary && <p className="line-clamp-2 text-caption text-foreground/85">{summary}</p>}
            <p className={cn("text-caption font-semibold", summary && "mt-0.5")}>{action}</p>
          </div>
          <ChevronRight size={16} className="shrink-0" />
        </div>
      </Link>
    </DismissibleRun>
  );
}
