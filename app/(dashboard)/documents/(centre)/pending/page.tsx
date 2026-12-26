import { PageHeader } from "@/components/layout/page-header";
import { Choice, Filters, InstanceTable, Problem, departmentOptions } from "@/components/modules/documents/parts";
import { readListParams } from "@/lib/documents/commands";
import { STATE_LABEL } from "@/lib/documents/presentation";
import { readDocuments } from "@/lib/documents/server";
import type { InstanceRow, Paged } from "@/lib/documents/views";

const PATH = "/documents/pending", SHOW: [string, string][] = [["pending", "All pending"], ["mine", "Given to me"], ["overdue", "Overdue"], ["missing", "With items missing"]];

export default async function PendingPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = readListParams(await searchParams), show = SHOW.some(([k]) => k === params.show) ? params.show : "pending";
  const read = await readDocuments<Paged<InstanceRow>>("instances", { ...params, show, limit: 10 });
  return <div className="space-y-4">
    <PageHeader density="compact" title="Pending documents" description="Documents that still have to be filled in and submitted." />
    <Filters path={PATH} params={params} placeholder="Number, title or record"><Choice name="show" label="Show" value={show === "pending" ? "" : show} options={SHOW.slice(1)} all="All pending" /><Choice name="department" label="Department" value={params.department} options={departmentOptions} /><Choice name="state" label="Status" value={params.state} options={Object.entries(STATE_LABEL)} /></Filters>
    {!read.ok ? <Problem>{read.error}</Problem> : <><InstanceTable rows={read.data.items} path={PATH} params={params} total={read.data.total} /></>}
  </div>;
}
