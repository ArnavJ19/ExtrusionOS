"use client";

// FS-60 safety office screens: the overview (what needs attention now, grouped by status), the incident database
// (searched, filtered, sorted and paged by the database), the incident record (investigation, corrective actions as
// tasks, closure), permits to work (request, issue, sign on, sign off), checklist history and the PPE register.
import { useAddressFilters } from "@/lib/hooks/use-address-filters";
import { RegisterTools } from "@/components/data/register-tools";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ClipboardCheck, FileWarning, HardHat } from "lucide-react";
import { INCIDENT_KINDS, PERMIT_PRECAUTIONS, PERMIT_STATUS_LABELS, PERMIT_TYPES, PPE_ITEMS, PPE_RETURN, ROOT_CAUSES, indianDate, indianDateTime, permitWindowProblem, type PermitType } from "@/lib/floor/shop-floor";
import { floorPair, type FloorKey } from "@/lib/i18n/floor";
import { useLiveTables } from "@/lib/realtime/live";
import { Flash, floorCall } from "@/components/modules/floor/floor-kit";
import { MediaCapture, type MediaRow } from "@/components/modules/floor/media-capture";

const en = floorPair("en", false);
const KIND = (k: string) => en(`sf.kind.${k}` as FloorKey).main;
const SEV_CLS: Record<string, string> = { critical: "bg-rose-700 text-white", high: "bg-rose-100 text-rose-900", medium: "bg-amber-100 text-amber-900", low: "bg-slate-100 text-slate-800" };
const STATUS_LABEL: Record<string, string> = { reported: "Reported — to investigate", investigating: "Investigating", action_open: "Corrective action open", closed: "Closed" };

function useRead<T>(command: Parameters<typeof floorCall>[0], payload: Record<string, unknown>) {
  const [data, setData] = useState<T | null>(null); const [error, setError] = useState<string | null>(null); const [loading, setLoading] = useState(true);
  const key = JSON.stringify(payload);
  const load = useCallback(async () => {
    setLoading(true); const r = await floorCall<T>(command, JSON.parse(key) as Record<string, unknown>); setLoading(false);
    if (r.success) { setData(r.data); setError(null); } else setError(r.error);
  }, [command, key]);
  useEffect(() => { void load(); }, [load]);
  return { data, error, loading, reload: load };
}
function Pager({ page, total, onPage }: { page: number; total: number; onPage: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / 10));
  return <div className="flex items-center justify-between gap-3 text-sm"><span>{total} record{total === 1 ? "" : "s"} · page {page} of {pages}</span>
    <span className="flex gap-2"><button type="button" className="min-h-11 rounded-xl border px-3 font-bold disabled:opacity-40" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</button>
      <button type="button" className="min-h-11 rounded-xl border px-3 font-bold disabled:opacity-40" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</button></span></div>;
}
function Tile({ label, value, tone = "plain", hint }: { label: string; value: ReactNode; tone?: "plain" | "good" | "warn" | "bad"; hint?: string }) {
  const cls = { plain: "border-slate-200 bg-white", good: "border-emerald-300 bg-emerald-50", warn: "border-amber-300 bg-amber-50", bad: "border-rose-300 bg-rose-50" }[tone];
  return <div className={`stat-tile rounded-3xl border-2 p-4 ${cls}`}><p className="text-xs font-black uppercase tracking-wider text-slate-600">{label}</p><p className="mt-1 text-3xl font-black tabular-nums">{value}</p>{hint ? <p className="mt-1 text-xs text-slate-600">{hint}</p> : null}</div>;
}
const Sev = ({ s }: { s: string }) => <span className={`rounded-full px-2 py-0.5 text-xs font-black uppercase ${SEV_CLS[s] ?? ""}`}>{s}</span>;

type Incident = { id: string; incident_number: string; kind: string; severity: string; occurred_at: string; area: string; machine_name: string | null; description: string; immediate_action: string | null;
  injured_person: string | null; lost_time: boolean; status: string; reported_by: string; operator: string; reported_at: string; root_cause_category: string | null; root_cause: string | null;
  investigated_by: string | null; investigated_at: string | null; closed_by: string | null; closed_at: string | null; closure_note: string | null };
type Permit = { id: string; permit_number: string; permit_type: PermitType; area: string; machine_name: string | null; work_description: string; workers: string[]; precautions: Record<string, boolean>;
  isolation_points: string | null; gas_test: string | null; valid_from: string; valid_until: string; status: keyof typeof PERMIT_STATUS_LABELS; expired: boolean; requested_by: string; requested_at: string;
  issued_by: string | null; issued_at: string | null; accepted_by: string | null; accepted_at: string | null; closed_by: string | null; closed_at: string | null; close_note: string | null; cancel_reason: string | null };

// ------------------------------------------------------------------------------------------------ overview
type Overview = { days_since_incident: number | null; last_incident_on: string | null; near_miss_30d: number; incidents_30d: number; by_status: { status: string; count: number; rows: Incident[] }[];
  permits: Permit[]; checklists_today: number; checklist_failures_today: number; presses: number; ppe_due: number; can_manage: boolean; can_issue_ppe: boolean; business_date: string };

