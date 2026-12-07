"use client";

// Coach proposal to change the plan: before/after day by day, the new
// sessions in detail, confirm or reject. The same card in the coach chat and
// on the page of the run whose analysis proposed it.

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, ChevronDown, X } from "lucide-react";
import { intlLocale, type Locale, type Translator } from "@/i18n/config";
import { Button } from "@/components/ui/button";
import { WorkoutSteps } from "@/components/workout-steps";
import { tap } from "@/lib/haptics";
import { cn } from "@/lib/utils";
import { applyPlanProposal, rejectPlanProposal } from "@/app/coach/actions";
import { typeLabel } from "@/lib/activity-meta";
import { formatDistance, formatDuration, formatPace } from "@/lib/format";
import type { PlanProposal, ProposedWorkout } from "@/lib/types";
import { changesByWeek, PROPOSAL_WEEK_GROUPING_FROM, type ProposalChange, type WorkoutBrief } from "@/lib/plan/proposal-diff";
import { dayPartLabel } from "@/lib/plan/day-sessions";
import { workoutHeadline } from "@/lib/workout-guide";
import { proposalExpiryText } from "@/lib/plan/proposal-expiry";

/** "21–27 dic", or "28 dic – 3 gen" across two months. */
function weekLabel(monday: string, locale: Locale): string {
  const start = new Date(`${monday}T12:00:00Z`);
  const end = new Date(start.getTime() + 6 * 86_400_000);
  const format = (date: Date, month: boolean) => date.toLocaleDateString(intlLocale(locale), { day: "numeric", ...(month ? { month: "short" } : {}), timeZone: "UTC" });
  return start.getUTCMonth() === end.getUTCMonth()
    ? `${format(start, false)}–${format(end, true)}`
    : `${format(start, true)} – ${format(end, true)}`;
}

const dayLabel = (iso: string, locale: Locale) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString(intlLocale(locale), { weekday: "short", day: "numeric", timeZone: "UTC" });

/** "10 km" if round, otherwise "8,50 km" (it) / "8.50 km" (en). */
const briefDistance = (meters: number, locale: Locale) =>
  Math.round(meters / 10) % 100 === 0 ? `${Math.round(meters / 1000)} km` : formatDistance(meters, locale);

function briefText(brief: WorkoutBrief, tl: Translator, locale: Locale): string {
  const amount = brief.headline ?? (brief.meters ? briefDistance(brief.meters, locale) : brief.minutes ? `${brief.minutes} min` : null);
  const part = brief.day_part && !brief.chained ? dayPartLabel(tl, brief.day_part).toLowerCase() : null;
  return [typeLabel(tl, brief.type), amount, part].filter(Boolean).join(" · ");
}

/** Sessions of a day: chained ones (a single outing) joined by "+". */
function briefsText(briefs: WorkoutBrief[], tl: Translator, locale: Locale): string {
  return briefs.reduce((text, brief, index) =>
    index === 0 ? briefText(brief, tl, locale) : `${text}${brief.chained ? " + " : ", "}${briefText(brief, tl, locale)}`, "");
}

const statusText = (proposal: PlanProposal, t: ReturnType<typeof useTranslations<"coach.chat">>, tl: Translator) => proposal.status === "expired"
  ? proposalExpiryText(tl, proposal.expired_reason ?? "too_old")
  // The text of each state is in messages/it/coach.json (chat.proposalStatus.*).
  : t(`proposalStatus.${proposal.status as "applied" | "rejected" | "stale"}`);

function ChangeRow({ change }: { change: ProposalChange }) {
  const t = useTranslations("coach.chat");
  const tl = useTranslations("labels");
  const locale = useLocale() as Locale;
  return (
    <li className="flex items-baseline gap-3 px-4 py-2.5 text-xs">
      <span className="w-12 shrink-0 font-semibold capitalize">{dayLabel(change.date, locale)}</span>
      <span className="min-w-0 flex-1">
        {change.before.length > 0 && (
          <span className="text-muted-foreground line-through decoration-muted-foreground/60">{briefsText(change.before, tl, locale)}</span>
        )}
        {change.before.length > 0 && <span className="px-1.5 text-muted-foreground" aria-hidden="true">→</span>}
        <span className="font-medium">{change.after.length ? briefsText(change.after, tl, locale) : t("rest")}</span>
      </span>
    </li>
  );
}

/**
 * Before/after day by day: you see at once what changes and what does not.
 * A long plan goes week by week: the first two open, the others on tap.
 */
function ChangeList({ proposal }: { proposal: PlanProposal }) {
  const t = useTranslations("coach.chat");
  const locale = useLocale() as Locale;
  const changes = (proposal.changes ?? []) as ProposalChange[];
  if (!changes.length) return null;
  if (changes.length < PROPOSAL_WEEK_GROUPING_FROM) {
    return <ul className="divide-y divide-border/50">{changes.map((change) => <ChangeRow key={change.date} change={change} />)}</ul>;
  }
  return (
    <div className="divide-y divide-border/60">
      {changesByWeek(changes).map((group, index) => (
        <details key={group.week} open={index < 2} className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 px-4 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset [&::-webkit-details-marker]:hidden">
            <span className="font-semibold tabular-nums">{weekLabel(group.week, locale)}</span>
            <span className="flex items-center gap-1.5 text-muted-foreground">
              {t("daysChanged", { count: group.changes.length })}
              <ChevronDown size={14} aria-hidden="true" className="transition-transform group-open:rotate-180 motion-reduce:transition-none" />
            </span>
          </summary>
          <ul className="divide-y divide-border/50 border-t border-border/50">
            {group.changes.map((change) => <ChangeRow key={change.date} change={change} />)}
          </ul>
        </details>
      ))}
    </div>
  );
}

