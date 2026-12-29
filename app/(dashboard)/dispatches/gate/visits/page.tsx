import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { GATE_ROLES } from "@/lib/dispatch-autopilot/commands";
import { saveGateVisitAction } from "@/lib/actions/gate-visits";
import { GateVisitForm, EndGateVisitForm } from "@/components/modules/dispatch-autopilot/gate-visit-form";
import { Section } from "@/components/modules/order-to-cash/ui";
import { fmtWhen } from "@/lib/order-to-cash/commands";
import { createClient } from "@/lib/supabase/server";

const inputClass = "mt-1 block field-full rounded-xl border border-slate-300 px-3 py-2 text-sm";
const secondaryClass = "inline-flex min-h-10 items-center rounded-xl border border-slate-300 px-3 text-sm font-bold";

type Visit = {
  id: string; name: string; purpose: string; vehicle: string | null; entered_at: string; exited_at: string | null;
  turnaround_minutes: number | null; dispatch_id: string | null; dispatch_number: string | null; po_number: string | null; pass_number: string | null;
};

export default async function GateVisitsPage({ searchParams }: { searchParams: Promise<{ dispatch?: string; search?: string; page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !GATE_ROLES.some(role => role === context.role)) redirect("/dispatches/gate");
  const query = await searchParams;
  const dispatchId = z.string().guid().safeParse(query.dispatch);
  const page = Math.min(100000, Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1));
  const search = (typeof query.search === "string" ? query.search : "").trim().slice(0, 80);
  const db = await createClient();
  const [log, dispatch] = await Promise.all([
    db.rpc("fs_gate_register", { p_command: "list", p_payload: { page, search } }),
    dispatchId.success ? db.from("dispatches").select("id,dispatch_number,vehicle_number").eq("company_id", context.companyId).eq("id", dispatchId.data).maybeSingle() : null,
  ]);
  const action = saveGateVisitAction.bind(null, dispatch?.data?.id ?? null);
  const rows = (log.data?.rows ?? []) as Visit[];
  return <div className="mx-auto max-w-5xl space-y-4">
    <header><Link className="text-sm font-semibold underline" href="/dispatches/gate">Back to gate</Link>
      <h1 className="mt-2 text-2xl font-black">Vehicle and visitor register</h1></header>
    <Section title="Check in"><GateVisitForm action={action} dispatchNumber={dispatch?.data?.dispatch_number}
      plate={dispatch?.data?.vehicle_number ?? undefined} /></Section>
    <Section title="Gate visits">
      <form className="mb-3 flex items-end gap-2"><label className="flex-1 text-sm font-semibold">Search visits
        <input className={inputClass} type="search" maxLength={80} name="search" defaultValue={search} /></label><button className={secondaryClass}>Search</button></form>
      {log.error ? <p role="alert" className="text-sm">The gate register could not be loaded.</p> : rows.length
        ? <ul className="divide-y">{rows.map(row => <li key={row.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-sm">
          <div><p className="font-bold">{row.vehicle || row.name}</p>
            <p>{row.vehicle ? `${row.name} · ` : ""}{row.purpose}</p>
            {row.dispatch_id ? <Link className="font-semibold underline" href={`/dispatches/${row.dispatch_id}`}>{row.dispatch_number}</Link> : <p>{row.po_number || row.pass_number}</p>}
            <p className="text-slate-600">In {fmtWhen(row.entered_at)}{row.exited_at ? ` · Out ${fmtWhen(row.exited_at)} · ${row.turnaround_minutes} min` : ""}</p></div>
          {row.exited_at ? null : row.dispatch_id ? <Link className={secondaryClass} href="/dispatches/gate">Open release queue</Link>
            : <EndGateVisitForm action={action} id={row.id} />}
        </li>)}</ul> : <p className="text-sm">No gate visits match.</p>}
      <nav className="mt-3 flex gap-4 text-sm font-semibold" aria-label="Gate visit pages">
        {page > 1 ? <Link className="underline" href={`?page=${page-1}&search=${encodeURIComponent(search)}`}>Previous</Link> : null}
        {page * 10 < Number(log.data?.total_count ?? 0) ? <Link className="underline" href={`?page=${page+1}&search=${encodeURIComponent(search)}`}>Next</Link> : null}
      </nav>
    </Section>
  </div>;
}
