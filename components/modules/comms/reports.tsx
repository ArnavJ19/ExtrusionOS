"use client";

// FS-78 scheduled reports: any database list (module + saved view) sent daily, weekly or monthly as an Excel file by
// email or WhatsApp to chosen employees. The rows are read as each recipient when it is sent, so a role change stops
// a report the person may no longer see. The list, the form (from "Schedule this view" or blank) and one schedule.
import { ShowMore } from "@/components/ui/show-more";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { autopilotAction } from "@/lib/actions/autopilot";
import { FREQUENCIES, WEEKDAYS, describeSchedule, indianDateTime, nextReportRun } from "@/lib/comms/commands";
import { Empty, Loading, Notice, Pager, StateBadge, btn, btnDark, commsCall, input, useRead } from "./kit";

export type ModuleOption = { key: string; title: string };
type Row = { id: string; name: string; module: string; frequency: "daily" | "weekly" | "monthly"; send_hour: number; weekday: number | null; monthday: number | null; channel: "email" | "whatsapp";
  recipients: string[] | null; is_active: boolean; next_run_at: string; last_run_at: string | null; owner: string; mine: boolean; last_state: string | null };

const moduleTitle = (modules: ModuleOption[], key: string) => modules.find(m => m.key === key)?.title ?? key;
/** A saved view's query in words ("status=sent&sort=due_date" → "status=sent · sort=due_date"); never throws on a bad escape. */
function viewWords(query: string) {
  try { return decodeURIComponent(query.replace(/\+/g, " ")).replace(/&/g, " · "); } catch { return query.replace(/&/g, " · "); }
}

export function ScheduledList({ modules }: { modules: ModuleOption[] }) {
  const [page, setPage] = useState(1);
  const r = useRead<{ rows: Row[]; count: number }>("schedules_list", { page });
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2"><Link href="/reports/scheduled/new" className={btnDark}>New scheduled report</Link></div>
    <p className="text-sm text-slate-600">Tip: open any database page, set the filters you want, and press <b>Schedule this view</b>.</p>
    {r.error ? <Notice tone="fail">{r.error}</Notice> : null}
    {r.loading && !r.data ? <Loading /> : null}
    {r.data ? <>
      <div className="overflow-x-auto rounded-3xl border bg-white"><table className="w-full min-w-[760px] text-sm"><thead><tr className="text-left text-xs uppercase text-slate-500"><th className="p-3">Report</th><th>List</th><th>When</th><th>By</th><th>To</th><th>Next</th><th>Last</th></tr></thead>
        <tbody>{r.data.rows.map(s => <tr key={s.id} className={`border-t ${s.is_active ? "" : "opacity-60"}`}><td className="p-3"><Link className="font-bold underline" href={`/reports/scheduled/${s.id}`}>{s.name}</Link>{s.is_active ? null : <p className="text-xs font-bold">Paused</p>}</td>
          <td>{moduleTitle(modules, s.module)}</td><td>{describeSchedule(s)} IST</td><td className="capitalize">{s.channel}</td><td>{(s.recipients ?? []).join(", ")}</td><td>{s.is_active ? indianDateTime(s.next_run_at) : "—"}</td><td>{s.last_state ? <StateBadge state={s.last_state} /> : "—"}</td></tr>)}</tbody></table>
        {!r.data.rows.length ? <div className="p-4"><Empty>No scheduled reports yet.</Empty></div> : null}</div>
      <Pager page={page} total={r.data.count} onPage={setPage} />
    </> : null}
  </div>;
}

type Recipient = { id: string; name: string; role: string; has_email: boolean; has_whatsapp: boolean };
type SavedView = { id: string; name: string; query: string; is_default: boolean };
type Schedule = Omit<Row, "recipients"> & { view_query: string; owner_id: string; can_edit: boolean; recipients: { id: string; name: string; role: string; active: boolean }[] | null;
  runs: { id: string; recipient: string; window: string; state: string; reason: string | null; rows: number | null; sent_at: string | null; created_at: string }[] };

