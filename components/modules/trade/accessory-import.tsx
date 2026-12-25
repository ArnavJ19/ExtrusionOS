"use client";
import Link from "next/link";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { AccessoryList } from "@/lib/trade/accessory-list";
import { Field, Message, box, input, useCommand, useTradeContext } from "./kit";

type Result = { checked: boolean; errors: { row: number; sku: string | null; error: string }[]; new: number; changed: number; message: string };
/** File, check, save. The database checks the whole list and saves all of it or nothing. */
export function AccessoryImport() {
  const { t, say } = useTradeContext(), file = useRef<HTMLInputElement>(null), [list, setList] = useState<AccessoryList | null>(null), [update, setUpdate] = useState(false), [problem, setProblem] = useState(""), [reading, setReading] = useState(false), [result, setResult] = useState<Result | null>(null), { run, busy, message, setMessage } = useCommand();
  const again = () => { setResult(null); setMessage(null); setProblem(""); };
  const rows = list?.rows.map(r => r.data) ?? [], ready = result?.checked && !result.errors.length, done = result && !result.checked;
  const read = async () => {
    const f = file.current?.files?.[0]; setList(null); again(); if (!f) return; setReading(true); const body = new FormData(); body.set("file", f);
    const r = await fetch("/api/ims/accessories", { method: "POST", body }).then(async x => ({ ok: x.ok, data: await x.json() }), () => null); setReading(false);
    if (!r) setProblem("The file could not be read. Try again."); else if (!r.ok) setProblem(r.data.error); else setList(r.data);
  };
  return <div className="space-y-4">
    <section className={`${box} space-y-3`}><h2 className="font-bold">{t("1. The list")}</h2><p className="text-sm">{t("Excel or CSV, up to 500 rows. The first row holds the headings: Code, Name and Unit are needed.")} <a className="font-bold underline" href="/api/ims/accessories">{t("Download an empty list")}</a></p>
      <Field label="Excel or CSV file"><input ref={file} className={input} type="file" accept=".xlsx,.csv" onChange={read} /></Field>{reading ? <p role="status" className="text-sm">{t("Reading…")}</p> : null}{problem ? <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-900">{say(problem)}</p> : null}</section>
    {list ? <section className={`${box} space-y-3`}><h2 className="font-bold">{t("2. Check")}</h2><p className="text-sm">{t("{a} rows. Columns read: {b}", { a: rows.length, b: list.used.map(x => t(x)).join(", ") })}</p>{list.ignored.length ? <p className="text-sm">{t("Columns left out: {a}", { a: list.ignored.join(", ") })}</p> : null}
      {list.missing.length ? <p role="alert" className="rounded-xl bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-950">{t("The list has no column for {a}. Rows for new items need it.", { a: list.missing.map(x => t(x)).join(", ") })}</p> : null}{list.repeated.length ? <p className="text-sm font-semibold">{t("Two columns mean the same; only the first is read: {a}", { a: list.repeated.join(", ") })}</p> : null}
      <label className="flex min-h-11 items-center gap-3 text-sm font-semibold"><input type="checkbox" className="h-5 w-5" checked={update} onChange={e => { setUpdate(e.target.checked); again(); }} />{t("Also change accessories that are already saved. Empty cells leave them as they are.")}</label>
      {done ? null : <Button type="button" variant={ready ? "secondary" : undefined} className="min-h-11" disabled={busy} onClick={() => run("product.import", { rows, update, check: true }, setResult)}>{t("Check the list")}</Button>}
      {result?.errors.length ? <><p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-900">{t("{a} rows need a correction. Nothing was saved.", { a: result.errors.length })}</p><ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto text-sm">{result.errors.map(e => <li key={e.row} className="py-2"><b>{t("Row {a}", { a: list.rows[e.row - 1]?.row ?? e.row })}{e.sku ? `, ${e.sku}` : ""}</b>: {say(e.error)}</li>)}</ul></> : <Message value={message} />}</section> : null}
    {ready ? <section className={`${box} space-y-3`}><h2 className="font-bold">{t("3. Save")}</h2><p className="text-sm">{t("{a} new, {b} to change", { a: result.new, b: result.changed })}</p><Button type="button" className="min-h-11" disabled={busy} onClick={() => run("product.import", { rows, update }, setResult)}>{t("Save the list")}</Button></section> : null}
    {done && !result.errors.length ? <Link className="inline-flex min-h-11 items-center font-bold underline" href="/ims/products?kind=accessory">{t("See the accessories")}</Link> : null}</div>;
}
