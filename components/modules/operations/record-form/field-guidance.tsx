"use client";

import { defaultOriginText, tierOf } from "@/lib/forms/visible-defaults";
import type { FieldProvenance } from "@/lib/ui/form-workflow";

/** Where a suggested value came from, and a way back to it after a change. */
export function FieldSourceNote({ id, source, label, onRestore }: { id: string; source: FieldProvenance; label: string; onRestore: () => void }) {
  return <div id={id} className="text-xs leading-5 text-neutral-600">
    {source.kind === "default"
      ? <p>{source.overridden ? `Changed by you; the suggestion was ${String(source.suggested ?? "not set")} (${defaultOriginText(tierOf(source), source.sourceLabel)})` : defaultOriginText(tierOf(source), source.sourceLabel)}.</p>
      : <p>{source.overridden ? "Manual override; source suggests" : source.kind === "calculated" ? "Calculated from" : "Copied from"} {source.sourceLabel}{source.revision ? ` (source revision ${source.revision})` : ""}{source.overridden ? `: ${String(source.suggested ?? "Not captured")}` : ""}.</p>}
    {source.kind !== "default" ? <p>Refreshed {new Date(source.refreshedAt).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata" })}. Draft guidance; the server checks current eligibility when saved.</p> : null}
    {source.overridden ? <button type="button" className="min-h-11 rounded-lg px-2 font-semibold underline" onClick={onRestore}>{source.kind === "default" ? `Return to suggestion for ${label}` : `Restore source value for ${label}`}</button> : null}
  </div>;
}

/** Save or forget this person's usual value for a field. */
export function PersonalDefaultControls({ value, saved, message, onSave }: { value: unknown; saved?: string; message?: string; onSave: (value: unknown) => void }) {
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    {value && saved !== String(value) ? <button type="button" className="min-h-11 rounded-lg px-2 font-semibold underline" onClick={() => onSave(value)}>Remember as my default</button> : null}
    {saved ? <button type="button" className="min-h-11 rounded-lg px-2 font-semibold text-neutral-600 underline" onClick={() => onSave("")}>Forget my default</button> : null}
    {message ? <span role="status" className="text-neutral-600">{message}</span> : null}
  </div>;
}
