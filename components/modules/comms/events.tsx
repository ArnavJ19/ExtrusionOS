"use client";

// FS-13 event console: what the business told the system today (events by type), whether each subscriber is keeping
// up (pending, failed, switched off), failures with Retry, the event database (searched, filtered, sorted and paged
// by the database) and one event with every subscriber's result. Live on domain_events and domain_event_deliveries.
import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Activity, RotateCcw, Send } from "lucide-react";
import { EVENT_TYPES, SUBSCRIBERS, URGENCY, indianDateTime, type EventType, type Subscriber } from "@/lib/comms/commands";
import { useLiveTables } from "@/lib/realtime/live";
import { deliverNowAction } from "@/lib/actions/comms";
import { Empty, Loading, Notice, Pager, StateBadge, Tile, btn, btnDark, commsCall, input, useRead } from "./kit";

type States = Partial<Record<Subscriber, string>>;
type Overview = {
  last_24h: number;
  by_type: { event_type: EventType; label: string; subscribers: Subscriber[]; today: number; week: number; last_at: string | null }[];
  subscribers: { subscriber: Subscriber; enabled: boolean; pending: number; failed: number; done_24h: number; skipped_24h: number }[];
  failures: { delivery_id: string; event_id: string; event_type: EventType; label: string; subscriber: Subscriber; attempts: number; error: string | null; at: string; state: string }[];
  emit_errors: { source: string; error: string; at: string }[];
  recent: { id: string; event_type: EventType; label: string; summary: string; at: string; states: States | null }[];
};

function SubscriberStates({ states }: { states: States | null }) {
  if (!states) return null;
  return <span className="flex flex-wrap gap-1">{(Object.keys(SUBSCRIBERS) as Subscriber[]).filter(s => states[s]).map(s => <span key={s} className="inline-flex items-center gap-1 text-xs"><span className="font-semibold text-slate-600">{SUBSCRIBERS[s]}</span><StateBadge state={states[s]!} /></span>)}</span>;
}

export function DeliverNowButton() {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<string | null>(null);
  const router = useRouter();
  return <span className="inline-flex flex-wrap items-center gap-2">
    <button type="button" className={btn} disabled={pending} onClick={() => start(async () => {
      const r = await deliverNowAction();
      setResult(r.success ? (r.channels.length ? `Sent ${r.sent}, failed ${r.failed}, skipped ${r.skipped} (${r.channels.join(", ")})` : "No provider is configured yet — nothing could be sent outside the app.") : r.error);
      router.refresh();
    })}><Send className="h-4 w-4" aria-hidden="true" />{pending ? "Delivering…" : "Deliver now"}</button>
    {result ? <span role="status" className="text-sm font-semibold text-slate-700">{result}</span> : null}
  </span>;
}

