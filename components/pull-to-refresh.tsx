"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Check, RefreshCw, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { tap } from "@/lib/haptics";
import { refreshMessage, useAppRefresh } from "@/lib/use-app-refresh";
import { pendingScroll, rememberScroll, scrollRestored } from "@/lib/nav-history";
import { clientLog } from "@/lib/clientlog";

/** Distance (after resistance) beyond which, on release, it reloads. */
const THRESHOLD = 72;
/** Height at which the content stays while the spinner spins. */
const HOLD = 56;
/** Resistance cap: the content never goes lower than this. */
const MAX_PULL = 140;
/** How long the result («Aggiornato») stays visible after the reload. */
const RESULT_MS = 1_400;

/** Elastic resistance: at first it follows the finger, then slows toward MAX_PULL. */
function resist(dy: number): number {
  return MAX_PULL * (1 - Math.exp(-dy / (MAX_PULL * 1.6)));
}

/** The touch starts from a field or an area that already handles its own gestures. */
function ignoresPull(target: Element): boolean {
  return !!target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [data-no-pull]");
}

/** An inner container (e.g. the chat list) is not at the top: it scrolls itself. */
function innerScrollerAway(target: Element, root: HTMLElement): boolean {
  for (let node: Element | null = target; node && node !== root; node = node.parentElement) {
    if (node instanceof HTMLElement && node.scrollTop > 0) {
      const overflow = getComputedStyle(node).overflowY;
      if (overflow === "auto" || overflow === "scroll") return true;
    }
  }
  return false;
}

/**
 * The AppShell scrolling container, with pull-down to refresh.
 *
 * `overscroll-behavior: none` stays global (standalone PWA on iOS), so the
 * gesture is hand-made: it activates only when starting from the top, with a
 * downward vertical touch; everything else (scroll, horizontal swipes, fields,
 * full-screen chat and sheets, which live in a portal) is left to the browser.
 */
