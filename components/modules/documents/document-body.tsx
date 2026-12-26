import type { DocSpec } from "@/lib/documents/types";
import { HIDDEN, checkRows, fieldValue, formatValue, indexEntries, tableRows, type DocContent, type DocEntry } from "@/lib/documents/values";

export const sectionCard = "overflow-hidden rounded-2xl border border-neutral-200 bg-white";
const LIMIT = 200;
/** The document as it stands, read only. Nothing recorded is shown as "Not recorded", never as zero. */
export function DocumentBody({ spec, content, entries }: { spec: DocSpec; content: DocContent; entries: DocEntry[] }) {
  const index = indexEntries(entries), none = <span className="text-neutral-500">Not recorded</span>;
  return <div className="space-y-4">{spec.blocks.map(b => {
    if (b.t === "note") return <p key={b.k} className="rounded-xl border border-neutral-300 bg-neutral-50 p-3 text-sm font-semibold">{b.text}</p>;
    if (b.t === "fields") return <section key={b.k} className={sectionCard}><h3 className="border-b border-neutral-200 bg-neutral-50 px-4 py-2 text-sm font-bold">{b.title}</h3><dl className="grid gap-x-6 gap-y-3 p-4 text-sm sm:grid-cols-2 xl:grid-cols-3">{b.fields.map(f => { const { value, hidden } = fieldValue(b.k, f, content, index), text = formatValue(f.type, value); return <div key={f.k} className="min-w-0"><dt className="text-xs text-neutral-600">{f.label}{f.unit ? ` (${f.unit})` : ""}</dt><dd className="font-semibold [overflow-wrap:anywhere]">{hidden ? HIDDEN : text || none}</dd></div>; })}</dl></section>;
    if (b.t === "check") return <section key={b.k} className={sectionCard}><h3 className="border-b border-neutral-200 bg-neutral-50 px-4 py-2 text-sm font-bold">{b.title}</h3><ul className="divide-y divide-neutral-100 text-sm">{checkRows(b, index).map(r => <li key={r.k} className="flex justify-between gap-4 px-4 py-2"><span>{r.label}</span><span className={`font-semibold ${r.value === "no" ? "text-red-700" : ""}`}>{formatValue("check", r.value) || none}</span></li>)}</ul></section>;
    const rows = tableRows(b, content, entries), hidden = content.hidden.includes(b.k), num = (t: string) => ["num", "int", "money"].includes(t);
    return <section key={b.k} className={sectionCard}><h3 className="border-b border-neutral-200 bg-neutral-50 px-4 py-2 text-sm font-bold">{b.title}</h3>{hidden ? <p className="p-4 text-sm">{HIDDEN}</p> : !rows.length ? <p className="p-4 text-sm text-neutral-700">No records.</p> : <div className="max-h-[36rem] overflow-auto"><table className="w-full text-sm"><thead className="sticky top-0 bg-white shadow-[0_1px_0_#e5e5e5]"><tr>{b.cols.map(c => <th key={c.c} scope="col" className={`whitespace-nowrap px-3 py-2 ${num(c.type) ? "text-right" : "text-left"}`}>{c.label}</th>)}{b.extra.map(x => <th key={x.k} scope="col" className={`whitespace-nowrap px-3 py-2 ${num(x.type) ? "text-right" : "text-left"}`}>{x.label}{x.unit ? ` (${x.unit})` : ""}</th>)}</tr></thead>
      <tbody className="divide-y divide-neutral-100">{rows.slice(0, LIMIT).map(r => <tr key={r.key}>{b.cols.map(c => <td key={c.c} className={`px-3 py-2 ${num(c.type) ? "text-right tabular-nums" : ""}`}>{formatValue(c.type, r.source[c.c])}</td>)}{b.extra.map(x => <td key={x.k} className={`px-3 py-2 ${num(x.type) ? "text-right tabular-nums" : ""}`}>{formatValue(x.type, r.recorded[x.k])}</td>)}</tr>)}</tbody></table></div>}
      {rows.length > LIMIT ? <p className="border-t border-neutral-100 p-3 text-sm text-neutral-700">The first {LIMIT} of {rows.length} lines are shown. The PDF, Excel and CSV files have every line.</p> : null}</section>;
  })}</div>;
}
