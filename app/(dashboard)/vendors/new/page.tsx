import { VendorForm } from "@/components/modules/operations/master-record-forms";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";

export default async function NewVendorPage() {
  const context = await getSessionContext();
  if (!can(context.role, "create", "vendors")) redirect("/vendors");
  return <VendorForm context={context} />;
}
