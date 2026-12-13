"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { clientLog, isStandalone } from "@/lib/clientlog";
import { navDirection } from "@/lib/nav-direction";
import { pendingScroll, previousPath, requestScrollRestore, scrollRestored, setPreviousPath, setPushedFrom, takeExpectedPop } from "@/lib/nav-history";

/**
 * Thin brand-orange progress bar at the top of the screen that animates
 * whenever a Next.js navigation starts. Gives visual feedback that
 * the page is loading (important on Vercel where RSC rendering takes time).
 *
 * It reacts to every kind of navigation:
 *  - link clicks (earliest possible feedback)
 *  - back / forward (popstate, e.g. the iOS back gesture or back button)
 *  - programmatic navigation (router.push / router.replace, server-action
 *    redirects) by patching history.pushState / replaceState
 *
 * WATCHDOG (PWA iOS fix): on standalone iOS the RSC fetches of a navigation
 * can hang forever → the page stays on the loading skeleton
 * even though the server-side mutation already succeeded. If the
 * navigation does not complete within NAV_WATCHDOG_MS, we force a "real"
 * navigation (full document load) to the destination: a full load is
 * reliable where the RSC fetch stalls.
 *
 * PAGE TRANSITIONS: the same three hooks know where a navigation is going
 * before it starts, so they also mark its direction on <html data-nav>
 * (forward, back, tab-next, tab-prev, fade). The view-transition rules in
 * globals.css read it; the mark goes back to «idle» when that transition ends,
 * so later changes (a skeleton giving way to its page) do not animate.
 */
const NAV_WATCHDOG_MS = 6000;

let navStamp = 0;

/** Marks the direction of the navigation about to start. */
function markDirection(from: string, to: string) {
  navStamp += 1;
  document.documentElement.dataset.nav = navDirection(from, to);
}

/**
 * Back to «idle», not removed: the attribute is absent only until the first
 * navigation, which is how globals.css tells a page that was loaded (it gets
 * its own entrance) from one a transition brought in.
 */
function clearDirection(stamp: number) {
  const root = document.documentElement;
  // Nothing to end when no navigation was ever marked (a transition React runs while the page loads).
  if (stamp === navStamp && root.dataset.nav !== undefined) root.dataset.nav = "idle";
}

/** No transition for the change about to happen (and none left over from a tap that went nowhere). */
function unmarkDirection() {
  navStamp += 1;
  document.documentElement.dataset.nav = "idle";
}


