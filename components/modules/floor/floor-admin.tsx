"use client";

// Floor administration screens: an employee's own floor PIN and badges issued by supervisors (FS-33), printable press
// QR labels for scan-to-select (FS-33), queued entries the server refused, for supervisors (FS-34), and the help call
// response-time report, history and routing (FS-59). Lists are paged by the database, 10 rows at a time.
import { useAddressFilters } from "@/lib/hooks/use-address-filters";
import { RegisterTools } from "@/components/data/register-tools";
import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { DEPARTMENTS, indianDateTime, machineLabel, pinProblem, type Department } from "@/lib/floor/shop-floor";
import { floorPair, type FloorKey, type FloorLanguage } from "@/lib/i18n/floor";
import { Bi, BigButton, Flash, NumberPad, floorCall, signal } from "./floor-kit";
import type { HelpCall } from "./help-call";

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

// ------------------------------------------------------------------------------------------------ FS-33 my PIN and badges
export function MyPin({ lang, bilingual, canIssueBadges }: { lang: FloorLanguage; bilingual: boolean; canIssueBadges: boolean }) {
  const t = useMemo(() => floorPair(lang, bilingual), [lang, bilingual]);
  const status = useRead<{ has_pin: boolean; badge_code: string | null; pin_set_at: string | null }>("pin_status", {});
  const [first, setFirst] = useState(""); const [second, setSecond] = useState(""); const [step, setStep] = useState<1 | 2>(1);
  const [message, setMessage] = useState<{ tone: "ok" | "fail"; text: string } | null>(null); const [busy, setBusy] = useState(false);
  async function save() {
    if (first !== second) { signal("fail"); setMessage({ tone: "fail", text: t("sf.pinMismatch").main }); setSecond(""); return; }
    const problem = pinProblem(first);
    if (problem) { signal("fail"); setMessage({ tone: "fail", text: problem }); setFirst(""); setSecond(""); setStep(1); return; }
    setBusy(true); const r = await floorCall("pin_set", { pin: first }); setBusy(false);
    if (!r.success) { signal("fail"); setMessage({ tone: "fail", text: r.error }); return; }
    signal("ok"); setMessage({ tone: "ok", text: t("sf.pinSaved").main }); setFirst(""); setSecond(""); setStep(1); void status.reload();
  }
  return <div className="mx-auto max-w-3xl space-y-6">
    <section className="mx-auto max-w-md space-y-4">
      <div><h1 className="text-3xl font-black"><Bi start {...t("sf.myPin")} /></h1><p className="mt-1 text-slate-700">{t("sf.myPinHelp").main}</p></div>
      {status.data ? <p className="rounded-2xl bg-slate-100 p-3 font-bold">{status.data.has_pin ? `PIN set ${indianDateTime(status.data.pin_set_at)}` : t("sf.noPin").main}{status.data.badge_code ? ` · badge ${status.data.badge_code}` : ""}</p> : null}
      {status.data?.badge_code ? <div className="flex justify-center rounded-2xl border bg-white p-4"><QRCodeSVG value={status.data.badge_code} size={160} aria-label={`Badge QR ${status.data.badge_code}`} /></div> : null}
      <NumberPad value={step === 1 ? first : second} onChange={step === 1 ? setFirst : setSecond} masked label={step === 1 ? t("sf.newPin").main : t("sf.confirmPin").main} />
      {message ? <Flash tone={message.tone}>{message.text}</Flash> : null}
      {step === 1 ? <BigButton tone="dark" disabled={first.length < 4} onClick={() => setStep(2)}><Bi {...t("sf.send")} /></BigButton>
        : <div className="grid grid-cols-2 gap-3"><BigButton tone="light" onClick={() => { setStep(1); setSecond(""); }}>{t("sf.back").main}</BigButton><BigButton tone="green" disabled={busy || second.length < 4} onClick={() => void save()}><Bi {...t("sf.done")} /></BigButton></div>}
    </section>
    {canIssueBadges ? <BadgeIssuer /> : null}
  </div>;
}

