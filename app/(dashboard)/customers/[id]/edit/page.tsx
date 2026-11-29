import { RecordFormClient } from "@/components/modules/operations/record-form-client";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { redirect } from "next/navigation";
import Link from "next/link";

export default async function EditCustomerPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const context = await getSessionContext();
  if (!can(context.role, "update", "customers")) redirect(`/customers/${id}`);
  return <>
    {["owner", "admin"].includes(context.role) ? <Link className="mb-3 inline-block text-sm font-semibold underline" href={`/settings/master-cleanup?master=customers&scope=all&q=${encodeURIComponent(id)}`}>Request a GSTIN change</Link> : null}
    <RecordFormClient moduleKey="customers" context={context} recordId={id} />
  </>;
}
