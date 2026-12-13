"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "lucide-react";
import { expectPop, pushedFromPath } from "@/lib/nav-history";

/**
 * History «back» with the page transition. React renders a history step at
 * once, outside its own view transitions, so this one is started by hand: it
 * holds the old page until the previous one is on screen, then the «back»
 * rules in globals.css slide it away.
 */
function popBack(back: () => void) {
  if (typeof document.startViewTransition !== "function") return back();
  // React names the scrolling area only during its own transitions: here the
  // name («page», see globals.css) is put on the old and the new one by hand.
  const name = (value: string) => document.querySelectorAll<HTMLElement>("main").forEach((main) => {
    main.style.viewTransitionName = value;
  });
  name("page");
  const transition = document.startViewTransition(() => new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener("popstate", onPop);
      name("page");
      resolve();
    };
    // React renders a history step inside its own popstate listener, so one
    // task later the previous page is on screen. Not requestAnimationFrame:
    // frames are on hold while a transition waits for its new state.
    const onPop = () => setTimeout(done, 0);
    window.addEventListener("popstate", onPop);
    setTimeout(done, 700);
    back();
  }));
  const clear = () => name("");
  transition.finished.then(clear, clear);
}

interface BackButtonProps {
  /** Fallback href if history is empty or unavailable */
  fallbackHref?: string;
  /** Label shown next to the arrow */
  label?: string;
}

/** The four tabs: a page opened from one of them goes back to it by its name. */
const TAB_NAMES: Record<string, "today" | "activities" | "plan" | "profile"> = {
  "/": "today",
  "/activities": "activities",
  "/plan": "plan",
  "/profile": "profile",
};
const SECTIONS = ["/activities", "/plan", "/profile", "/settings", "/goals"];

/**
 * Path this page was opened from by a push, when that is somewhere «back»
 * can honestly lead: another page of the app that is not this one or one of
 * its own sub-pages (returning from an edit form is not «where I came from»).
 *
 * Read while rendering: during a navigation the address bar still shows the
 * page being left. One frame later it is checked against how the history
 * entry was really created, because a replace looks the same while rendering.
 */
function useOrigin(pathname: string): string | null {
  const [origin, setOrigin] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const leaving = window.location.pathname;
    return leaving !== pathname ? leaving : pushedFromPath();
  });
  useEffect(() => {
    if (origin == null) return;
    const frame = requestAnimationFrame(() => {
      if (pushedFromPath() !== origin) setOrigin(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [origin]);
  if (!origin || origin === pathname || origin.startsWith(`${pathname}/`)) return null;
  return origin === "/" || SECTIONS.some((section) => origin === section || origin.startsWith(`${section}/`)) ? origin : null;
}

/**
 * «Back» goes where the page was opened from, and says so: a run opened from
 * the plan goes back to «Piano», from the home to «Oggi», from a session to
 * that session («Indietro»). `fallbackHref` and `label` are the page's
 * natural parent, used when it was reached any other way (a reload, back or
 * forward, a link from outside).
 *
 * The label always names the real destination. When this page was opened by a
 * push from it, going there is a true history «back»: the edge swipe does not
 * loop into the detail again and a list reopens where it was scrolled. In
 * every other case it is a normal link, so PWA history cannot contradict the UI.
 */
export function BackButton({ fallbackHref, label }: BackButtonProps) {
  const t = useTranslations("shell");
  const router = useRouter();
  const pathname = usePathname();
  const origin = useOrigin(pathname);

  const handleBack = useCallback(() => {
    router.back();
  }, [router]);

  const className = "pressable -ml-2 inline-flex items-center text-body font-medium text-primary";

  if (fallbackHref) {
    const parent = fallbackHref.split("?")[0];
    const elsewhere = origin != null && origin !== parent;
    const target = elsewhere ? origin : fallbackHref;
    const tab = elsewhere ? TAB_NAMES[origin] : undefined;
    const text = elsewhere ? (tab ? t(`nav.${tab}`) : t("backButton.label")) : label ?? t("backButton.label");
    return (
      <Link
        href={target}
        className={className}
        data-press="dim"
        onClick={(event) => {
          // Cmd/Ctrl-click and the like open the link as a link.
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
          if (pushedFromPath() !== target.split("?")[0]) return;
          event.preventDefault();
          expectPop(window.location.pathname);
          popBack(() => router.back());
        }}
      >
        <ChevronLeft size={22} strokeWidth={2.2} /> {text}
      </Link>
    );
  }

  return (
    <button
      type="button"
      onClick={handleBack}
      className={className}
      data-press="dim"
    >
      <ChevronLeft size={22} strokeWidth={2.2} /> {label ?? t("backButton.label")}
    </button>
  );
}