type Person = { user_id: string; name: string; role: string; has_pin: boolean; has_badge: boolean };
function BadgeIssuer() {
  const [search, setSearch] = useState(""); const [page, setPage] = useState(1);
  const list = useRead<{ rows: Person[]; total_count: number }>("operators", { search: search || undefined, page });
  const [issued, setIssued] = useState<{ name: string; badge_code: string } | null>(null); const [error, setError] = useState<string | null>(null);
  async function issue(p: Person) {
    if (p.has_badge && !confirm(`Issue a new badge for ${p.name}? The old badge stops working.`)) return;
    const r = await floorCall<{ name: string; badge_code: string }>("badge_issue", { user_id: p.user_id });
    if (!r.success) { setError(r.error); return; }
    setIssued(r.data); setError(null); void list.reload();
  }
  return <section className="space-y-3 rounded-3xl border bg-white p-5">
    <h2 className="text-xl font-black">Operator badges</h2>
    <p className="text-sm text-slate-600">Print a badge for each operator. Scanning it on a floor tablet identifies them; if they also set a PIN, the tablet asks for it too.</p>
    <input aria-label="Find employee" placeholder="Find employee" className="form-input min-h-11" value={search} maxLength={80} onChange={e => { setSearch(e.target.value); setPage(1); }} />
    {list.error ? <Flash tone="fail">{list.error}</Flash> : null}
    <div className="overflow-x-auto"><table className="industrial-table w-full"><thead><tr><th>Employee</th><th>Role</th><th>PIN</th><th>Badge</th><th><span className="sr-only">Action</span></th></tr></thead>
      <tbody>{(list.data?.rows ?? []).map(p => <tr key={p.user_id}><td>{p.name}</td><td>{p.role.replaceAll("_", " ")}</td><td>{p.has_pin ? "Set" : "—"}</td><td>{p.has_badge ? "Issued" : "—"}</td>
        <td><button type="button" className="min-h-11 rounded-xl border px-3 font-bold" onClick={() => void issue(p)}>{p.has_badge ? "Reissue" : "Issue badge"}</button></td></tr>)}</tbody></table></div>
    {list.data ? <Pager page={page} total={list.data.total_count} onPage={setPage} /> : null}
    {issued ? <div className="flex flex-col items-center gap-2 rounded-2xl border-2 border-dashed p-4 print:border-solid"><QRCodeSVG value={issued.badge_code} size={180} /><p className="text-lg font-black">{issued.name}</p><p className="font-mono">{issued.badge_code}</p>
      <button type="button" className="min-h-11 rounded-xl border px-3 font-bold print:hidden" onClick={() => window.print()}>Print badge</button></div> : null}
    {error ? <Flash tone="fail">{error}</Flash> : null}
  </section>;
}

// ------------------------------------------------------------------------------------------------ FS-33 press QR labels
export function PressLabels() {
  const st = useRead<{ machines: { id: string; name: string; type: string | null }[] }>("stations", {});
  const presses = (st.data?.machines ?? []).filter(m => m.type === "extrusion_press");
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3 print:hidden"><div><h1 className="text-2xl font-black">Press QR labels</h1>
      <p className="text-sm text-slate-600">Stick one on each press console. On a floor station, “Scan press QR” chooses the press without searching.</p></div>
      <button type="button" className="min-h-11 rounded-xl bg-slate-950 px-4 font-bold text-white" onClick={() => window.print()}>Print labels</button></div>
    {st.error ? <Flash tone="fail">{st.error}</Flash> : null}
    {st.data && !presses.length ? <p>No active extrusion press is recorded. Add presses under Machines.</p> : null}
    <div className="grid grid-cols-2 gap-4 md:grid-cols-3">{presses.map(p => <figure key={p.id} className="flex flex-col items-center gap-2 rounded-2xl border-2 border-slate-900 bg-white p-4 break-inside-avoid">
      <QRCodeSVG value={machineLabel(p.id)} size={150} aria-label={`QR label for ${p.name}`} /><figcaption className="text-center text-lg font-black">{p.name}</figcaption></figure>)}</div>
  </div>;
}

// ------------------------------------------------------------------------------------------------ FS-34 refused queued entries
type Conflict = { request_id: string; person: string; rpc: string; command: string; message: string | null; queued_at: string | null; received_at: string; resolved_at: string | null; resolution: string | null };
const ENTRY_LABELS: Record<string, string> = { "ap_press:push": "Press push", "ap_dispatch:scan": "Loading scan", "ap_sampling:sample_record": "QC sample", "ap_floor:help_raise": "Help call",
  "ap_floor:incident_report": "Safety report", "ap_floor:checklist_submit": "Safety check" };