export function NavigationProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [progress, setProgress] = useState(0);
  const [visible, setVisible] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafRef = useRef<number | null>(null);
  const safetyRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const runningRef = useRef(false);
  const prevRouteRef = useRef(`${pathname}?${searchParams}`);
  // Destination URL of the navigation in progress (for the watchdog).
  const pendingTargetRef = useRef<string | null>(null);

  function clearTimers() {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    timerRef.current = null;
    rafRef.current = null;
  }

  // Simulate progress: quickly get to ~85%, then stall and wait for route change
  function startProgress(target?: string | null) {
    if (target) pendingTargetRef.current = target;
    if (runningRef.current) return; // already animating — don't restart
    runningRef.current = true;
    clearTimers();
    if (safetyRef.current) clearTimeout(safetyRef.current);
    if (watchdogRef.current) clearTimeout(watchdogRef.current);
    setVisible(true);
    setProgress(10);

    clientLog("nav:start", { from: window.location.pathname, target: pendingTargetRef.current });

    let current = 10;
    function tick() {
      // Slow down as we approach 85%
      const increment = current < 40 ? 12 : current < 65 ? 6 : current < 80 ? 2 : 0.5;
      current = Math.min(current + increment, 85);
      setProgress(current);
      if (current < 85) {
        timerRef.current = setTimeout(() => {
          rafRef.current = requestAnimationFrame(tick);
        }, 100);
      }
    }
    rafRef.current = requestAnimationFrame(tick);

    // Safety net: if the route never resolves (e.g. same-page navigation
    // or an aborted transition) auto-complete so the bar never gets stuck.
    safetyRef.current = setTimeout(() => {
      unmarkDirection();
      completeProgress();
    }, 10000);

    // Watchdog: if the navigation hangs (RSC bug on standalone iOS),
    // force a full document load to the destination. Standalone only:
    // in a browser RSC navigations always complete and we do not want surprise
    // reloads.
    watchdogRef.current = setTimeout(() => {
      if (!runningRef.current) return;
      const target = pendingTargetRef.current ?? window.location.href;
      clientLog("nav:stuck", { target, standalone: isStandalone() });
      if (isStandalone()) {
        clientLog("nav:hard-redirect", { target });
        window.location.assign(target);
      }
    }, NAV_WATCHDOG_MS);
  }

  function completeProgress() {
    clearTimers();
    if (safetyRef.current) clearTimeout(safetyRef.current);
    if (watchdogRef.current) clearTimeout(watchdogRef.current);
    watchdogRef.current = null;
    pendingTargetRef.current = null;
    runningRef.current = false;
    setProgress(100);
    timerRef.current = setTimeout(() => {
      setVisible(false);
      setProgress(0);
    }, 300);
  }

  // Complete whenever the route actually changes
  useEffect(() => {
    const currentRoute = `${pathname}?${searchParams}`;
    if (currentRoute !== prevRouteRef.current) {
      setPreviousPath(prevRouteRef.current.split("?")[0]);
      prevRouteRef.current = currentRoute;
      clientLog("nav:complete", { route: pathname });
      completeProgress();
      // No view transition ran (old browser, reduced data): drop the mark anyway.
      const stamp = navStamp;
      const timer = setTimeout(() => clearDirection(stamp), 1500);
      return () => clearTimeout(timer);
    }
  }, [pathname, searchParams]);

  // The direction mark lasts for one view transition only.
  useEffect(() => {
    const doc = document;
    const original = doc.startViewTransition;
    if (typeof original !== "function") return;
    doc.startViewTransition = function (...args: Parameters<Document["startViewTransition"]>) {
      const transition = original.apply(doc, args);
      // Read once the new page is in place: «back» marks its direction while
      // the transition is already being prepared (see BackButton).
      let stamp = navStamp;
      transition.ready.then(() => { stamp = navStamp; }, () => {});
      const clear = () => clearDirection(stamp);
      transition.finished.then(clear, clear);
      return transition;
    };
    return () => {
      doc.startViewTransition = original;
    };
  }, []);

  // Intercept link clicks to start the progress bar as early as possible
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (
        e.defaultPrevented ||
        e.button !== 0 ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey
      ) {
        return;
      }
      const target = (e.target as HTMLElement).closest("a");
      if (!target) return;
      if (target.target === "_blank" || target.hasAttribute("download")) return;
      const href = target.getAttribute("href");
      if (!href) return;
      // Only internal same-origin links
      if (href.startsWith("/") || href.startsWith(window.location.origin)) {
        const absolute = new URL(href, window.location.origin);
        const targetPath = absolute.pathname;
        if (targetPath !== pathname) {
          markDirection(pathname, targetPath);
          startProgress(absolute.href);
        }
      }
    }

    document.addEventListener("click", handleClick, { capture: true });
    return () => document.removeEventListener("click", handleClick, { capture: true });
  }, [pathname]);

  // Start on back/forward (popstate) and programmatic navigation
  // (pushState/replaceState). Covers router.push/replace, server-action
  // redirects and the OS/browser back button — none of which fire a link click.
  useEffect(() => {
    function handlePopState() {
      setPushedFrom(null);
      // The address already changed. The page being left is the last one
      // rendered, unless React has rendered the step already (it does so inside
      // its own listener): then it is the one recorded as previous.
      const rendered = prevRouteRef.current.split("?")[0];
      const to = window.location.pathname;
      const leaving = takeExpectedPop();
      // The page being left: named by the «back» button, else the last one
      // rendered, else (React already rendered the step) the one recorded as
      // previous. A jump to an anchor of the same page (#nota) also lands in
      // this handler; it is stopped by the check before startProgress below.
      const from = leaving ?? (rendered !== to ? rendered : previousPath() ?? rendered);
      if (from === to) return;
      if (leaving) {
        // The app's own «back» button: it slides (BackButton holds the transition).
        markDirection(leaving, to);
      } else {
        // Back or forward from the system (edge swipe): iOS already animates
        // it, so no transition of ours on top.
        unmarkDirection();
      }
      // Only a real step back in history reopens a page where it was left
      // (a link that merely leads «up» starts from the top, like any link).
      if (navDirection(from, to) === "back") requestScrollRestore(to);
      // Already rendered: its scroll container missed the restore request.
      const wanted = pendingScroll(to);
      const main = document.querySelector("main");
      if (wanted != null && main && rendered === to) {
        main.scrollTop = wanted;
        scrollRestored();
      }
      // The bar (and, in the installed app, the watchdog that reloads a stuck
      // navigation) only while the page is still to come. On the iPhone React
      // has already rendered it by now: starting here would never end, and six
      // seconds later the watchdog reloaded a page that was fine.
      if (rendered !== to) startProgress(window.location.href);
    }
    window.addEventListener("popstate", handlePopState);

    const origPush = history.pushState;
    const origReplace = history.replaceState;

    function patched(
      orig: History["pushState"],
      args: Parameters<History["pushState"]>,
    ) {
      const url = args[2];
      if (url != null) {
        const absolute = new URL(url, window.location.href);
        // How the entry about to exist is reached: pushed from here, or (a
        // replace to another page) no longer one step after anything known.
        if (orig === origPush) {
          if (absolute.href !== window.location.href) setPushedFrom(window.location.pathname);
        } else if (absolute.pathname !== window.location.pathname) setPushedFrom(null);
        if (absolute.pathname !== window.location.pathname) {
          // A link click already marked it; router.push/replace arrive only here.
          if (!runningRef.current) markDirection(window.location.pathname, absolute.pathname);
          startProgress(absolute.href);
        }
      }
      return orig.apply(history, args);
    }

    history.pushState = function (
      this: History,
      ...args: Parameters<History["pushState"]>
    ) {
      return patched(origPush, args);
    };
    history.replaceState = function (
      this: History,
      ...args: Parameters<History["replaceState"]>
    ) {
      return patched(origReplace, args);
    };

    return () => {
      window.removeEventListener("popstate", handlePopState);
      history.pushState = origPush;
      history.replaceState = origReplace;
    };
  }, []);

  if (!visible && progress === 0) return null;

  return (
    <div
      className="nav-progress-bar"
      style={{ width: `${progress}%`, opacity: visible ? 1 : 0 }}
      aria-hidden="true"
    />
  );
}
