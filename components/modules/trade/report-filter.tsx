"use client";
import { useState } from "react";
import { CustomerFinder, ProductFinder, VendorFinder, useTradeContext } from "./kit";
/** A search box that puts the chosen record's id into the report's address. */
export function ReportEntityFilter({ kind, value }: { kind: "product" | "customer" | "vendor"; value: string }) {
  const { t } = useTradeContext();
  const [id, setId] = useState(value), [name, setName] = useState(value ? "Chosen" : ""), pick = (r: { id: string }, text: string) => { setId(r.id); setName(text); };
  return <div><input type="hidden" name={`${kind}_id`} value={id} />{kind === "product" ? <ProductFinder value={name} onPick={p => pick(p, p.sku)} /> : kind === "customer" ? <CustomerFinder value={name} onPick={c => pick(c as { id: string }, String(c.name))} /> : <VendorFinder value={name} onPick={v => pick(v as { id: string }, String(v.name))} />}{id ? <button type="button" className="min-h-9 text-xs font-bold underline" onClick={() => { setId(""); setName(""); }}>{t("Clear")}</button> : null}</div>;
}