export function SyncConflicts() {
  const [state, setState] = useState<"open" | "resolved" | "all">("open"); const [page, setPage] = useState(1);
  const list = useRead<{ rows: Conflict[]; total_count: number; open_count: number }>("sync_conflicts", { state, page });
  const t = floorPair("en", false);
  return <div className="space-y-4">
    <div><h1 className="text-2xl font-black">{t("sf.sync").main}</h1><p className="text-sm text-slate-600">{t("sf.syncHelp").main}</p></div>
    <div role="group" aria-label="Show" className="flex gap-2">{(["open", "resolved", "all"] as const).map(s => <button key={s} type="button" aria-pressed={state === s} onClick={() => { setState(s); setPage(1); }}
      className={`min-h-11 rounded-xl border px-3 font-bold ${state === s ? "bg-slate-950 text-white" : "bg-white"}`}>{s === "open" ? `Unresolved${list.data ? ` (${list.data.open_count})` : ""}` : s === "resolved" ? "Resolved" : "All"}</button>)}</div>
    {list.error ? <Flash tone="fail">{list.error}</Flash> : null}
    {list.loading && !list.data ? <p role="status">Loading…</p> : list.data && !list.data.rows.length ? <p className="rounded-2xl border bg-white p-4">No refused entries.</p> : null}
    {list.data?.rows.length ? <div className="overflow-x-auto"><table className="industrial-table min-w-[760px]"><thead><tr><th>Person</th><th>Entry</th><th>Saved on phone</th><th>Reached server</th><th>Why refused</th><th>Outcome</th></tr></thead>
      <tbody>{list.data.rows.map(r => <tr key={r.request_id}><td>{r.person}</td><td>{ENTRY_LABELS[`${r.rpc}:${r.command}`] ?? `${r.rpc} ${r.command}`}</td><td>{indianDateTime(r.queued_at)}</td><td>{indianDateTime(r.received_at)}</td>
        <td className="max-w-xs text-rose-800">{r.message}</td><td>{r.resolved_at ? `${r.resolution === "redone" ? "Entered again" : "Discarded"} · ${indianDateTime(r.resolved_at)}` : <span className="font-bold text-amber-800">Waiting for the person</span>}</td></tr>)}</tbody></table></div> : null}
    {list.data ? <Pager page={page} total={list.data.total_count} onPage={setPage} /> : null}
  </div>;
}

// ------------------------------------------------------------------------------------------------ FS-59 report, history, routing
type ReportRow = { department: Department; calls: number; open_now: number; avg_ack_minutes: number | null; median_ack_minutes: number | null; avg_resolve_minutes: number | null;
  median_resolve_minutes: number | null; acked_within_5_pct: number | null };
const DEPT = (d: string) => floorPair("en", false)(`sf.dept.${d}` as FloorKey).main;
const mins = (v: number | null) => v === null || v === undefined ? "—" : `${Number(v).toLocaleString("en-IN", { maximumFractionDigits: 1 })} min`;

export function HelpReport() {
  const [days, setDays] = useState(30);
  const r = useRead<{ days: number; departments: ReportRow[]; basis: string }>("help_report", { days });
  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="text-xl font-black">Response time by department</h2>
      <label className="text-sm font-bold">Period <select className="form-input ml-2 inline-block w-auto min-h-11" value={days} onChange={e => setDays(Number(e.target.value))}>{[1, 7, 30, 90].map(d => <option key={d} value={d}>Last {d} day{d === 1 ? "" : "s"}</option>)}</select></label></div>
    {r.error ? <Flash tone="fail">{r.error}</Flash> : null}
    {r.data ? <><div className="overflow-x-auto"><table className="industrial-table min-w-[720px]"><thead><tr><th>Department</th><th>Calls</th><th>Open now</th><th>Acknowledge (median / avg)</th><th>Resolve (median / avg)</th><th>Acknowledged within 5 min</th></tr></thead>
      <tbody>{r.data.departments.map(d => <tr key={d.department}><td className="font-bold">{DEPT(d.department)}</td><td>{d.calls}</td><td>{d.open_now}</td><td>{mins(d.median_ack_minutes)} / {mins(d.avg_ack_minutes)}</td>
        <td>{mins(d.median_resolve_minutes)} / {mins(d.avg_resolve_minutes)}</td><td>{d.acked_within_5_pct === null ? "—" : `${d.acked_within_5_pct}%`}</td></tr>)}</tbody></table></div>
      <p className="text-xs text-slate-500">{r.data.basis}</p></> : null}
  </section>;
}

