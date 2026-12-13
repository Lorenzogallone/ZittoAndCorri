import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { intlLocale, type Locale } from "@/i18n/config";
import { RunnerMark } from "@/components/runner-mark";
import { typeLabel } from "@/lib/activity-meta";
import { formatDuration, formatPace } from "@/lib/format";
import { TRACE_H, TRACE_W, type DoneRun } from "@/lib/plan/done-run";

/**
 * A run already done, where the plan meets it: on the home after today's run
 * the hero is no longer the session to do but this card, and the page of a
 * session shows it once the session has been run. Its route draws itself and
 * the coach says one sentence about it. The whole card opens the run.
 * `label` replaces «Done today at …»; `heading` is false where the page
 * already has its own H1.
 */
export function RunDoneCard({ run, label, heading = true }: { run: DoneRun; label?: string; heading?: boolean }) {
  const t = useTranslations("home.today");
  const tl = useTranslations("labels");
  const locale = useLocale() as Locale;
  const time = new Date(run.startedAt).toLocaleTimeString(intlLocale(locale), { hour: "numeric", minute: "2-digit", timeZone: "Europe/Rome" });
  const km = (meters: number, digits: number) => (meters / 1000).toLocaleString(intlLocale(locale), { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const Distance = heading ? "h1" : "p";
  const planned = run.planned
    ? [typeLabel(tl, run.planned.type), run.planned.meters > 0 ? `${km(run.planned.meters, 0)} km` : null].filter(Boolean).join(", ")
    : null;
  return (
    <Link href={`/activities/${run.id}`} className="surface-hero block p-5 transition-transform active:scale-[0.99]">
      <div className="flex items-center justify-between gap-3">
        <p className="text-caption font-medium text-hero-muted">{label ?? t("doneToday", { time })}</p>
        <ChevronRight size={18} className="shrink-0 text-hero-muted" aria-hidden="true" />
      </div>
      <div className="mt-1 flex items-end justify-between gap-3">
        <div className="min-w-0">
          {/* An activity with no distance (gym, a cross session): its time is the number. */}
          <Distance className="font-display text-display-xl font-bold tabular-nums tracking-tight">
            {run.distanceM > 0 ? (
              <>
                {km(run.distanceM, 2)}
                <span className="ml-1.5 text-heading font-semibold tracking-normal text-hero-muted">km</span>
              </>
            ) : formatDuration(run.durationS)}
          </Distance>
          {run.distanceM > 0 && (
            <p className="mt-2 flex items-baseline gap-4 font-display text-title font-bold tabular-nums tracking-tight">
              {run.paceSKm != null && (
                <span>
                  {formatPace(run.paceSKm).replace("/km", "")}
                  <span className="ml-1 font-sans text-caption font-medium tracking-normal text-hero-muted">/km</span>
                </span>
              )}
              <span>{formatDuration(run.durationS)}</span>
            </p>
          )}
        </div>
        {run.trace && (
          <svg viewBox={`0 0 ${TRACE_W} ${TRACE_H}`} width={TRACE_W} height={TRACE_H} className="shrink-0 overflow-visible" role="img" aria-label={t("routeAlt")}>
            <path d={run.trace.d} fill="none" stroke="currentColor" strokeOpacity={0.12} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
            <path d={run.trace.d} pathLength={1} fill="none" stroke="var(--primary)" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" className="trace-draw" />
            <circle cx={run.trace.end[0]} cy={run.trace.end[1]} r={4.5} fill="var(--primary)" stroke="var(--hero)" strokeWidth={2} className="trace-end" />
          </svg>
        )}
      </div>
      {(run.verdict || run.analyzing) && (
        <p className="mt-4 flex items-start gap-2.5 border-t border-hero-foreground/10 pt-3 text-caption leading-snug">
          <RunnerMark size={22} cutout="var(--hero)" className="-mt-0.5 shrink-0 text-primary" />
          <span className={run.verdict ? "line-clamp-2" : "text-hero-muted"}>{run.verdict ?? t("coachAnalyzing")}</span>
        </p>
      )}
      {planned && <p className="mt-2 text-caption text-hero-muted">{t("plannedWas", { session: planned })}</p>}
    </Link>
  );
}
