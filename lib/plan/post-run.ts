// When the analysis of a run may propose plan changes. Pure module
// (tests/plan-horizon.test.ts).

import { addDays } from "../local-date.ts";

/** A run older than this does not change the coming days any more. */
export const POST_RUN_MAX_AGE_DAYS = 2;

export function postRunProposalAllowed(input: {
  /** Day of the run (Europe/Rome). */
  runDay: string;
  today: string;
  /** A later run exists: the plan has already moved on. */
  laterRun: boolean;
  /** Status of the proposal already made for this run, null if none. */
  previousStatus: string | null;
}): boolean {
  if (input.runDay < addDays(input.today, -POST_RUN_MAX_AGE_DAYS)) return false;
  if (input.laterRun) return false;
  // Already applied or rejected: a re-analysis does not reopen it.
  if (input.previousStatus === "applied" || input.previousStatus === "rejected") return false;
  return true;
}
