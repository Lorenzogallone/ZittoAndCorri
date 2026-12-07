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
