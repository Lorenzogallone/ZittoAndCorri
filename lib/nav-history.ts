// What the app remembers about where the user has just been: the page before
// this one (so «back» can really go back) and how far each page was scrolled
// (so a list reopens where it was left). Module state, lost on a full reload.

let previous: string | null = null;

/** Called on every route change with the path being left. */
export function setPreviousPath(path: string | null): void {
  previous = path;
}

/** Path of the page shown just before the current one, if known. */
export function previousPath(): string | null {
  return previous;
}

const positions = new Map<string, number>();
let restore: { path: string; until: number } | null = null;

/** Remembers how far the page at `path` is scrolled. */
export function rememberScroll(path: string, top: number): void {
  positions.set(path, top);
}

/** Going back to `path`: its next render should reopen at the remembered offset. */
export function requestScrollRestore(path: string): void {
  restore = positions.has(path) ? { path, until: Date.now() + 4000 } : null;
}

/** Offset to reopen `path` at, or null when no restore is pending for it. */
export function pendingScroll(path: string): number | null {
  if (!restore || restore.path !== path || Date.now() > restore.until) return null;
  return positions.get(path) ?? null;
}

export function scrollRestored(): void {
  restore = null;
}

let pushedFrom: string | null = null;

/**
 * Path the current history entry was pushed from, or null when it was reached
 * another way (back/forward, a replace, a reload). Only then is «back» known
 * to lead to that path.
 */
export function setPushedFrom(path: string | null): void {
  pushedFrom = path;
}

export function pushedFromPath(): string | null {
  return pushedFrom;
}

let leaving: string | null = null;

/** The app itself is going back in history, away from `path` (see BackButton). */
export function expectPop(path: string): void {
  leaving = path;
}

/** Path the app is going back from, once; null when the back comes from the system. */
export function takeExpectedPop(): string | null {
  const path = leaving;
  leaving = null;
  return path;
}
