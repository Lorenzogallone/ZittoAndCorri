// Direction of a navigation, read from the two paths alone: it decides which
// page transition plays (push, pop, tab change or a plain cross-fade).
// Pure functions.

/** The four tabs, in the order they sit in the tab bar. */
const TABS = ["", "activities", "plan", "profile"] as const;

/** Sections reached from a tab that do not share its path. */
const UNDER_TAB: Record<string, number> = { settings: 3, goals: 3 };

export type NavDirection = "forward" | "back" | "tab-next" | "tab-prev" | "fade";

/** Tab a path belongs to and how many levels below the tab's own page it is. */
function place(path: string): { tab: number; depth: number } | null {
  const segments = path.split(/[?#]/)[0].split("/").filter(Boolean);
  if (segments.length === 0) return { tab: 0, depth: 0 };
  const tab = TABS.indexOf(segments[0] as (typeof TABS)[number]);
  if (tab > 0) return { tab, depth: segments.length - 1 };
  const parent = UNDER_TAB[segments[0]];
  return parent === undefined ? null : { tab: parent, depth: segments.length };
}

/**
 * How the page at `to` arrives when leaving `from`: deeper pages push in,
 * shallower ones pop back, two tabs slide by their order in the bar. Pages
 * outside the tabs (login, onboarding) and same-level changes just fade.
 */
export function navDirection(from: string, to: string): NavDirection {
  const a = place(from);
  const b = place(to);
  if (!a || !b) return "fade";
  if (a.depth === 0 && b.depth === 0) {
    if (a.tab === b.tab) return "fade";
    return b.tab > a.tab ? "tab-next" : "tab-prev";
  }
  if (b.depth > a.depth) return "forward";
  if (b.depth < a.depth) return "back";
  return "fade";
}
