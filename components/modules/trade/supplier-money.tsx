"use client";
import { CommandForm, Fold, useTradeContext, type FormField } from "./kit";
import { day, money } from "@/lib/trade/model";
import { PAID_BY } from "@/lib/trade/model";

type Waiting = { id: string; number: string; day: string; reference: string | null; value: number | null };
/** Bills, payments and credits of one supplier. Nothing is edited: a wrong entry is reversed and recorded again. */
export function SupplierMoney({ id, unbilled, uncredited, opened }: { id: string; unbilled: Waiting[]; uncredited: Waiting[]; opened: boolean }) {
  const { t, sites, today } = useTradeContext(), fixed = { vendor_id: id }, only = sites.filter(s => s.is_active).length === 1 ? sites.find(s => s.is_active)!.id : "", pick = (list: Waiting[]) => list.map(x => [x.id, [x.number, x.reference, day(x.day), x.value ? money(x.value) : null].filter(Boolean).join(" · ")] as const);
  const site: FormField = { name: "site_id", label: "Site", type: "select", required: true, initial: only, options: sites.filter(s => s.is_active).map(s => [s.id, s.name] as const) }, amount = (label: string): FormField => ({ name: "amount", label, type: "number", required: true, min: 0.01, step: "0.01" }), gst = (label: string): FormField => ({ name: "gst", label, type: "number", min: 0, step: "0.01" }), note: FormField = { name: "note", label: "Note", wide: true };
  return <div className="space-y-3">
    <Fold title="Record a payment to the supplier"><CommandForm command="supplier.pay" fixed={fixed} submit="Record the payment" fields={[site, { name: "mode", label: "Mode", type: "select", required: true, options: PAID_BY }, amount("Amount paid"), { name: "reference", label: "Reference", hint: "Needed for UPI, bank and cheque" }, { name: "day", label: "Date", type: "date", initial: today, hint: "Cash is recorded on the day it leaves the drawer" }, note]} /></Fold>
    <Fold title="Record a bill" open={unbilled.length > 0}><CommandForm command="supplier.bill" fixed={fixed} submit="Record the bill" fields={[...(unbilled.length ? [{ name: "receipt_id", label: "For the goods received on", type: "select", wide: true, options: pick(unbilled), hint: "Leave empty when the bill is not for goods received here" } as FormField] : []), site, { name: "reference", label: "Bill number", required: true }, { name: "day", label: "Bill date", type: "date", initial: today }, amount("Bill amount with GST"), gst("GST in the bill"), note]} /></Fold>
    <Fold title="Record a credit from the supplier"><CommandForm command="supplier.credit" fixed={fixed} submit="Record the credit" fields={[...(uncredited.length ? [{ name: "return_id", label: "For the return", type: "select", wide: true, options: pick(uncredited) } as FormField] : []), site, { name: "reference", label: "Credit note number" }, { name: "day", label: "Date", type: "date", initial: today }, amount("Credit with GST"), gst("GST in the credit note"), note]} /></Fold>
    {opened ? null : <Fold title="Balance brought forward"><p className="mb-3 text-sm">{t("What was owed to this supplier before the first entry here. It is recorded once.")}</p><CommandForm command="supplier.opening" fixed={fixed} submit="Record the balance" fields={[site, amount("Amount owed"), { name: "day", label: "As on", type: "date", initial: today }, note]} /></Fold>}</div>;
}
export function ReverseEntry({ id }: { id: string }) {
  return <Fold title="Reverse this entry"><CommandForm command="supplier.reverse" fixed={{ id }} submit="Reverse it" variant="danger" confirm="Reverse this entry? Both stay in the ledger." fields={[{ name: "reason", label: "Reason", required: true, wide: true }]} /></Fold>;
}
