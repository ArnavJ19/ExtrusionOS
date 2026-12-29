"use client";

// FS-48 WhatsApp Business screens: each message type with its approved template and an on/off switch, whether the
// provider and webhook are configured, the outbox (queued, sent, delivered, read, failed) and the inbox of replies
// (live), and the customer record's WhatsApp panel (consent with how they agreed, and the conversation).
import { useEffect, useState } from "react";
import Link from "next/link";
import { MessageCircle } from "lucide-react";
import { CUSTOMER_MESSAGE_TYPES, MESSAGE_TYPES, indianDateTime, type MessageType } from "@/lib/comms/commands";
import { useLiveTables } from "@/lib/realtime/live";
import { DeliverNowButton } from "./events";
import { Empty, Loading, Notice, Pager, StateBadge, Tile, btn, btnDark, commsCall, input, useRead } from "./kit";

type Providers = { email: boolean; whatsapp: boolean; whatsapp_webhook: boolean; push: boolean };
type Overview = { types: { message_type: MessageType; enabled: boolean; template_id: string | null; template_name: string | null; template_status: string | null; body: string | null; sent_30d: number; failed_30d: number }[];
  templates: { id: string; name: string; status: string; category: string | null }[]; opted_in_customers: number; queued: number; unread_replies: number; can_edit: boolean };

const TEMPLATE_STATUS: Record<string, string> = { approved: "Approved by WhatsApp", pending_provider: "Waiting for WhatsApp approval", pending: "Waiting for WhatsApp approval", rejected: "Rejected by WhatsApp", draft: "Draft" };

function ProviderRow({ ok, label, help }: { ok: boolean; label: string; help: string }) {
  return <li className="flex items-start gap-2 text-sm"><span className={`mt-0.5 inline-flex shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-black ${ok ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-950"}`}>{ok ? "Set up" : "Not set up"}</span><span><b>{label}</b> — {help}</span></li>;
}

