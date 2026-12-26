import { PageHeader } from "@/components/layout/page-header";
import { BulkBar } from "@/components/modules/documents/controls";
import { Choice, Filters, InstanceTable, Problem, departmentOptions } from "@/components/modules/documents/parts";
import { readListParams } from "@/lib/documents/commands";
import { STATE_LABEL } from "@/lib/documents/presentation";
import { readDocuments } from "@/lib/documents/server";
import type { InstanceRow, Paged } from "@/lib/documents/views";

const PATH = "/documents/generated", SHOW: [string, string][] = [["today", "Created today"], ["overdue", "Overdue"], ["missing", "With items missing"], ["discrepancy", "With an open discrepancy"], ["contingency", "Numbered blanks and paper entries"]];

export default async function GeneratedPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = readListParams(await searchParams), show = SHOW.some(([k]) => k === params.show) ? params.show : undefined;
  const read = await readDocuments<Paged<InstanceRow>>("instances", { ...params, show, limit: 10 });
  return <div className="space-y-4">
    <PageHeader density="compact" title="Generated documents" description="Every numbered document you may open." />
    <Filters path={PATH} params={params} placeholder="Number, title or record"><Choice name="show" label="Show" value={show} options={SHOW} /><Choice name="department" label="Department" value={params.department} options={departmentOptions} /><Choice name="state" label="Status" value={params.state} options={Object.entries(STATE_LABEL)} /></Filters>
    {!read.ok ? <Problem>{read.error}</Problem> : <BulkBar key={read.data.items.map(i => i.id).join()} ids={read.data.items.map(i => ({ id: i.id, number: i.number }))}><InstanceTable rows={read.data.items} path={PATH} params={params} total={read.data.total} /></BulkBar>}
  </div>;
}
