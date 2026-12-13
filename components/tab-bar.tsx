"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Activity, Calendar, User, type LucideIcon } from "lucide-react";
import { RunnerMark } from "@/components/runner-mark";
import { cn } from "@/lib/utils";

// `fill`: icons with a closed area to fill when the tab is active; the
// others (open lines or inner details) just get a thicker stroke. The first
// tab has no library icon: it carries the app's own runner.
const tabs: ReadonlyArray<{ href: string; labelKey: string; icon: LucideIcon | null; fill: boolean }> = [
  { href: "/", labelKey: "today", icon: null, fill: false },
  { href: "/activities", labelKey: "activities", icon: Activity, fill: false },
  { href: "/plan", labelKey: "plan", icon: Calendar, fill: false },
  { href: "/profile", labelKey: "profile", icon: User, fill: true },
];

export function TabBar() {
  const t = useTranslations("shell");
  const pathname = usePathname();
  // The tab just tapped lights up at once, before the page arrives: the tap
  // is answered on the spot and the page follows.
  const [tapped, setTapped] = useState<{ href: string; from: string } | null>(null);

  function isActive(href: string) {
    if (href === "/") return pathname === "/";
    return pathname.startsWith(href);
  }

  const current = tabs.findIndex((tab) => isActive(tab.href));
  const target = tapped && tapped.from === pathname ? tabs.findIndex((tab) => tab.href === tapped.href) : current;

  return (
    // Stays the last element of the AppShell column (no position:
    // fixed): only the look changes, a pill floating over the background.
    <nav className="z-50 shrink-0 bg-background lg:hidden" aria-label={t("nav.main")}>
      {/* Only a small part of the bottom safe area: the bar sits close
          to the home indicator without the gap of the full env(safe-area-inset-bottom). */}
      <div
        className="mx-auto max-w-md"
        style={{
          paddingTop: "4px",
          paddingBottom: "max(env(safe-area-inset-bottom, 0px) - 14px, 6px)",
        }}
      >
        <div className="relative mx-4 mb-1 flex items-center rounded-full bg-card/85 p-1 shadow-[0_8px_24px_-12px_oklch(0_0_0/0.25)] ring-1 ring-border/60 backdrop-blur-xl dark:ring-white/8" role="tablist">
          {/* One marker for the whole bar: it slides to the tapped tab instead
              of four marks switching on and off. */}
          {target >= 0 && (
            <span
              aria-hidden="true"
              className="tab-marker pointer-events-none absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/4)] rounded-full bg-primary/12"
              style={{ transform: `translateX(${target * 100}%)` }}
            />
          )}
          {tabs.map(({ href, labelKey, icon: Icon, fill }, index) => {
            const active = index === target;
            return (
              <Link
                key={href}
                href={href}
                role="tab"
                aria-selected={index === current}
                onClick={(event) => {
                  if (index !== current || pathname !== href) return setTapped({ href, from: pathname });
                  // Already on this tab's own page: the tap goes back to the top, as on iOS.
                  event.preventDefault();
                  const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
                  document.querySelectorAll("main, main aside").forEach((scroller) => {
                    scroller.scrollTo({ top: 0, behavior: smooth ? "smooth" : "auto" });
                  });
                }}
                className="pressable relative flex h-12 flex-1 flex-col items-center justify-center gap-0.5 [--press-scale:0.92]"
              >
                <span
                  className={cn(
                    "flex h-6 items-center justify-center transition-colors duration-200 ease-out",
                    active ? "text-primary" : "text-muted-foreground",
                  )}
                >
                  {Icon ? (
                    <Icon
                      size={22}
                      strokeWidth={active ? (fill ? 2 : 2.5) : 1.8}
                      fill={active && fill ? "currentColor" : "none"}
                    />
                  ) : (
                    <RunnerMark size={26} cutout="var(--card)" />
                  )}
                </span>
                <span
                  className={cn(
                    "text-micro transition-colors duration-200",
                    active ? "font-semibold text-foreground" : "font-medium text-muted-foreground",
                  )}
                >
                  {t(`nav.${labelKey}`)}
                </span>
              </Link>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
