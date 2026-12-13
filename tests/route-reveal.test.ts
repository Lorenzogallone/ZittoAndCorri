import { test } from "node:test";
import assert from "node:assert/strict";
import { alongFractions, CLEAR, cubicBezier, partsRamp, pointAlong, revealUpTo } from "../lib/route-reveal.ts";

// Four points on the equator, one every 0.01° of longitude, 10 s apart.
const line = [0, 1, 2, 3].map((i) => ({ t: i * 10, lat: 0, lon: i * 0.01 }));

test("the share of the route grows from 0 to 1 with the distance", () => {
  const along = alongFractions(line);
  assert.equal(along[0], 0);
  assert.equal(along[3], 1);
  assert.ok(Math.abs(along[1] - 1 / 3) < 1e-9);
  // A track that never moves has no share to give.
  assert.deepEqual(alongFractions([line[0], line[0]]), [0, 0]);
});

test("the dot sits between the two points around its share", () => {
  const along = alongFractions(line);
  assert.deepEqual(pointAlong(line, along, 0), [0, 0]);
  assert.deepEqual(pointAlong(line, along, 1), [0.03, 0]);
  const [lon, lat] = pointAlong(line, along, 0.5);
  assert.ok(Math.abs(lon - 0.015) < 1e-9);
  assert.equal(lat, 0);
});

test("segments keep their colour up to the next one, nothing outside them", () => {
  const along = alongFractions(line);
  const ramp = partsRamp(line, along, [
    { start: 0, end: 10, color: "blue" },
    { start: 10, end: 20, color: "red" },
  ])!;
  assert.deepEqual(ramp.slice(0, 3), ["step", ["line-progress"], CLEAR]);
  assert.deepEqual(ramp.slice(3, 5), [0, "blue"]);
  assert.equal(ramp[6], "red");
  // The last segment ends before the track does: the rest stays uncoloured.
  assert.equal(ramp[8], CLEAR);
  assert.ok((ramp[7] as number) > (ramp[5] as number));
  // Segments outside the track give no colours at all.
  assert.equal(partsRamp(line, along, [{ start: 100, end: 200, color: "blue" }]), null);
});

test("stops never go backwards, even with segments on the same point", () => {
  const along = alongFractions(line);
  const ramp = partsRamp(line, along, [
    { start: 0, end: 4, color: "blue" },
    { start: 2, end: 30, color: "red" },
  ])!;
  const stops = ramp.slice(3).filter((_, i) => i % 2 === 0) as number[];
  for (let i = 1; i < stops.length; i++) assert.ok(stops[i] > stops[i - 1]);
});

test("the reveal hides everything beyond the share", () => {
  assert.deepEqual(revealUpTo("red", 0.4), ["case", ["<=", ["line-progress"], 0.4], "red", CLEAR]);
  assert.equal((revealUpTo("red", 4)[1] as unknown[])[2], 1);
});

test("the easing matches the ends and the shape of the CSS curve", () => {
  const ease = cubicBezier(0.45, 0.05, 0.25, 1);
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  assert.ok(ease(0.1) < 0.1);
  assert.ok(ease(0.6) > 0.6);
  const linear = cubicBezier(0.25, 0.25, 0.75, 0.75);
  assert.ok(Math.abs(linear(0.37) - 0.37) < 1e-3);
});
