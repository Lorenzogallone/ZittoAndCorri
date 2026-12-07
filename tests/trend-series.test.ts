import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTrendSeries, thin, valueAt } from "../lib/metrics/trend-series.ts";

test("trend series: smoothed at full resolution, then thinned keeping the end", () => {
  // Cadence in steps of 2 spm every second: 170/172 alternating every 5 s.
  const cadence = Array.from({ length: 3600 }, (_, t) => ({ t, v: Math.floor(t / 5) % 2 ? 172 : 170 }));
  const trend = buildTrendSeries({ cadence });
  assert.ok(trend.cadence!.length <= 361);
  assert.equal(trend.cadence!.at(-1)!.t, 3599);
  // The 60 s window removes the stairs: every point sits near 171.
  const inner = trend.cadence!.slice(2, -2);
  assert.ok(inner.every((p) => Math.abs(p.v - 171) < 0.5));
  assert.equal(trend.hr, null);
  assert.equal(trend.pace, null);
});

test("trend series: hr, elevation without gaps and distance are mapped to {t, v}", () => {
  const trend = buildTrendSeries({
    hr: [{ t: 0, bpm: 120 }, { t: 1, bpm: 122 }, { t: 2, bpm: 124 }],
    elevation: [{ t: 0, ele: 10 }, { t: 1 }, { t: 2, ele: 12 }],
    distance: [{ t: 0, d: 0 }, { t: 10, d: 30 }],
  });
  assert.equal(trend.hr!.length, 3);
  assert.deepEqual(trend.elevation!.map((p) => p.t), [0, 2]);
  assert.deepEqual(trend.distance, [{ t: 0, v: 0 }, { t: 10, v: 30 }]);
});

test("valueAt interpolates inside the series and is null outside", () => {
  const points = [{ t: 0, v: 0 }, { t: 100, v: 300 }, { t: 200, v: 700 }];
  assert.equal(valueAt(points, 50), 150);
  assert.equal(valueAt(points, 150), 500);
  assert.equal(valueAt(points, 200), 700);
  assert.equal(valueAt(points, 201), null);
  assert.equal(thin([1, 2, 3], 5).length, 3);
});

import { despike, realTime } from "../lib/metrics/trend-series.ts";
import { paceTargets } from "../lib/metrics/pace-targets.ts";

const steady = (seconds: number, pace = 360) => Array.from({ length: seconds }, (_, t) => ({ t, v: pace }));

test("despike: a short GPS spike goes, a sustained slowdown stays", () => {
  const points = steady(600);
  for (let t = 100; t <= 104; t++) points[t].v = 430; // 5 s spike
  for (let t = 300; t <= 340; t++) points[t].v = 430; // 40 s real slowdown
  const out = despike(points);
  assert.ok(out.slice(100, 105).every((p) => p.v === 360));
  assert.ok(out.slice(305, 336).every((p) => p.v === 430));
  // The input is not modified.
  assert.equal(points[100].v, 430);
});

test("despike: nothing is touched near a watch pause or a gap in the line", () => {
  const points = steady(600);
  for (let t = 200; t <= 203; t++) points[t].v = 450; // slowing down to stop, 10 s before the pause
  const withPause = despike(points, [{ t: 212 }]);
  assert.ok(withPause.slice(200, 204).every((p) => p.v === 450));
  // Walking: points missing (gap), the slow points next to it stay.
  const gapped = steady(600).filter((p) => p.t < 400 || p.t > 430);
  const after = gapped.findIndex((p) => p.t === 431);
  for (let i = after; i < after + 4; i++) gapped[i].v = 470;
  const out = despike(gapped);
  assert.ok(out.slice(after, after + 4).every((p) => p.v === 470));
});

test("moving time back to the clock: pauses before the instant are added", () => {
  const pauses = [{ t: 100, s: 30 }, { t: 500, s: 10 }];
  assert.equal(realTime(50, pauses), 50);
  assert.equal(realTime(200, pauses), 230);
  assert.equal(realTime(600, pauses), 640);
});

test("pace targets: on the repeats, on the whole run, or nowhere if they can't be placed", () => {
  const step = (kind: "work" | "steady" | "recovery", min: number | null, max: number | null) => ({
    kind, label: "", completion_type: "distance" as const, completion_value: 1000, pace_min_s_km: min, pace_max_s_km: max, hr_min_bpm: null, hr_max_bpm: null,
  });
  const segments = [
    { kind: "warmup", movingStart: 0, movingEnd: 600 },
    { kind: "work", movingStart: 600, movingEnd: 840 },
    { kind: "recovery", movingStart: 840, movingEnd: 960 },
    { kind: "work", movingStart: 960, movingEnd: 1200 },
  ];
  const reps = paceTargets([step("work", 230, 240), step("recovery", null, null), step("work", 225, 235)], segments, { start: 0, end: 1500 });
  assert.deepEqual(reps, [
    { from: 600, to: 840, min: 230, max: 240 },
    { from: 960, to: 1200, min: 225, max: 235 },
  ]);
  assert.deepEqual(paceTargets([step("steady", 350, 370)], [], { start: 0, end: 3000 }), [{ from: 0, to: 3000, min: 350, max: 370 }]);
  // Progression with different paces and no repeats: not placed.
  assert.deepEqual(paceTargets([step("steady", 350, 370), step("steady", 320, 330)], [], { start: 0, end: 3000 }), []);
});

test("pace from GPS points only is smoothed more than pace from the watch distance", () => {
  // ±20 s/km wobble with a 40 s period, typical of GPS-only pace.
  const pace = Array.from({ length: 1200 }, (_, t) => ({ t, v: 360 + 20 * Math.sin((2 * Math.PI * t) / 40) }));
  const spread = (points: Array<{ v: number }>) => Math.max(...points.map((p) => p.v)) - Math.min(...points.map((p) => p.v));
  const watch = buildTrendSeries({ pace }).pace!.slice(5, -5);
  const gps = buildTrendSeries({ pace, paceFromGps: true }).pace!.slice(5, -5);
  assert.ok(spread(gps) < spread(watch));
});