export function BusinessConsole({ providers }: { providers: Providers }) {
  const o = useRead<Overview>("wa_overview", {});
  useLiveTables("wa-overview", ["outbound_messages", "whatsapp_inbound_messages"], () => { void o.reload(); });
  const [message, setMessage] = useState<{ tone: "ok" | "fail"; text: string } | null>(null);
  async function setType(type: MessageType, patch: { enabled?: boolean; template_id?: string | null }) {
    const r = await commsCall("wa_type_set", { message_type: type, ...patch });
    setMessage(r.success ? { tone: "ok", text: `${MESSAGE_TYPES[type]} saved.` } : { tone: "fail", text: r.error }); void o.reload();
  }
  const d = o.data;
  return <div className="space-y-5">
    <div className="flex flex-wrap gap-2">
      <Link href="/communications/business/outbox" className={btnDark}>Outbox</Link>
      <Link href="/communications/business/inbox" className={btn}>Replies{d?.unread_replies ? ` (${d.unread_replies})` : ""}</Link>
      <Link href="/communications/whatsapp" className={btn}>Templates and manual log</Link>
      {d?.can_edit ? <DeliverNowButton /> : null}
    </div>
    {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
    {o.error ? <Notice tone="fail">{o.error}</Notice> : null}
    <section className="space-y-2 rounded-3xl border bg-white p-4">
      <h2 className="font-black">Provider</h2>
      <ul className="space-y-1">
        <ProviderRow ok={providers.whatsapp} label="WhatsApp Cloud API" help="the Meta access token and phone number id; without them messages stay queued and nothing is marked failed." />
        <ProviderRow ok={providers.whatsapp_webhook} label="Webhook" help="app secret and verify token, so delivered/read ticks and customer replies come back to /api/whatsapp/webhook." />
        <ProviderRow ok={providers.email} label="Email" help="Resend or the email webhook, for alerts, digests and scheduled reports." />
        <ProviderRow ok={providers.push} label="Push" help="VAPID keys, so phones and browsers can receive act-now alerts." />
      </ul>
      <p className="text-xs text-slate-600">The database queues messages every two minutes. They leave this server when the delivery route runs: instantly when pg_net is set up, otherwise on the daily run or when an owner presses Deliver now.</p>
    </section>
    {o.loading && !d ? <Loading /> : null}
    {d ? <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <Tile label="Customers opted in" value={d.opted_in_customers} hint="Customer messages go only to these" />
        <Tile label="Waiting to send" value={d.queued} tone={d.queued ? "warn" : "plain"} />
        <Tile label="Replies this week, not handled" value={d.unread_replies} tone={d.unread_replies ? "warn" : "plain"} />
      </div>
      <section className="space-y-3 rounded-3xl border bg-white p-4">
        <h2 className="font-black">Message types</h2>
        <p className="text-sm text-slate-600">Each type sends one WhatsApp-approved template. A type is sent only when it is on and its template is approved.</p>
        <div className="space-y-3">{d.types.map(t => <div key={t.message_type} className={`rounded-2xl border-2 p-3 ${t.enabled ? "border-slate-200" : "border-dashed border-slate-300 bg-slate-50"}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-black">{MESSAGE_TYPES[t.message_type]} <span className="text-xs font-semibold text-slate-600">{CUSTOMER_MESSAGE_TYPES.includes(t.message_type) ? "to customers" : "to employees"}</span></p>
            <p className="text-sm">{t.sent_30d} sent · <span className={t.failed_30d ? "font-bold text-rose-700" : ""}>{t.failed_30d} failed</span> (30 days)</p>
          </div>
          <p className="mt-1 text-sm"><span className={`rounded-full px-2 py-0.5 text-xs font-black ${t.template_status === "approved" ? "bg-emerald-100 text-emerald-900" : "bg-amber-100 text-amber-950"}`}>{TEMPLATE_STATUS[t.template_status ?? ""] ?? t.template_status ?? "No template"}</span> <code className="text-xs">{t.template_name ?? "—"}</code></p>
          {t.body ? <p className="mt-1 whitespace-pre-wrap rounded-xl bg-emerald-50 p-2 text-sm text-slate-800 [overflow-wrap:anywhere]">{t.body}</p> : null}
          {d.can_edit ? <div className="mt-2 flex flex-wrap items-end gap-2">
            <button type="button" className={t.enabled ? btn : btnDark} onClick={() => setType(t.message_type, { enabled: !t.enabled })}>{t.enabled ? "Switch off" : "Switch on"}</button>
            <label className="text-sm font-bold">Template<select className={input} value={t.template_id ?? ""} onChange={e => setType(t.message_type, { template_id: e.target.value || null })}><option value="">None</option>{d.templates.map(x => <option key={x.id} value={x.id}>{x.name} ({TEMPLATE_STATUS[x.status] ?? x.status})</option>)}</select></label>
          </div> : <p className="mt-1 text-xs font-bold">{t.enabled ? "On" : "Off"}</p>}
        </div>)}</div>
      </section>
    </> : null}
  </div>;
}

type OutRow = { id: string; message_type: MessageType | null; status: string; provider_status: string | null; error: string | null; to: string; phone: string; body: string; created_at: string; sent_at: string | null; delivered_at: string | null; read_at: string | null; customer_id: string | null };
export function Outbox() {
  const [page, setPage] = useState(1); const [status, setStatus] = useState(""); const [type, setType] = useState(""); const [search, setSearch] = useState(""); const [query, setQuery] = useState("");
  const payload: Record<string, unknown> = { page }; if (status) payload.status = status; if (type) payload.message_type = type; if (query) payload.search = query;
  const r = useRead<{ rows: OutRow[]; count: number }>("wa_outbox", payload);
  useLiveTables("wa-outbox", ["outbound_messages"], () => { void r.reload(); });
  return <div className="space-y-4">
    <form className="grid items-end gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]" onSubmit={e => { e.preventDefault(); setQuery(search.trim()); setPage(1); }}>
      <label className="text-sm font-bold">Search<input className={input} maxLength={80} value={search} onChange={e => setSearch(e.target.value)} placeholder="Customer, employee or text" /></label>
      <label className="text-sm font-bold">Type<select className={input} value={type} onChange={e => { setType(e.target.value); setPage(1); }}><option value="">All</option>{Object.entries(MESSAGE_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label className="text-sm font-bold">Status<select className={input} value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="">All</option>{["queued", "sending", "sent", "delivered", "read", "failed"].map(s => <option key={s} value={s}>{s}</option>)}</select></label>
      <button type="submit" className={btnDark}>Search</button>
    </form>
    {r.error ? <Notice tone="fail">{r.error}</Notice> : null}
    {r.loading && !r.data ? <Loading /> : null}
    {r.data ? <>
      <div className="space-y-2">{r.data.rows.map(m => <div key={m.id} className="rounded-2xl border bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-bold">{m.customer_id ? <Link className="underline" href={`/customers/${m.customer_id}`}>{m.to}</Link> : m.to} <span className="text-sm font-normal text-slate-600">{m.phone} · {m.message_type ? MESSAGE_TYPES[m.message_type] : "Manual log"}</span></p><StateBadge state={m.status} /></div>
        <p className="mt-1 whitespace-pre-wrap text-sm text-slate-800 [overflow-wrap:anywhere]">{m.body}</p>
        <p className="mt-1 text-xs text-slate-600">Queued {indianDateTime(m.created_at)}{m.sent_at ? ` · sent ${indianDateTime(m.sent_at)}` : ""}{m.delivered_at ? ` · delivered ${indianDateTime(m.delivered_at)}` : ""}{m.read_at ? ` · read ${indianDateTime(m.read_at)}` : ""}</p>
        {m.error ? <p className="text-sm text-rose-800">{m.error}</p> : null}</div>)}
        {!r.data.rows.length ? <Empty>No WhatsApp messages match.</Empty> : null}</div>
      <Pager page={page} total={r.data.count} onPage={setPage} />
    </> : null}
  </div>;
}

type InRow = { id: string; kind: string; body: string | null; button: string | null; handled: string | null; from: string; phone: string; customer_id: string | null; at: string };
const HANDLED: Record<string, string> = { opted_out: "Opted out (STOP)", opted_in: "Opted in (START)", approval_approved: "Approved by button", approval_rejected: "Rejected by button", approval_already_used: "Button already used",
  approval_expired: "Button expired", approval_wrong_number: "Button sent from another number — refused", approval_unknown: "Unknown button", approval_not_pending: "Nothing waiting for approval" };
export function Inbox() {
  const [page, setPage] = useState(1); const [search, setSearch] = useState(""); const [query, setQuery] = useState("");
  const r = useRead<{ rows: InRow[]; count: number }>("wa_inbox", query ? { page, search: query } : { page });
  useLiveTables("wa-inbox", ["whatsapp_inbound_messages"], () => { void r.reload(); });
  return <div className="space-y-4">
    <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); setQuery(search.trim()); setPage(1); }}>
      <label className="grow text-sm font-bold">Search replies<input className={input} maxLength={80} value={search} onChange={e => setSearch(e.target.value)} /></label><button type="submit" className={btnDark}>Search</button></form>
    {r.error ? <Notice tone="fail">{r.error}</Notice> : null}
    {r.loading && !r.data ? <Loading /> : null}
    {r.data ? <>
      <div className="space-y-2">{r.data.rows.map(m => <div key={m.id} className="rounded-2xl border bg-white p-3">
        <p className="font-bold"><MessageCircle className="mr-1 inline h-4 w-4" aria-hidden="true" />{m.customer_id ? <Link className="underline" href={`/customers/${m.customer_id}`}>{m.from}</Link> : m.from} <span className="text-sm font-normal text-slate-600">{m.phone} · {indianDateTime(m.at)}</span></p>
        <p className="mt-1 whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{m.body ?? (m.kind === "media" ? "(attachment)" : m.button ? `Button: ${m.button}` : "—")}</p>
        {m.handled ? <p className="mt-1 text-xs font-bold text-slate-700">{HANDLED[m.handled] ?? m.handled}</p> : null}</div>)}
        {!r.data.rows.length ? <Empty>No replies yet.</Empty> : null}</div>
      <Pager page={page} total={r.data.count} onPage={setPage} />
    </> : null}
  </div>;
}

type Consent = { consent: { opted_in: boolean; phone: string | null; source: string; note: string | null; recorded_at: string; opted_out_at: string | null; recorded_by: string | null } | null;
  default_phone: string | null; thread: { direction: "in" | "out"; id: string; type: string | null; body: string | null; status: string; error?: string | null; at: string }[] };
const SOURCE: Record<string, string> = { staff_recorded: "recorded by staff", whatsapp_reply: "by WhatsApp reply", portal: "on the portal" };

export function CustomerWhatsAppPanel({ customerId }: { customerId: string }) {
  const r = useRead<Consent>("consent_get", { customer_id: customerId });
  useLiveTables(`wa-customer-${customerId}`, ["whatsapp_inbound_messages", "outbound_messages"], () => { void r.reload(); });
  const [phone, setPhone] = useState(""); const [note, setNote] = useState(""); const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "fail"; text: string } | null>(null);
  useEffect(() => { if (r.data) setPhone(p => p || r.data!.consent?.phone || r.data!.default_phone || ""); }, [r.data]);
  async function save(optedIn: boolean) {
    setBusy(true); setMessage(null);
    const res = await commsCall("consent_set", { customer_id: customerId, opted_in: optedIn, ...(phone.trim() ? { phone: phone.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) });
    setBusy(false);
    if (res.success) { setNote(""); setMessage({ tone: "ok", text: optedIn ? "Opt-in recorded. Customer messages can now be sent." : "Opt-out recorded. No customer messages will be sent." }); void r.reload(); }
    else setMessage({ tone: "fail", text: res.error });
  }
  const d = r.data, c = d?.consent;
  const thread = [...(d?.thread ?? [])].sort((a, b) => a.at < b.at ? 1 : -1);
  return <section className="space-y-3 rounded-3xl border bg-white p-4" aria-labelledby="wa-panel">
    <h2 id="wa-panel" className="font-black">WhatsApp</h2>
    {r.error ? <Notice tone="fail">{r.error}</Notice> : null}
    {r.loading && !d ? <Loading /> : null}
    {d ? <>
      <p className="text-sm">{c ? <>{c.opted_in ? <span className="font-bold text-emerald-800">Opted in</span> : <span className="font-bold text-rose-800">Opted out</span>} on {c.phone ?? "—"} · {SOURCE[c.source] ?? c.source}{c.recorded_by ? ` (${c.recorded_by})` : ""} · {indianDateTime(c.recorded_at)}{c.note ? <> · “{c.note}”</> : null}</> : "No WhatsApp consent recorded. Order, dispatch and payment messages are not sent to this customer."}</p>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="text-sm font-bold">WhatsApp number<input className={input} inputMode="tel" maxLength={20} value={phone} onChange={e => setPhone(e.target.value)} /></label>
        <label className="text-sm font-bold sm:col-span-2">How they agreed<input className={input} maxLength={300} value={note} onChange={e => setNote(e.target.value)} placeholder='e.g. "agreed on call with Mr Shah, 12 Nov"' /></label>
      </div>
      <div className="flex flex-wrap gap-2"><button type="button" className={btnDark} disabled={busy} onClick={() => save(true)}>Record opt-in</button><button type="button" className={btn} disabled={busy || !c?.opted_in} onClick={() => save(false)}>Record opt-out</button></div>
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <h3 className="pt-2 text-sm font-black">Conversation</h3>
      {thread.length ? <ol className="space-y-2">{thread.map(m => <li key={`${m.direction}-${m.id}`} className={`max-w-[90%] rounded-2xl p-2 text-sm ${m.direction === "out" ? "ml-auto bg-emerald-50" : "bg-slate-100"}`}>
        <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{m.body ?? "—"}</p><p className="mt-1 text-xs text-slate-600">{m.direction === "out" ? (m.type ?? "message").replace(/_/g, " ") : "reply"} · {indianDateTime(m.at)} · <StateBadge state={m.status} />{m.error ? ` · ${m.error}` : ""}</p></li>)}</ol> : <Empty>No WhatsApp messages with this customer yet.</Empty>}
    </> : null}
  </section>;
}