export function PullToRefresh({ className, children }: { className?: string; children: React.ReactNode }) {
  const t = useTranslations("shell");
  const tStatus = useTranslations("status");
  const mainRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const indicatorRef = useRef<HTMLDivElement>(null);
  const iconRef = useRef<SVGSVGElement>(null);
  const { refreshing, result, refresh } = useAppRefresh();
  const refreshingRef = useRef(refreshing);
  const [showResult, setShowResult] = useState(false);
  const [held, setHeld] = useState(false);
  const pathname = usePathname();

  // Going back to a page reopens it where it was left (a list keeps its place).
  // In a layout effect: the offset is already there when the page slides in.
  // A skeleton too short to reach the offset leaves the restore to the real page.
  useLayoutEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    const wanted = pendingScroll(pathname);
    if (wanted != null && main.scrollHeight - main.clientHeight >= wanted - 1) {
      main.scrollTop = wanted;
      scrollRestored();
    }
    // Diagnostics (installed app only, see lib/clientlog): once per page, what
    // the end of the scroll looks like on the device. `emptyBelow` is the
    // space left under the last piece of content; `docScrollY` and the visual
    // viewport tell whether the whole app, not this container, has moved.
    let reported = false;
    const reportEnd = () => {
      if (reported || main.scrollTop + main.clientHeight < main.scrollHeight - 2) return;
      reported = true;
      const content = contentRef.current?.firstElementChild?.lastElementChild;
      const mainBox = main.getBoundingClientRect();
      // The element that reaches lowest (the one that sets the end of the
      // scroll) and the lowest one that shows text: when they are far apart,
      // the first is what adds empty space under the last card.
      let lowest: Element | null = null;
      let lowestBottom = -Infinity;
      let lastText: Element | null = null;
      let lastTextBottom = -Infinity;
      for (const element of contentRef.current?.querySelectorAll("*") ?? []) {
        const box = element.getBoundingClientRect();
        if (box.width === 0 && box.height === 0) continue;
        if (box.bottom >= lowestBottom) {
          lowestBottom = box.bottom;
          lowest = element;
        }
        if (element.children.length === 0 && element.textContent?.trim() && box.bottom > lastTextBottom) {
          lastTextBottom = box.bottom;
          lastText = element;
        }
      }
      const describe = (element: Element | null) => element
        ? `${element.tagName.toLowerCase()}.${String(element.getAttribute("class") ?? "").slice(0, 60)} h=${Math.round(element.getBoundingClientRect().height)}`
        : null;
      clientLog("scroll:end", {
        scrollTop: Math.round(main.scrollTop),
        scrollHeight: main.scrollHeight,
        clientHeight: main.clientHeight,
        emptyBelow: content ? Math.round(mainBox.bottom - content.getBoundingClientRect().bottom) : null,
        lowest: describe(lowest),
        lowestBelowMain: Math.round(lowestBottom - mainBox.bottom),
        lastText: describe(lastText),
        lastTextAboveMainBottom: Math.round(mainBox.bottom - lastTextBottom),
        mainBottom: Math.round(mainBox.bottom),
        innerHeight: window.innerHeight,
        visualViewport: window.visualViewport ? [Math.round(window.visualViewport.height), Math.round(window.visualViewport.offsetTop)] : null,
        docScrollY: Math.round(window.scrollY),
      });
    };
    const onScroll = () => {
      rememberScroll(pathname, main.scrollTop);
      reportEnd();
    };
    main.addEventListener("scroll", onScroll, { passive: true });
    return () => main.removeEventListener("scroll", onScroll);
  }, [pathname]);

  // Moves content and indicator without going through React on every touchmove.
  const paint = useCallback((distance: number, animate: boolean) => {
    const content = contentRef.current;
    const indicator = indicatorRef.current;
    if (!content || !indicator) return;
    const transition = animate ? "transform 320ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 200ms ease-out" : "none";
    content.style.transition = transition;
    indicator.style.transition = transition;
    content.style.transform = distance ? `translate3d(0, ${distance}px, 0)` : "";
    const progress = Math.min(distance / THRESHOLD, 1);
    indicator.style.transform = `translate3d(0, ${distance - 44}px, 0) scale(${0.6 + progress * 0.4})`;
    indicator.style.opacity = String(distance ? Math.max(progress, 0.15) : 0);
    if (iconRef.current && !refreshingRef.current) iconRef.current.style.transform = `rotate(${progress * 270}deg)`;
  }, []);

  useEffect(() => {
    refreshingRef.current = refreshing;
    if (refreshing) return;
    // Reload done: show the result for a moment, then everything goes back up.
    if (!held) return;
    const show = window.setTimeout(() => setShowResult(true), 0);
    const hide = window.setTimeout(() => {
      paint(0, true);
      setHeld(false);
      setShowResult(false);
    }, RESULT_MS);
    return () => {
      window.clearTimeout(show);
      window.clearTimeout(hide);
    };
  }, [refreshing, held, paint]);

  useEffect(() => {
    const main = mainRef.current;
    if (!main) return;
    let startX = 0;
    let startY = 0;
    let tracking = false;
    let pulling = false;
    let distance = 0;
    let armed = false;

    const onStart = (event: TouchEvent) => {
      tracking = false;
      if (event.touches.length !== 1 || refreshingRef.current) return;
      const target = event.target as Element | null;
      if (!target || main.scrollTop > 0 || ignoresPull(target) || innerScrollerAway(target, main)) return;
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
      tracking = true;
      pulling = false;
      distance = 0;
      armed = false;
    };

    const onMove = (event: TouchEvent) => {
      if (!tracking) return;
      const dx = event.touches[0].clientX - startX;
      const dy = event.touches[0].clientY - startY;
      if (!pulling) {
        if (dx === 0 && dy === 0) return;
        // Upward, horizontal or with the page already scrolled down: it is scroll.
        if (dy <= 0 || Math.abs(dx) > dy || main.scrollTop > 0) {
          tracking = false;
          return;
        }
        pulling = true;
      }
      // From here the gesture is ours: no native scroll or bounce underneath.
      if (event.cancelable) event.preventDefault();
      distance = resist(Math.max(dy, 0));
      paint(distance, false);
      if (!armed && distance >= THRESHOLD) {
        armed = true;
        tap();
      } else if (armed && distance < THRESHOLD) armed = false;
    };

    const onEnd = () => {
      if (!tracking) return;
      tracking = false;
      if (!pulling) return;
      pulling = false;
      if (distance >= THRESHOLD) {
        setHeld(true);
        paint(HOLD, true);
        refresh();
      } else paint(0, true);
      distance = 0;
    };

    main.addEventListener("touchstart", onStart, { passive: true });
    // Non-passive: it must be able to stop native scroll, but only during the gesture.
    main.addEventListener("touchmove", onMove, { passive: false });
    main.addEventListener("touchend", onEnd, { passive: true });
    main.addEventListener("touchcancel", onEnd, { passive: true });
    return () => {
      main.removeEventListener("touchstart", onStart);
      main.removeEventListener("touchmove", onMove);
      main.removeEventListener("touchend", onEnd);
      main.removeEventListener("touchcancel", onEnd);
    };
  }, [refresh, paint]);

  const message = showResult ? refreshMessage(result, tStatus) : null;
  const failed = !!result?.error;

  return (
    <main ref={mainRef} className={className}>
      {/* Alternative to the gesture for keyboard and VoiceOver; on desktop there is «Aggiorna» in the sidebar. */}
      <div className="sticky top-0 z-40 flex h-0 justify-center lg:hidden">
        <button
          type="button"
          onClick={refresh}
          className="sr-only rounded-full bg-card text-caption font-medium text-foreground shadow-[var(--surface-shadow)] outline-none focus-visible:not-sr-only focus-visible:mt-2 focus-visible:h-9 focus-visible:shrink-0 focus-visible:px-4 focus-visible:ring-3 focus-visible:ring-ring/30"
        >
          {t("pullToRefresh.manual")}
        </button>
      </div>
      {/* Zero height and stuck to the top: the indicator does not shift the layout. */}
      <div className="pointer-events-none sticky top-0 z-30 flex h-0 justify-center" aria-live="polite">
        <div
          ref={indicatorRef}
          className="flex h-9 shrink-0 items-center gap-2 rounded-full bg-card px-2.5 text-caption font-medium text-muted-foreground opacity-0 shadow-[var(--surface-shadow)] ring-1 ring-border/60"
          style={{ transform: "translate3d(0, -44px, 0)" }}
        >
          {message ? (
            failed ? <TriangleAlert size={16} className="text-destructive" /> : <Check size={16} className="text-primary" />
          ) : (
            <RefreshCw ref={iconRef} size={16} className={cn("text-primary", refreshing && "animate-spin")} />
          )}
          {message && <span className="pr-0.5">{message}</span>}
          {refreshing && <span className="sr-only">{t("pullToRefresh.busy")}</span>}
        </div>
      </div>
      <div ref={contentRef} className="h-full">
        {children}
      </div>
    </main>
  );
}
