import { useTranslations } from "next-intl";
import { AppShell } from "@/components/app-shell";
import { Skeleton } from "@/components/ui/skeleton";

export default function Loading() {
  const t = useTranslations("activities");
  return (
    <AppShell backHref="/activities" backLabel={t("backLabel")} hideTabBar wide>
      {/* Same shape as the page: the route on top (edge to edge on the phone), then title and numbers. */}
      <Skeleton className="-mx-5 -mt-3 mb-6 aspect-[340/236] w-auto rounded-none lg:mx-0 lg:mt-0 lg:h-96 lg:w-full lg:rounded-2xl" />
      <Skeleton className="mb-2 h-3.5 w-40" />
      <Skeleton className="mb-6 h-12 w-48" />
      <div className="mb-6 grid grid-cols-3 gap-4">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="space-y-1.5"><Skeleton className="h-3 w-12" /><Skeleton className="h-5 w-16" /></div>
        ))}
      </div>
      <Skeleton className="h-40 w-full rounded-2xl" />
    </AppShell>
  );
}
