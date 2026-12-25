import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { CalendarCheck, ChevronRight, Flame, Footprints, Gauge, Heart, HeartPulse, Mountain, MountainSnow, MoveDownRight, Snowflake, Timer, TrendingUp, Trophy, type LucideIcon } from "lucide-react";
import { intlLocale, type Locale } from "@/i18n/config";
import { AppShell } from "@/components/app-shell";
import { ProposalCard } from "@/components/plan-proposal-card";
import { ActivityEvaluation } from "@/components/activity-evaluation";
import { PaceCheckCard } from "@/components/pace-check-card";
import { ShareActivityButton } from "@/components/share-activity-button";
import { RoutePreview } from "@/components/activity/route-preview";
import { OverlayChart } from "@/components/activity/overlay-chart";
import { SegmentSelectionProvider } from "@/components/activity/segment-selection";
import type { SegmentSpan } from "@/lib/metrics/segment-times";
import { ZonesBar } from "@/components/activity/zones-bar";
import { IntervalsCard } from "@/components/activity/intervals-card";
import { KmSplitsCard } from "@/components/activity/km-splits-card";
import type { KmAnalysis } from "@/lib/metrics/km-splits";
import { SkiCard } from "@/components/activity/ski-card";
import type { SkiAnalysis } from "@/lib/metrics/ski";
import { ExcludedBanner } from "@/components/activity/excluded-banner";
import { Stat } from "@/components/stat";
import { hasIntervals } from "@/lib/intervals-text";
import type { IntervalAnalysis } from "@/lib/metrics/intervals";
import { activeDuration, formatDuration, formatPace } from "@/lib/format";
import { effortLabel, type PersonalRecord } from "@/lib/metrics/best-efforts";
import type { PaceCheck } from "@/lib/metrics/pace-check";
import { sportLabel, typeLabel } from "@/lib/activity-meta";
import type { Activity, Evaluation, GpsPoint, PlanProposal, TimeInZone, WorkoutType } from "@/lib/types";
import { romeDay, weekdayName } from "@/lib/local-date";
import type { TrendSeries } from "@/lib/metrics/trend-series";
import type { PaceTarget } from "@/lib/metrics/pace-targets";
import type { HrZones } from "@/lib/metrics/zones";

export interface ActivityViewProps {
  activity: Activity;
  gps: GpsPoint[] | null;
  /** «Andamento» series over moving time, already smoothed and thinned. */
  trend: TrendSeries;
  /** HR zones in bpm, for the bands behind the heart rate line. */
  hrZones: HrZones | null;
  /** The planned session's target pace, placed on the run. */
  paceTargets: PaceTarget[];
  zones: TimeInZone | null;
  records: PersonalRecord[];
  pace: { check: PaceCheck; workoutId: string } | null;
  intervals: IntervalAnalysis | null;
  /** Continuous run km by km (when there are no repeats). */
  km?: KmAnalysis | null;
  /** Ski day: descents, lifts and stops. Replaces the numbers made for running. */
  ski?: SkiAnalysis | null;
  /** Repeat segments (or km) over time: highlighted in chart and map. */
  segments?: SegmentSpan[];
  evaluation: Pick<Evaluation, "summary" | "details" | "created_at" | "ai_usage"> | null;
  evaluationJob: { status: "pending" | "done" | "error"; error: string | null; created_at: string | null } | null;
  /** Plan change proposed by the analysis of this run (also in the coach chat). */
  planProposal?: PlanProposal | null;
  keyConfigured: boolean;
  /** The planned session this run covered, if any: the page links back to it. */
  planned?: { id: string; type: WorkoutType; meters: number; date: string } | null;
}

