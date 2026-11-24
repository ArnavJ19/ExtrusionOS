import { RecordDetailClient } from "@/components/modules/operations/record-detail-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { BilletLaboratoryPanel } from "@/components/modules/foundry/billet-laboratory-panel";
import type { DetailSearch } from "@/components/modules/shared/detail-record-pages";

export default async function OutsourcedBilletDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<DetailSearch> }) {
  const { id } = await params;
  const context = await getSessionContext();
  if (!can(context.role, "read", "foundry")) redirect("/dashboard");
  return <div className="space-y-6">
    <RecordDetailClient moduleKey="outsourced_billets" recordId={id} context={context} canEdit={can(context.role, "update", "foundry")} />
    <Suspense fallback={<p role="status">Loading billet laboratory history...</p>}>
      <BilletLaboratoryPanel kind="purchased_billet_lot" id={id} search={await searchParams} />
    </Suspense>
  </div>;
}
