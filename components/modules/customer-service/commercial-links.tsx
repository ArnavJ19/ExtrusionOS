import Link from "next/link";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getFeatureFlagsForCompany } from "@/lib/enterprise/features";
import { commercialRoles, exportRoles, orderServiceRoles, serviceHref } from "@/lib/customer-service/models";
import type { SessionContext } from "@/types/app";
import { serviceLink } from "./layout";

export async function loadCommercialServiceLinks(supabase: SupabaseClient, context: SessionContext, id: string, kind: "order" | "quote") {
  if (context.dealerId || (!orderServiceRoles.includes(context.role) && !exportRoles.includes(context.role))) return [];
  const flags = await getFeatureFlagsForCompany(supabase, context.companyId);
  return [
    { show: kind === "order" && orderServiceRoles.includes(context.role), path: "/customers/service", label: "Customer documents and requests" },
    { show: flags.export_docs && exportRoles.includes(context.role), path: "/exports/register", label: "Export records" },
    { show: flags.tender_management && commercialRoles.includes(context.role), path: "/tenders/links", label: "Linked tenders" }
  ].filter(item => item.show).map(item => ({ href: serviceHref(item.path, { [kind]: id }), label: item.label }));
}

export function CommercialServiceLinks({ links }: { links: { href: string; label: string }[] }) {
  return links.length ? <nav className="flex flex-wrap gap-4 text-sm" aria-label="Customer and commercial records">
    {links.map(item => <Link key={item.href} className={serviceLink} href={item.href}>{item.label}</Link>)}
  </nav> : null;
}
