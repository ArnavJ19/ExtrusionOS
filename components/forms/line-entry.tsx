"use client";

import type { FocusEvent, KeyboardEvent, ReactNode } from "react";
import { Copy, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils/cn";

/**
 * Compact entry for forms that hold many lines. Each line is one row marked data-line={index}; each cell that takes
 * part in keyboard entry is marked data-line-field="name".
 */

const cell = (container: Element, index: number, field: string) =>
  container.querySelector<HTMLElement>(`[data-line="${index}"] [data-line-field="${field}"] :is(input, select), [data-line="${index}"] :is(input, select)[data-line-field="${field}"]`);

/** Enter goes to the same cell of the next line, as in a spreadsheet, and calls onLast on the last line. */
export function lineEntryKeyDown(event: KeyboardEvent<HTMLElement>, onLast?: () => void) {
  if (event.key !== "Enter" || event.defaultPrevented || event.nativeEvent.isComposing || event.ctrlKey || event.altKey || event.metaKey) return;
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || target.type === "checkbox") return;
  const line = target.closest<HTMLElement>("[data-line]"), field = target.closest<HTMLElement>("[data-line-field]")?.dataset.lineField;
  if (!line || !field) return;
  event.preventDefault();
  const next = cell(event.currentTarget, Number(line.dataset.line) + 1, field);
  if (next) next.focus(); else onLast?.();
}

/** Selects a number when its cell is entered, so typing replaces it. */
export function selectNumberOnFocus(event: FocusEvent<HTMLElement>) {
  if (event.target instanceof HTMLInputElement && event.target.type === "number") event.target.select();
}

/** Column titles for wide screens; on narrow screens each cell shows its own label instead. */
export function LineHeader({ columns, className }: { columns: (string | { right: string })[]; className: string }) {
  return <div aria-hidden="true" className={cn("hidden border-b border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-600 xl:grid", className)}>{columns.map((column, index) => typeof column === "string" ? <span key={index}>{column}</span> : <span key={index} className="text-right">{column.right}</span>)}</div>;
}

export function LineActions({ label, onDuplicate, onRemove, children }: { label: string; onDuplicate?: () => void; onRemove?: () => void; children?: ReactNode }) {
  const button = "inline-flex h-10 w-9 items-center justify-center rounded-lg text-slate-600 transition hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange";
  return <div className="flex items-center justify-end">
    {onDuplicate ? <button type="button" className={button} onClick={onDuplicate} aria-label={`Duplicate ${label}`} title="Duplicate"><Copy className="h-4 w-4" /></button> : null}
    {onRemove ? <button type="button" className={cn(button, "hover:bg-red-50 hover:text-red-700")} onClick={onRemove} aria-label={`Remove ${label}`} title="Remove"><Trash2 className="h-4 w-4" /></button> : null}
    {children}
  </div>;
}

/** Focuses the first editable cell of a line that was just added inside the element matched by list. */
export function focusLineSoon(list: string, index: number) {
  requestAnimationFrame(() => requestAnimationFrame(() =>
    document.querySelector<HTMLElement>(`${list} [data-line="${index}"] :is(input:not([readonly]), select:not([disabled]))`)?.focus()));
}
