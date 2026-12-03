import { PurchaseLifecycle } from "@/components/modules/vendors/purchase-lifecycle";
import { purchaseLifecycleAction } from "@/lib/actions/purchase-lifecycle";
import { getSessionContext } from "@/lib/auth";
import { redirect } from "next/navigation";
import { z } from "zod";
import { factoryAssistantEnabled, readFactoryIntake } from "@/lib/ai/factory-assistant-server";
import { createClient } from "@/lib/supabase/server";

export default async function VendorPurchasingPage({ searchParams }: { searchParams?: Promise<{ order_id?: string; bill_id?: string; source_id?: string; source_hash?: string; assistant?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "accounts", "inventory_manager"].includes(context.role)) redirect("/vendors");
  const query = await searchParams;
  const assistance = z.string().uuid().safeParse(query?.assistant);
  const [result, selectionResult, proposal] = await Promise.all([
    purchaseLifecycleAction({ command: "dashboard.load", payload: {} }),
    query?.bill_id
      ? purchaseLifecycleAction({ command: "bill.load", payload: { bill_id: query.bill_id } })
      : query?.order_id
        ? purchaseLifecycleAction({ command: "order.load", payload: { purchase_order_id: query.order_id } })
        : query?.source_id && query.source_hash && ["owner", "admin", "accounts"].includes(context.role)
          ? purchaseLifecycleAction({ command: "document.load", payload: { source_id: query.source_id, source_hash: query.source_hash } })
          : Promise.resolve(null),
    assistance.success && ["owner", "admin", "accounts"].includes(context.role)
      ? (async () => await factoryAssistantEnabled(await createClient(), context) ? readFactoryIntake(context, assistance.data, "supplier_bill") : null)().catch(() => null)
      : null,
  ]);
  const initialData = result.success && result.data.kind === "dashboard" ? result.data : null;
  const initialSelection = selectionResult?.success
    && (selectionResult.data.kind === "order_loaded" || selectionResult.data.kind === "bill_loaded" || selectionResult.data.kind === "document")
    ? selectionResult.data
    : null;
  const initialError = selectionResult && !selectionResult.success ? selectionResult.error : result.success ? null : result.error;
  const sourceText = initialSelection?.kind === "document" && proposal?.sourceHash === initialSelection.source_hash ? proposal.text : null;
  return <PurchaseLifecycle key={`${context.companyId}:${context.userId}:${query?.bill_id ?? query?.order_id ?? query?.source_id ?? "overview"}`}
    initialData={initialData} initialError={initialError} initialSelection={initialSelection} sourceText={sourceText} role={context.role} />;
}
