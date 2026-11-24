import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { PageHeader } from "@/components/layout/page-header";

export default async function AlloySpecificationsPage() {
  const context = await getSessionContext();
  if (!["owner", "admin", "quality", "factory_manager", "production_manager", "production", "inventory_manager"].includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5"><PageHeader title="Alloy specifications" description="Versioned chemistry limits from Omalco's approved standards. A missing specification blocks heat release." />
    <div className="rounded-2xl border bg-white p-5"><p className="text-sm leading-6">Quality enters the standard and its authority. A second approver releases the revision. Spectrometer readings are checked by the database against that revision; saved planning ranges do not approve a heat.</p>
      <div className="mt-4 flex flex-wrap gap-4"><Link className="font-bold text-orange" href="/quality/alloy-specifications/database">View database</Link>
        {["owner", "admin", "quality"].includes(context.role) ? <Link className="font-bold text-orange" href="/quality/alloy-specifications/new">Draft a specification</Link> : null}
        <Link className="font-bold" href="/foundry">Foundry heats</Link></div>
    </div></div>;
}