export function SafetyOverview() {
  const o = useRead<Overview>("safety_overview", {});
  useLiveTables("safety-overview", ["safety_incidents"], () => { void o.reload(); });
  const d = o.data;
  return <div className="space-y-6">
    <div className="flex flex-wrap gap-2">
      <Link href="/safety/new" className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-rose-600 px-4 font-black text-white"><AlertTriangle className="h-5 w-5" aria-hidden="true" />Report incident or near-miss</Link>
      <Link href="/safety/database" className="inline-flex min-h-11 items-center rounded-xl border px-4 font-bold">View database</Link>
      <Link href="/safety/permits" className="inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 font-bold"><FileWarning className="h-5 w-5" aria-hidden="true" />Permits to work</Link>
      <Link href="/safety/checklists" className="inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 font-bold"><ClipboardCheck className="h-5 w-5" aria-hidden="true" />Daily checks</Link>
      <Link href="/safety/ppe" className="inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 font-bold"><HardHat className="h-5 w-5" aria-hidden="true" />PPE register</Link>
    </div>
    {o.error ? <Flash tone="fail">{o.error}</Flash> : null}
    {o.loading && !d ? <p role="status">Loading…</p> : null}
    {d ? <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Tile label="Days without a recordable incident" value={d.days_since_incident ?? "—"} tone={d.days_since_incident === null || d.days_since_incident >= 30 ? "good" : "warn"} hint={d.last_incident_on ? `Last: ${indianDate(d.last_incident_on)}` : "None logged yet"} />
        <Tile label="Incidents, last 30 days" value={d.incidents_30d} tone={d.incidents_30d ? "bad" : "good"} />
        <Tile label="Near-misses, last 30 days" value={d.near_miss_30d} hint="More reports = better: each is a warning heard in time" />
        <Tile label="Daily checks done today" value={d.checklists_today} tone={d.checklist_failures_today ? "bad" : "plain"} hint={`${d.checklist_failures_today} point(s) not OK · furnace + area + ${d.presses} press(es) expected`} />
        <Tile label="PPE due for replacement" value={d.ppe_due} tone={d.ppe_due ? "warn" : "plain"} hint="Within 7 days" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">{d.by_status.map(g => <section key={g.status} className="space-y-2 rounded-3xl border bg-white p-4">
        <div className="flex items-center justify-between"><h2 className="font-black">{STATUS_LABEL[g.status]}</h2><span className="rounded-full bg-slate-950 px-2.5 py-0.5 text-sm font-black text-white">{g.count}</span></div>
        {g.rows.length ? g.rows.map(s => <Link key={s.id} href={`/safety/${s.id}`} className="block rounded-2xl border p-3 hover:bg-slate-50">
          <p className="flex flex-wrap items-center gap-2 font-bold">{s.incident_number} <Sev s={s.severity} /> <span className="text-sm font-semibold text-slate-600">{KIND(s.kind)}</span></p>
          <p className="text-sm">{s.area} · {indianDateTime(s.occurred_at)}</p><p className="line-clamp-2 text-sm text-slate-600">{s.description}</p></Link>) : <p className="text-sm text-slate-500">Nothing here.</p>}
        {g.count > g.rows.length ? <Link href={`/safety/database?status=${g.status}`} className="text-sm font-bold underline">All {g.count}</Link> : null}
      </section>)}</div>
      <section className="space-y-2 rounded-3xl border bg-white p-4"><div className="flex items-center justify-between"><h2 className="font-black">Live permits to work</h2><Link href="/safety/permits/new" className="text-sm font-bold underline">Request a permit</Link></div>
        {d.permits.length ? <div className="grid gap-2 md:grid-cols-2">{d.permits.map(p => <PermitCard key={p.id} p={p} />)}</div> : <p className="text-sm text-slate-500">No permit is open.</p>}</section>
    </> : null}
  </div>;
}

function PermitCard({ p }: { p: Permit }) {
  return <Link href={`/safety/permits/${p.id}`} className={`block rounded-2xl border-2 p-3 hover:bg-slate-50 ${p.expired ? "border-rose-500" : p.status === "active" ? "border-emerald-500" : "border-amber-400"}`}>
    <p className="font-black">{p.permit_number} · {PERMIT_TYPES[p.permit_type]}</p>
    <p className="text-sm">{p.area}{p.machine_name ? ` · ${p.machine_name}` : ""}</p>
    <p className="text-sm font-semibold">{p.expired ? "Expired — sign off now" : PERMIT_STATUS_LABELS[p.status]} · until {indianDateTime(p.valid_until)}</p></Link>;
}