export function EventsOverview({ canAdmin }: { canAdmin: boolean }) {
  const o = useRead<Overview>("events_overview", {});
  useLiveTables("events-overview", ["domain_events", "domain_event_deliveries"], () => { void o.reload(); });
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "fail"; text: string } | null>(null);
  async function act(key: string, run: () => Promise<{ success: boolean; error?: string }>, ok: string) {
    setBusy(key); const r = await run(); setBusy(null);
    setMessage(r.success ? { tone: "ok", text: ok } : { tone: "fail", text: r.error ?? "Could not complete." }); void o.reload();
  }
  const d = o.data;
  return <div className="space-y-6">
    <div className="flex flex-wrap gap-2">
      <Link href="/events/database" className={btnDark}>View database</Link>
      <Link href="/notifications/review" className={btn}>Notification review</Link>
      <Link href="/communications/business" className={btn}>WhatsApp Business</Link>
      {canAdmin ? <DeliverNowButton /> : null}
    </div>
    {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
    {o.error ? <Notice tone="fail">{o.error}</Notice> : null}
    {o.loading && !d ? <Loading /> : null}
    {d ? <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Events, last 24 hours" value={d.last_24h} />
        <Tile label="Waiting to be delivered" value={d.subscribers.reduce((n, s) => n + s.pending, 0)} />
        <Tile label="Failed deliveries" value={d.subscribers.reduce((n, s) => n + s.failed, 0)} tone={d.subscribers.some(s => s.failed) ? "bad" : "good"} hint="Retried 1, 2, 4, 8 minutes apart; failed after 5 tries" />
        <Tile label="Events not written" value={d.emit_errors.length} tone={d.emit_errors.length ? "warn" : "good"} hint="The business change was saved; only its event was lost" />
      </div>

      <section className="space-y-3 rounded-3xl border bg-white p-4">
        <h2 className="font-black">Subscribers</h2>
        <p className="text-sm text-slate-600">Each event goes to the subscribers listed for its type. A subscriber that is switched off skips new events and says so on each one.</p>
        <div className="grid gap-3 md:grid-cols-5">{d.subscribers.map(s => <div key={s.subscriber} className={`rounded-2xl border-2 p-3 ${s.failed ? "border-rose-300" : s.enabled ? "border-slate-200" : "border-dashed border-slate-300 bg-slate-50"}`}>
          <p className="font-black">{SUBSCRIBERS[s.subscriber]}</p>
          <p className="text-sm">{s.done_24h} done · {s.skipped_24h} skipped (24 h)</p>
          <p className="text-sm">{s.pending} waiting · <span className={s.failed ? "font-bold text-rose-700" : ""}>{s.failed} failed</span></p>
          {canAdmin ? <button type="button" className={`${btn} mt-2 w-full`} disabled={busy === s.subscriber}
            onClick={() => act(s.subscriber, () => commsCall("subscriber_set", { subscriber: s.subscriber, enabled: !s.enabled }), `${SUBSCRIBERS[s.subscriber]} ${s.enabled ? "switched off" : "switched on"}.`)}>
            {s.enabled ? "Switch off" : "Switch on"}</button> : <p className="mt-2 text-xs font-bold">{s.enabled ? "On" : "Off"}</p>}
        </div>)}</div>
      </section>

      {d.failures.length ? <section className="space-y-2 rounded-3xl border-2 border-rose-200 bg-white p-4">
        <h2 className="font-black">Failures and retries</h2>
        {d.failures.map(x => <div key={x.delivery_id} className="flex flex-col gap-2 rounded-2xl border p-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0"><p className="font-bold"><Link className="underline" href={`/events/${x.event_id}`}>{x.label}</Link> · {EVENT_TYPES[x.event_type]} → {SUBSCRIBERS[x.subscriber]} <StateBadge state={x.state} /></p>
            <p className="break-words text-sm text-rose-800">{x.error ?? "No error text"} · attempt {x.attempts} · {indianDateTime(x.at)}</p></div>
          {canAdmin && x.state === "failed" ? <button type="button" className={btn} disabled={busy === x.delivery_id} onClick={() => act(x.delivery_id, () => commsCall("delivery_retry", { id: x.delivery_id }), "Retried.")}><RotateCcw className="h-4 w-4" aria-hidden="true" />Retry</button> : null}
        </div>)}
      </section> : null}

      {d.emit_errors.length ? <section className="space-y-2 rounded-3xl border-2 border-amber-200 bg-white p-4"><h2 className="font-black">Events that could not be written</h2>
        {d.emit_errors.map((x, n) => <p key={n} className="break-words text-sm"><b>{x.source}</b> · {indianDateTime(x.at)} · {x.error}</p>)}</section> : null}

      <section className="space-y-3 rounded-3xl border bg-white p-4">
        <h2 className="font-black">By event type</h2>
        <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm"><thead><tr className="text-left text-xs uppercase text-slate-500"><th className="py-2">Event</th><th>Today</th><th>7 days</th><th>Last</th><th>Goes to</th></tr></thead>
          <tbody>{d.by_type.map(t => <tr key={t.event_type} className="border-t"><td className="py-2 font-bold"><Link className="underline" href={`/events/database?event_type=${t.event_type}`}>{t.label}</Link></td>
            <td className="tabular-nums">{t.today}</td><td className="tabular-nums">{t.week}</td><td>{indianDateTime(t.last_at)}</td><td>{t.subscribers.map(s => SUBSCRIBERS[s]).join(", ")}</td></tr>)}</tbody></table></div>
      </section>

      <section className="space-y-2 rounded-3xl border bg-white p-4">
        <h2 className="font-black">Latest events</h2>
        {d.recent.length ? d.recent.map(e => <Link key={e.id} href={`/events/${e.id}`} className="block rounded-2xl border p-3 hover:bg-slate-50">
          <p className="flex flex-wrap items-center gap-2 font-bold"><Activity className="h-4 w-4" aria-hidden="true" />{e.label} <span className="text-sm font-semibold text-slate-600">{EVENT_TYPES[e.event_type]} · {indianDateTime(e.at)}</span></p>
          <p className="text-sm text-slate-700 [overflow-wrap:anywhere]">{e.summary}</p><SubscriberStates states={e.states} /></Link>) : <Empty>No events yet. They appear here as orders, jobs, inspections, dispatches and payments are recorded.</Empty>}
      </section>
    </> : null}
  </div>;
}

