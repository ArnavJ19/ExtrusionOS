"use client";

import { Children, useState, type ReactNode } from "react";

/** Shows the first entries of a long list and a button for the rest, so one list never buries everything below it.
    Place it directly inside the list, grid or table body and set `as` to match its children. */
export function ShowMore({ children, initial = 10, noun = "entries", as = "li" }: { children: ReactNode; initial?: number; noun?: string; as?: "li" | "div" | "tr" }) {
  const [open, setOpen] = useState(false);
  const all = Children.toArray(children);
  if (all.length <= initial) return <>{all}</>;
  const button = <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="action-secondary w-full sm:w-auto">
    {open ? `Show the first ${initial} only` : `Show all ${all.length} ${noun}`}
  </button>;
  return <>
    {open ? all : all.slice(0, initial)}
    {as === "tr" ? <tr><td colSpan={99} className="p-3">{button}</td></tr>
      : as === "div" ? <div className="col-span-full pt-2">{button}</div>
      : <li className="col-span-full list-none pt-2">{button}</li>}
  </>;
}
