import { MachineForm } from "@/components/modules/operations/master-record-forms";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";

export default async function MachineNewPage() {
  const context = await getSessionContext();
  if (!can(context.role, "create", "machine_maintenance")) redirect("/dashboard");
  return <MachineForm context={context} />;
}
