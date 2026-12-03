import { MachineForm } from "@/components/modules/operations/master-record-forms";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";

export default async function MachineEditPage(props: { params: Promise<{ id: string }> }) {
  const params = await props.params;
  const context = await getSessionContext();
  if (!can(context.role, "update", "machine_maintenance")) redirect("/dashboard");
  return <MachineForm recordId={params.id} context={context} />;
}