type ListRow = { id: string; event_type: EventType; label: string; summary: string; at: string; states: States | null };
export function EventsDatabase({ initialType }: { initialType?: string }) {
  const router = useRouter();
  const [page, setPage] = useState(1);
  const [type, setType] = useState(initialType && initialType in EVENT_TYPES ? initialType : "");
  const [state, setState] = useState("");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"occurred_at" | "event_type" | "entity_label">("occurred_at");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const payload: Record<string, unknown> = { page, sort, direction };
  if (type) payload.event_type = type; if (state) payload.state = state; if (query) payload.search = query;
  const r = useRead<{ rows: ListRow[]; count: number }>("events_list", payload);
  useLiveTables("events-database", ["domain_events"], () => { void r.reload(); });
  const sortBy = (column: typeof sort) => { if (sort === column) setDirection(direction === "asc" ? "desc" : "asc"); else { setSort(column); setDirection(column === "occurred_at" ? "desc" : "asc"); } setPage(1); };
  const arrow = (column: typeof sort) => sort === column ? (direction === "asc" ? " ↑" : " ↓") : "";
  return <div className="space-y-4">
    <form className="grid items-end gap-2 sm:grid-cols-[2fr_1fr_1fr_auto]" onSubmit={e => { e.preventDefault(); setQuery(search.trim()); setPage(1); }}>
      <label className="text-sm font-bold">Search<input className={input} value={search} maxLength={80} onChange={e => setSearch(e.target.value)} placeholder="Order, press, invoice, die…" /></label>
      <label className="text-sm font-bold">Event type<select className={input} value={type} onChange={e => { setType(e.target.value); setPage(1); }}><option value="">All types</option>{Object.entries(EVENT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label className="text-sm font-bold">A delivery that is<select className={input} value={state} onChange={e => { setState(e.target.value); setPage(1); }}><option value="">Any state</option><option value="pending">Waiting</option><option value="failed">Failed</option><option value="skipped">Skipped</option><option value="done">Done</option></select></label>
      <button type="submit" className={btnDark}>Search</button>
    </form>
    {r.error ? <Notice tone="fail">{r.error}</Notice> : null}
    {r.loading && !r.data ? <Loading /> : null}
    {r.data ? <>
      <div className="overflow-x-auto rounded-3xl border bg-white"><table className="w-full min-w-[720px] text-sm"><thead><tr className="text-left text-xs uppercase text-slate-500">
        <th className="p-3"><button className="inline-flex min-h-6 items-center gap-1 font-semibold hover:underline" type="button" onClick={() => sortBy("occurred_at")}>When{arrow("occurred_at")}</button></th>
        <th><button className="inline-flex min-h-6 items-center gap-1 font-semibold hover:underline" type="button" onClick={() => sortBy("event_type")}>Event{arrow("event_type")}</button></th>
        <th><button className="inline-flex min-h-6 items-center gap-1 font-semibold hover:underline" type="button" onClick={() => sortBy("entity_label")}>Record{arrow("entity_label")}</button></th><th>Subscribers</th></tr></thead>
        <tbody>{r.data.rows.map(e => <tr key={e.id} className="cursor-pointer border-t hover:bg-slate-50" onClick={() => router.push(`/events/${e.id}`)}>
          <td className="p-3 whitespace-nowrap">{indianDateTime(e.at)}</td><td>{EVENT_TYPES[e.event_type]}</td>
          <td className="min-w-72 py-2 pr-3"><Link href={`/events/${e.id}`} className="font-bold underline">{e.label}</Link><p className="line-clamp-3 text-xs text-slate-600">{e.summary}</p></td><td><SubscriberStates states={e.states} /></td></tr>)}</tbody></table>
        {!r.data.rows.length ? <div className="p-4"><Empty>No events match these filters.</Empty></div> : null}</div>
      <Pager page={page} total={r.data.count} onPage={setPage} />
    </> : null}
  </div>;
}

type Detail = { id: string; event_type: EventType; label: string; entity_type: string; entity_id: string | null; entity_label: string; summary: string; payload: Record<string, unknown>; at: string; actor: string | null;
  deliveries: { id: string; subscriber: Subscriber; state: string; attempts: number; error: string | null; result: Record<string, unknown>; delivered_at: string | null; next_attempt_at: string }[];
  messages: { id: string; message_type: string; status: string; to: string; error: string | null }[] };

const RESULT_LABEL: Record<string, string> = { reason: "Why", task_id: "Task", notification_ids: "Notifications", urgency: "Urgency", message_type: "Message", outbound_ids: "Messages queued",
  scheduled_jobs: "Jobs on the press", at_risk: "At risk", count_today: "Count today", already_notified: "Already told", assigned_to: "Assigned", day: "Day", roles: "Roles" };

export function EventDetail({ id, canAdmin }: { id: string; canAdmin: boolean }) {
  const r = useRead<Detail>("event_get", { id });
  useLiveTables(`event-${id}`, ["domain_event_deliveries"], () => { void r.reload(); });
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "fail"; text: string } | null>(null);
  const d = r.data;
  const link = typeof d?.payload.link === "string" ? d.payload.link : null;
  return <div className="space-y-4">
    {r.error ? <Notice tone="fail">{r.error}</Notice> : null}
    {r.loading && !d ? <Loading /> : null}
    {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
    {d ? <>
      <section className="space-y-1 rounded-3xl border bg-white p-4">
        <p className="text-xs font-black uppercase text-slate-500">{d.label} · {indianDateTime(d.at)}{d.actor ? ` · by ${d.actor}` : " · by the system"}</p>
        <h2 className="text-xl font-black">{d.entity_label}</h2>
        <p>{d.summary}</p>
        {link ? <Link href={link} className="inline-flex min-h-11 items-center font-bold underline">Open the record</Link> : null}
      </section>
      <section className="space-y-2 rounded-3xl border bg-white p-4">
        <h2 className="font-black">Subscribers</h2>
        {d.deliveries.map(x => <div key={x.id} className="rounded-2xl border p-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><p className="font-bold">{SUBSCRIBERS[x.subscriber]} <StateBadge state={x.state} /> <span className="text-sm font-normal text-slate-600">{x.attempts} attempt{x.attempts === 1 ? "" : "s"}{x.delivered_at ? ` · ${indianDateTime(x.delivered_at)}` : x.state === "pending" ? ` · next ${indianDateTime(x.next_attempt_at)}` : ""}</span></p>
            {canAdmin && (x.state === "failed" || x.state === "skipped") ? <button type="button" className={btn} disabled={busy === x.id} onClick={async () => { setBusy(x.id); const res = await commsCall("delivery_retry", { id: x.id }); setBusy(null); setMessage(res.success ? { tone: "ok", text: "Retried." } : { tone: "fail", text: res.error }); void r.reload(); }}><RotateCcw className="h-4 w-4" aria-hidden="true" />Retry</button> : null}</div>
          {x.error ? <p className="break-words text-sm text-rose-800">{x.error}</p> : null}
          <dl className="mt-1 grid gap-x-4 text-sm sm:grid-cols-2">{Object.entries(x.result ?? {}).filter(([k]) => !["state", "assigned_to"].includes(k)).map(([k, v]) => <div key={k} className="flex gap-2"><dt className="font-semibold text-slate-600">{RESULT_LABEL[k] ?? k}</dt><dd className="break-all">{k === "task_id" && typeof v === "string" ? <Link className="underline" href={`/tasks/${v}`}>Open task</Link> : Array.isArray(v) ? `${v.length} item${v.length === 1 ? "" : "s"}` : k === "urgency" && typeof v === "string" && v in URGENCY ? URGENCY[v as keyof typeof URGENCY] : String(v)}</dd></div>)}</dl>
        </div>)}
      </section>
      <section className="space-y-2 rounded-3xl border bg-white p-4">
        <h2 className="font-black">WhatsApp messages from this event</h2>
        {d.messages.length ? d.messages.map(m => <p key={m.id} className="text-sm">{m.message_type.replace(/_/g, " ")} to {m.to} <StateBadge state={m.status} />{m.error ? <span className="text-rose-800"> · {m.error}</span> : null}</p>) : <Empty>None — either this event sends none, or the customer has not opted in.</Empty>}
      </section>
    </> : null}
  </div>;
}
