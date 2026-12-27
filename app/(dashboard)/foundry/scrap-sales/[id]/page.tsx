import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { ScrapSaleRecord } from "@/components/modules/autopilot-batch9/scrap-sales";
import { getSessionContext } from "@/lib/auth";
import { SCRAP_MANAGERS, SCRAP_MONEY, SCRAP_READERS } from "@/lib/autopilot-batch9/commands";
import { createClient } from "@/lib/supabase/server";
import { DocumentWeighingPanel } from "@/components/modules/dispatches/document-weighing";
import { ScrapWeighingForm } from "@/components/modules/dispatches/scrap-weighing-form";
import { approveDispatchWeighingAction } from "@/lib/actions/dispatch-weighing";
import { saveScrapWeighingAction } from "@/lib/actions/scrap-weighing";
import { DOCUMENT_WEIGH_APPROVERS, documentWeighingSchema } from "@/lib/dispatches/weighing";
import { RecordHistory } from "@/components/modules/shared/record-history";

export default async function ScrapSalePage({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(SCRAP_READERS as readonly string[]).includes(context.role)) redirect("/foundry");
  const { id } = await params;
  if (!z.string().guid().safeParse(id).success) redirect("/foundry/scrap-sales");
  const canManage = (SCRAP_MANAGERS as readonly string[]).includes(context.role);
  const db = await createClient();
  const { data: lots, error } = canManage ? await db.from("foundry_aluminium_scrap")
    .select("id,scrap_number,bin_label,available_weight_kg").eq("company_id", context.companyId)
    .in("status", ["available", "reserved"]).gt("available_weight_kg", 0).order("scrap_number").limit(50) : { data: [], error: null };
  const [result,sale] = await Promise.all([
    db.rpc("fs_scrap_sale_weighbridge",{ p_command:"read",p_payload:{ sale_id:id } }),
    db.rpc("ap_scrap_sale",{ p_command:"sale",p_payload:{ id } }),
  ]);
  const parsed = documentWeighingSchema.safeParse(result.data);
  const evidence = parsed.success ? parsed.data : null;
  const current = evidence?.state === "missing" ? null : evidence;
  const approval = current && DOCUMENT_WEIGH_APPROVERS.includes(context.role)
    ? approveDispatchWeighingAction.bind(null,{ id:current.session_id,version:current.version }) : undefined;
  const canPost = canManage && sale.data?.status === "ordered" && evidence !== null &&
    (!current || (current.state !== "open" && (!current.manual || current.approved)));
  return <div className="mx-auto max-w-4xl space-y-5">
    <PageHeader density="compact" title="Scrap sale" description="Weigh, invoice and record the receipt." actions={<Link href="/foundry/scrap-sales" className="text-sm font-bold underline">All scrap sales</Link>} />
    {error ? <p role="alert">Could not load available scrap lots.</p> : null}
    <ScrapSaleRecord id={id} canManage={canManage} canMoney={(SCRAP_MONEY as readonly string[]).includes(context.role)} lots={lots ?? []} hasWeighingSession={Boolean(current)} />
    <DocumentWeighingPanel value={evidence} error={!parsed.success} approveAction={approval} />
    {canPost ? <ScrapWeighingForm session={Boolean(current)} lots={lots ?? []}
      action={saveScrapWeighingAction.bind(null,id,current?.session_id ?? null)} /> : null}
    <RecordHistory type="scrap_sale" id={id} />
  </div>;
}
