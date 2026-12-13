import { AppShell } from "@/components/app-shell";
import { Skeleton } from "@/components/ui/skeleton";

// Home fallback: same shape as the real page (greeting, session
// card, week, and the chat: a bar at the bottom on the phone, the left
// column on desktop), so the transition is smooth.
export default function Loading() {
  return (
    <AppShell fill wide>
      <div className="flex h-full flex-col lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_minmax(0,1fr)] lg:gap-x-6 3xl:grid-cols-[minmax(0,1fr)_45.5rem]">
        <div className="mb-4 flex items-center justify-between pt-1 lg:col-start-2 lg:row-start-1">
          <div className="space-y-2">
            <Skeleton className="h-3 w-36" />
            <Skeleton className="h-4 w-28" />
          </div>
          <Skeleton className="h-9 w-9 rounded-full" />
        </div>
        <div className="mb-3 space-y-3 lg:col-start-2 lg:row-start-2 lg:self-start 3xl:w-1/2 3xl:pr-3">
          {/* Hero card: placeholders in the hero text color, valid in light and dark. */}
          <div className="surface-hero space-y-3 p-5">
            <div className="h-3 w-28 rounded-md bg-hero-foreground/10" />
            <div className="h-10 w-40 rounded-md bg-hero-foreground/10" />
            <div className="h-7 w-full rounded-md bg-hero-foreground/10" />
          </div>
          <div className="surface space-y-3 px-4 py-3">
            <Skeleton className="h-3 w-28" />
            <div className="grid grid-cols-7 gap-2">
              {Array.from({ length: 7 }).map((_, i) => <Skeleton key={i} className="mx-auto h-5 w-5 rounded-full" />)}
            </div>
          </div>
        </div>
        <Skeleton className="min-h-28 flex-1 rounded-3xl lg:col-start-1 lg:row-span-2 lg:row-start-1" />
      </div>
    </AppShell>
  );
}
