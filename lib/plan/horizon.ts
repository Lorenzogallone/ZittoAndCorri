// How far ahead the coach plans. There is no fixed horizon: the coach decides
// (ten days, or sixteen weeks up to a race). Two safeguards remain:
// - a hard bound of one year from today (same as the intervals.icu publish);
// - one model call holds about four weeks of detailed sessions (≈500 output
//   tokens per session, measured on the saved proposals, and the chat has
//   270 s). Beyond that the coach writes a weekly outline and the app expands
//   it into detailed sessions with parallel calls of two weeks each (≈5K
//   tokens: they fit the time left even on slow models).
// Pure module (tests/plan-horizon.test.ts).

import { addDays, mondayOf } from "../local-date.ts";

/** Hard bound: no session more than a year from today. */
export const PLAN_MAX_DAYS = 365;
/** Days of detailed sessions in one model reply (today included). */
export const PLAN_DETAIL_DAYS = 28;
/** Days expanded by each extra call. */
export const PLAN_CHUNK_DAYS = 14;
/** Extra calls at most, run in parallel: 4 + 12×2 weeks ≈ seven months of detail. */
export const PLAN_MAX_CHUNKS = 12;
/** Calendar day by day for the coach up to here; further on only days with something. */
export const CALENDAR_FULL_DAYS = 28;

/** One week of a long plan, outlined by the coach and expanded by the app. */
export interface OutlineWeek {
  /** Monday of the week (YYYY-MM-DD). */
  week_start: string;
  /** Phase and goal of the week (e.g. "Costruzione, settimana di carico 2/3"). */
  focus: string;
  /** Sessions in short (e.g. "mar easy 8 km; gio 6×1000 a passo 10 km; dom lungo 20 km"). */
  sessions: string;
}

export interface ExpansionChunk {
  from: string;
  to: string;
  weeks: OutlineWeek[];
}

/** Last day the coach can plan. */
export const planLimit = (today: string) => addDays(today, PLAN_MAX_DAYS - 1);

/** Last day of the detailed part of one reply. */
export const detailEnd = (today: string) => addDays(today, PLAN_DETAIL_DAYS - 1);

/**
 * Last day of the calendar shown to the coach: at least four weeks, and up to
 * the last planned session so it can see (and change) a long plan.
 */
export function calendarEnd(today: string, plannedDates: string[]): string {
  const limit = planLimit(today);
  const last = plannedDates.filter((date) => date <= limit).sort().at(-1);
  const minimum = addDays(today, CALENDAR_FULL_DAYS - 1);
  return last && last > minimum ? last : minimum;
}

/**
 * Ranges to expand from the outline, in chunks of PLAN_CHUNK_DAYS. They start
 * the day after the last detailed session (today without any) and end with the
 * last outlined week, within the year.
 * `dropped` = outlined weeks beyond what the chunks can hold.
 */
export function expansionChunks(input: {
  today: string;
  outline: OutlineWeek[];
  /** Dates of the detailed sessions already in the reply. */
  detailedDates: string[];
}): { chunks: ExpansionChunk[]; droppedFrom: string | null } {
  const limit = planLimit(input.today);
  // Right after the last detailed session (today if there is none): an outline
  // that starts earlier than the 28 days is expanded from there, never lost.
  const lastDetailed = [...input.detailedDates].sort().at(-1);
  const firstFree = lastDetailed && lastDetailed >= input.today ? addDays(lastDetailed, 1) : input.today;
  const weeks = [...new Map(
    input.outline
      .filter((week) => /^\d{4}-\d{2}-\d{2}$/.test(week.week_start))
      .map((week) => ({ ...week, week_start: mondayOf(week.week_start) }))
      .filter((week) => addDays(week.week_start, 6) >= firstFree && week.week_start <= limit)
      .map((week) => [week.week_start, week] as const),
  ).values()].sort((a, b) => a.week_start.localeCompare(b.week_start));
  if (!weeks.length) return { chunks: [], droppedFrom: null };
  const end = [addDays(weeks.at(-1)!.week_start, 6), limit].sort()[0];
  const chunks: ExpansionChunk[] = [];
  // From the first outlined day: days with no outline are never invented.
  let from = [firstFree, weeks[0].week_start].sort()[1];
  while (from <= end && chunks.length < PLAN_MAX_CHUNKS) {
    const to = [addDays(from, PLAN_CHUNK_DAYS - 1), end].sort()[0];
    const inChunk = weeks.filter((week) => week.week_start <= to && addDays(week.week_start, 6) >= from);
    if (inChunk.length) chunks.push({ from, to, weeks: inChunk });
    from = addDays(to, 1);
  }
  return { chunks, droppedFrom: from <= end ? from : null };
}

/**
 * Days of an expanded range that end up without sessions but have some on the
 * calendar: an outlined week is planned whole, so they become rest days.
 */
export function restDaysInRanges(
  ranges: Array<{ from: string; to: string }>,
  plannedDates: string[],
  expandedDates: string[],
): string[] {
  const expanded = new Set(expandedDates);
  return [...new Set(plannedDates)]
    .filter((date) => !expanded.has(date) && ranges.some((range) => date >= range.from && date <= range.to))
    .sort();
}
