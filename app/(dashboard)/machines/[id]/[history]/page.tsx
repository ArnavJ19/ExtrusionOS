import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { entityLink } from "@/lib/entities/registry";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";

export default async function MachineHistory({ params, searchParams }: {
  params: Promise<{ id: string; history: string }>; searchParams: Promise<{ page?: string }>;
}) {
  const context = await getSessionContext();
  const route = z.object({ id: z.string().uuid(), history: z.enum(["maintenance", "energy"]) }).safeParse(await params);
  if (!route.success || !hasRouteAccess(`/${route.data.history}`, context.role)) notFound();
  const { id, history } = route.data;
  const page = Math.min(10000, Math.max(1, Number.parseInt((await searchParams).page ?? "1", 10) || 1));
  const supabase = await createClient();
  const historyQuery = history === "energy"
    ? supabase.from("energy_readings").select("id,reading_date,energy_type,consumption,unit", { count: "exact" }).order("reading_date", { ascending: false })
    : supabase.from("breakdown_logs").select("id,breakdown_date,issue_description,status", { count: "exact" }).order("breakdown_date", { ascending: false });
  const [machine, records] = await Promise.all([
    supabase.from("machines").select("machine_name").eq("company_id", context.companyId).eq("id", id).maybeSingle(),
    historyQuery.eq("company_id", context.companyId).eq("machine_id", id).order("id").range((page - 1) * 10, page * 10 - 1),
  ]);
  if (machine.error || records.error) throw new Error("Could not load machine history.");
  if (!machine.data) notFound();
  const title = history === "energy" ? "Energy readings" : "Maintenance and breakdowns";
  const pages = Math.max(1, Math.ceil((records.count ?? 0) / 10));
  const href = (number: number) => `/machines/${id}/${history}?page=${number}`;
  if (page > pages) redirect(href(pages));
  return <div className="space-y-5"><PageHeader title={`${title} for ${machine.data.machine_name}`} backHref={entityLink("machine", id)!.href} backLabel="Back to machine"
    actions={<Link href={`/${history}`} className="inline-flex min-h-11 items-center underline">Open {history} overview</Link>} />
    {records.data?.length ? <ul className="divide-y rounded-2xl border bg-white">{records.data.map(row => <li key={row.id} className="p-4">
      {"reading_date" in row ? <><p className="font-bold capitalize">{row.energy_type.replaceAll("_", " ")}</p><p>{formatDate(row.reading_date)} · {row.consumption} {row.unit}</p></>
        : <><Link href={entityLink("breakdown_log", row.id)!.href} className="font-bold underline">{row.issue_description}</Link><p>{formatDate(row.breakdown_date)} · {row.status}</p></>}
    </li>)}</ul> : <EmptyState title={`No matching ${history} records`} description="Records linked to this machine appear here." />}
    {pages > 1 ? <nav aria-label="History pages" className="flex items-center gap-4">
      {page > 1 ? <Link href={href(page - 1)} className="py-3 underline">Previous</Link> : null}<span>Page {page} of {pages}</span>
      {page < pages ? <Link href={href(page + 1)} className="py-3 underline">Next</Link> : null}
    </nav> : null}
  </div>;
}
