import { RecordNextAction } from "@/components/modules/shared/record-next-action";
import { RecordMedia } from "@/components/modules/floor/media-capture";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { NcrRecord } from "@/components/modules/autopilot-batch6/ncr";
import { NCR_DECIDERS, NCR_READERS } from "@/lib/autopilot-batch6/commands";
import { CaseWorkflow } from "@/components/modules/quality/workstream-panels";
import { caseRead } from "@/lib/quality/workstream";
import { createClient } from "@/lib/supabase/server";
import { RecordHistory } from "@/components/modules/shared/record-history";

export default async function NcrRecordPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !(NCR_READERS as readonly string[]).includes(context.role)) redirect("/dashboard");
  const db = await createClient();
  const [caseResult, ncrResult] = await Promise.all([
    db.rpc("quality_case_command", { p_command: "read", p_id: id, p: {} }),
    db.from("quality_ncrs").select("status").eq("company_id", context.companyId).eq("id", id).maybeSingle(),
  ]);
  const connected = caseRead.safeParse(caseResult.data);
  const canDecide = (NCR_DECIDERS as readonly string[]).includes(context.role);
  const work = connected.success ? connected.data.reworks.filter(row => row.worked_at && !row.resolution_id) : [];
  const items = await Promise.all(work.map(async row => {
    const q = await db.from("quality_inspections").select("inspection_plan_id").eq("company_id", context.companyId).eq("id", row.inspection_id).maybeSingle();
    if (!q.data?.inspection_plan_id) return [row.id, []] as const;
    const result = await db.from("inspection_plan_items").select("id, characteristic, method, unit")
      .eq("company_id", context.companyId).eq("plan_id", q.data.inspection_plan_id).order("seq");
    return [row.id, result.data ?? []] as const;
  }));
  return <div className="space-y-5"><PageHeader title="NCR" description="Linked job, die, billet lots and readings; cause and corrective action." actions={<Link href="/quality/ncrs" className="text-sm font-bold underline">All NCRs</Link>} />
    {ncrResult.data ? <RecordNextAction context={context} record={{ kind: "ncr", id, status: ncrResult.data.status }} /> : null}
    <NcrRecord id={id} canDecide={canDecide} />
    {connected.success && <CaseWorkflow id={id} data={connected.data} canDecide={canDecide && ncrResult.data?.status === "open"} readings={Object.fromEntries(items)} />}
    <RecordMedia parentKind="ncr" parentId={id} />
    <RecordHistory type="quality_ncr" id={id} />
  </div>;
}
