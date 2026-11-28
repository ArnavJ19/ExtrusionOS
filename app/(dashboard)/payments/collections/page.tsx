import { redirect } from "next/navigation";
import { Collections } from "@/components/modules/finance/collections";
import { getSessionContext } from "@/lib/auth";
import { FINANCE_ROLES } from "@/lib/financials/finance-commands";

export default async function CollectionsPage() {
  const context = await getSessionContext();
  if (context.dealerId || !FINANCE_ROLES.includes(context.role)) redirect("/payments");
  return <div className="mx-auto max-w-6xl space-y-5">
    <h1 className="text-2xl font-black">Collections</h1>
    <Collections />
  </div>;
}