export function HelpHistory() {
  const filters = useAddressFilters({ department: "", status: "", search: "", sort: "newest" });
  const { page, setPage, set } = filters, { department, status, search, sort } = filters.values;
  const list = useRead<{ rows: HelpCall[]; total_count: number }>("help_history", { page, ...(department ? { department } : {}), ...(status ? { status } : {}), ...(search ? { search } : {}), sort });
  return <section className="space-y-3">
    <h2 className="text-xl font-black">All help calls</h2>
    <div className="grid gap-2 sm:grid-cols-4">
      <input aria-label="Search calls" placeholder="Search number, press or note" className="form-input min-h-11" value={search} maxLength={80} onChange={e => { set("search", e.target.value); }} />
      <select aria-label="Department" className="form-input min-h-11" value={department} onChange={e => { set("department", e.target.value); }}><option value="">All departments</option>{DEPARTMENTS.map(d => <option key={d} value={d}>{DEPT(d)}</option>)}</select>
      <select aria-label="Status" className="form-input min-h-11" value={status} onChange={e => { set("status", e.target.value); }}><option value="">All statuses</option>{["open", "acknowledged", "resolved", "cancelled"].map(s => <option key={s} value={s}>{s}</option>)}</select>
      <select aria-label="Sort" className="form-input min-h-11" value={sort} onChange={e => { set("sort", e.target.value); }}><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="slowest">Slowest first</option></select>
    </div>
    {list.error ? <Flash tone="fail">{list.error}</Flash> : null}
    {list.loading && !list.data ? <p role="status">Loading…</p> : list.data && !list.data.rows.length ? <p className="rounded-2xl border bg-white p-4">No help calls match.</p> : null}
    {list.data?.rows.length ? <RegisterTools><div className="overflow-x-auto"><table className="industrial-table min-w-[900px]"><thead><tr><th>Call</th><th>Department</th><th>Where</th><th>Raised</th><th>By</th><th>Acknowledged</th><th>Resolved</th><th>Status</th></tr></thead>
      <tbody>{list.data.rows.map(c => <tr key={c.id}><td className="font-bold">{c.call_number}</td><td>{DEPT(c.department)}</td><td>{c.machine_name ?? floorPair("en", false)(`sf.station.${c.station}` as FloorKey).main}</td><td>{indianDateTime(c.raised_at)}</td><td>{c.operator}</td>
        <td>{c.acknowledged_at ? `${c.acknowledged_by} · ${mins(c.ack_minutes)}` : "—"}</td><td>{c.resolved_at ? `${mins(c.resolve_minutes)} · ${c.resolution ?? ""}` : "—"}</td><td>{c.status}</td></tr>)}</tbody></table></div></RegisterTools> : null}
    {list.data ? <Pager page={page} total={list.data.total_count} onPage={setPage} /> : null}
  </section>;
}

type Routes = { routes: { department: Department; default_roles: string[]; people: { user_id: string; name: string }[] }[]; can_edit: boolean };
export function HelpRoutes() {
  const r = useRead<Routes>("help_routes", {});
  const people = useRead<{ rows: Person[] }>("operators", { page: 1 });
  const [editing, setEditing] = useState<Department | null>(null); const [chosen, setChosen] = useState<string[]>([]); const [error, setError] = useState<string | null>(null);
  async function save() {
    if (!editing) return;
    const out = await floorCall("help_route_set", { department: editing, user_ids: chosen });
    if (!out.success) { setError(out.error); return; }
    setEditing(null); setError(null); void r.reload();
  }
  return <section className="space-y-3">
    <h2 className="text-xl font-black">Who gets each call</h2>
    <p className="text-sm text-slate-600">Name up to five people per department (for example the shift fitter). With nobody named, the department roles are notified.</p>
    {r.error ? <Flash tone="fail">{r.error}</Flash> : null}
    <div className="grid gap-3 md:grid-cols-2">{(r.data?.routes ?? []).map(d => <div key={d.department} className="space-y-2 rounded-2xl border bg-white p-4">
      <p className="font-black">{DEPT(d.department)}</p>
      <p className="text-sm">{d.people.length ? d.people.map(p => p.name).join(", ") : `Roles: ${d.default_roles.map(x => x.replaceAll("_", " ")).join(", ")}`}</p>
      {r.data?.can_edit ? editing === d.department ? <div className="space-y-2">
        <div className="max-h-48 space-y-1 overflow-y-auto">{(people.data?.rows ?? []).map(p => <label key={p.user_id} className="flex min-h-10 items-center gap-2"><input type="checkbox" checked={chosen.includes(p.user_id)}
          onChange={e => setChosen(c => e.target.checked ? [...c, p.user_id].slice(0, 5) : c.filter(x => x !== p.user_id))} />{p.name} <span className="text-xs text-slate-500">{p.role.replaceAll("_", " ")}</span></label>)}</div>
        <div className="flex gap-2"><button type="button" className="min-h-11 rounded-xl border px-3 font-bold" onClick={() => setEditing(null)}>Cancel</button><button type="button" className="min-h-11 rounded-xl bg-slate-950 px-3 font-bold text-white" onClick={() => void save()}>Save</button></div>
      </div> : <button type="button" className="min-h-11 rounded-xl border px-3 font-bold" onClick={() => { setEditing(d.department); setChosen(d.people.map(p => p.user_id)); }}>Change</button> : null}
    </div>)}</div>
    {error ? <Flash tone="fail">{error}</Flash> : null}
    <p className="text-sm"><Link className="font-bold underline" href="/floor/help">Back to the live board</Link></p>
  </section>;
}
