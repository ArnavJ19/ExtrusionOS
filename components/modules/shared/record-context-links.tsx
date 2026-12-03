import Link from "next/link";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import type { UserRole } from "@/types/app";

export function RecordContextLinks({ role, links }: { role: UserRole; links: { href: string; label: string }[] }) {
  const permitted = links.filter(link => hasRouteAccess(link.href.split(/[?#]/)[0], role));
  if (!permitted.length) return null;
  return <nav aria-label="Related records" className="flex flex-wrap gap-2">
    {permitted.map(link => <Link key={link.href} href={link.href} className="inline-flex min-h-11 items-center rounded-xl border border-neutral-200 bg-white px-4 text-sm font-bold hover:bg-neutral-50 focus-visible:ring-2 focus-visible:ring-neutral-900">{link.label}</Link>)}
  </nav>;
}