export function ScheduleForm({ modules, initial, me }: { modules: ModuleOption[]; initial: { id?: string; module?: string; view?: string; name?: string; frequency?: Row["frequency"]; send_hour?: number; weekday?: number | null;
  monthday?: number | null; channel?: Row["channel"]; recipient_ids?: string[]; is_active?: boolean }; me: string }) {
  const router = useRouter();
  const people = useRead<Recipient[]>("recipients", {});
  const [moduleKey, setModule] = useState(initial.module && modules.some(m => m.key === initial.module) ? initial.module : modules[0]?.key ?? "");
  const [view, setView] = useState(initial.view ?? "");
  const [views, setViews] = useState<SavedView[]>([]);
  const [name, setName] = useState(initial.name ?? "");
  const [frequency, setFrequency] = useState<Row["frequency"]>(initial.frequency ?? "daily");
  const [hour, setHour] = useState(initial.send_hour ?? 9);
  const [weekday, setWeekday] = useState(initial.weekday ?? 1);
  const [monthday, setMonthday] = useState(initial.monthday ?? 1);
  const [channel, setChannel] = useState<Row["channel"]>(initial.channel ?? "email");
  const [recipients, setRecipients] = useState<string[]>(initial.recipient_ids ?? [me]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void autopilotAction("ap_views", "list", { page_key: moduleKey }).then(r => { if (live) setViews(r.success ? ((r.data as { views?: SavedView[] }).views ?? []) : []); });
    return () => { live = false; };
  }, [moduleKey]);
  useEffect(() => { if (!name && moduleKey) setName(`${moduleTitle(modules, moduleKey)} report`); }, [moduleKey, modules, name]);
  const next = useMemo(() => { try { return nextReportRun(frequency, hour, frequency === "weekly" ? weekday : null, frequency === "monthly" ? monthday : null, new Date()); } catch { return null; } }, [frequency, hour, weekday, monthday]);
  const viewName = views.find(v => v.query === view)?.name;
  async function save() {
    setSaving(true); setError(null);
    const r = await commsCall<{ id: string }>("schedule_save", { ...(initial.id ? { id: initial.id } : {}), name: name.trim(), module: moduleKey, view_query: view, frequency, send_hour: hour,
      weekday: frequency === "weekly" ? weekday : null, monthday: frequency === "monthly" ? monthday : null, channel, recipient_ids: recipients, ...(initial.id ? { is_active: initial.is_active ?? true } : {}) });
    setSaving(false);
    if (r.success) router.push(`/reports/scheduled/${r.data.id}`); else setError(r.error);
  }
  const unreachable = (people.data ?? []).filter(p => recipients.includes(p.id) && (channel === "email" ? !p.has_email : !p.has_whatsapp));
  return <div className="space-y-4 rounded-3xl border bg-white p-4">
    <div className="grid gap-3 md:grid-cols-2">
      <label className="text-sm font-bold">List<select className={input} value={moduleKey} onChange={e => { setModule(e.target.value); setView(""); }}>{modules.map(m => <option key={m.key} value={m.key}>{m.title}</option>)}</select></label>
      <label className="text-sm font-bold">View<select className={input} value={view} onChange={e => setView(e.target.value)}>
        <option value="">All records (no filters)</option>
        {view && !views.some(v => v.query === view) ? <option value={view}>The filters you came from</option> : null}
        {views.map(v => <option key={v.id} value={v.query}>{v.name}{v.is_default ? " (default)" : ""}</option>)}</select>
        <span className="mt-1 block text-xs font-normal text-slate-600">{view ? `${viewName ?? "Filters"}: ${viewWords(view)}` : "Every record your recipients may see, in the list's default order."}</span></label>
      <label className="text-sm font-bold md:col-span-2">Report name<input className={input} maxLength={80} value={name} onChange={e => setName(e.target.value)} /></label>
      <label className="text-sm font-bold">How often<select className={input} value={frequency} onChange={e => setFrequency(e.target.value as Row["frequency"])}>{Object.entries(FREQUENCIES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      {frequency === "weekly" ? <label className="text-sm font-bold">On<select className={input} value={weekday} onChange={e => setWeekday(Number(e.target.value))}>{WEEKDAYS.map((d, n) => <option key={d} value={n + 1}>{d}</option>)}</select></label> : null}
      {frequency === "monthly" ? <label className="text-sm font-bold">On day<select className={input} value={monthday} onChange={e => setMonthday(Number(e.target.value))}>{Array.from({ length: 28 }, (_, n) => <option key={n} value={n + 1}>{n + 1}</option>)}</select></label> : null}
      <label className="text-sm font-bold">At (India time)<select className={input} value={hour} onChange={e => setHour(Number(e.target.value))}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</select></label>
      <fieldset className="text-sm font-bold"><legend>Send by</legend><div className="mt-1 flex gap-2">{(["email", "whatsapp"] as const).map(c => <label key={c} className={`inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 ${channel === c ? "border-slate-900 bg-slate-900 text-white" : ""}`}><input type="radio" name="channel" checked={channel === c} onChange={() => setChannel(c)} />{c === "email" ? "Email (Excel attached)" : "WhatsApp (download link, 7 days)"}</label>)}</div></fieldset>
    </div>
    <fieldset className="space-y-2"><legend className="text-sm font-bold">Recipients (1 to 20) · {recipients.length} chosen</legend>
      {people.loading && !people.data ? <Loading /> : null}
      {people.error ? <Notice tone="fail">{people.error}</Notice> : null}
      <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3"><ShowMore as="div" initial={12} noun="people">{(people.data ?? []).map(p => <label key={p.id} className="inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 text-sm"><input type="checkbox" checked={recipients.includes(p.id)}
        onChange={() => setRecipients(r => r.includes(p.id) ? r.filter(x => x !== p.id) : [...r, p.id])} /><span><b>{p.name}</b> <span className="capitalize text-slate-600">{p.role.replace(/_/g, " ")}</span></span></label>)}</ShowMore></div>
      {unreachable.length ? <Notice tone="warn">{unreachable.map(p => p.name).join(", ")} {channel === "email" ? "has no email address" : "has not opted in to WhatsApp"} — their copy will be marked failed.</Notice> : null}
      <p className="text-xs text-slate-600">Each recipient gets only the rows and columns their own role can see on that list when it is sent.</p>
    </fieldset>
    <p className="text-sm">{next ? <>First send: <b>{indianDateTime(next.toISOString())}</b> IST</> : "Choose when to send."}</p>
    {error ? <Notice tone="fail">{error}</Notice> : null}
    <div className="flex gap-2"><button type="button" className={btnDark} disabled={saving || !recipients.length || !moduleKey} onClick={save}>{saving ? "Saving…" : initial.id ? "Save changes" : "Create schedule"}</button><Link href="/reports/scheduled" className={btn}>Cancel</Link></div>
  </div>;
}

