import { PageHeader } from "@/components/layout/page-header";
import { BulkBar } from "@/components/modules/documents/controls";
import { Choice, Filters, InstanceTable, Problem, departmentOptions } from "@/components/modules/documents/parts";
import { readListParams } from "@/lib/documents/commands";
import { STATE_LABEL } from "@/lib/documents/presentation";
import { readDocuments } from "@/lib/documents/server";
import type { InstanceRow, Paged } from "@/lib/documents/views";

const PATH = "/documents/archive";

export default async function ArchivePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = readListParams(await searchParams), show = "archive";
  const read = await readDocuments<Paged<InstanceRow>>("instances", { ...params, show, limit: 10 });
  return <div className="space-y-4">
    <PageHeader density="compact" title="Document archive" description="Archived, replaced, cancelled and rejected documents. They stay readable and cannot be changed." />
    <Filters path={PATH} params={params} placeholder="Number, title or record"><Choice name="department" label="Department" value={params.department} options={departmentOptions} /><Choice name="state" label="Status" value={params.state} options={Object.entries(STATE_LABEL)} /></Filters>
    {!read.ok ? <Problem>{read.error}</Problem> : <BulkBar key={read.data.items.map(i => i.id).join()} ids={read.data.items.map(i => ({ id: i.id, number: i.number }))}><InstanceTable rows={read.data.items} path={PATH} params={params} total={read.data.total} /></BulkBar>}
  </div>;
}
