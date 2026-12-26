import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Choice, Filters, Pages, Problem, card } from "@/components/modules/documents/parts";
import { PrintActions } from "@/components/modules/documents/print-row";
import { Badge } from "@/components/ui/badge";
import { readListParams } from "@/lib/documents/commands";
import { when } from "@/lib/documents/presentation";
import { readDocuments } from "@/lib/documents/server";
import type { Destination, Paged, PrintRow } from "@/lib/documents/views";

const PATH = "/documents/print-queue", STATE: Record<string, [string, string]> = { queued: ["queued", "Waiting to print"], opened: ["in_progress", "Opened, not confirmed"], confirmed: ["completed", "Printed"], failed: ["failed", "Failed"], cancelled: ["cancelled", "Removed"] };
export default async function PrintQueuePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = readListParams(await searchParams), read = await readDocuments<Paged<PrintRow> & { destinations: Destination[] }>("print_queue", { ...params, limit: 10 });
  return <div className="space-y-4"><PageHeader density="compact" title="Print queue" description="Open a document, print it from the browser on the named printer, then confirm that the paper came out." />
    <Filters path={PATH} params={params} placeholder="Number or title"><Choice name="state" label="Status" value={params.state} options={Object.entries(STATE).map(([k, v]) => [k, v[1]])} all="Not finished" /></Filters>
    {!read.ok ? <Problem>{read.error}</Problem> : <div className={card}><ul className="divide-y divide-neutral-100">{read.data.items.map(j => <li key={j.id} className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm"><div className="min-w-0 space-y-1"><p className="flex flex-wrap items-center gap-2"><Link className="font-bold underline-offset-2 hover:underline" href={`/documents/generated/${j.instance_id}`}>{j.number}</Link><Badge value={STATE[j.state]?.[0] ?? "pending"} label={STATE[j.state]?.[1] ?? j.state} /></p><p>{j.title}{j.label ? `, ${j.label}` : ""}</p><p className="text-neutral-700">{j.labels.join(", ")} on {j.destination}. Asked by {j.by}, {when(j.at)}.{j.reprint ? ` Reprint: ${j.reason}.` : ""}{j.error ? ` Problem: ${j.error}.` : ""}{j.confirmed_by ? ` Confirmed by ${j.confirmed_by}, ${when(j.confirmed_at)}.` : ""}</p></div><PrintActions job={j} /></li>)}</ul>
      {!read.data.items.length ? <p className="p-6 text-sm text-neutral-700">Nothing is waiting to print.</p> : null}<Pages path={PATH} params={params} total={read.data.total} /></div>}</div>;
}