export function ActivityView(props: ActivityViewProps) {
  const t = useTranslations("activities");
  const locale = useLocale() as Locale;
  const tl = useTranslations("labels");
  const tMetrics = useTranslations("metrics");
  const { activity } = props;
  const isRun = activity.sport === "running";
  const duration = activeDuration(activity);
  const title = activity.source_title || (isRun ? typeLabel(tl, activity.type) : sportLabel(tl, activity.sport));
  const date = new Date(activity.started_at).toLocaleString(intlLocale(locale), {
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Rome",
  });
  const ski = props.ski?.summary ?? null;
  const number = (value: number) => Math.round(value).toLocaleString(intlLocale(locale));
  const skiStats = ski && [
    { label: t("ski.stats.vertical"), value: number(ski.descent_vertical_m), unit: "m", icon: MoveDownRight },
    { label: t("ski.stats.descents"), value: `${ski.descents}`, icon: Snowflake },
    { label: t("ski.stats.topSpeed"), value: number(ski.max_kmh), unit: "km/h", icon: Gauge },
    ski.climb_vertical_m > 0 ? { label: t("ski.stats.climbed"), value: number(ski.climb_vertical_m), unit: "m", icon: Mountain } : null,
    activity.avg_hr != null ? { label: t("detail.stats.avgHr"), value: `${activity.avg_hr}`, unit: "bpm", icon: Heart } : null,
    activity.max_hr != null ? { label: t("detail.stats.maxHr"), value: `${activity.max_hr}`, unit: "bpm", icon: HeartPulse } : null,
    { label: t("ski.stats.topAltitude"), value: number(ski.max_altitude_m), unit: "m", icon: MountainSnow },
    activity.rpe != null ? { label: t("detail.stats.effort"), value: `${activity.rpe}/10`, icon: Flame } : null,
  ];
  // With lifts the watch's distance counts them too: the headline is what was skied.
  const headlineMeters = ski && ski.lifts > 0 ? ski.descent_distance_m : activity.distance_m;
  const stats = (skiStats ?? [
    { label: t("detail.stats.time"), value: formatDuration(duration), icon: Timer },
    isRun && activity.avg_pace_s_km != null ? { label: t("detail.stats.pace"), value: formatPace(activity.avg_pace_s_km).replace("/km", ""), unit: "/km", icon: Gauge } : null,
    activity.avg_hr != null ? { label: t("detail.stats.avgHr"), value: `${activity.avg_hr}`, unit: "bpm", icon: Heart } : null,
    activity.elevation_gain_m != null ? { label: t("detail.stats.elevation"), value: `${activity.elevation_gain_m}`, unit: "m", icon: Mountain } : null,
    activity.avg_cadence_spm != null ? { label: t("detail.stats.cadence"), value: `${activity.avg_cadence_spm}`, unit: "spm", icon: Footprints } : null,
    activity.max_hr != null ? { label: t("detail.stats.maxHr"), value: `${activity.max_hr}`, unit: "bpm", icon: HeartPulse } : null,
    activity.hr_drift_pct != null ? { label: t("detail.stats.drift"), value: `${activity.hr_drift_pct > 0 ? "+" : ""}${activity.hr_drift_pct}%`, icon: TrendingUp } : null,
    activity.rpe != null ? { label: t("detail.stats.effort"), value: `${activity.rpe}/10`, icon: Flame } : null,
  ]).filter((stat): stat is { label: string; value: string; unit?: string; icon: LucideIcon } => stat != null);

  // Trend: heart rate, pace, elevation and cadence overlaid on the same time axis.
  const overlay = {
    hr: props.trend.hr,
    pace: props.trend.pace,
    speed: props.trend.speed,
    elevation: props.trend.elevation,
    cadence: props.trend.cadence,
  };
  const hasOverlay = Object.values(overlay).some((series) => (series?.length ?? 0) >= 2);

  const hasZones = props.zones && Object.values(props.zones).some((seconds) => (seconds ?? 0) > 0);

  // The session of the plan this run covered: «Lungo, 18 km», with its day when
  // the run was done on another one.
  const planned = props.planned ?? null;
  const plannedSession = planned
    ? [typeLabel(tl, planned.type), planned.meters > 0 ? `${(planned.meters / 1000).toLocaleString(intlLocale(locale), { maximumFractionDigits: 1 })} km` : null].filter(Boolean).join(", ")
    : null;
  const plannedElsewhere = planned && planned.date !== romeDay(activity.started_at) ? weekdayName(planned.date, locale) : null;

  return (
    <SegmentSelectionProvider segments={props.segments ?? []} pauses={props.trend.pauses}>
    <AppShell
      wide
      backHref="/activities"
      backLabel={t("backLabel")}
      hideTabBar
      headerAction={
        <div className="-mr-2 flex items-center gap-1">
          <ShareActivityButton activityId={activity.id} title={title} />
          {/* replace: after saving, "back" returns to the list, not the form. */}
          <Link href={`/activities/${activity.id}/edit`} replace className="pressable px-2 text-body font-medium text-primary" data-press="dim">
            {t("detail.edit")}
          </Link>
        </div>
      }
    >
      {/* Desktop: title on top, then map, repeats and charts on the left;
          numbers, zones and the coach's comment in a column on the right.
          On the phone the groups generate no box (contents) and `order` lays
          the page out as it is read after a run: the route drawing itself,
          title and numbers, what the coach says, then the detail (repeats or
          km, trend, zones). */}
      <div className="stagger flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_24rem] lg:grid-rows-[auto_auto_1fr] lg:gap-x-8 2xl:grid-cols-[minmax(0,1fr)_28rem] 3xl:grid-cols-[minmax(0,1fr)_32rem] 3xl:gap-x-10">
        <header className="order-2 lg:order-none lg:col-span-2">
          <p className="text-caption text-muted-foreground first-letter:uppercase">{date}</p>
          <p className="mt-1 text-body font-medium">{title}</p>
          <h1 className="mt-1 font-display text-display-xl font-bold tabular-nums tracking-tight">
            {headlineMeters > 0 ? (
              <>
                {(headlineMeters / 1000).toLocaleString(intlLocale(locale), { minimumFractionDigits: ski ? 1 : 2, maximumFractionDigits: ski ? 1 : 2 })}
                <span className="ml-1.5 text-heading font-semibold tracking-normal text-muted-foreground">km</span>
              </>
            ) : (
              formatDuration(duration)
            )}
          </h1>
          {ski && <p className="mt-1 text-caption text-muted-foreground tabular-nums">{t(ski.lifts > 0 ? "ski.headline" : "ski.headlineTour", { time: formatDuration(activity.duration_s) })}</p>}
          {planned && plannedSession && (
            <Link href={`/plan/${planned.id}`} className="pressable mt-3 inline-flex min-h-11 max-w-full items-center gap-2 rounded-full bg-muted/70 pl-3 pr-2 text-caption font-medium" data-press="dim">
              <CalendarCheck size={16} className="shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 truncate">
                {plannedElsewhere ? t("detail.plannedOn", { weekday: plannedElsewhere, session: plannedSession }) : t("detail.planned", { session: plannedSession })}
              </span>
              <ChevronRight size={16} className="shrink-0 text-muted-foreground" aria-hidden="true" />
            </Link>
          )}
          {props.records.length > 0 && (
            <div className="animate-enter-late mt-3 flex flex-wrap gap-1.5">
              {props.records.map((record) => (
                <span key={record.key} className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2.5 py-1 text-caption font-semibold text-amber-700 tabular-nums dark:text-amber-300">
                  <Trophy size={14} /> {t("detail.record", { label: effortLabel(record.key, tMetrics), time: formatDuration(record.time_s) })}
                </span>
              ))}
            </div>
          )}
        </header>

        <div className="stagger contents lg:col-start-2 lg:row-start-2 lg:flex lg:flex-col lg:gap-6">
          {activity.excluded_at && (
            <div className="order-3 lg:order-none">
              <ExcludedBanner activityId={activity.id} excludedAt={activity.excluded_at} reason={activity.excluded_reason ?? null} />
            </div>
          )}

          <div className="order-4 grid grid-cols-3 gap-x-3 gap-y-5 lg:order-none lg:rounded-2xl lg:bg-card lg:p-5 lg:shadow-[var(--surface-shadow),inset_0_0_0_1px_var(--surface-hairline)]">
            {stats.map((stat) => <Stat key={stat.label} {...stat} />)}
          </div>
        </div>

        <div className="stagger contents lg:col-start-1 lg:row-span-2 lg:row-start-2 lg:flex lg:flex-col lg:gap-6">
        {/* Phone: the route opens the page, edge to edge under the bar. */}
        {props.gps && props.gps.length >= 2 && (
          <RoutePreview
            gps={props.gps}
            className="order-1 -mx-5 -mt-3 w-auto lg:order-none lg:mx-0 lg:mt-0 lg:w-full lg:rounded-2xl lg:shadow-[var(--surface-shadow),inset_0_0_0_1px_var(--surface-hairline)]"
          />
        )}

        {/* Measured repeats already include the comparison with the planned pace. */}
        <div className="order-6 flex flex-col gap-6 empty:hidden lg:contents">
        {props.ski ? (
          <SkiCard analysis={props.ski} />
        ) : hasIntervals(props.intervals) ? (
          <IntervalsCard analysis={props.intervals} workoutId={props.pace?.workoutId} canEditNote={props.keyConfigured} />
        ) : (
          <>
            {props.pace && <PaceCheckCard check={props.pace.check} workoutId={props.pace.workoutId} />}
            {props.km && <KmSplitsCard analysis={props.km} />}
          </>
        )}
        </div>

        {/* The km are in the «Km by km» table (or in the repeats): here only the trend. */}
        {hasOverlay && (
          <section className="surface order-7 p-4 lg:order-none">
            <h2 className="mb-4 text-body font-semibold">{t("detail.progress")}</h2>
            <OverlayChart series={overlay}
              distance={props.trend.distance}
              hrZones={props.hrZones}
              paceTargets={props.paceTargets}
              pauses={props.trend.pauses}
              elevationGain={ski ? -ski.descent_vertical_m : activity.elevation_gain_m}
            />
          </section>
        )}
        </div>

        <div className="stagger contents lg:col-start-2 lg:row-start-3 lg:flex lg:flex-col lg:gap-6 lg:self-start">
        {hasZones && (
          <section className="surface order-8 p-4 lg:order-none">
            <h2 className="mb-3 text-body font-semibold">{t("detail.zones")}</h2>
            <ZonesBar zones={props.zones!} />
          </section>
        )}

        {/* Phone: what the coach says comes right after the numbers. */}
        <div className="order-5 flex flex-col gap-6 lg:contents">
        <ActivityEvaluation
          activityId={activity.id}
          initialNotes={activity.notes}
          evaluation={props.evaluation}
          initialAnalyzing={props.evaluationJob?.status === "pending"}
          analyzingSince={props.evaluationJob?.status === "pending" ? props.evaluationJob.created_at : null}
          initialFailed={props.evaluationJob?.status === "error"}
          initialError={props.evaluationJob?.status === "error" ? props.evaluationJob.error : null}
          keyConfigured={props.keyConfigured}
        />
        {props.planProposal && <ProposalCard proposal={props.planProposal} className="" />}
        </div>
        </div>
      </div>
    </AppShell>
    </SegmentSelectionProvider>
  );
}
