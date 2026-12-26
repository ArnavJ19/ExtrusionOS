import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { DocumentWeighingPanel } from "@/components/modules/dispatches/document-weighing";
import { SpecialistMutationForm } from "@/components/modules/specialist/mutation-form";
import { SpecialistActionCenter } from "@/components/modules/specialist/action-center";
import { approveDispatchWeighingAction } from "@/lib/actions/dispatch-weighing";
import { getSessionContext } from "@/lib/auth";
import { DOCUMENT_WEIGH_APPROVERS, documentWeighingSchema } from "@/lib/dispatches/weighing";
import { createClient } from "@/lib/supabase/server";
import { canUseSpecialistAction } from "@/lib/workflow/specialist";
import { RecordHistory } from "@/components/modules/shared/record-history";

export default async function ReceiptWeighingPage({ params }: { params: Promise<{ id: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner","admin","inventory_manager","accounts"].includes(context.role)) redirect("/vendors/purchasing");
  const id = z.string().guid().safeParse((await params).id);
  if (!id.success) notFound();
  const db = await createClient();
  const result = await db.rpc("fs_document_weighing", { p_kind:"purchase_receipt", p_document_id:id.data });
  if (/not found/i.test(result.error?.message ?? "")) notFound();
  const evidence = documentWeighingSchema.safeParse(result.data);
  const value = evidence.success ? evidence.data : null;
  const approveAction = DOCUMENT_WEIGH_APPROVERS.includes(context.role) && value && value.state !== "missing"
    ? approveDispatchWeighingAction.bind(null, { id: value.session_id, version: value.version }) : undefined;
  return <div className="mx-auto max-w-4xl space-y-4">
    <PageHeader title="Purchase receipt weighing" actions={<Link className="text-sm font-bold underline" href="/vendors/purchasing">Purchasing</Link>} />
    <DocumentWeighingPanel value={value} error={!evidence.success} approveAction={approveAction} />
    {value?.state === "missing" && canUseSpecialistAction(context.role,"weigh.open") ? <section className="rounded-2xl border bg-white p-4">
      <SpecialistActionCenter context={context}><SpecialistMutationForm action="weigh.open" role={context.role}
        initial={{ movement_kind:"purchase_receipt",purchase_receipt_id:id.data }} /></SpecialistActionCenter>
    </section> : null}
    <RecordHistory type="purchase_receipt" id={id.data} />
  </div>;
}
