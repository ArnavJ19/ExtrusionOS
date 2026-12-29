"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/** List tools (exports, saved views, schedules). A phone shows them behind one button so the records start near the top. */
export function CollapsibleActions({ label = "List tools", children }: { label?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="action-secondary sm:hidden">
      {label}<ChevronDown className={`h-4 w-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
    </button>
    <div className={`${open ? "flex" : "hidden"} order-last w-full flex-wrap items-center gap-2 sm:order-none sm:contents`}>{children}</div>
  </>;
}
