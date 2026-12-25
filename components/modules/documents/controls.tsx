"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { SavedViewsMenu } from "@/components/modules/autopilot-batch8/saved-views";
import { documentAction } from "@/lib/actions/documents";
import type { DocumentCommand, DocumentResult } from "@/lib/documents/commands";

export const input = "min-h-11 w-full rounded-xl border border-neutral-300 bg-white px-3 text-sm font-normal";
export const solid = "inline-flex min-h-11 items-center justify-center rounded-xl bg-neutral-900 px-4 text-sm font-semibold text-white hover:bg-neutral-700 disabled:opacity-60";
export const quiet = "inline-flex min-h-11 items-center justify-center rounded-xl border border-neutral-300 bg-white px-4 text-sm font-semibold hover:bg-neutral-50 disabled:opacity-60";

export function useDocument() {
  const router = useRouter(), [pending, start] = useTransition(), [error, setError] = useState<string | null>(null), [done, setDone] = useState<string | null>(null);
  const run = (command: DocumentCommand, payload: unknown, after?: (data: Record<string, unknown>) => void | string) => start(async () => {
    setError(null); setDone(null);
    const result: DocumentResult = await documentAction(command, payload);
    if (!result.success) { setError(result.error); return; }
    const message = after?.(result.data); if (typeof message === "string") setDone(message); router.refresh();
  });
  return { pending, error, done, setError, run, router };
}
export function Feedback({ error, done }: { error: string | null; done?: string | null }) {
  return <>{error ? <p role="alert" className="text-sm font-semibold text-red-700">{error}</p> : null}{done ? <p role="status" className="text-sm font-semibold text-emerald-800">{done}</p> : null}</>;
}

export type AskField = { name: string; label: string; type?: "text" | "date" | "number"; minLength?: number; required?: boolean; options?: [string, string][] };
/** One button, one action. If the action needs a reason or a choice, the button opens a short form first. */
export function ActionButton({ command, payload, label, ask, className = quiet, message, disabled, title, then }: { command: DocumentCommand; payload: Record<string, unknown>; label: string; ask?: AskField[]; className?: string; message?: string; disabled?: boolean; title?: string; then?: "open" }) {
  const { pending, error, done, run, router } = useDocument(), [open, setOpen] = useState(false);
  const go = (extra: Record<string, unknown> = {}) => run(command, { ...payload, ...extra }, data => { setOpen(false); if (then === "open" && data.id) { router.push(`/documents/generated/${data.id}`); return; } return message; });
  if (ask && open) return <form className="w-full space-y-3 rounded-xl border border-neutral-300 bg-neutral-50 p-3" onSubmit={e => { e.preventDefault(); const form = new FormData(e.currentTarget); go(Object.fromEntries(ask.flatMap(f => { const v = String(form.get(f.name) ?? "").trim(); return v ? [[f.name, f.type === "number" ? Number(v) : v]] : []; }))); }}>
    {ask.map((f, n) => <label key={f.name} className="block text-sm font-semibold">{f.label}{f.options ? <select name={f.name} required={f.required !== false} className={`${input} mt-1`} defaultValue=""><option value="" disabled>Choose</option>{f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select> : <input name={f.name} type={f.type ?? "text"} autoFocus={n === 0} required={f.required !== false} minLength={f.minLength} maxLength={f.type ? undefined : 500} step={f.type === "number" ? "any" : undefined} className={`${input} mt-1`} />}</label>)}
    <Feedback error={error} /><div className="flex flex-wrap gap-2"><button disabled={pending} className={solid}>{pending ? "Saving…" : label}</button><button type="button" className={quiet} onClick={() => setOpen(false)}>Keep as it is</button></div></form>;
  return <span className="inline-flex flex-col gap-1"><button type="button" title={title} disabled={pending || disabled} className={className} onClick={() => ask ? setOpen(true) : go()}>{pending ? "Saving…" : label}</button><Feedback error={error} done={done} /></span>;
}

export function Favourite({ code, on }: { code: string; on: boolean }) {
  const { pending, run } = useDocument();
  return <button type="button" disabled={pending} aria-pressed={on} aria-label={on ? `Remove ${code} from favourites` : `Add ${code} to favourites`} onClick={() => run("favourite", { code, on: !on })} className={`relative z-10 min-h-11 min-w-11 rounded-lg text-lg ${on ? "text-amber-600" : "text-neutral-500 hover:text-neutral-800"}`}>{on ? "★" : "☆"}</button>;
}

export function LibraryViews({ query }: { query: string }) {
  const router = useRouter();
  return <SavedViewsMenu pageKey="documents_library" query={query} onApply={q => router.push(`/documents/library${q ? `?${q}` : ""}`)} />;
}

/** Ticking rows builds one PDF or ZIP of up to 50 documents. */
export function BulkBar({ children, ids }: { children: ReactNode; ids: { id: string; number: string }[] }) {
  const [chosen, setChosen] = useState<string[]>([]), all = chosen.length === ids.length && ids.length > 0, href = (format: string) => `/api/pdf/documents?id=${chosen.join(",")}&format=${format}`;
  return <div className="space-y-3"><details className="rounded-2xl border border-neutral-200 bg-white p-3 text-sm"><summary className="min-h-8 cursor-pointer font-semibold">Download several at once</summary>
    <fieldset className="mt-2 flex flex-wrap gap-x-4"><legend className="sr-only">Documents on this page</legend><label className="inline-flex min-h-11 items-center gap-2 font-semibold"><input type="checkbox" checked={all} onChange={() => setChosen(all ? [] : ids.map(x => x.id))} />All on this page</label>
      {ids.map(x => <label key={x.id} className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={chosen.includes(x.id)} onChange={() => setChosen(c => c.includes(x.id) ? c.filter(y => y !== x.id) : [...c, x.id])} />{x.number}</label>)}</fieldset>
    {chosen.length ? <div className="mt-2 flex flex-wrap gap-2"><a className={quiet} href={href("pdf")} target="_blank" rel="noreferrer">One PDF ({chosen.length})</a><a className={quiet} href={href("zip")}>Separate PDFs in a ZIP</a></div> : null}</details>{children}</div>;
}
