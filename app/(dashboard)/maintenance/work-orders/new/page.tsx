import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { WorkOrderCreateForm } from "@/components/modules/dies/engineering";
import { getSessionContext } from "@/lib/auth";
import { SOURCE_KINDS, WORK_ORDER_PLANNERS } from "@/lib/dies/engineering";
import { createClient } from "@/lib/supabase/server";

const id = z.string().guid();
export default async function NewWorkOrderPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(WORK_ORDER_PLANNERS as readonly string[]).includes(context.role)) redirect("/maintenance/work-orders");
  const params = await searchParams;
  const db = await createClient();
  const [machines, dies] = await Promise.all([
    db.from("machines").select("id,machine_name,machine_code").eq("company_id", context.companyId).eq("is_active", true).order("machine_name").limit(200),
    db.from("dies").select("id,die_number").eq("company_id", context.companyId).is("deleted_at", null).order("die_number").limit(1000),
  ]);
  // Prefill only well-formed values from links on the die passport, breakdowns and reliability pages; the database rechecks the source.
  const initial: Record<string, string> = {};
  if (params.asset === "machine" || params.asset === "die") initial.asset_kind = params.asset;
  if (id.safeParse(params.machine).success) initial.machine_id = params.machine!;
  if (id.safeParse(params.die).success) initial.die_id = params.die!;
  if ((SOURCE_KINDS as readonly string[]).includes(params.source ?? "")) initial.source_kind = params.source!;
  if (id.safeParse(params.source_id).success) initial.source_id = params.source_id!;
  const failed = machines.error || dies.error;
  return <div className="mx-auto max-w-3xl space-y-5">
    <PageHeader title="Raise a work order" description="Choose the machine or die, where the work comes from, and what has to be done. A technician is assigned on the work order." backHref="/maintenance/work-orders" backLabel="Work orders" />
    {failed ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">Machines or dies could not be read. Refresh and retry.</p> : null}
    <WorkOrderCreateForm initial={initial}
      machines={(machines.data ?? []).map((m) => ({ id: m.id, label: [m.machine_name, m.machine_code].filter(Boolean).join(" · ") || m.id.slice(0, 8) }))}
      dies={(dies.data ?? []).map((d) => ({ id: d.id, label: d.die_number ?? d.id.slice(0, 8) }))} />
  </div>;
}
