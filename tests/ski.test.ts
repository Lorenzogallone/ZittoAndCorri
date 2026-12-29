import assert from "node:assert/strict";
import test from "node:test";
import { analyzeSki, analyzeSkiActivity, isNordic, isWrongSkiTitle, skiForPrompt, skiTotals, skiTrack, speedSeries } from "../lib/metrics/ski.ts";
import { thinPeaks } from "../lib/metrics/trend-series.ts";

type Leg = { seconds: number; /** m/s along the ground track */ speed: number; /** m/s, up is positive */ climb: number };

/** One point per second, heading north, made of legs. */
function day(legs: Leg[], start = 2000) {
  const gps = [{ t: 0, lat: 45, lon: 7, ele: start }];
  const distance = [{ t: 0, d: 0 }];
  const hr = [{ t: 0, bpm: 90 }];
  for (const leg of legs) {
    for (let i = 0; i < leg.seconds; i++) {
      const last = gps[gps.length - 1];
      gps.push({ t: last.t + 1, lat: last.lat + leg.speed / 111_195, lon: 7, ele: last.ele + leg.climb });
      distance.push({ t: last.t + 1, d: distance[distance.length - 1].d + leg.speed });
      hr.push({ t: last.t + 1, bpm: leg.climb < 0 ? 130 : 90 });
    }
  }
  return { gps, distance, hr };
}

