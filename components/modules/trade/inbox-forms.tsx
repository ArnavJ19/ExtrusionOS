"use client";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { messageKind } from "@/lib/trade/message-text";
import { money, when } from "@/lib/trade/model";
import { CommandForm, Field, Fold, Message, input, note, useCommand, useTradeContext } from "./kit";

type Row = Record<string, any>;
/** The answer of a person. Whoever answers has the conversation; the AI stays silent there. */
export function ChatReply({ v }: { v: Row }) {
  const { t } = useTradeContext(), papers = (v.papers as Row[]).filter(x => ["approved", "sent"].includes(x.status)), allow = useCommand();
  if (v.stopped) return <div className="space-y-3"><p className={note}>{t("The customer asked for no messages. Call them instead.")}</p><Fold title="The customer agrees to messages again"><CommandForm command="chat.allow" fixed={{ id: v.id }} submit="Allow messages again" variant="secondary" fields={[{ name: "note", label: "How the customer agreed", required: true, wide: true }]} /></Fold><Message value={allow.message} /></div>;
  if (!v.channel_open) return <p className={note}>{t("This number or address is no longer used. Call the customer.")}</p>;
  if (!v.can_write) return <p className={note}>{t("The customer last wrote more than 24 hours ago. WhatsApp takes no written answer until they write again. Call the customer.")}</p>;
  return <div className="space-y-4">{v.channel === "whatsapp" && v.until ? <p className="text-sm">{t("WhatsApp takes answers until {a}.", { a: when(v.until) })}</p> : null}
    <CommandForm command="chat.reply" fixed={{ id: v.id }} submit="Send the answer" fields={[{ name: "text", label: "Your answer", type: "textarea", required: true }]} />
    {papers.length ? <Fold title="Send a quotation or proforma"><CommandForm key={papers.map(x => x.id).join()} command="chat.paper" fixed={{ id: v.id }} submit="Send it with the PDF" variant="secondary" fields={[{ name: "doc_id", label: "Document", type: "select", required: true, initial: papers[0].id, options: papers.map(x => [x.id, `${x.doc_no} · ${money(x.total)}`] as const) }, { name: "text", label: "Text with it", wide: true }]} /></Fold> : null}</div>;
}
export function ChatActions({ v }: { v: Row }) {
  const { t } = useTradeContext(), { run, busy, message } = useCommand(), b = (command: string, label: string) => <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => run(command, { id: v.id })}>{t(label)}</Button>, works = ["simulation", "supervised", "autonomous"].includes(v.ai);
  return <div className="space-y-3"><p className="flex flex-wrap gap-2">{v.handler === "ai" || !v.mine ? b("chat.take", "Take it over") : null}{v.handler === "person" ? b("chat.release", works ? "Give it back to the AI" : "Give it back") : null}{v.waiting ? b("chat.done", "No answer needed") : null}</p><Message value={message} /></div>;
}
export function ChatCustomer({ v }: { v: Row }) {
  const { t } = useTradeContext();
  return <Fold title={v.customer ? "Link another customer" : "Link a saved customer"} open={!v.customer}><CommandForm command="chat.customer" fixed={{ id: v.id }} submit="Link the customer" fields={[{ name: "customer_id", label: "Customer", type: "customer", required: true, wide: true }]} /><p className="mt-2 text-sm"><Link className="font-bold underline" href="/ims/customers?new=1">{t("Add a new customer")}</Link></p></Fold>;
}
/** A message the AI wrote and may not send by itself: a person sends it, changes it first, or stops it. */
export function HeldMessage({ r, can, stopped }: { r: Row; can: boolean; stopped?: boolean }) {
  const { t } = useTradeContext(), text = String(r.text ?? r.body ?? ""), [v, setV] = useState(text), a = useCommand();
  if (!can) return <div className="space-y-2"><p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{text}</p><p className="text-sm font-semibold">{t("The sales manager approves this message.")}</p></div>;
  return <div className="space-y-3"><Field label={`${t(messageKind(r.kind))}${r.doc_no ? ` ${r.doc_no}` : ""}`}><textarea className={`${input} min-h-56`} value={v} maxLength={r.kind === "quote" ? 1000 : 4000} onChange={e => setV(e.target.value)} /></Field>
    {stopped ? <p className="text-sm font-semibold">{t("The AI is stopped. Start it again to send this, or answer yourself.")}</p> : null}<p className="flex flex-wrap gap-2"><Button type="button" className="min-h-11" disabled={a.busy || stopped || !v.trim()} onClick={() => a.run("ai.approve", { id: r.id, ...(v.trim() !== text.trim() ? { text: v.trim() } : {}) })}>{a.busy ? t("Working…") : t("Approve and send")}</Button><Button type="button" variant="secondary" className="min-h-11" disabled={a.busy} onClick={() => a.run("ai.discard", { id: r.id })}>{t("Do not send")}</Button></p><Message value={a.message} /></div>;
}
/** Works at once and needs no reason. Only the administrator starts it again. */
export function StopAi({ state, can, start }: { state: string; can: boolean; start: boolean }) {
  const { t } = useTradeContext(), { run, busy, message } = useCommand();
  return <div className="space-y-2">{state === "stopped" ? start ? <Button type="button" className="min-h-11" disabled={busy} onClick={() => run("ai.start", {})}>{t("Start the AI again")}</Button> : <p className="text-sm font-semibold">{t("Only the dealer's administrator starts it again.")}</p>
    : ["simulation", "supervised", "autonomous"].includes(state) && can ? <Button type="button" variant="danger" className="min-h-11" disabled={busy} onClick={() => run("ai.stop", {})}>{t("Stop the AI now")}</Button> : null}<Message value={message} /></div>;
}
export function SalesRules({ r }: { r: Row }) {
  const { t } = useTradeContext(), auto = (v: Row) => v.mode === "autonomous", more = (v: Row) => Boolean(v.follow_on);
  return <div className="space-y-3"><p className="text-sm">{t("The AI reads what customers write and proposes. Prices, stock and rights are checked by the system, and anything unclear goes to a person.")}</p>
    <CommandForm key={String(r.changed_at)} command="ai.rules" reset={false} submit="Save" fields={[{ name: "is_on", label: "The AI reads incoming messages", type: "checkbox", initial: r.is_on, wide: true },
      { name: "mode", label: "How it works", type: "select", required: true, wide: true, initial: r.mode, options: [["simulation", "Trial: it writes, nothing is sent"], ["supervised", "A person approves each message"], ["autonomous", "It sends by itself what is allowed below"]] },
      { name: "reply_on", label: "It may send questions and answers", type: "checkbox", initial: r.reply_on, show: auto }, { name: "paper_on", label: "It may send the proforma", type: "checkbox", initial: r.paper_on, show: auto }, { name: "order_on", label: "It may make the order after a clear yes", type: "checkbox", initial: r.order_on, show: auto, wide: true },
      { name: "wait_seconds", label: "Wait for more messages (seconds)", type: "number", min: 0, max: 3600, step: "1", initial: r.wait_seconds }, { name: "follow_on", label: "Remind customers who do not answer", type: "checkbox", initial: r.follow_on, wide: true },
      { name: "follow_max", label: "Reminders at most", type: "number", min: 1, max: 5, step: "1", initial: r.follow_max, show: more }, { name: "follow_hours", label: "Hours until each reminder", initial: (r.follow_hours ?? []).join(", "), hint: t("For example 24, 72"), show: more },
      { name: "quiet_from", label: "No reminder from (hour)", type: "number", min: 0, max: 23, step: "1", initial: r.quiet_from, show: more }, { name: "quiet_to", label: "No reminder until (hour)", type: "number", min: 0, max: 23, step: "1", initial: r.quiet_to, show: more }]}
      transform={v => ({ ...v, ...(v.mode === "autonomous" ? {} : { reply_on: r.reply_on, paper_on: r.paper_on, order_on: r.order_on }), ...(v.follow_on ? {} : { follow_max: r.follow_max, follow_hours: (r.follow_hours ?? []).join(", "), quiet_from: r.quiet_from, quiet_to: r.quiet_to }) })} /></div>;
}
/** The dealer's own number and address. What is sent to them becomes an enquiry of this dealer. */
export function ChannelForms({ rows, hq }: { rows: Row[]; hq: boolean }) {
  const { t } = useTradeContext(), close = useCommand(), open = rows.filter(r => r.active), free = (["whatsapp", "email"] as const).filter(c => !open.some(r => r.channel === c));
  return <div className="space-y-3"><p className="text-sm">{t("Messages to the dealer's own WhatsApp number or email address become enquiries of this dealer.")}</p>
    {rows.length ? <ul className="divide-y divide-slate-100">{rows.map(r => <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span className="min-w-0 [overflow-wrap:anywhere]"><b>{r.label}</b> · {t(r.channel === "email" ? "Email" : "WhatsApp")}{r.address ? ` · ${r.address}` : ""} · {r.site}{r.active ? "" : ` · ${t("closed on {a}", { a: when(r.closed_at) })}`}</span>{hq && r.active ? <Button type="button" variant="secondary" className="min-h-11" disabled={close.busy} onClick={() => { if (window.confirm(t("Close {a}? New messages to it are no longer taken.", { a: r.label }))) close.run("channel.close", { id: r.id }); }}>{t("Close")}</Button> : null}</li>)}</ul> : <p className="text-sm font-semibold">{t("No number or address is recorded yet.")}</p>}<Message value={close.message} />
    {hq ? free.map(c => <Fold key={c} title={c === "email" ? "Add the email address" : "Add the WhatsApp number"}><CommandForm command="channel.save" fixed={{ channel: c }} submit="Save" fields={[{ name: "address", label: c === "email" ? "Email address" : "Phone number ID", required: true, hint: c === "email" ? undefined : t("From the WhatsApp account: digits only, not the phone number") }, { name: "label", label: "What customers see", required: true }, { name: "site_id", label: "Site that answers", type: "site", required: true, wide: true }]} /></Fold>) : <p className="text-sm">{t("Omalco records the numbers and addresses.")}</p>}</div>;
}
