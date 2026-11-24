import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { PageHeader } from "@/components/layout/page-header";
import { AlloySpecificationForm } from "@/components/modules/quality/alloy-specification-form";

export default async function NewAlloySpecificationPage() {
  const context = await getSessionContext();
  if (!["owner", "admin", "quality"].includes(context.role)) redirect("/dashboard");
  return <div className="mx-auto max-w-3xl space-y-5"><PageHeader title="Draft alloy specification" description="Enter the authoritative limits. No limits are supplied by the application." /><AlloySpecificationForm /></div>;
}
