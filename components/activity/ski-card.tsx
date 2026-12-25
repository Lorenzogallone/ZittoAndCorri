"use client";

import { useLocale, useTranslations } from "next-intl";
import { intlLocale, type Locale } from "@/i18n/config";
import { cn } from "@/lib/utils";
import { formatDuration } from "@/lib/format";
import { TONES } from "@/lib/step-tones";
import { useSegmentSelection } from "@/components/activity/segment-selection";
import type { SkiAnalysis, SkiSegment } from "@/lib/metrics/ski";

const CELL = "border-t border-border/50 py-2.5 text-right tabular-nums";

/** Where the time went: on the skis, on the lifts, climbing, standing. */
function DayBar({ summary }: { summary: SkiAnalysis["summary"] }) {
  const t = useTranslations("activities.ski.time");
  const parts = [
    { key: "descent", seconds: summary.descent_time_s, color: TONES.descent.bar },
    { key: "climb", seconds: summary.climb_time_s, color: TONES.climb.bar },
    { key: "lift", seconds: summary.lift_time_s, color: TONES.lift.bar },
    { key: "stopped", seconds: summary.stopped_time_s, color: "bg-foreground/15" },
  ].filter((part) => part.seconds > 0);
  return (
    <div>
      <div className="animate-grow-x flex h-3 gap-[2px] overflow-hidden rounded-full" aria-hidden="true">
        {parts.map((part) => <div key={part.key} className={part.color} style={{ flexGrow: part.seconds, flexBasis: 0 }} />)}
      </div>
      <dl className="mt-3 flex justify-between gap-3">
        {parts.map((part) => (
          <div key={part.key} className="min-w-0">
            <dt className="flex items-center gap-1.5 text-micro text-muted-foreground">
              <span className={cn("size-1.5 shrink-0 rounded-full", part.color)} aria-hidden="true" />
              <span className="truncate">{t(part.key)}</span>
            </dt>
            <dd className="mt-0.5 text-body font-semibold tabular-nums">{formatDuration(part.seconds)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Row({ descent, fastest, longest, selected, onSelect }: { descent: SkiSegment; fastest: boolean; longest: boolean; selected: boolean; onSelect: () => void }) {
  const t = useTranslations("activities.ski");
  const locale = intlLocale(useLocale() as Locale);
  const note = [fastest ? t("fastest") : null, longest ? t("longest") : null].filter(Boolean).join(", ");
  // Whole row is tappable (subgrid): highlights the descent on the chart and on the map.
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className={cn(
        "pressable col-span-5 -mx-2 grid min-h-11 grid-cols-subgrid rounded-lg px-2 text-left outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/30 motion-reduce:transition-none",
        selected ? "bg-muted" : "hover:bg-muted/50",
      )}
      data-press="dim"
    >
      <span className="flex min-w-0 items-baseline gap-2 border-t border-border/50 py-2.5 font-medium tabular-nums">
        {descent.number}
        {note && <span className="truncate text-micro font-normal text-muted-foreground">{note}</span>}
      </span>
      <span className={cn(CELL, "font-semibold")}>{Math.round(descent.max_kmh)}</span>
      <span className={CELL}>{descent.vertical_m.toLocaleString(locale)}</span>
      <span className={cn(CELL, "text-muted-foreground")}>
        {(descent.distance_m / 1000).toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}
      </span>
      <span className={cn(CELL, "text-muted-foreground")}>{descent.avg_hr ?? "—"}</span>
    </button>
  );
}

/** A day on the slopes: how the time went and the descents one by one. */
export function SkiCard({ analysis }: { analysis: SkiAnalysis }) {
  const t = useTranslations("activities.ski");
  const { selected, toggle } = useSegmentSelection();
  const { summary, segments } = analysis;
  const descents = segments.flatMap((segment, index) => (segment.kind === "descent" ? [{ segment, index }] : []));
  const several = descents.length >= 3;
  const top = Math.max(...descents.map(({ segment }) => segment.max_kmh));
  const far = Math.max(...descents.map(({ segment }) => segment.distance_m));
  const fastest = descents.find(({ segment }) => segment.max_kmh === top);
  const longest = descents.find(({ segment }) => segment.distance_m === far);
  const chosen = selected == null ? null : segments[selected];

  return (
    <>
      <section className="surface p-4">
        <h2 className="mb-3 text-body font-semibold">{t("day")}</h2>
        <DayBar summary={summary} />
      </section>
      <section className="surface p-4">
        <h2 className="text-body font-semibold">{t("descents")}</h2>
        <p className="mt-0.5 text-caption text-muted-foreground tabular-nums">{t("average", { speed: Math.round(summary.avg_kmh) })}</p>
        {/* Above the table: with twenty descents a line at the bottom would be off screen. */}
        <p className="mt-0.5 text-caption text-muted-foreground tabular-nums" aria-live="polite">
          {chosen?.kind === "descent"
            ? t("selected", { number: chosen.number ?? 0, time: formatDuration(chosen.moving_s), speed: Math.round(chosen.avg_kmh), slope: chosen.slope_pct ?? 0 })
            : t("hint")}
        </p>
        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto_auto_auto_auto] gap-x-4 text-body">
          <span className="pb-1 text-micro text-muted-foreground">{t("columns.number")}</span>
          <span className="pb-1 text-right text-micro text-muted-foreground">{t("columns.speed")}</span>
          <span className="pb-1 text-right text-micro text-muted-foreground">{t("columns.vertical")}</span>
          <span className="pb-1 text-right text-micro text-muted-foreground">{t("columns.distance")}</span>
          <span className="pb-1 text-right text-micro text-muted-foreground">{t("columns.hr")}</span>
          {descents.map(({ segment, index }) => (
            <Row
              key={index}
              descent={segment}
              fastest={several && index === fastest?.index}
              longest={several && index === longest?.index}
              selected={selected === index}
              onSelect={() => toggle(index)}
            />
          ))}
        </div>
      </section>
    </>
  );
}
