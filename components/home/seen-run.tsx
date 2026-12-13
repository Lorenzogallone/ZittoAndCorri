"use client";

import { useEffect, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { markRunSeen } from "@/lib/seen-run";

/** On the activity page: once opened, the home stops featuring it. */
export function MarkRunSeen({ id }: { id: string }) {
  useEffect(() => markRunSeen(id), [id]);
  return null;
}

/** Wraps the "run just done" card with a close button that hides it for good. */
export function DismissibleRun({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <div className="relative">
      {children}
      <button
        type="button"
        onClick={() => {
          markRunSeen(id);
          setHidden(true);
        }}
        className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground transition-transform active:scale-90"
        aria-label={label}
        title={label}
      >
        <X size={16} />
      </button>
    </div>
  );
}
