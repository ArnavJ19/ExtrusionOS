import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { WorkOrderActions } from "@/components/modules/dies/engineering";
import { box, day, when } from "@/components/modules/dies/engineering-display";
import { getSessionContext } from "@/lib/auth";
import { dieEngineeringAction } from "@/lib/actions/die-engineering";
import { MAINTENANCE_READERS, SOURCE_LABEL, STATUS_LABEL, WORK_ORDER_PLANNERS, canIssueWorkOrderSpare, inr, technicianSchema, workOrderActions, workOrderSchema } from "@/lib/dies/engineering";
import { createClient } from "@/lib/supabase/server";
import { RecordHistory } from "@/components/modules/shared/record-history";

export default async function WorkOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(MAINTENANCE_READERS as readonly string[]).includes(context.role)) redirect("/dashboard");
  const id = z.string().guid().safeParse((await params).id).data;
  if (!id) notFound();
  const result = await dieEngineeringAction({ command: "work_order.get", id });
  if (!result.success) {
    return <div className="space-y-5"><PageHeader title="Work order" backHref="/maintenance/work-orders" backLabel="Work orders" />
      <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{result.error}</p></div>;
  }
  const parsed = workOrderSchema.safeParse(result.data);
  if (!parsed.success) notFound();
  const w = parsed.data;
  const can = workOrderActions(w, context.role);
  const planner = (WORK_ORDER_PLANNERS as readonly string[]).includes(context.role);
  const [technicians, parts] = await Promise.all([
    can.assign ? dieEngineeringAction({ command: "technicians" }) : null,
    can.parts ? (await createClient()).from("maintenance_spare_parts").select("id,part_code,part_name,unit,current_stock").eq("company_id", context.companyId).eq("is_active", true).order("part_code").limit(500) : null,
  ]);
  const techOptions = technicians?.success ? (technicianSchema.safeParse(technicians.data).data ?? []).map((t) => ({ id: t.id, label: `${t.name} · ${t.role.replace(/_/g, " ")}` })) : [];
  const partOptions = (parts?.data ?? []).map((p) => ({ id: p.id, label: `${p.part_code ?? ""} ${p.part_name ?? ""} (${p.current_stock ?? 0} ${p.unit ?? ""} in stock)`.trim() }));
  const assetHref = w.die_id ? `/dies/${w.die_id}/passport` : null;
  const facts: [string, string][] = [
    ["Status", STATUS_LABEL[w.status] ?? w.status], ["Priority", w.priority], ["Asset", `${w.asset_label ?? "—"} (${w.asset_kind})`],
    ["Technician", w.technician ?? "Not assigned"], ["Due", day(w.due_on)], ["Raised", `${when(w.created_at)} by ${w.created_by ?? "—"}`],
    ["Started", when(w.started_at)], ["Completed", w.completed_at ? `${when(w.completed_at)} by ${w.completed_by ?? "—"}` : "—"],
    ["Repair time", w.repair_hours === null ? "—" : `${w.repair_hours} h`], ["Labour", w.labour_hours === null ? "—" : `${w.labour_hours} h`],
  ];
  return <div className="space-y-5">
    <PageHeader title={`${w.work_order_number}: ${w.title}`} backHref="/maintenance/work-orders" backLabel="Work orders"
      actions={assetHref ? <Link className="rounded-xl border bg-white px-4 py-2 text-sm font-bold" href={assetHref}>Die passport</Link> : null} />
    <section className={`${box} space-y-2`}>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">{facts.map(([k, v]) => <div key={k} className="flex min-w-0 justify-between gap-3 border-b border-slate-100 py-1">
        <dt className="text-slate-500">{k}</dt><dd className="min-w-0 break-words text-right font-semibold first-letter:uppercase">{v}</dd></div>)}</dl>
      {w.outcome_note ? <p className="text-sm"><span className="font-semibold">Work done:</span> {w.outcome_note}</p> : null}
      {w.cancel_reason ? <p className="text-sm"><span className="font-semibold">Cancelled:</span> {w.cancel_reason}</p> : null}
    </section>
    <section className={`${box} space-y-1`}><h2 className="font-bold">Source</h2>
      <p className="text-sm">{SOURCE_LABEL[w.source_kind]}{w.source ? `: ${w.source.label}` : ""}{w.source?.status ? ` (${w.source.status})` : ""}</p>
      {w.source?.detail ? <p className="text-sm text-slate-600">{w.source.detail}</p> : null}
      {w.source_kind === "breakdown" && w.source_id ? <Link className="text-sm underline" href={`/maintenance/breakdowns/${w.source_id}`}>Open the breakdown</Link> : null}
    </section>
    <section className={`${box} space-y-2`}><h2 className="font-bold">Spare parts required</h2>
      {w.parts.length ? <div className="overflow-x-auto"><table className="w-full min-w-[30rem] text-left text-sm"><thead><tr className="text-xs uppercase text-slate-500">
        <th>Part</th><th>Required</th><th>Issued to breakdown</th><th>In stock</th><th>Short</th></tr></thead><tbody>{w.parts.map((p) => <tr key={p.id} className="border-t">
          <td>{p.part_code} {p.part_name}{p.critical ? <span className="ml-1 text-xs font-bold text-rose-800">critical</span> : null}</td>
          <td>{p.quantity_required} {p.unit}</td><td>{p.quantity_issued ?? "—"}</td><td>{p.current_stock ?? 0}</td>
          <td className={p.shortage > 0 ? "font-bold text-rose-800" : ""}>{p.shortage > 0 ? `${p.shortage} ${p.unit ?? ""}` : "—"}</td></tr>)}</tbody></table></div>
        : <p className="text-sm text-slate-500">No parts listed.</p>}
    </section>
    {w.cost ? <section className={`${box} space-y-1`}><h2 className="font-bold">Cost</h2>
      <p className="text-sm">Labour {inr(w.cost.labour_cost)}{w.cost.labour_rate_per_hour !== null ? ` at ${inr(w.cost.labour_rate_per_hour)}/h` : ""} · outside {inr(w.cost.external_cost)}
        {w.cost.breakdown_spares_cost ? ` · breakdown spares ${inr(w.cost.breakdown_spares_cost)}` : ""} · total {inr(w.cost.total)}</p>
      {!w.cost.labour_rate_set ? <p className="text-xs text-amber-800">No labour rate was set when this work order was completed, so its labour is not costed. Set the rate on the reliability page.</p> : null}
    </section> : null}
    <WorkOrderActions workOrder={w} role={context.role} technicians={techOptions} parts={partOptions} />
    {!planner && !w.is_technician && !canIssueWorkOrderSpare(w, context.role) ? <p className="text-sm text-slate-500">Only authorized staff can update this work order.</p> : null}
    <RecordHistory type="maintenance_work_order" id={id} />
  </div>;
}
