"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { signOutStaffAction } from "@/lib/actions/staff-security";
import { clearFloorDeviceData } from "@/lib/floor/device";
import { MESSAGE_KINDS, MESSAGE_STATES, readyText, whatsAppLink } from "@/lib/trade/message-text";
import { day, when } from "@/lib/trade/model";
import { CommandForm, Field, Fold, Message, box, input, note, useCommand, useTradeContext } from "./kit";
import { useOffline } from "./offline-context";

type Row = Record<string, any>;
type Say = { ok: boolean; text: string } | null;
const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async x => ({ ok: x.ok, body: await x.json().catch(() => ({})) as Row }), () => ({ ok: false, body: { error: "There is no connection. Nothing was changed." } as Row }));

/** A new password for somebody who forgot theirs. It is typed here and handed over in person; nothing is mailed. */
export function PasswordReset({ id, name, onDone }: { id: string; name: string; onDone?: () => void }) {
  const { t } = useTradeContext(), router = useRouter(), [v, setV] = useState(""), [show, setShow] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState<Say>(null);
  return <form className="space-y-3" autoComplete="off" onSubmit={async e => { e.preventDefault(); setBusy(true); setMessage(null); const r = await post(`/api/ims/logins/${id}/password`, { password: v }); setBusy(false); setMessage({ ok: r.ok, text: r.ok ? t("New password set for {name}. Hand it over in person.", { name }) : t(r.body.error ?? "Could not reset the password.") }); if (r.ok) { setV(""); router.refresh(); onDone?.(); } }}>
    <Field label="New password" hint={t("At least 8 characters with a capital letter, a small letter and a number")}><span className="flex gap-2"><input className={input} type={show ? "text" : "password"} required minLength={8} maxLength={72} autoComplete="new-password" value={v} onChange={e => setV(e.target.value)} /><Button type="button" variant="secondary" aria-pressed={show} onClick={() => setShow(!show)}>{t(show ? "Hide" : "Show")}</Button></span></Field>
    <Button type="submit" className="min-h-11" disabled={busy}>{busy ? t("Working…") : t("Set the password")}</Button><Message value={message} /></form>;
}
/** The dealer's logins: who can sign in, and what to do when a password or PIN is forgotten. */
export function LoginList({ rows, hq }: { rows: Row[]; hq: boolean }) {
  const { t } = useTradeContext(), clear = useCommand();
  return <div className="space-y-2">{rows.map(r => { const staff = r.role === "dealer_staff"; return <Fold key={r.id} title={[r.name ?? r.username, r.name ? r.username : null, t(staff ? "Staff" : "Dealer owner"), r.has_pin ? t("PIN set") : null].filter(Boolean).join(" · ")}>
    {r.mine ? <p className="text-sm">{t("This is you. Change your own password from your account security page.")}</p> : staff || hq ? <PasswordReset id={r.id} name={r.name ?? r.username} /> : <p className="text-sm">{t("Omalco resets the password of a dealer administrator.")}</p>}
    {r.has_pin ? <p className="mt-3"><Button type="button" variant="secondary" className="min-h-11" disabled={clear.busy} onClick={() => clear.run("pin.clear", { user_id: r.id })}>{t("Remove the PIN")}</Button></p> : null}</Fold>; })}<Message value={clear.message} /></div>;
}
export function PinForm({ has }: { has: boolean }) {
  const { t } = useTradeContext(), router = useRouter(), [v, setV] = useState({ password: "", pin: "", again: "" }), [busy, setBusy] = useState(false), [message, setMessage] = useState<Say>(null), clear = useCommand(), digits = (x: string) => x.replace(/\D/g, "").slice(0, 6);
  return <form className="grid max-w-md gap-3" autoComplete="off" onSubmit={async e => { e.preventDefault(); if (v.pin !== v.again) { setMessage({ ok: false, text: t("The two PINs are not the same.") }); return; } setBusy(true); setMessage(null); const r = await post("/api/ims/pin", { password: v.password, pin: v.pin }); setBusy(false); setMessage({ ok: r.ok, text: t(r.ok ? "Your PIN is saved. Use it on the shared counter computers." : r.body.error ?? "Could not save the PIN.") }); if (r.ok) { setV({ password: "", pin: "", again: "" }); router.refresh(); } }}>
    <Field label="Your password"><input className={input} type="password" required autoComplete="current-password" value={v.password} onChange={e => setV({ ...v, password: e.target.value })} /></Field>
    <Field label="New PIN" hint={t("4 to 6 digits, not 1111 or 1234")}><input className={input} type="password" inputMode="numeric" required minLength={4} autoComplete="off" value={v.pin} onChange={e => setV({ ...v, pin: digits(e.target.value) })} /></Field><Field label="The same PIN again"><input className={input} type="password" inputMode="numeric" required minLength={4} autoComplete="off" value={v.again} onChange={e => setV({ ...v, again: digits(e.target.value) })} /></Field>
    <p className="flex flex-wrap gap-2"><Button type="submit" className="min-h-11" disabled={busy}>{busy ? t("Working…") : t(has ? "Change the PIN" : "Save the PIN")}</Button>{has ? <Button type="button" variant="secondary" className="min-h-11" disabled={clear.busy} onClick={() => clear.run("pin.clear", {})}>{t("Remove the PIN")}</Button> : null}</p><Message value={message ?? clear.message} /></form>;
}
export function DeviceForms({ rows, shared }: { rows: Row[]; shared: boolean }) {
  const { t, unit } = useTradeContext(), router = useRouter(), [v, setV] = useState({ name: "", minutes: "5" }), [busy, setBusy] = useState(false), [message, setMessage] = useState<Say>(null), remove = useCommand(), key = useRef("");
  return <div className="space-y-4"><p className="text-sm">{t("On a shared counter computer, staff switch with their PIN instead of a password. Register it on the computer itself, in its own browser. It locks when nobody uses it.")}</p>
    {rows.length ? <ul className="divide-y divide-slate-100">{rows.map(r => <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span><b>{r.name}</b> · {t("locks after {n} minutes", { n: r.lock_minutes })} · {r.last_used_at ? t("last used {at}", { at: when(r.last_used_at) }) : t("never used")}</span><Button type="button" variant="secondary" className="min-h-11" disabled={remove.busy} onClick={() => { if (window.confirm(t("Remove {name}? PINs stop working on it.", { name: r.name }))) remove.run("device.revoke", { id: r.id }); }}>{t("Remove")}</Button></li>)}</ul> : null}<Message value={remove.message} />
    {shared ? <p className="text-sm font-semibold">{t("This computer is a shared counter.")}</p> : null}
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={async e => { e.preventDefault(); key.current ||= crypto.randomUUID(); setBusy(true); setMessage(null); const r = await post("/api/ims/device", { unit_id: unit, request_id: key.current, name: v.name, lock_minutes: Number(v.minutes) }); setBusy(false); setMessage({ ok: r.ok, text: t(r.ok ? "This computer is now a shared counter." : r.body.error ?? "Could not register this computer.") }); if (r.ok) { key.current = ""; setV({ ...v, name: "" }); router.refresh(); } }}>
      <Field label="Name of this computer"><input className={input} required minLength={2} maxLength={60} placeholder={t("Counter 1")} value={v.name} onChange={e => setV({ ...v, name: e.target.value })} /></Field><Field label="Lock after (minutes)"><input className={input} type="number" min={1} max={60} required value={v.minutes} onChange={e => setV({ ...v, minutes: e.target.value })} /></Field>
      <div className="space-y-2 sm:col-span-2"><Button type="submit" className="min-h-11" disabled={busy}>{busy ? t("Working…") : t("Make this computer a shared counter")}</Button><Message value={message} /></div></form></div>;
}
/** On a shared computer: hand over to the next person, and lock when nobody has touched it. Without a connection it stays open, because nobody could sign in again. */
export function SwitchPerson({ minutes }: { minutes: number }) {
  const { t } = useTradeContext(), { down } = useOffline(), last = useRef(0), going = useRef(false), offline = useRef(down);
  useEffect(() => { offline.current = down; });
  const leave = async () => { if (going.current || offline.current) return; going.current = true; const r = await signOutStaffAction().catch(() => ({ error: "x" })); if ("error" in r && r.error) { going.current = false; return; } clearFloorDeviceData(); window.location.replace("/pin"); };
  const go = useRef(leave); useEffect(() => { go.current = leave; });
  useEffect(() => { last.current = Date.now(); const seen = () => { last.current = Date.now(); }, kinds = ["pointerdown", "keydown", "scroll", "touchstart"] as const; kinds.forEach(k => window.addEventListener(k, seen, { passive: true, capture: true })); const timer = setInterval(() => { if (Date.now() - last.current > minutes * 60e3) void go.current(); }, 5000); return () => { clearInterval(timer); kinds.forEach(k => window.removeEventListener(k, seen, { capture: true })); }; }, [minutes]);
  return <button type="button" className="min-h-11 text-sm font-bold underline disabled:no-underline disabled:opacity-60" disabled={down} onClick={() => void leave()}>{t("Switch person")}</button>;
}

