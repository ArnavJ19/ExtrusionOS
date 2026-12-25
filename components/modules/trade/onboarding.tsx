"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ACCOUNT_KINDS, BUSINESS_TYPES, GST_STATES } from "@/lib/trade/model";
import { CommandForm, Fold, Message, useCommand, useTradeContext, type FormField } from "./kit";

type Row = Record<string, any>;
const states = GST_STATES.map(([c, n]) => [c, `${c} ${n}`] as const);

/** The complete business details of a dealer. Used on the first day and later in the settings. */
export function BusinessForm({ business, next }: { business: Row | null; next?: string }) {
  const router = useRouter(), v = business ?? {}, f = (name: string, label: string, extra: Partial<FormField> = {}): FormField => ({ name, label, initial: v[name] ?? "", ...extra });
  return <CommandForm command="onboarding.business" reset={false} clearable submit={next ? "Save and continue" : "Save the details"} onDone={next ? () => router.push(next) : undefined} fields={[
    f("legal_name", "Legal name", { required: true, hint: "Exactly as on the GST certificate or PAN card" }), f("trade_name", "Trade name", { hint: "Only if it is different" }), { name: "business_type", label: "Type of business", type: "select", required: true, initial: v.business_type ?? "", options: BUSINESS_TYPES },
    { name: "gst_registered", label: "Registered for GST", type: "checkbox", initial: v.gst_registered ?? true }, f("gstin", "GSTIN", { show: x => Boolean(x.gst_registered), required: true, hint: "15 characters; the PAN is read from it" }), f("pan", "PAN", { show: x => !x.gst_registered, required: true }), f("udyam_no", "Udyam number", { hint: "If you are a registered MSME: UDYAM-XX-00-0000000" }),
    f("contact_person", "Contact person", { required: true }), f("phone", "Phone", { required: true, hint: "10 digits" }), f("email", "Email", { required: true }), f("address", "Address", { type: "textarea", required: true }), f("city", "City", { required: true }), f("state_code", "State", { type: "select", required: true, options: states }), f("pincode", "PIN code", { required: true }), f("terms", "Terms printed on documents", { type: "textarea" })]} />;
}

function AccountForm({ a, onDone }: { a?: Row; onDone?: () => void }) {
  const f = (name: string, label: string, extra: Partial<FormField> = {}): FormField => ({ name, label, initial: a?.[name] ?? "", ...extra });
  return <CommandForm command="bank.save" fixed={a ? { id: a.id } : undefined} reset={!a} clearable submit={a ? "Save the account" : "Add the account"} onDone={onDone} fields={[f("account_name", "Name on the account", { required: true }), f("bank_name", "Bank", { required: true }), f("account_no", "Account number", { required: true }), f("account_no_again", "Account number again", { required: true, initial: a?.account_no ?? "" }), f("ifsc", "IFSC", { required: true, hint: "11 characters, printed on the cheque book" }), f("branch", "Branch"),
    { name: "account_type", label: "Kind of account", type: "select", required: true, initial: a?.account_type ?? "current", options: ACCOUNT_KINDS }, f("upi_id", "UPI ID", { hint: "Optional, as name@bank" }), { name: "show_on_documents", label: "Print on quotations and bills", type: "checkbox", initial: a?.show_on_documents ?? true }]} />;
}
export function BankAccounts({ rows }: { rows: Row[] }) {
  const { t } = useTradeContext(), { run, busy, message } = useCommand();
  return <div className="space-y-3">{rows.map(a => <section key={a.id} className="rounded-2xl border border-slate-200 p-4 text-sm">
    <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0 [overflow-wrap:anywhere]"><h3 className="font-bold">{a.bank_name}{a.is_primary ? <span className="ml-2 rounded-full bg-emerald-100 px-2.5 py-1 text-xs text-emerald-900">{t("Main account")}</span> : null}</h3><p>{a.account_name}</p><p>{t("A/c {no}, IFSC {ifsc}", { no: a.account_no, ifsc: a.ifsc })}</p><p className="text-slate-700">{[t(ACCOUNT_KINDS.find(([k]) => k === a.account_type)?.[1] ?? ""), a.branch, a.upi_id].filter(Boolean).join(" · ")}</p>{a.show_on_documents ? null : <p className="font-semibold">{t("Not printed on bills")}</p>}</div>
      <div className="flex flex-wrap gap-2">{a.is_primary ? null : <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => run("bank.primary", { id: a.id })}>{t("Make it the main account")}</Button>}<Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => { if (window.confirm(t("Remove the account {no}?", { no: a.account_no }))) run("bank.remove", { id: a.id }); }}>{t("Remove")}</Button></div></div>
    <div className="mt-3"><Fold title="Change this account"><AccountForm key={JSON.stringify(a)} a={a} /></Fold></div></section>)}
    <Message value={message} /><Fold key={rows.length} title={rows.length ? "Add another bank account" : "Add a bank account"} open={!rows.length}><AccountForm /></Fold></div>;
}
export function ConfirmOnboarding() {
  const { t } = useTradeContext(), router = useRouter(), [ok, setOk] = useState(false), { run, busy, message } = useCommand(() => router.push("/ims"));
  return <div className="space-y-3"><label className="flex min-h-11 items-center gap-3 text-sm font-semibold"><input type="checkbox" className="h-5 w-5 shrink-0" checked={ok} onChange={e => setOk(e.target.checked)} />{t("I have checked these details. They are correct and will print on my bills.")}</label><Button type="button" className="min-h-11" disabled={!ok || busy} onClick={() => run("onboarding.complete", { confirmed: true })}>{busy ? t("Saving…") : t("Finish and start working")}</Button><Message value={message} /></div>;
}
