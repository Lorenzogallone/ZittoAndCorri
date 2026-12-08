import assert from "node:assert/strict";
import test from "node:test";
import { axisRange, clampWindow, smoothSeries, windowTicks, zoomWindow } from "../lib/chart-scale.ts";

test("elevation on flat ground gets at least the minimum vertical range", () => {
  const { min, max } = axisRange([4.8, 16, 27.6], { minSpan: 50, minPad: 5 });
  assert.ok(max - min >= 50 - 1e-9);
  assert.ok(min < 4.8 && max > 27.6);
});

test("a hilly run keeps its own range", () => {
  const { min, max } = axisRange([100, 400], { minSpan: 50, minPad: 5 });
  assert.equal(Math.round(max - min), 372);
});

test("the moving average removes spikes but keeps the trend", () => {
  const points = Array.from({ length: 60 }, (_, t) => ({ t, v: t < 30 ? 10 : 20 }));
  points[10] = { t: 10, v: 40 };
  const out = smoothSeries(points, 20);
  assert.equal(out.length, points.length);
  assert.ok(out[10].v < 13);
  assert.ok(Math.abs(out[59].v - 20) < 1e-9);
});

test("zoom keeps the time under the finger in place", () => {
  const view = zoomWindow({ from: 0, to: 2400 }, 600, 0.5, 0, 2400, 60);
  assert.deepEqual(view, { from: 300, to: 1500 });
  // 600 s was at 25% of the window and stays at 25%.
  assert.equal((600 - view.from) / (view.to - view.from), 0.25);
});

test("zoom stops at a minute and never leaves the run", () => {
  assert.deepEqual(zoomWindow({ from: 1000, to: 1100 }, 1050, 0.1, 0, 2400, 60), { from: 1020, to: 1080 });
  assert.deepEqual(zoomWindow({ from: 0, to: 1200 }, 1200, 4, 0, 2400, 60), { from: 0, to: 2400 });
  assert.deepEqual(clampWindow({ from: 2000, to: 2600 }, 0, 2400, 60), { from: 1800, to: 2400 });
  assert.deepEqual(clampWindow({ from: -100, to: 200 }, 0, 2400, 60), { from: 0, to: 300 });
});

test("grid lines on round minutes inside the window", () => {
  assert.deepEqual(windowTicks({ from: 0, to: 2482 }, 0), [600, 1200, 1800, 2400]);
  assert.deepEqual(windowTicks({ from: 790, to: 1390 }, 0), [840, 960, 1080, 1200, 1320]);
  assert.deepEqual(windowTicks({ from: 100, to: 340 }, 0), [120, 180, 240, 300]);
});
