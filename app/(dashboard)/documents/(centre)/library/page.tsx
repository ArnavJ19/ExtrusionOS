import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Favourite, LibraryViews } from "@/components/modules/documents/controls";
import { Choice, Filters, Head, Pages, Problem, SortHead, card, departmentLabel, departmentOptions } from "@/components/modules/documents/parts";
import { readListParams } from "@/lib/documents/commands";
import { CLASS_LABEL } from "@/lib/documents/departments";
import { PAPER_LABEL } from "@/lib/documents/paper";
import { when } from "@/lib/documents/presentation";
import { readDocuments } from "@/lib/documents/server";
import type { Paged, TypeRow } from "@/lib/documents/views";
import { Badge } from "@/components/ui/badge";

const PATH = "/documents/library";
const SHOW: [string, string][] = [["favourites", "My favourites"], ["recent", "Recently used by me"], ["frequent", "Used most by me"], ["ready", "Approved and active"], ["waiting", "Template not approved"], ["safety", "Safety-critical"], ["off", "Switched off"]];
const PLURAL: Record<string, string> = { form: "Operational forms", card: "Manufacturing job cards", register: "Registers and logbooks", inspect: "Inspection sheets", move: "Material movement documents", approve: "Approval and authorisation forms", tag: "Material tags and labels", mgmt: "Management reports", sop: "SOP compliance reports", analysis: "Analytical reports" };

export default async function LibraryPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = readListParams(await searchParams), read = await readDocuments<Paged<TypeRow>>("library", { ...params, limit: 10 });
  const query = new URLSearchParams(Object.entries({ q: params.q, department: params.department, class: params.class, show: params.show, sort: params.sort }).filter((e): e is [string, string] => Boolean(e[1]))).toString();
  return <div className="space-y-4">
    <PageHeader density="compact" title={params.class ? PLURAL[params.class] : params.department ? `${departmentLabel(params.department)} documents` : "Report library"} description="Every controlled document your role may open." actions={<LibraryViews query={query} />} />
    <Filters path={PATH} params={params} placeholder="Title, Hindi title or code, such as EXT-02">
      <Choice name="department" label="Department" value={params.department} options={departmentOptions} /><Choice name="class" label="Kind" value={params.class} options={Object.entries(CLASS_LABEL)} /><Choice name="show" label="Show" value={params.show} options={SHOW} />
    </Filters>
    {!read.ok ? <Problem>{read.error}</Problem> : <div className={`${card} overflow-hidden`}><div className="overflow-x-auto"><table className="w-full min-w-[50rem] text-sm"><thead className="border-b border-neutral-200 bg-neutral-50"><tr><Head><span className="sr-only">Favourite</span></Head><SortHead path={PATH} params={params} field="code">Code</SortHead><SortHead path={PATH} params={params} field="title">Title</SortHead><Head>Kind</Head><Head>Template</Head><Head>Created</Head><Head>Open</Head><Head>Last created</Head></tr></thead>
      <tbody className="divide-y divide-neutral-100">{read.data.items.map(t => <tr key={t.id} className="relative hover:bg-neutral-50"><td className="pl-1"><Favourite code={t.code} on={t.favourite} /></td>
        <td className="whitespace-nowrap px-3 py-2.5 font-semibold"><Link href={`/documents/reports/${t.code}`} className="after:absolute after:inset-0 hover:underline">{t.code}</Link></td>
        <td className="px-3 py-2.5">{t.title}{t.title_hi && t.title_hi !== t.title ? <span lang="hi" className="block text-xs text-neutral-600">{t.title_hi}</span> : null}</td>
        <td className="px-3 py-2.5">{CLASS_LABEL[t.class]}<span className="block text-xs text-neutral-600">{departmentLabel(t.department)}, {PAPER_LABEL[t.size] ?? t.size}</span></td>
        <td className="px-3 py-2.5">{!t.active ? <Badge value="inactive" label="Switched off" /> : t.template_state === "approved" ? <Badge value="approved" label={`Approved, rev ${t.revision}`} /> : <Badge value="pending" label={`Not approved, rev ${t.revision}`} />}{t.safety ? <span className="mt-1 block text-xs font-bold text-red-700">Safety-critical</span> : null}</td>
        <td className="px-3 py-2.5">{t.triggers.length ? t.triggers.join(", ") : "By a person"}</td><td className="px-3 py-2.5 tabular-nums">{t.open || ""}</td><td className="whitespace-nowrap px-3 py-2.5">{when(t.last_generated, false)}</td></tr>)}</tbody></table></div>
      {!read.data.items.length ? <p className="p-6 text-sm text-neutral-700">No documents match these filters.</p> : null}<Pages path={PATH} params={params} total={read.data.total} /></div>}
  </div>;
}
