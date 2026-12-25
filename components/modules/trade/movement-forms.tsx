"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { LEDGER_PERIODS, LEDGER_TYPES, ledgerType, type LedgerPeriod } from "@/lib/trade/movement-ledger";
import { CommandForm, Field, Fold, box, input, useTradeContext } from "./kit";

/** Pick a period (preset or own dates), a type and a site, and open the ledger PDF. */
export function LedgerPdfForm() {
  const { t, sites, today, lang } = useTradeContext(), [period, setPeriod] = useState<LedgerPeriod>("today"), [from, setFrom] = useState(today), [to, setTo] = useState(today), custom = period === "custom", wrong = custom && (!from || !to || to < from), open = sites.filter(s => s.is_active);
  return <form action="/api/ims/movements" method="get" target="_blank" className={`${box} flex flex-wrap items-end gap-3`}>
    <Field label="Period" className="min-w-44 flex-1 sm:flex-none"><select className={input} name="period" value={period} onChange={e => setPeriod(e.target.value as LedgerPeriod)}>{Object.entries(LEDGER_PERIODS).map(([k, l]) => <option key={k} value={k}>{t(l)}</option>)}</select></Field>
    {custom ? <><Field label="From"><input className={input} type="date" name="from" value={from} max={today} required onChange={e => setFrom(e.target.value)} /></Field><Field label="To"><input className={input} type="date" name="to" value={to} min={from} max={today} required onChange={e => setTo(e.target.value)} /></Field></> : null}
    <Field label="Movement type" className="min-w-44 flex-1 sm:flex-none"><select className={input} name="type" defaultValue=""><option value="">{t("All types")}</option>{Object.keys(LEDGER_TYPES).map(k => <option key={k} value={k}>{ledgerType(k, lang)}</option>)}</select></Field>
    {open.length > 1 ? <Field label="Warehouse" className="min-w-44 flex-1 sm:flex-none"><select className={input} name="site" defaultValue=""><option value="">{t("All warehouses")}</option>{open.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field> : null}
    <Button type="submit" className="min-h-11" disabled={wrong}>{t("Download PDF")}</Button>{lang === "hi" ? <Button type="submit" variant="secondary" className="min-h-11" name="lang" value="en" disabled={wrong}>{t("PDF in English")}</Button> : null}
    {wrong ? <p role="alert" className="basis-full text-sm font-semibold text-rose-800">{t("The end date is before the start date.")}</p> : null}</form>;
}
export function ReverseIssue({ id, pieces, sku, bundle, issue, movement }: { id: string; pieces: string; sku: string; bundle: string; issue: string; movement: string }) {
  const { t } = useTradeContext();
  return <Fold title="Reverse"><p className="mb-3 whitespace-normal text-sm">{t("This returns {a} of {b} ({c} · {d}) to stock. The original entry {e} stays on the ledger.", { a: pieces, b: sku, c: bundle, d: issue, e: movement })}</p><CommandForm command="issue.reverse" fixed={{ id }} submit="Reverse issue" variant="danger" fields={[{ name: "reason", label: "Reason", required: true, wide: true, hint: "For example: customer returned it, wrong bundle picked" }]} /></Fold>;
}