function WorkoutDetails({ workout }: { workout: ProposedWorkout }) {
  const t = useTranslations("coach.chat");
  const tl = useTranslations("labels");
  const locale = useLocale() as Locale;
  return (
    <div className="px-4 py-3 text-xs">
      <div className="flex items-center justify-between gap-3">
        <span className="font-semibold capitalize">{dayLabel(workout.date, locale)}</span>
        <span className="text-primary">{typeLabel(tl, workout.type)}</span>
      </div>
      <p className="mt-1 text-muted-foreground">{[
        workoutHeadline(workout.workout_steps ?? [], locale),
        workout.target_distance_m ? formatDistance(workout.target_distance_m, locale) : null,
        workout.target_duration_s ? formatDuration(workout.target_duration_s) : null,
        workout.target_pace_s_km ? formatPace(workout.target_pace_s_km) : null,
        workout.target_hr_bpm ? t("hrCap", { bpm: workout.target_hr_bpm }) : null,
      ].filter(Boolean).join(" · ")}</p>
      {workout.description && (
        <div className="mt-2">
          <p className="text-micro font-semibold uppercase tracking-wide text-primary">{t("whatAndWhy")}</p>
          <p className="mt-0.5 leading-relaxed">{workout.description}</p>
        </div>
      )}
      {workout.workout_steps?.length > 1 && (
        <div className="mt-2"><WorkoutSteps steps={workout.workout_steps} compact /></div>
      )}
      {workout.focus && (
        <div className="mt-2">
          <p className="text-micro font-semibold uppercase tracking-wide text-primary">{t("focusOn")}</p>
          <p className="mt-0.5 leading-relaxed">{workout.focus}</p>
        </div>
      )}
    </div>
  );
}

export function ProposalCard({ proposal: initial, onStatusChange, className = "mt-4" }: {
  proposal: PlanProposal;
  onStatusChange?: (status: PlanProposal["status"]) => void;
  className?: string;
}) {
  const t = useTranslations("coach.chat");
  const tl = useTranslations("labels");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Decided here: shown at once, even where nobody above keeps the list.
  const [decided, setDecided] = useState<PlanProposal["status"] | null>(null);
  const proposal = decided ? { ...initial, status: decided } : initial;
  if (proposal.status !== "pending") {
    return <p className={cn(className === "mt-4" ? "mt-3" : className, "text-xs text-muted-foreground")}>{statusText(proposal, t, tl)}</p>;
  }

  async function decide(apply: boolean) {
    setPending(true);
    setError(null);
    try {
      const result = apply ? await applyPlanProposal(proposal.id) : await rejectPlanProposal(proposal.id);
      if (result?.error) setError(result.error);
      else {
        if (apply) tap();
        setDecided(apply ? "applied" : "rejected");
        onStatusChange?.(apply ? "applied" : "rejected");
      }
    } catch {
      setError(t("connectionLostCheckPlan"));
    } finally {
      setPending(false);
    }
  }

  const hasChanges = (proposal.changes?.length ?? 0) > 0;
  return (
    <div className={cn(className, "overflow-hidden rounded-2xl border border-primary/20 bg-background/60")}>
      <div className="border-b border-border/60 px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-primary">{t("planChanges")}</p>
        <p className="mt-1 text-sm">{proposal.summary}</p>
      </div>
      <ChangeList proposal={proposal} />
      {proposal.workouts.length > 0 && (
        hasChanges ? (
          <details className="border-t border-border/60">
            <summary className="cursor-pointer px-4 py-2.5 text-xs font-medium text-primary">{t("newWorkoutsDetails")}</summary>
            <div className="max-h-72 divide-y divide-border/50 overflow-y-auto">
              {proposal.workouts.map((workout, index) => <WorkoutDetails key={`${workout.date}-${index}`} workout={workout} />)}
            </div>
          </details>
        ) : (
          <div className="max-h-72 divide-y divide-border/50 overflow-y-auto">
            {proposal.workouts.map((workout, index) => <WorkoutDetails key={`${workout.date}-${index}`} workout={workout} />)}
          </div>
        )
      )}
      {error && <p className="px-4 pt-3 text-xs text-destructive">{error}</p>}
      <div className="grid grid-cols-2 gap-2 p-3">
        <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => decide(false)}><X size={14} /> {t("cancel")}</Button>
        <Button type="button" size="sm" disabled={pending} onClick={() => decide(true)}><Check size={14} /> {t("confirm")}</Button>
      </div>
    </div>
  );
}
