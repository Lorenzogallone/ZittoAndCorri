import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  calendarEnd,
  detailEnd,
  expansionChunks,
  PLAN_CHUNK_DAYS,
  PLAN_MAX_CHUNKS,
  planLimit,
  restDaysInRanges,
} from "../lib/plan/horizon.ts";
import { postRunProposalAllowed } from "../lib/plan/post-run.ts";
import { changesByWeek, planProposalDiff } from "../lib/plan/proposal-diff.ts";
import { planCalendar } from "../lib/ai/plan-calendar.ts";
import { workoutDiscardReason } from "../lib/plan/proposal-notes.ts";

const TODAY = "2026-12-07"; // Monday
const source = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const week = (week_start: string) => ({ week_start, focus: "Costruzione", sessions: "mar easy 8 km; dom lungo 18 km" });
const easy = (date: string) => ({
  date,
  type: "easy" as const,
  target_distance_m: 8000,
  target_duration_s: null,
  workout_steps: [{ kind: "steady" as const, label: "Facile", completion_type: "distance" as const, completion_value: 8000, pace_min_s_km: null, pace_max_s_km: null, hr_min_bpm: null, hr_max_bpm: null }],
});

// ── No fixed horizon ──────────────────────────────────────────────────────

test("the plan horizon is a year, not four weeks", () => {
  assert.equal(planLimit(TODAY), "2027-12-06");
  assert.equal(detailEnd(TODAY), "2027-01-03");
  // A session 16 weeks ahead is valid; one past the year is not.
  const types = ["easy", "long"];
  assert.equal(workoutDiscardReason({ date: "2027-03-28", type: "long" }, TODAY, planLimit(TODAY), types, 1), null);
  assert.equal(workoutDiscardReason({ date: "2027-12-07", type: "easy" }, TODAY, planLimit(TODAY), types, 1), "out_of_window");
});

test("the coach sees the calendar up to the last planned session", () => {
  assert.equal(calendarEnd(TODAY, []), "2027-01-03");
  assert.equal(calendarEnd(TODAY, ["2026-12-10", "2027-03-28"]), "2027-03-28");
  // Beyond the year it stops at the bound.
  assert.equal(calendarEnd(TODAY, ["2028-02-01"]), "2027-01-03");
});

test("after four weeks the calendar lists only days with something", () => {
  const days = planCalendar({
    today: TODAY,
    from: TODAY,
    to: "2027-02-28",
    compactAfter: detailEnd(TODAY),
    workouts: [
      { date: "2026-12-09", type: "easy", status: "planned", target_distance_m: 8000, target_duration_s: null },
      { date: "2027-02-14", type: "long", status: "planned", target_distance_m: 24000, target_duration_s: null },
    ],
    activities: [],
  });
  assert.equal(days.filter((day) => day.date <= detailEnd(TODAY)).length, 28);
  assert.deepEqual(days.filter((day) => day.date > detailEnd(TODAY)).map((day) => day.date), ["2027-02-14"]);
  assert.equal(days.at(-1)?.week, "tra 9 settimane");
});

test("a proposal 16 weeks ahead is not cut by the diff", () => {
  const diff = planProposalDiff({
    today: TODAY,
    windowEnd: planLimit(TODAY),
    existing: [],
    activityDates: new Set(),
    proposed: [easy("2026-12-09"), easy("2027-03-25")],
    removeDates: [],
  });
  assert.deepEqual(diff.touched, ["2026-12-09", "2027-03-25"]);
  assert.deepEqual(diff.locked, []);
});

// ── Long plans: outline expanded in chunks ────────────────────────────────

test("the outline is expanded after the detailed weeks, two weeks per call", () => {
  const outline = ["2027-01-04", "2027-01-11", "2027-01-18", "2027-01-25", "2027-02-01"].map(week);
  const { chunks, droppedFrom } = expansionChunks({ today: TODAY, outline, detailedDates: ["2026-12-09", "2027-01-03"] });
  assert.equal(droppedFrom, null);
  assert.deepEqual(chunks.map((chunk) => [chunk.from, chunk.to]), [
    ["2027-01-04", "2027-01-17"],
    ["2027-01-18", "2027-01-31"],
    ["2027-02-01", "2027-02-07"],
  ]);
  assert.deepEqual(chunks[0].weeks.map((w) => w.week_start), ["2027-01-04", "2027-01-11"]);
  assert.equal(PLAN_CHUNK_DAYS, 14);
});

test("outline weeks already detailed are not expanded twice", () => {
  // The model detailed up to 2027-01-10 and also outlined the week of 4 January.
  const outline = ["2027-01-04", "2027-01-11"].map(week);
  const { chunks } = expansionChunks({ today: TODAY, outline, detailedDates: ["2027-01-10"] });
  assert.deepEqual(chunks.map((chunk) => [chunk.from, chunk.to]), [["2027-01-11", "2027-01-17"]]);
  assert.deepEqual(chunks[0].weeks.map((w) => w.week_start), ["2027-01-11"]);
  // Not a Monday, duplicated, beyond the year: normalized or dropped.
  const odd = expansionChunks({ today: TODAY, outline: [week("2027-01-13"), week("2027-01-11"), week("2028-06-05"), week("nope")], detailedDates: [] });
  assert.deepEqual(odd.chunks.map((chunk) => [chunk.from, chunk.to]), [["2027-01-11", "2027-01-17"]]);
});

