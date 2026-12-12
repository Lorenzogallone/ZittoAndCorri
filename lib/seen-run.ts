// "Run just done" card on the home: it shows the latest activity of the last
// 24 hours until the athlete opens it (or closes the card). The id of the
// last activity seen is kept in a cookie, read by the home on the server.

export const SEEN_RUN_COOKIE = "zc_seen_run";

/** How long a run counts as "just done". */
export const RECENT_RUN_HOURS = 24;

/** Client only: remembers that the activity has been seen. */
export function markRunSeen(activityId: string) {
  document.cookie = `${SEEN_RUN_COOKIE}=${encodeURIComponent(activityId)}; path=/; max-age=${60 * 60 * 24 * 7}; samesite=lax`;
}

/** Earliest start of a run that still counts as "just done" (ISO). */
export function recentRunSince(now = Date.now()): string {
  return new Date(now - RECENT_RUN_HOURS * 3_600_000).toISOString();
}
