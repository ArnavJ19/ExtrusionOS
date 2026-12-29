"use client";

import { Activity, Children, isValidElement, useState, type ReactNode } from "react";

/** Shows the first entries of a long list and a button for the rest, so one list never buries everything below it.
    Place it directly inside the list, grid or table body and set `as` to match its children (`columns` for a table).
    Entries that were opened once stay mounted when the list is shortened again, so nothing typed in them is lost. */
export function ShowMore({ children, initial = 10, noun = "entries", as = "li", columns = 1 }: { children: ReactNode; initial?: number; noun?: string; as?: "li" | "div" | "tr"; columns?: number }) {
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const all = Children.toArray(children);
  const button = <button type="button" aria-expanded={open} onClick={() => { setOpen((value) => !value); setOpened(true); }} className="action-secondary w-full sm:w-auto">
    {open ? `Show the first ${initial} only` : `Show all ${all.length} ${noun}`}
  </button>;
  return <>
    {all.map((child, index) => index >= initial && !opened ? null
      : <Activity key={isValidElement(child) ? child.key : index} mode={index < initial || open ? "visible" : "hidden"}>{child}</Activity>)}
    {all.length <= initial ? null
      : as === "tr" ? <tr key="show-more"><td colSpan={columns} className="p-3">{button}</td></tr>
      : as === "div" ? <div key="show-more" className="col-span-full pt-2">{button}</div>
      : <li key="show-more" className="col-span-full list-none pt-2">{button}</li>}
  </>;
}