test("outline weeks right after a short detailed part are expanded, not lost", () => {
  // Three weeks detailed, outline from the fourth: it starts the next day.
  const short = expansionChunks({ today: TODAY, outline: ["2026-12-28", "2027-01-04"].map(week), detailedDates: ["2026-12-27"] });
  assert.deepEqual(short.chunks.map((chunk) => [chunk.from, chunk.to]), [["2026-12-28", "2027-01-10"]]);
  // Only an outline: from today.
  const only = expansionChunks({ today: TODAY, outline: [week("2026-12-07")], detailedDates: [] });
  assert.deepEqual(only.chunks.map((chunk) => [chunk.from, chunk.to]), [["2026-12-07", "2026-12-13"]]);
});

test("a very long outline stops at the chunk limit and says from when", () => {
  const outline = Array.from({ length: 40 }, (_, i) => week(new Date(Date.parse("2027-01-04T12:00:00Z") + i * 7 * 86_400_000).toISOString().slice(0, 10)));
  const { chunks, droppedFrom } = expansionChunks({ today: TODAY, outline, detailedDates: [] });
  assert.equal(chunks.length, PLAN_MAX_CHUNKS);
  assert.equal(droppedFrom, "2027-06-21");
  assert.equal(chunks.at(-1)?.to, "2027-06-20");
});

test("days of an expanded week without sessions become rest", () => {
  const rest = restDaysInRanges(
    [{ from: "2027-01-04", to: "2027-01-17" }],
    ["2027-01-05", "2027-01-07", "2027-01-20", "2026-12-20"],
    ["2027-01-05"],
  );
  assert.deepEqual(rest, ["2027-01-07"]);
});

test("a long proposal is shown week by week", () => {
  const groups = changesByWeek([{ date: "2027-01-12" }, { date: "2026-12-09" }, { date: "2027-01-10" }, { date: "2026-12-13" }]);
  assert.deepEqual(groups.map((g) => [g.week, g.changes.map((c) => c.date)]), [
    ["2026-12-07", ["2026-12-09", "2026-12-13"]],
    ["2027-01-04", ["2027-01-10"]],
    ["2027-01-11", ["2027-01-12"]],
  ]);
});

// ── Proposals after a run ─────────────────────────────────────────────────

test("the analysis proposes plan changes only for the latest recent run", () => {
  const base = { runDay: TODAY, today: TODAY, laterRun: false, previousStatus: null };
  assert.equal(postRunProposalAllowed(base), true);
  assert.equal(postRunProposalAllowed({ ...base, runDay: "2026-12-05" }), true);
  assert.equal(postRunProposalAllowed({ ...base, runDay: "2026-12-04" }), false);
  assert.equal(postRunProposalAllowed({ ...base, laterRun: true }), false);
  // A re-analysis replaces a pending proposal but never reopens a decided one.
  assert.equal(postRunProposalAllowed({ ...base, previousStatus: "pending" }), true);
  assert.equal(postRunProposalAllowed({ ...base, previousStatus: "applied" }), false);
  assert.equal(postRunProposalAllowed({ ...base, previousStatus: "rejected" }), false);
});

test("chat and analysis share the same plan-change rules and proposal path", () => {
  const prompt = source("../lib/ai/prompt.ts");
  assert.doesNotMatch(prompt, /27 giorni successivi/);
  assert.match(prompt, /Non c'è un orizzonte fisso/);
  assert.match(prompt, /plan_outline/);
  // Plan rules and methodology only when the run may change the plan.
  assert.match(prompt, /allowPlanChanges \? `\$\{EVALUATION_PLAN_RULES\}\\n\\n\$\{COACH_METHODOLOGY\}/);
  assert.match(prompt, /Di norma NON proponi modifiche/);
  // Both the evaluation rules and the chat include the shared rules.
  assert.equal(prompt.match(/ {2,4}PLAN_EDIT_RULES,/g)?.length, 2);

  const chat = source("../app/coach/actions.ts");
  const evaluation = source("../lib/ai/evaluate-activity.ts");
  assert.doesNotMatch(chat, /PROPOSAL_WINDOW_DAYS|cleanWorkout/);
  for (const file of [chat, evaluation]) {
    assert.match(file, /prepareCoachProposal\(/);
    assert.match(file, /saveCoachProposal\(/);
  }
  assert.match(evaluation, /eligibility\.allowed \? evaluationWithPlanSchema : evaluationSchema/);
  assert.match(evaluation, /kind: "plan_proposal"/);
});
