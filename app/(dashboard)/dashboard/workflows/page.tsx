import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { getSessionContext } from "@/lib/auth";
import { hasRouteAccess } from "@/lib/auth/route-permissions";
import { APP_DESTINATIONS } from "@/lib/navigation/app-destinations";
import { businessAreas } from "@/lib/navigation/business-workflows";
import { accessibleBusinessWorkflows } from "@/lib/navigation/hub-permissions";

function areaLabel(area: string) {
  return APP_DESTINATIONS.find(item => item.href === `/${area}` || item.href.startsWith(`/${area}/`))?.label ?? area;
}

export default async function BusinessWorkflows({ searchParams }: { searchParams: Promise<{ area?: string; hub?: string }> }) {
  const { role } = await getSessionContext();
  const { area, hub } = await searchParams;
  const areaFilter = businessAreas.find(value => area === value);
  const workflows = accessibleBusinessWorkflows(role).filter(workflow => (!areaFilter || workflow.area === areaFilter) && (!hub || workflow.hub === hub));
  const groups = [...new Set(workflows.map(workflow => workflow.area))].sort((a, b) => areaLabel(a).localeCompare(areaLabel(b)));

  return <div className="space-y-6">
    <PageHeader title={areaFilter ? `${areaLabel(areaFilter)} workflows` : "Business workflows"}
      description="Open a workflow to see the records and actions available to your role."
      actions={areaFilter || hub ? <Link href="/dashboard/workflows" className="rounded-xl border bg-white px-4 py-3 text-sm font-bold">All workflows</Link> : undefined} />
    {!groups.length ? <EmptyState title="No workflows available" description="Open All Workflows to see the modules available to your role." /> : null}
    {groups.map(group => <section key={group} aria-label={areaLabel(group)} className="space-y-3 rounded-2xl border border-neutral-200 bg-white p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold">{areaLabel(group)}</h2>
        {hasRouteAccess(`/${group}`, role) ? <Link href={`/${group}`} className="text-sm font-semibold underline underline-offset-4">{areaLabel(group)} overview</Link> : null}
      </div>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{workflows.filter(workflow => workflow.area === group).map(workflow =>
        <li key={workflow.href}><Link href={workflow.href} className="flex min-h-11 items-center rounded-xl border border-neutral-200 px-3 py-2 text-sm font-semibold hover:bg-neutral-50 focus-visible:ring-2 focus-visible:ring-neutral-900">{workflow.label}</Link></li>
      )}</ul>
    </section>)}
  </div>;
}
