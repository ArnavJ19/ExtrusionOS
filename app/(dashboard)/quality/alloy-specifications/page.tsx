import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { PageHeader } from "@/components/layout/page-header";

export default async function AlloySpecificationsPage() {
  const context = await getSessionContext();
  if (!["owner", "admin", "quality", "factory_manager", "production_manager", "production", "inventory_manager"].includes(context.role)) redirect("/dashboard");
  return <div className="space-y-5"><PageHeader title="Alloy specifications" description="Versioned chemistry limits from Omalco's approved standards. A missing specification blocks heat release." />
    <div className="rounded-2xl border bg-white p-5"><p className="text-sm leading-6">Quality enters the standard and its authority. A second approver releases the revision. Spectrometer readings are checked by the database against that revision; saved planning ranges do not approve a heat.</p>
      <div className="mt-4 flex flex-wrap gap-2"><Link className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50" href="/quality/alloy-specifications/database">View database</Link>
        {["owner", "admin", "quality"].includes(context.role) ? <Link className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50" href="/quality/alloy-specifications/new">Draft a specification</Link> : null}
        <Link className="inline-flex min-h-10 items-center rounded-xl border border-neutral-300 bg-white px-3 py-1.5 text-sm font-semibold text-neutral-900 hover:border-neutral-400 hover:bg-neutral-50" href="/foundry">Foundry heats</Link></div>
    </div></div>;
}
