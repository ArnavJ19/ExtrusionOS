import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { WeightBasisSettings } from "@/components/modules/fs-batch4/weight-basis";
import { getSessionContext } from "@/lib/auth";

// FS-65: one unit-of-measure and weight-basis policy. The owner decides the invoice basis; owner and admin open it here.
export default async function WeightBasisPage() {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin"].includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5">
    <PageHeader title="Weight basis" description="Stock in actual kg, orders in pieces and length, invoices on the basis Omalco decides." actions={<Link href="/settings" className="text-sm font-bold underline">Settings</Link>} />
    <WeightBasisSettings />
  </div>;
}
