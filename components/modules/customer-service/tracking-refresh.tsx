"use client";

import { useRouter } from "next/navigation";
import { useEffect, useTransition } from "react";

export function TrackingRefresh() {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  useEffect(() => {
    const timer = window.setInterval(() => {
      const focus = document.activeElement;
      if (document.visibilityState === "visible" && !focus?.closest("form")) startTransition(() => router.refresh());
    }, 30000);
    return () => window.clearInterval(timer);
  }, [router]);
  return <button className="text-sm font-semibold underline underline-offset-4 disabled:text-slate-500" disabled={refreshing}
    onClick={() => startTransition(() => router.refresh())}>{refreshing ? "Checking progress…" : "Refresh progress"}</button>;
}