/** Which messages go out by themselves, and the approved template behind each. */
export function MessageRules({ rows, hq, ready }: { rows: Row[]; hq: boolean; ready: boolean }) {
  const { t } = useTradeContext();
  return <div className="space-y-3"><p className="text-sm">{t("Messages go only to customers who agreed. WhatsApp must approve the wording of each message first; Omalco records the approved template here.")}</p>{ready ? null : <p className={note}>{t("WhatsApp is not configured on this server yet. Messages wait and are dropped after 48 hours.")}</p>}
    {rows.map(r => { const k = MESSAGE_KINDS[r.kind]; return <Fold key={r.kind} title={`${t(k.label)}: ${t(r.enabled ? "on" : r.approved ? "off" : "no approved template")}`}><div className="space-y-4"><p className="text-sm">{t(k.when)}.</p>
      {r.approved ? <CommandForm key={`${r.enabled}${r.every_days}`} command="message.rule" fixed={{ kind: r.kind }} reset={false} submit="Save" fields={[{ name: "enabled", label: "Send automatically", type: "checkbox", initial: r.enabled }, ...(r.kind === "reminder" ? [{ name: "every_days", label: "Repeat every (days)", type: "number" as const, min: 1, max: 90, initial: r.every_days }] : [])]} /> : null}
      {hq ? <div className="space-y-3"><p className="text-sm">{t("Create this template in the WhatsApp account, in the category Utility")}{k.pdf ? t(", with a document header") : ""}:</p><p className="rounded-xl bg-slate-50 p-3 text-sm" lang="en">{k.body}</p><CommandForm key={`${r.template}${r.language}${r.approved}`} command="message.rule" fixed={{ kind: r.kind }} reset={false} submit="Save the template" variant="secondary" fields={[{ name: "template", label: "Template name", initial: r.template ?? `dealer_${r.kind}` }, { name: "language", label: "Language code", initial: r.language }, { name: "approved", label: "WhatsApp approved it", type: "checkbox", initial: r.approved }]} /></div> : null}</div></Fold>; })}</div>;
}
export function ConsentForm({ id, state }: { id: string; state: Row }) {
  const { t } = useTradeContext();
  return <div className="space-y-3"><p className="text-sm">{state.ok ? t("Agreed on {at}: {note}", { at: day(state.at), note: state.note ?? "" }) : state.at ? t("Stopped on {at}{note}", { at: day(state.at), note: state.note ? `: ${state.note}` : "" }) : t("This customer has not agreed to WhatsApp messages yet.")}</p>
    {state.ok ? <CommandForm command="message.consent" fixed={{ id, ok: false }} submit="Stop the messages" variant="secondary" /> : state.phone ? <CommandForm command="message.consent" fixed={{ id, ok: true }} submit="The customer agrees" fields={[{ name: "note", label: "How the customer agreed", required: true, wide: true, hint: t("For example: told us at the counter") }]} /> : <p className={note}>{t("Record a mobile number for this customer first.")}</p>}</div>;
}
/** Sends one document now. A walk-in customer is asked each time. */
export function SendOnWhatsApp({ doc, rows, rules }: { doc: Row; rows: Row[]; rules: Row[] }) {
  const { t } = useTradeContext(), kind = ["quotation", "proforma"].includes(doc.doc_type) ? "quote" : doc.doc_type, open = rules.find(r => r.kind === kind)?.approved, remind = doc.doc_type === "invoice" && Number(doc.due_amount) > 0 && rules.find(r => r.kind === "reminder")?.approved;
  return <div className="space-y-3">{rows.length ? <ul className="space-y-1 text-sm">{rows.map(r => <li key={r.id}>{t(MESSAGE_KINDS[r.kind].label)}: <b>{t(MESSAGE_STATES[r.status] ?? r.status)}</b>, {when(r.sent_at ?? r.at)}{r.error ? `. ${r.error}` : ""}</li>)}</ul> : null}
    {open ? <CommandForm command="message.send" fixed={{ id: doc.id }} submit="Send on WhatsApp" fields={doc.customer_id ? [] : [{ name: "phone", label: "Mobile number", required: true, initial: doc.party_phone ?? "" }, { name: "consent", label: "The customer agreed to this message", type: "checkbox", required: true }]} /> : <p className="text-sm">{t("Omalco has not recorded an approved WhatsApp template for this document yet.")}</p>}
    {remind ? <CommandForm command="message.send" fixed={{ id: doc.id, reminder: true, consent: true }} submit="Send a payment reminder" variant="secondary" /> : null}</div>;
}
/** The picked order is ready: tell the customer, and keep who said it and when. */
export function TellCustomer({ id, info, automatic }: { id: string; info: Row; automatic: boolean }) {
  const { t, lang } = useTradeContext(), text = readyText(info as Parameters<typeof readyText>[0]), told = info.told, a = useCommand(), send = info.template && info.agreed;
  const how: Record<string, string> = { whatsapp: "on WhatsApp", phone: "by phone", in_person: "in person" };
  return <div className="space-y-3">{told ? <p className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-900">{told.by_name ? t("{a} told the customer {b}, {c}.", { a: told.by_name, b: t(how[told.channel]), c: when(told.at) }) : t("The customer was told by an automatic WhatsApp message, {a}.", { a: when(told.at) })}</p> : <p className="text-sm">{t("Everything is picked. The customer does not know yet.")}{automatic && info.agreed ? ` ${t("An automatic message is on its way.")}` : ""}</p>}
    {info.stopped ? <p className="text-sm font-semibold">{t("This customer asked for no WhatsApp messages. Call instead.")}</p> : <><p className="whitespace-pre-wrap rounded-xl bg-slate-50 p-3 text-sm [overflow-wrap:anywhere]" lang={lang}>{text}</p>
      <a className="inline-flex min-h-11 items-center rounded-2xl bg-slate-950 px-4 text-sm font-bold text-white" target="_blank" rel="noreferrer" href={whatsAppLink(info.phone, text)} onClick={() => { if (!a.busy) a.run("order.told", { id, channel: "whatsapp" }); }}>{info.phone ? t("Tell {a} on WhatsApp", { a: info.customer }) : t("Choose the chat in WhatsApp")}</a></>}
    <div className="flex flex-wrap gap-2"><Button type="button" variant="secondary" className="min-h-11" disabled={a.busy} onClick={() => a.run("order.told", { id, channel: "phone" })}>{t("I told them by phone")}</Button><Button type="button" variant="secondary" className="min-h-11" disabled={a.busy} onClick={() => a.run("order.told", { id, channel: "in_person" })}>{t("I told them in person")}</Button>{send ? <Button type="button" variant="secondary" className="min-h-11" disabled={a.busy} onClick={() => a.run("message.send", { id, ready: true })}>{t("Send from the dealer's WhatsApp number")}</Button> : null}</div><Message value={a.message} /></div>;
}
export function MessageButtons({ r }: { r: Row }) {
  const { t } = useTradeContext(), { run, busy, message } = useCommand();
  if (r.status === "unsure") return <div className="space-y-2"><p className="text-xs">{t("Ask the customer first.")}</p><p className="flex flex-wrap gap-2"><Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => run("message.arrived", { id: r.id })}>{t("The customer has it")}</Button><Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => run("message.retry", { id: r.id })}>{t("Send again")}</Button></p><Message value={message} /></div>;
  if (!["failed", "queued"].includes(r.status)) return <Message value={message} />;
  return <><Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => run(r.status === "failed" ? "message.retry" : "message.cancel", { id: r.id })}>{t(r.status === "failed" ? "Send again" : "Stop it")}</Button><Message value={message} /></>;
}
/** An offline sale the server could not bill: try again after the cause is fixed, or record how it was settled. */
export function SlipActions({ r }: { r: Row }) {
  const { t, scan_rule } = useTradeContext(), retry = useCommand(), open: Row[] = scan_rule ? r.lines.map((l: Row, i: number) => ({ ...l, line_no: i + 1 })).filter((l: Row) => !l.scanned) : [], [scans, setScans] = useState<Record<number, string>>({});
  return <div className="space-y-3">{open.length ? <div className="grid gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 sm:grid-cols-2"><p className="text-sm font-semibold text-amber-950 sm:col-span-2">{t("These lines were sold without a scan. Scan the bundle each was taken from; the bill then says that the scan came later.")}</p>{open.map(l => <Field key={l.line_no} label={t("Bundle of line {a}", { a: l.line_no })}><input className={input} value={scans[l.line_no] ?? ""} maxLength={300} autoComplete="off" autoCapitalize="characters" onChange={e => setScans({ ...scans, [l.line_no]: e.target.value })} /></Field>)}</div> : null}<Button type="button" className="min-h-11" disabled={retry.busy || open.some(l => !scans[l.line_no]?.trim())} onClick={() => retry.run("offline.retry", { id: r.id, ...(open.length ? { scans: open.map(l => ({ line_no: l.line_no, scan: scans[l.line_no].trim() })) } : {}) })}>{retry.busy ? t("Working…") : t("Bill it now")}</Button><Message value={retry.message} />
    <Fold title="Settle it another way"><CommandForm command="offline.close" fixed={{ id: r.id }} submit="Record how it was settled" variant="secondary" fields={[{ name: "note", label: "How it was settled", required: true, wide: true, hint: t("For example the number of the bill made by hand, or that material and money were returned") }]} /></Fold></div>;
}
/** The copy this device keeps for work without a connection. */
export function OfflineCopy() {
  const { t } = useTradeContext(), { pack, down, copy } = useOffline();
  return <section className={`${box} mb-4`}><h2 className="font-bold">{t("Work without a connection")}</h2><p className="mt-1 text-sm">{t("Keeps today's stock, prices, customers and open work on this device, so the counter and the store can go on when the internet stops. The copy is removed when you sign out.")}</p>
    {pack ? <p className="mt-2 text-sm font-semibold">{t("On this device: {products} products, {lots} bundles, {customers} customers, from {at}.", { products: pack.products.length, lots: pack.lots.length, customers: pack.customers.length, at: when(pack.at) })}</p> : null}
    <p className="mt-3 flex flex-wrap gap-2"><Button type="button" className="min-h-11" disabled={copy.busy || down} onClick={() => void copy.refresh()}>{copy.busy ? t("Working…") : copy.kept ? t("Refresh the copy") : t("Keep a copy on this device")}</Button>{copy.kept ? <Button type="button" variant="secondary" className="min-h-11" disabled={copy.busy} onClick={() => void copy.forget()}>{t("Remove the copy")}</Button> : null}</p>{copy.note ? <p role="status" className="mt-3 text-sm font-semibold">{copy.note}</p> : null}</section>;
}