// ------------------------------------------------------------------------------------------------ incident database
export function IncidentDatabase() {
  const filters = useAddressFilters({ status: "", kind: "", search: "", sort: "newest" });
  const { page, setPage, set } = filters, { kind, search, sort } = filters.values;
  const status = filters.values.status === "open" || filters.values.status in STATUS_LABEL ? filters.values.status : "";
  const router = useRouter();
  const list = useRead<{ rows: Incident[]; total_count: number }>("incidents", { page, sort, ...(status ? { status } : {}), ...(kind ? { kind } : {}), ...(search ? { search } : {}) });
  return <div className="space-y-3">
    <div className="grid gap-2 sm:grid-cols-4">
      <input aria-label="Search incidents" placeholder="Search number, area or description" className="form-input min-h-11" value={search} maxLength={80} onChange={e => { set("search", e.target.value); }} />
      <select aria-label="Status" className="form-input min-h-11" value={status} onChange={e => { set("status", e.target.value); }}><option value="">All statuses</option><option value="open">Not closed</option>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select aria-label="Type" className="form-input min-h-11" value={kind} onChange={e => { set("kind", e.target.value); }}><option value="">All types</option>{INCIDENT_KINDS.map(k => <option key={k} value={k}>{KIND(k)}</option>)}</select>
      <select aria-label="Sort" className="form-input min-h-11" value={sort} onChange={e => { set("sort", e.target.value); }}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="severity">Most serious first</option></select>
    </div>
    {list.error ? <Flash tone="fail">{list.error}</Flash> : null}
    {list.loading && !list.data ? <p role="status">Loading…</p> : list.data && !list.data.rows.length ? <p className="rounded-2xl border bg-white p-4">No incidents match.</p> : null}
    {list.data?.rows.length ? <RegisterTools><div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table min-w-[900px]"><thead><tr><th>Number</th><th>When</th><th>Type</th><th>Severity</th><th>Where</th><th>What happened</th><th>Reported by</th><th>Status</th></tr></thead>
      <tbody>{list.data.rows.map(s => <tr key={s.id} className="cursor-pointer hover:bg-slate-50" onClick={() => router.push(`/safety/${s.id}`)}>
        <td className="whitespace-nowrap font-bold"><Link href={`/safety/${s.id}`}>{s.incident_number}</Link></td><td className="whitespace-nowrap">{indianDateTime(s.occurred_at)}</td><td>{KIND(s.kind)}</td><td><Sev s={s.severity} /></td><td>{s.area}</td>
        <td className="max-w-xs truncate">{s.description}</td><td>{s.operator}</td><td>{STATUS_LABEL[s.status]}</td></tr>)}</tbody></table></div></RegisterTools> : null}
    {list.data ? <Pager page={page} total={list.data.total_count} onPage={setPage} /> : null}
  </div>;
}
// ------------------------------------------------------------------------------------------------ incident record
type IncidentFull = Incident & { media: MediaRow[]; actions: { id: string; title: string; status: string; priority: string; due_date: string | null; assigned_to: string | null; completed_at: string | null }[]; can_manage: boolean };
type Person = { user_id: string; name: string; role: string };
export function IncidentDetail({ id, companyId }: { id: string; companyId: string }) {
  const r = useRead<IncidentFull>("incident_get", { id });
  const people = useRead<{ rows: Person[] }>("operators", { page: 1 });
  const [cat, setCat] = useState(""); const [cause, setCause] = useState(""); const [title, setTitle] = useState(""); const [assignee, setAssignee] = useState(""); const [due, setDue] = useState(""); const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const s = r.data;
  useEffect(() => { if (s) { setCat(s.root_cause_category ?? ""); setCause(s.root_cause ?? ""); } }, [s?.id]);
  async function run(command: "incident_investigate" | "incident_action" | "incident_close", payload: Record<string, unknown>) {
    setBusy(true); setError(null); const out = await floorCall(command, { id, ...payload }); setBusy(false);
    if (!out.success) { setError(out.error); return false; }
    await r.reload(); return true;
  }
  if (r.error) return <Flash tone="fail">{r.error}</Flash>;
  if (!s) return <p role="status">Loading…</p>;
  const open = s.status !== "closed";
  return <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
    <div className="space-y-4">
      <section className="space-y-2 rounded-3xl border bg-white p-5">
        <div className="flex flex-wrap items-center gap-2"><Sev s={s.severity} /><span className="font-bold">{KIND(s.kind)}</span><span className="rounded-full bg-slate-100 px-2 py-0.5 text-sm font-bold">{STATUS_LABEL[s.status]}</span></div>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <div><dt className="font-bold text-slate-500">When</dt><dd>{indianDateTime(s.occurred_at)}</dd></div><div><dt className="font-bold text-slate-500">Where</dt><dd>{s.area}{s.machine_name ? ` · ${s.machine_name}` : ""}</dd></div>
          <div><dt className="font-bold text-slate-500">Reported by</dt><dd>{s.operator}{s.operator !== s.reported_by ? ` (on ${s.reported_by}'s tablet)` : ""} · {indianDateTime(s.reported_at)}</dd></div>
          {s.injured_person ? <div><dt className="font-bold text-slate-500">Injured person</dt><dd>{s.injured_person}{s.lost_time ? " · could not continue work" : ""}</dd></div> : null}
        </dl>
        <p className="whitespace-pre-wrap">{s.description}</p>
        {s.immediate_action ? <p className="text-sm"><b>Immediate action:</b> {s.immediate_action}</p> : null}
      </section>
      <MediaCapture companyId={companyId} parentKind="safety_incident" parentId={s.id} t={en} initial={s.media} canAdd={open} />
      <section className="space-y-3 rounded-3xl border bg-white p-5">
        <h2 className="text-lg font-black">Corrective actions</h2>
        {s.actions.length ? <ul className="space-y-2">{s.actions.map(a => <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border p-3"><span><b>{a.title}</b><span className="block text-sm text-slate-600">{a.assigned_to} · due {indianDate(a.due_date)}</span></span>
          <span className={`rounded-full px-2.5 py-0.5 text-sm font-bold ${a.status === "completed" ? "bg-emerald-100 text-emerald-900" : a.status === "cancelled" ? "bg-slate-100" : "bg-amber-100 text-amber-900"}`}>{a.status.replace("_", " ")}</span></li>)}</ul>
          : <p className="text-sm text-slate-500">No action yet. Actions are tasks: the person sees them in Tasks and closes them there.</p>}
        {s.can_manage && open ? <div className="grid gap-2 sm:grid-cols-[2fr_1.2fr_1fr_auto]">
          <input aria-label="Action" placeholder="Action, e.g. fit glove rack at die oven" className="form-input min-h-11" value={title} maxLength={160} onChange={e => setTitle(e.target.value)} />
          <select aria-label="Assign to" className="form-input min-h-11" value={assignee} onChange={e => setAssignee(e.target.value)}><option value="">Assign to…</option>{(people.data?.rows ?? []).map(p => <option key={p.user_id} value={p.user_id}>{p.name}</option>)}</select>
          <input aria-label="Due date" type="date" className="form-input min-h-11" value={due} onChange={e => setDue(e.target.value)} />
          <button type="button" disabled={busy || title.trim().length < 5 || !assignee || !due} className="min-h-11 rounded-xl bg-slate-950 px-3 font-bold text-white disabled:opacity-40"
            onClick={() => void run("incident_action", { title: title.trim(), assigned_to: assignee, due_date: due }).then(ok => { if (ok) { setTitle(""); setDue(""); } })}>Add action</button></div> : null}
      </section>
    </div>
    <div className="space-y-4">
      <section className="space-y-3 rounded-3xl border bg-white p-5">
        <h2 className="text-lg font-black">Investigation</h2>
        {s.root_cause ? <p className="text-sm"><b>{ROOT_CAUSES[s.root_cause_category as keyof typeof ROOT_CAUSES]}:</b> {s.root_cause}<span className="block text-slate-500">{s.investigated_by} · {indianDateTime(s.investigated_at)}</span></p> : <p className="text-sm text-slate-500">Not investigated yet.</p>}
        {s.can_manage && open ? <div className="space-y-2">
          <select aria-label="Root cause type" className="form-input min-h-11" value={cat} onChange={e => setCat(e.target.value)}><option value="">Type of root cause…</option>{Object.entries(ROOT_CAUSES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
          <textarea aria-label="Root cause" className="form-input min-h-24" placeholder="Why did it happen? Ask why until you reach something you can fix." value={cause} maxLength={1000} onChange={e => setCause(e.target.value)} />
          <button type="button" disabled={busy || !cat || cause.trim().length < 10} className="min-h-11 rounded-xl bg-slate-950 px-3 font-bold text-white disabled:opacity-40" onClick={() => void run("incident_investigate", { root_cause_category: cat, root_cause: cause.trim() })}>Save root cause</button>
        </div> : null}
      </section>
      <section className="space-y-3 rounded-3xl border bg-white p-5">
        <h2 className="text-lg font-black">Closure</h2>
        {s.status === "closed" ? <p className="text-sm">{s.closure_note}<span className="block text-slate-500">{s.closed_by} · {indianDateTime(s.closed_at)}</span></p>
          : s.can_manage ? <div className="space-y-2"><p className="text-sm text-slate-600">Closes once the root cause is recorded and every action is done or cancelled. A high or critical incident needs at least one completed action.</p>
            <textarea aria-label="Closure note" className="form-input min-h-20" placeholder="What changed so this does not happen again" value={note} maxLength={600} onChange={e => setNote(e.target.value)} />
            <button type="button" disabled={busy || note.trim().length < 10} className="min-h-11 rounded-xl bg-emerald-700 px-3 font-bold text-white disabled:opacity-40" onClick={() => void run("incident_close", { closure_note: note.trim() })}>Close incident</button></div>
          : <p className="text-sm text-slate-500">The factory manager or production manager investigates and closes.</p>}
      </section>
      {error ? <Flash tone="fail">{error}</Flash> : null}
    </div>
  </div>;
}

// ------------------------------------------------------------------------------------------------ permits to work
export function PermitList() {
  const router = useRouter();
  const [page, setPage] = useState(1); const [status, setStatus] = useState("live"); const [type, setType] = useState(""); const [search, setSearch] = useState("");
  const list = useRead<{ rows: Permit[]; total_count: number }>("permits", { page, ...(status ? { status } : {}), ...(type ? { permit_type: type } : {}), ...(search ? { search } : {}) });
  return <div className="space-y-3">
    <div className="grid gap-2 sm:grid-cols-3">
      <input aria-label="Search permits" placeholder="Search number, area or work" className="form-input min-h-11" value={search} maxLength={80} onChange={e => { setSearch(e.target.value); setPage(1); }} />
      <select aria-label="Status" className="form-input min-h-11" value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="live">Open (requested, issued, active)</option><option value="">All</option>{Object.entries(PERMIT_STATUS_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <select aria-label="Type" className="form-input min-h-11" value={type} onChange={e => { setType(e.target.value); setPage(1); }}><option value="">All types</option>{Object.entries(PERMIT_TYPES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
    </div>
    {list.error ? <Flash tone="fail">{list.error}</Flash> : null}
    {list.loading && !list.data ? <p role="status">Loading…</p> : list.data && !list.data.rows.length ? <p className="rounded-2xl border bg-white p-4">No permits match.</p> : null}
    {list.data?.rows.length ? <div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table min-w-[860px]"><thead><tr><th>Permit</th><th>Type</th><th>Where</th><th>Valid</th><th>Requested by</th><th>Issued by</th><th>Status</th></tr></thead>
      <tbody>{list.data.rows.map(p => <tr key={p.id} className="cursor-pointer hover:bg-slate-50" onClick={() => router.push(`/safety/permits/${p.id}`)}><td className="font-bold"><Link href={`/safety/permits/${p.id}`}>{p.permit_number}</Link></td>
        <td>{PERMIT_TYPES[p.permit_type]}</td><td>{p.area}</td><td>{indianDateTime(p.valid_from)} → {indianDateTime(p.valid_until)}</td><td>{p.requested_by}</td><td>{p.issued_by ?? "—"}</td>
        <td className={p.expired ? "font-bold text-rose-700" : ""}>{p.expired ? "Expired — sign off" : PERMIT_STATUS_LABELS[p.status]}</td></tr>)}</tbody></table></div> : null}
    {list.data ? <Pager page={page} total={list.data.total_count} onPage={setPage} /> : null}
  </div>;
}

const toLocal = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
export function PermitNew({ machines }: { machines: { id: string; name: string }[] }) {
  const router = useRouter();
  const [type, setType] = useState<PermitType>("hot_work"); const [area, setArea] = useState(""); const [machine, setMachine] = useState(""); const [work, setWork] = useState("");
  const [workers, setWorkers] = useState(""); const [isolation, setIsolation] = useState(""); const [gas, setGas] = useState("");
  const [from, setFrom] = useState(() => toLocal(new Date(Date.now() + 5 * 60000))); const [until, setUntil] = useState(() => toLocal(new Date(Date.now() + 4 * 3600e3)));
  const [checks, setChecks] = useState<Record<string, boolean>>({}); const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const windowProblem = permitWindowProblem(new Date(from), new Date(until));
  async function submit() {
    const names = workers.split(/[,\n]/).map(x => x.trim()).filter(Boolean);
    setBusy(true); setError(null);
    const r = await floorCall<{ id: string }>("permit_request", { permit_type: type, area: area.trim(), ...(machine ? { machine_id: machine } : {}), work_description: work.trim(), workers: names,
      precautions: Object.fromEntries(Object.keys(PERMIT_PRECAUTIONS[type]).map(k => [k, !!checks[k]])), ...(isolation.trim() ? { isolation_points: isolation.trim() } : {}), ...(gas.trim() ? { gas_test: gas.trim() } : {}),
      valid_from: new Date(from).toISOString(), valid_until: new Date(until).toISOString() });
    setBusy(false);
    if (!r.success) { setError(r.error); return; }
    router.push(`/safety/permits/${r.data.id}`);
  }
  return <form className="max-w-2xl space-y-4 rounded-3xl border bg-white p-5" onSubmit={e => { e.preventDefault(); void submit(); }}>
    <fieldset><legend className="font-black">Type of work</legend><div className="mt-2 grid grid-cols-2 gap-2">{(Object.keys(PERMIT_TYPES) as PermitType[]).map(k => <button key={k} type="button" aria-pressed={type === k}
      onClick={() => { setType(k); setChecks({}); }} className={`min-h-12 rounded-xl border-2 px-3 font-bold ${type === k ? "border-slate-950 bg-slate-950 text-white" : ""}`}>{PERMIT_TYPES[k]}</button>)}</div></fieldset>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block font-bold">Where<input className="form-input mt-1 min-h-11" value={area} maxLength={80} onChange={e => setArea(e.target.value)} /></label>
      <label className="block font-bold">Machine (if any)<select className="form-input mt-1 min-h-11" value={machine} onChange={e => setMachine(e.target.value)}><option value="">—</option>{machines.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
    </div>
    <label className="block font-bold">Work to be done<textarea className="form-input mt-1 min-h-20" value={work} maxLength={600} onChange={e => setWork(e.target.value)} /></label>
    <label className="block font-bold">People doing the work (comma separated)<input className="form-input mt-1 min-h-11" value={workers} maxLength={600} onChange={e => setWorkers(e.target.value)} /></label>
    {type === "electrical_isolation" ? <label className="block font-bold">Isolation points (panel, breaker, valve)<input className="form-input mt-1 min-h-11" value={isolation} maxLength={300} onChange={e => setIsolation(e.target.value)} /></label> : null}
    {type === "confined_space" ? <label className="block font-bold">Gas test reading (O₂ %, LEL %)<input className="form-input mt-1 min-h-11" value={gas} maxLength={120} onChange={e => setGas(e.target.value)} /></label> : null}
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="block font-bold">Start<input type="datetime-local" className="form-input mt-1 min-h-11" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label className="block font-bold">End (at most 12 hours)<input type="datetime-local" className="form-input mt-1 min-h-11" value={until} onChange={e => setUntil(e.target.value)} /></label>
    </div>
    <fieldset className="space-y-2"><legend className="font-black">Precautions in place (the issuer confirms each one again before issuing)</legend>
      {Object.entries(PERMIT_PRECAUTIONS[type]).map(([k, v]) => <label key={k} className="flex min-h-11 items-center gap-3 rounded-xl border px-3"><input type="checkbox" className="h-5 w-5" checked={!!checks[k]} onChange={e => setChecks(c => ({ ...c, [k]: e.target.checked }))} />{v}</label>)}</fieldset>
    {windowProblem ? <p className="text-sm font-bold text-rose-700">{windowProblem}</p> : null}
    {error ? <Flash tone="fail">{error}</Flash> : null}
    <button type="submit" disabled={busy || !!windowProblem || area.trim().length < 2 || work.trim().length < 10 || !workers.trim()} className="min-h-12 rounded-xl bg-slate-950 px-5 font-black text-white disabled:opacity-40">Request permit</button>
  </form>;
}

type PermitFull = Permit & { precaution_keys: string[]; media: MediaRow[]; can_issue: boolean; can_close: boolean; can_sign_on: boolean; is_requester: boolean };
export function PermitDetail({ id, companyId }: { id: string; companyId: string }) {
  const r = useRead<PermitFull>("permit_get", { id });
  const [checks, setChecks] = useState<Record<string, boolean>>({}); const [note, setNote] = useState(""); const [reason, setReason] = useState(""); const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const p = r.data;
  useEffect(() => { if (p) setChecks(p.precautions ?? {}); }, [p?.id]);
  async function run(command: "permit_issue" | "permit_sign_on" | "permit_close" | "permit_cancel", payload: Record<string, unknown> = {}) {
    setBusy(true); setError(null); const out = await floorCall(command, { id, ...payload }); setBusy(false);
    if (!out.success) { setError(out.error); return; } await r.reload();
  }
  const steps = useMemo(() => p ? [["Requested", p.requested_by, p.requested_at], ["Issued", p.issued_by, p.issued_at], ["Signed on at site", p.accepted_by, p.accepted_at], ["Signed off", p.closed_by, p.closed_at]] as const : [], [p]);
  if (r.error) return <Flash tone="fail">{r.error}</Flash>;
  if (!p) return <p role="status">Loading…</p>;
  const labels = PERMIT_PRECAUTIONS[p.permit_type];
  return <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
    <div className="space-y-4">
      <section className={`space-y-2 rounded-3xl border-2 bg-white p-5 ${p.expired ? "border-rose-500" : "border-slate-200"}`}>
        <p className="text-sm font-black uppercase tracking-wider text-slate-500">{PERMIT_TYPES[p.permit_type]}</p>
        <p className="text-xl font-black">{p.expired ? "Expired — stop work and sign off" : PERMIT_STATUS_LABELS[p.status]}</p>
        <p>{p.area}{p.machine_name ? ` · ${p.machine_name}` : ""} · {indianDateTime(p.valid_from)} → {indianDateTime(p.valid_until)}</p>
        <p className="whitespace-pre-wrap">{p.work_description}</p>
        <p className="text-sm"><b>People:</b> {p.workers.join(", ")}</p>
        {p.isolation_points ? <p className="text-sm"><b>Isolation points:</b> {p.isolation_points}</p> : null}
        {p.gas_test ? <p className="text-sm"><b>Gas test:</b> {p.gas_test}</p> : null}
        {p.close_note ? <p className="text-sm"><b>Sign-off:</b> {p.close_note}</p> : null}
        {p.cancel_reason ? <p className="text-sm"><b>Cancelled:</b> {p.cancel_reason}</p> : null}
      </section>
      <section className="space-y-2 rounded-3xl border bg-white p-5"><h2 className="font-black">Precautions</h2>
        {p.precaution_keys.map(k => <label key={k} className="flex min-h-11 items-center gap-3 rounded-xl border px-3"><input type="checkbox" className="h-5 w-5" disabled={!(p.can_issue && p.status === "requested")} checked={!!checks[k]}
          onChange={e => setChecks(c => ({ ...c, [k]: e.target.checked }))} />{labels[k] ?? k}</label>)}</section>
      <MediaCapture companyId={companyId} parentKind="safety_permit" parentId={p.id} t={en} initial={p.media} canAdd={p.status !== "closed" && p.status !== "cancelled"} />
    </div>
    <div className="space-y-4">
      <section className="space-y-2 rounded-3xl border bg-white p-5"><h2 className="font-black">Sign-offs</h2>
        <ol className="space-y-2">{steps.map(([label, who, at]) => <li key={label} className={`rounded-xl border p-2 text-sm ${who ? "border-emerald-300 bg-emerald-50" : ""}`}><b>{label}</b><span className="block">{who ? `${who} · ${indianDateTime(at)}` : "—"}</span></li>)}</ol></section>
      <section className="space-y-3 rounded-3xl border bg-white p-5">
        {p.status === "requested" ? p.can_issue ? <button type="button" disabled={busy || !p.precaution_keys.every(k => checks[k])} onClick={() => void run("permit_issue", { precautions: checks })} className="min-h-12 w-full rounded-xl bg-slate-950 font-black text-white disabled:opacity-40">Issue permit</button>
          : <p className="text-sm text-slate-600">{p.is_requester ? "A supervisor other than you issues this permit." : "Waiting for a supervisor to issue it."}</p> : null}
        {p.status === "issued" && p.can_sign_on && !p.expired ? <button type="button" disabled={busy} onClick={() => void run("permit_sign_on")} className="min-h-12 w-full rounded-xl bg-emerald-700 font-black text-white">Sign on at site and start work</button> : null}
        {(p.status === "issued" || p.status === "active") && p.can_close ? <div className="space-y-2"><textarea aria-label="Sign-off note" className="form-input min-h-20" placeholder="Work done, area made safe (fire watch done, isolation removed…)" value={note} maxLength={300} onChange={e => setNote(e.target.value)} />
          <button type="button" disabled={busy || note.trim().length < 5} onClick={() => void run("permit_close", { note: note.trim() })} className="min-h-12 w-full rounded-xl bg-slate-950 font-black text-white disabled:opacity-40">Sign off and close</button></div> : null}
        {["requested", "issued", "active"].includes(p.status) && (p.is_requester || p.can_close) ? <div className="space-y-2"><input aria-label="Cancel reason" className="form-input min-h-11" placeholder="Reason to cancel" value={reason} maxLength={300} onChange={e => setReason(e.target.value)} />
          <button type="button" disabled={busy || reason.trim().length < 5} onClick={() => void run("permit_cancel", { reason: reason.trim() })} className="min-h-11 w-full rounded-xl border font-bold disabled:opacity-40">Cancel permit</button></div> : null}
        {error ? <Flash tone="fail">{error}</Flash> : null}
      </section>
    </div>
  </div>;
}

// ------------------------------------------------------------------------------------------------ checklist history
type RunRow = { id: string; run_date: string; title: string; machine_name: string | null; failed_count: number; done_by: string; done_at: string; task_id: string | null };
export function ChecklistHistory() {
  const filters = useAddressFilters({ search: "", failed: "" });
  const { page, setPage, set } = filters, { search } = filters.values, failed = filters.values.failed === "yes";
  const list = useRead<{ rows: RunRow[]; total_count: number }>("checklist_runs", { page, failed_only: failed, ...(search ? { search } : {}) });
  return <div className="space-y-3">
    <div className="flex flex-wrap gap-2"><input aria-label="Search checks" placeholder="Search check or press" className="form-input min-h-11 max-w-xs" value={search} maxLength={80} onChange={e => { set("search", e.target.value); }} />
      <label className="flex min-h-11 items-center gap-2 rounded-xl border px-3 font-bold"><input type="checkbox" checked={failed} onChange={e => { set("failed", e.target.checked ? "yes" : ""); }} />Only with points not OK</label></div>
    {list.error ? <Flash tone="fail">{list.error}</Flash> : null}
    {list.loading && !list.data ? <p role="status">Loading…</p> : list.data && !list.data.rows.length ? <p className="rounded-2xl border bg-white p-4">No checks recorded yet.</p> : null}
    {list.data?.rows.length ? <RegisterTools><div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table min-w-[720px]"><thead><tr><th>Date</th><th>Check</th><th>Press</th><th>Done by</th><th>Not OK</th><th>Task</th></tr></thead>
      <tbody>{list.data.rows.map(x => <tr key={x.id}><td>{indianDate(x.run_date)}</td><td>{x.title}</td><td>{x.machine_name ?? "—"}</td><td>{x.done_by} · {indianDateTime(x.done_at).slice(11)}</td>
        <td className={x.failed_count ? "font-black text-rose-700" : ""}>{x.failed_count || "—"}</td><td>{x.task_id ? <Link className="underline" href="/tasks">Open task</Link> : "—"}</td></tr>)}</tbody></table></div></RegisterTools> : null}
    {list.data ? <Pager page={page} total={list.data.total_count} onPage={setPage} /> : null}
  </div>;
}

// ------------------------------------------------------------------------------------------------ PPE register
type PpeRow = { id: string; employee_name: string; item: keyof typeof PPE_ITEMS; item_detail: string | null; size: string | null; quantity: number; issued_on: string; replace_by: string | null; due: boolean;
  issued_by: string; returned_on: string | null; return_condition: keyof typeof PPE_RETURN | null; note: string | null };
export function PpeRegister() {
  const [page, setPage] = useState(1); const [search, setSearch] = useState(""); const [due, setDue] = useState(false); const [item, setItem] = useState("");
  const list = useRead<{ rows: PpeRow[]; total_count: number; can_issue: boolean }>("ppe_list", { page, due_only: due, ...(search ? { search } : {}), ...(item ? { item } : {}) });
  const people = useRead<{ rows: Person[] }>("operators", { page: 1 });
  const [form, setForm] = useState({ employee_user_id: "", employee_name: "", item: "heat_gloves", item_detail: "", size: "", quantity: "1", replace_after_days: "" });
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  async function issue() {
    setBusy(true); setError(null);
    const r = await floorCall("ppe_issue", { ...(form.employee_user_id ? { employee_user_id: form.employee_user_id } : { employee_name: form.employee_name.trim() }), item: form.item,
      ...(form.item_detail.trim() ? { item_detail: form.item_detail.trim() } : {}), ...(form.size.trim() ? { size: form.size.trim() } : {}), quantity: Number(form.quantity) || 1,
      ...(form.replace_after_days ? { replace_after_days: Number(form.replace_after_days) } : {}) });
    setBusy(false);
    if (!r.success) { setError(r.error); return; }
    setForm(f => ({ ...f, employee_user_id: "", employee_name: "", item_detail: "", size: "", quantity: "1" })); void list.reload();
  }
  async function back(id: string, condition: string) { const r = await floorCall("ppe_return", { id, condition }); if (!r.success) setError(r.error); else void list.reload(); }
  return <div className="space-y-4">
    {list.data?.can_issue ? <section className="space-y-3 rounded-3xl border bg-white p-5"><h2 className="font-black">Issue PPE</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="text-sm font-semibold">Employee<select aria-label="Employee" className="form-input mt-1 min-h-11" value={form.employee_user_id} onChange={e => setForm(f => ({ ...f, employee_user_id: e.target.value }))}><option value="">Contract worker (type name)</option>{(people.data?.rows ?? []).map(p => <option key={p.user_id} value={p.user_id}>{p.name}</option>)}</select></label>
        {!form.employee_user_id ? <label className="text-sm font-semibold">Worker name<input aria-label="Worker name" placeholder="Worker name" className="form-input mt-1 min-h-11" value={form.employee_name} maxLength={80} onChange={e => setForm(f => ({ ...f, employee_name: e.target.value }))} /></label> : null}
        <label className="text-sm font-semibold">Item<select aria-label="Item" className="form-input mt-1 min-h-11" value={form.item} onChange={e => setForm(f => ({ ...f, item: e.target.value }))}>{Object.entries(PPE_ITEMS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        {form.item === "other" ? <label className="text-sm font-semibold">Item detail<input aria-label="Item detail" placeholder="Which item" className="form-input mt-1 min-h-11" value={form.item_detail} maxLength={80} onChange={e => setForm(f => ({ ...f, item_detail: e.target.value }))} /></label> : null}
        <label className="text-sm font-semibold">Size<input aria-label="Size" placeholder="Size" className="form-input mt-1 min-h-11" value={form.size} maxLength={12} onChange={e => setForm(f => ({ ...f, size: e.target.value }))} /></label>
        <label className="text-sm font-semibold">Quantity<input aria-label="Quantity" inputMode="numeric" className="form-input mt-1 min-h-11" value={form.quantity} onChange={e => setForm(f => ({ ...f, quantity: e.target.value.replace(/\D/g, "").slice(0, 2) }))} /></label>
        <label className="text-sm font-semibold">Replace after days<input aria-label="Replace after days" inputMode="numeric" placeholder="Replace after (days)" className="form-input mt-1 min-h-11" value={form.replace_after_days} onChange={e => setForm(f => ({ ...f, replace_after_days: e.target.value.replace(/\D/g, "").slice(0, 3) }))} /></label>
      </div>
      <button type="button" disabled={busy || (!form.employee_user_id && form.employee_name.trim().length < 2)} onClick={() => void issue()} className="min-h-11 rounded-xl bg-slate-950 px-4 font-bold text-white disabled:opacity-40">Record issue</button></section> : null}
    <div className="flex flex-wrap gap-2"><input aria-label="Search employee" placeholder="Search employee" className="form-input min-h-11 max-w-xs" value={search} maxLength={80} onChange={e => { setSearch(e.target.value); setPage(1); }} />
      <select aria-label="Item filter" className="form-input min-h-11 max-w-xs" value={item} onChange={e => { setItem(e.target.value); setPage(1); }}><option value="">All items</option>{Object.entries(PPE_ITEMS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      <label className="flex min-h-11 items-center gap-2 rounded-xl border px-3 font-bold"><input type="checkbox" checked={due} onChange={e => { setDue(e.target.checked); setPage(1); }} />Due for replacement</label></div>
    {list.error ? <Flash tone="fail">{list.error}</Flash> : error ? <Flash tone="fail">{error}</Flash> : null}
    {list.loading && !list.data ? <p role="status">Loading…</p> : list.data && !list.data.rows.length ? <p className="rounded-2xl border bg-white p-4">No PPE issues recorded.</p> : null}
    {list.data?.rows.length ? <div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table min-w-[860px]"><thead><tr><th>Issued</th><th>Employee</th><th>Item</th><th>Size</th><th>Qty</th><th>Replace by</th><th>Issued by</th><th>Returned</th></tr></thead>
      <tbody>{list.data.rows.map(x => <tr key={x.id}><td>{indianDate(x.issued_on)}</td><td>{x.employee_name}</td><td>{x.item === "other" ? x.item_detail : PPE_ITEMS[x.item]}</td><td>{x.size ?? "—"}</td><td>{x.quantity}</td>
        <td className={x.due ? "font-black text-amber-800" : ""}>{indianDate(x.replace_by)}</td><td>{x.issued_by}</td>
        <td>{x.returned_on ? `${indianDate(x.returned_on)} · ${PPE_RETURN[x.return_condition!]}` : list.data?.can_issue ? <select aria-label={`Return ${x.employee_name}`} className="form-input min-h-10" defaultValue="" onChange={e => { if (e.target.value) void back(x.id, e.target.value); }}>
          <option value="">Mark returned…</option>{Object.entries(PPE_RETURN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select> : "—"}</td></tr>)}</tbody></table></div> : null}
    {list.data ? <Pager page={page} total={list.data.total_count} onPage={setPage} /> : null}
  </div>;
}

