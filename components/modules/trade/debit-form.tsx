"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { roundHalfAway } from "@/lib/calculations/weight-basis";
import { length, money, qty } from "@/lib/trade/model";
import { Field, Message, input, useCommand, useTradeContext } from "./kit";

type Row = Record<string, any>;
/** Raises the amount of a posted bill. Nothing is added to the customer's account before another person approves. */
export function DebitForm({ doc }: { doc: Row }) {
  const { t } = useTradeContext(), { run, busy, message } = useCommand(), [v, setV] = useState<Record<string, { amount: string; note: string }>>({}), [reason, setReason] = useState(""), lines = doc.lines as Row[], on = lines.filter(l => Number(v[l.id]?.amount) > 0), set = (id: string, x: Partial<{ amount: string; note: string }>) => setV(o => ({ ...o, [id]: { ...(o[id] ?? { amount: "", note: "" }), ...x } }));
  const total = on.reduce((n, l) => n + Number(v[l.id].amount) + roundHalfAway(Number(v[l.id].amount) * Number(l.gst_percent ?? 0) / 100, 2), 0);
  return <form className="space-y-3" onSubmit={e => { e.preventDefault(); run("debit.ask", { invoice_id: doc.id, reason, lines: on.map(l => ({ line_id: l.id, amount: v[l.id].amount, ...(v[l.id].note.trim() ? { note: v[l.id].note } : {}) })) }, () => { setV({}); setReason(""); }); }}>
    <p className="text-sm">{t("Enter what is missing on each line, before GST. No material moves.")}</p>
    {lines.map(l => <div key={l.id} className="space-y-2 rounded-xl border border-slate-200 p-3"><p className="text-sm"><b>{l.sku ?? l.description}</b> {l.length_mm ? length(l.length_mm) : ""}<span className="block text-xs text-slate-600">{t("Billed {a}, GST {b} %", { a: money(l.taxable), b: qty(l.gst_percent) })}</span></p><div className="grid grid-cols-2 gap-2"><Field label="Add (₹)"><input className={input} inputMode="decimal" value={v[l.id]?.amount ?? ""} onChange={e => set(l.id, { amount: e.target.value })} /></Field><Field label="What for"><input className={input} maxLength={200} value={v[l.id]?.note ?? ""} onChange={e => set(l.id, { note: e.target.value })} /></Field></div></div>)}
    <Field label="Reason"><input className={input} required minLength={5} maxLength={300} value={reason} onChange={e => setReason(e.target.value)} /></Field>
    <p className="flex justify-between text-sm font-bold"><span>{t("Total with GST")}</span><span className="tabular-nums">{money(total)}</span></p>
    <Button type="submit" className="min-h-11" disabled={busy || !on.length || reason.trim().length < 5}>{t("Ask for approval")}</Button><Message value={message} /></form>;
}
