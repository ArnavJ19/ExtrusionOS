import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { dieEngineeringAction } from "@/lib/actions/die-engineering";
import { MAINTENANCE_READERS, SOURCE_LABEL, STATUS_LABEL, WORK_ORDER_PLANNERS, WORK_ORDER_STATES, workOrderPageSchema } from "@/lib/dies/engineering";

const STATE_LABEL: Record<(typeof WORK_ORDER_STATES)[number], string> = { open: "Open", mine: "Assigned to me", done: "Done or cancelled", all: "All" };
const PRIORITY_TONE: Record<string, string> = { critical: "bg-rose-100 text-rose-900", high: "bg-amber-100 text-amber-900", normal: "bg-slate-100 text-slate-700" };

export default async function WorkOrdersPage({ searchParams }: { searchParams: Promise<{ state?: string; asset?: string; page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(MAINTENANCE_READERS as readonly string[]).includes(context.role)) redirect("/dashboard");
  const params = await searchParams;
  const state = WORK_ORDER_STATES.find((s) => s === params.state) ?? "open";
  const asset = params.asset === "machine" || params.asset === "die" ? params.asset : undefined;
  const page = Math.max(1, Math.min(1000, Number.parseInt(params.page ?? "1", 10) || 1));
  const result = await dieEngineeringAction({ command: "work_order.list", state, asset_kind: asset, page });
  const data = result.success ? workOrderPageSchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  const href = (next: Record<string, string | number | undefined>) => {
    const q = new URLSearchParams(); const merged = { state, asset, page, ...next };
    for (const [k, v] of Object.entries(merged)) if (v !== undefined && v !== "" && !(k === "page" && v === 1)) q.set(k, String(v));
    return `/maintenance/work-orders${q.size ? `?${q}` : ""}`;
  };
  return <div className="space-y-5">
    <PageHeader title="Maintenance work orders" description="Work on machines and dies from breakdowns, preventive and usage plans, condition rules, die service bookings and die failures."
      backHref="/maintenance" backLabel="Maintenance" actions={<>
        <Link className="rounded-xl border bg-white px-4 py-2 text-sm font-bold" href="/maintenance/reliability">Reliability</Link>
        {(WORK_ORDER_PLANNERS as readonly string[]).includes(context.role) ? <Link className="rounded-xl bg-neutral-950 px-4 py-2 text-sm font-bold text-white" href="/maintenance/work-orders/new">Raise a work order</Link> : null}
      </>} />
    <nav aria-label="Filter work orders" className="flex flex-wrap gap-2">
      {WORK_ORDER_STATES.map((s) => <Link key={s} aria-current={s === state ? "page" : undefined} href={href({ state: s, page: 1 })}
        className={`inline-flex min-h-10 items-center rounded-xl px-3 text-sm font-semibold ${s === state ? "bg-neutral-950 text-white" : "border border-neutral-300 bg-white"}`}>{STATE_LABEL[s]}</Link>)}
      <span className="mx-1 hidden self-center text-slate-300 sm:inline" aria-hidden>|</span>
      {([undefined, "machine", "die"] as const).map((a) => <Link key={a ?? "any"} aria-current={a === asset ? "page" : undefined} href={href({ asset: a, page: 1 })}
        className={`inline-flex min-h-10 items-center rounded-xl px-3 text-sm font-semibold ${a === asset ? "bg-neutral-950 text-white" : "border border-neutral-300 bg-white"}`}>{a === undefined ? "Machines and dies" : a === "machine" ? "Machines" : "Dies"}</Link>)}
    </nav>
    {!result.success ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{result.error}</p>
      : !data ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">The work orders could not be read. Refresh and retry.</p>
      : data.rows.length === 0 ? <p className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600">No work orders match.</p>
      : <div className="overflow-x-auto rounded-3xl border border-slate-200 bg-white"><table className="w-full min-w-[44rem] text-left text-sm">
        <thead><tr className="text-xs uppercase text-slate-500"><th className="p-3">Number</th><th className="p-3">Work</th><th className="p-3">Asset</th><th className="p-3">Source</th>
          <th className="p-3">Priority</th><th className="p-3">Status</th><th className="p-3">Technician</th><th className="p-3">Due</th></tr></thead>
        <tbody>{data.rows.map((w) => <tr key={w.id} className="border-t">
          <td className="p-3 font-semibold"><Link className="underline" href={`/maintenance/work-orders/${w.id}`}>{w.work_order_number}</Link></td>
          <td className="p-3">{w.title}</td><td className="p-3">{w.asset_label ?? "—"} <span className="text-xs text-slate-500">({w.asset_kind})</span></td>
          <td className="p-3">{SOURCE_LABEL[w.source_kind]}</td>
          <td className="p-3"><span className={`rounded-full px-2 py-0.5 text-xs font-bold ${PRIORITY_TONE[w.priority]}`}>{w.priority}</span></td>
          <td className="p-3">{STATUS_LABEL[w.status] ?? w.status}</td><td className="p-3">{w.technician ?? "—"}</td><td className="p-3">{w.due_on ?? "—"}</td></tr>)}</tbody>
      </table></div>}
    {data && data.total > 10 ? <nav aria-label="Pages" className="flex items-center justify-between text-sm">
      <span>Page {page} of {pages} · {data.total} work orders</span>
      <span className="flex gap-2">
        {page > 1 ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page - 1 })}>Previous</Link> : null}
        {page < pages ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={href({ page: page + 1 })}>Next</Link> : null}
      </span></nav> : null}
  </div>;
}