const LIFT: Leg = { seconds: 300, speed: 4, climb: 1.2 };
const QUEUE: Leg = { seconds: 120, speed: 0, climb: 0 };
const RUN: Leg = { seconds: 180, speed: 11, climb: -2 };
const close = (actual: number, expected: number, tolerance: number) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} non vicino a ${expected}`);

test("ski: descents and lifts are told apart, lifts stay out of the skied distance", () => {
  const ski = analyzeSki(day([QUEUE, LIFT, RUN, QUEUE, LIFT, RUN, QUEUE]))!;
  assert.deepEqual(ski.segments.map((s) => s.kind), ["lift", "descent", "lift", "descent"]);
  assert.deepEqual(ski.segments.map((s) => s.number), [null, 1, null, 2]);
  close(ski.summary.descent_distance_m, 2 * 180 * 11, 150);
  close(ski.summary.descent_vertical_m, 720, 30);
  close(ski.summary.max_kmh, 39.6, 0.2);
  close(ski.summary.stopped_time_s, 360, 60);
  assert.equal(ski.summary.climb_vertical_m, 0);
  assert.ok(ski.segments[1].avg_hr! > 125);
});

test("ski: a stop halfway down keeps one descent and stays out of its speed", () => {
  const ski = analyzeSki(day([LIFT, RUN, QUEUE, RUN]))!;
  assert.equal(ski.summary.descents, 1);
  close(ski.summary.avg_kmh, 39.6, 1.5);
});

test("ski: altimeter drift during lunch doesn't stretch the lift that follows", () => {
  const ski = analyzeSki(day([LIFT, RUN, { seconds: 2400, speed: 0.05, climb: 0.015 }, LIFT, RUN]))!;
  assert.equal(ski.summary.lifts, 2);
  close(ski.summary.lift_time_s, 600, 60);
});

test("ski: climbing on skins is effort, not a lift", () => {
  const ski = analyzeSki(day([{ seconds: 3600, speed: 0.9, climb: 0.18 }, RUN, RUN]))!;
  assert.equal(ski.summary.lifts, 0);
  close(ski.summary.climb_vertical_m, 648, 25);
  assert.match(skiForPrompt(ski.summary)!, /proprie gambe: 6\d\d m/);
});

test("ski: a GPS glitch is not the top speed", () => {
  const { gps } = day([LIFT, RUN]);
  gps[400] = { ...gps[400], lat: gps[400].lat + 0.02 };
  close(analyzeSki({ gps })!.summary.max_kmh, 39.6, 1);
});

test("ski: nothing to say without altitude or without a descent", () => {
  const flat = day([{ seconds: 900, speed: 3, climb: 0 }]);
  assert.equal(analyzeSki(flat), null);
  assert.equal(analyzeSki({ ...flat, gps: flat.gps.map(({ t, lat, lon }) => ({ t, lat, lon })) }), null);
  assert.equal(analyzeSki({}), null);
});

test("ski: speed series and titles", () => {
  const speeds = speedSeries(day([RUN]).distance);
  close(speeds[90].v, 39.6, 0.01);
  assert.ok(isNordic("crossCountrySkiing / skateSkiing") && isNordic("Sci di fondo") && !isNordic("alpineSkiing / backcountry"));
  assert.ok(isWrongSkiTitle("alpineSkiing / backcountry") && isWrongSkiTitle("Morning Sci di fondo") && !isWrongSkiTitle("Montgenèvre"));
});

test("ski: chart and table agree on the top speed when the watch samples unevenly", () => {
  const { gps, hr } = day([LIFT, RUN, LIFT, RUN]);
  // Points 1 to 7 seconds apart.
  const uneven = gps.filter((p) => [0, 1, 4, 11].includes(p.t % 13));
  const top = Math.max(...speedSeries(skiTrack(uneven)).map((p) => p.v));
  close(top, analyzeSki({ gps: uneven, hr })!.summary.max_kmh, 0.1);
});

test("ski: a nordic title doesn't hide a day on the lifts, real nordic stays out", () => {
  assert.equal(analyzeSkiActivity(day([LIFT, RUN, LIFT, RUN]), "Morning Sci di fondo")?.summary.lifts, 2);
  // Skating: fast uphill on a gentle climb, then down.
  const skate = day([{ seconds: 900, speed: 3, climb: 0.2 }, { seconds: 300, speed: 7, climb: -0.6 }]);
  assert.ok(analyzeSki(skate));
  assert.equal(analyzeSkiActivity(skate, "crossCountrySkiing / skateSkiing"), null);
});

test("ski: a file distance that stalls and leaps doesn't shorten the descents", () => {
  const { gps, distance, hr } = day([LIFT, RUN, LIFT, RUN]);
  const stalling = distance.map((p) => ({ t: p.t, d: distance[p.t - (p.t % 10)].d }));
  const streams = { gps, distance: stalling, hr };
  const { summary } = analyzeSki(streams)!;
  close(summary.descent_distance_m, 2 * 180 * 11, 100);
  close(summary.max_kmh, 39.6, 0.2);
});

test("ski: a GPS leap on the lift is not a speed", () => {
  const { gps, hr } = day([LIFT, RUN]);
  const leaped = gps.map((p) => ({ ...p, lat: p.lat + (p.t > 150 ? 500 / 111_195 : 0) }));
  close(analyzeSki({ gps: leaped, hr })!.segments[0].max_kmh, 14.4, 0.1);
  close(Math.max(...speedSeries(skiTrack(leaped)).map((p) => p.v)), 39.6, 0.2);
});

test("ski: recomputed totals replace the old ones, not the athlete's edits", () => {
  const summary = analyzeSki(day([LIFT, RUN, LIFT, RUN]))!.summary;
  const old = { ...summary, version: 1, descent_distance_m: 900 };
  const fresh = { distance_m: summary.descent_distance_m, elevation_gain_m: 0 };
  assert.deepEqual(skiTotals(summary, { ski: null, distance_m: 66_608, elevation_gain_m: 7000 }), fresh);
  assert.deepEqual(skiTotals(summary, { ski: old, distance_m: 900, elevation_gain_m: 0 }), fresh);
  assert.deepEqual(skiTotals(summary, { ski: old, distance_m: 40_000, elevation_gain_m: 300 }), {});
  assert.deepEqual(skiTotals({ ...summary, lifts: 0 }, { ski: null, distance_m: 5000, elevation_gain_m: 700 }), {});
});

test("ski: thinning the speed for the chart keeps the peak", () => {
  const points = Array.from({ length: 5000 }, (_, t) => ({ t, v: t === 3331 ? 77 : 20 }));
  const out = thinPeaks(points, 1000);
  assert.ok(out.length <= 1000);
  assert.equal(Math.max(...out.map((p) => p.v)), 77);
});
