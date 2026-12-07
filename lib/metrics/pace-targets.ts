// The planned session's target pace placed on the run, for the «Andamento» chart.
// Pure functions.

import type { WorkoutStepInput } from "../types.ts";
import { stepsToCheck } from "./pace-check.ts";

/** Target pace of the planned session over a stretch of moving time (s/km). */
export interface PaceTarget {
  from: number;
  to: number;
  min: number | null;
  max: number | null;
}

/**
 * Target pace of the planned session placed on the run: one range per repeat
 * (i-th fast step on the i-th detected repeat), or one range for the whole
 * run when the continuous parts share it. Nothing when it can't be placed
 * honestly (a progression with different paces and no repeats to anchor it).
 */
export function paceTargets(
  steps: WorkoutStepInput[],
  segments: Array<{ kind: string; movingStart: number; movingEnd: number }>,
  run: { start: number; end: number },
): PaceTarget[] {
  const checked = stepsToCheck(steps);
  if (!checked.length) return [];
  const range = (step: WorkoutStepInput) => ({ min: step.pace_min_s_km, max: step.pace_max_s_km });
  if (checked[0].kind === "work") {
    const repeats = segments.filter((segment) => segment.kind === "work");
    return repeats.map((segment, i) => ({
      from: segment.movingStart,
      to: segment.movingEnd,
      ...range(checked[Math.min(i, checked.length - 1)]),
    }));
  }
  const same = checked.every((step) => step.pace_min_s_km === checked[0].pace_min_s_km && step.pace_max_s_km === checked[0].pace_max_s_km);
  return same ? [{ from: run.start, to: run.end, ...range(checked[0]) }] : [];
}