export function ScheduleDetail({ id, modules, me }: { id: string; modules: ModuleOption[]; me: string }) {
  const r = useRead<Schedule>("schedule_get", { id });
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "fail"; text: string } | null>(null);
  const s = r.data;
  if (r.error) return <Notice tone="fail">{r.error}</Notice>;
  if (!s) return <Loading />;
  if (editing) return <ScheduleForm modules={modules} me={me} initial={{ id: s.id, module: s.module, view: s.view_query, name: s.name, frequency: s.frequency, send_hour: s.send_hour, weekday: s.weekday, monthday: s.monthday, channel: s.channel,
    recipient_ids: (s.recipients ?? []).map(p => p.id), is_active: s.is_active }} />;
  return <div className="space-y-4">
    <section className="space-y-2 rounded-3xl border bg-white p-4">
      <p className="text-xs font-black uppercase text-slate-500">{moduleTitle(modules, s.module)} · by {s.owner}</p>
      <h2 className="text-xl font-black">{s.name} {s.is_active ? null : <span className="ml-2 rounded-full bg-slate-200 px-2 py-0.5 text-xs">Paused</span>}</h2>
      <p>{describeSchedule(s)} IST by {s.channel === "email" ? "email with the Excel file attached" : "WhatsApp with a download link"}.</p>
      <p className="text-sm">{s.is_active ? <>Next: <b>{indianDateTime(s.next_run_at)}</b></> : "Paused — nothing is sent."}{s.last_run_at ? ` · last queued ${indianDateTime(s.last_run_at)}` : ""}</p>
      <p className="text-sm">View: {s.view_query ? viewWords(s.view_query) : "all records"} · <a className="underline" href={`/api/exports/database?module=${s.module}${s.view_query ? `&${s.view_query}` : ""}`}>Download now as Excel</a></p>
      <p className="text-sm">To: {(s.recipients ?? []).map(p => `${p.name}${p.active ? "" : " (inactive)"}`).join(", ")}</p>
      {s.can_edit ? <div className="flex flex-wrap gap-2 pt-1"><button type="button" className={btnDark} onClick={() => setEditing(true)}>Edit</button>
        <button type="button" className={btn} onClick={async () => { const res = await commsCall("schedule_toggle", { id: s.id, is_active: !s.is_active }); setMessage(res.success ? { tone: "ok", text: s.is_active ? "Paused." : "Resumed." } : { tone: "fail", text: res.error }); void r.reload(); }}>{s.is_active ? "Pause" : "Resume"}</button></div> : null}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
    </section>
    <section className="space-y-2 rounded-3xl border bg-white p-4"><h2 className="font-black">Recent sends</h2>
      {s.runs.length ? <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-sm"><thead><tr className="text-left text-xs uppercase text-slate-500"><th className="py-2">Window</th><th>Recipient</th><th>Rows</th><th>State</th></tr></thead>
        <tbody>{s.runs.map(x => <tr key={x.id} className="border-t"><td className="py-2">{x.window.replace("T", " ")}:00</td><td>{x.recipient}</td><td className="tabular-nums">{x.rows ?? "—"}</td><td><StateBadge state={x.state} />{x.reason ? <p className="text-xs text-slate-600">{x.reason}</p> : null}</td></tr>)}</tbody></table></div> : <Empty>Nothing sent yet.</Empty>}
    </section>
  </div>;
}
