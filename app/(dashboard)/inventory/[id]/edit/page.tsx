import { InventoryItemForm } from "@/components/modules/operations/master-record-forms";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";

export default async function EditInventoryItemPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getSessionContext();
  if (!can(context.role, "update", "inventory")) redirect(`/inventory/${id}`);
  return <InventoryItemForm context={context} recordId={id} />;
}
