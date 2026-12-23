import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Filters, Head, Pages, Problem, card, control } from "@/components/modules/documents/parts";
import { readListParams } from "@/lib/documents/commands";
import { when } from "@/lib/documents/presentation";
import { readDocuments } from "@/lib/documents/server";
import type { AuditRow, Paged } from "@/lib/documents/views";

const PATH = "/documents/audit";
export default async function DocumentAuditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = readListParams(await searchParams), read = await readDocuments<Paged<AuditRow>>("audit", { ...params, limit: 10 });
  return <div className="space-y-4"><PageHeader density="compact" title="Document audit" description="Who created, changed, decided, opened and downloaded documents. Entries cannot be edited or removed." />
    <Filters path={PATH} params={params} placeholder="Number, code or person"><label className="text-sm font-semibold">From<input type="date" name="from" defaultValue={params.from} className={`${control} mt-1 block font-normal`} /></label><label className="text-sm font-semibold">To<input type="date" name="to" defaultValue={params.to} className={`${control} mt-1 block font-normal`} /></label></Filters>
    {!read.ok ? <Problem>{read.error}</Problem> : <div className={`${card} overflow-hidden`}><div className="overflow-x-auto"><table className="w-full min-w-[42rem] text-sm"><thead className="border-b border-neutral-200 bg-neutral-50"><tr><Head>When</Head><Head>Who</Head><Head>What</Head><Head>Document</Head></tr></thead><tbody className="divide-y divide-neutral-100">{read.data.items.map((a, n) => <tr key={n}><td className="whitespace-nowrap px-3 py-2.5">{when(a.at)}</td><td className="px-3 py-2.5">{a.who}</td><td className="px-3 py-2.5">{a.what}{a.detail ? <span className="block text-xs text-neutral-600">{a.detail}</span> : null}</td><td className="whitespace-nowrap px-3 py-2.5">{a.instance_id ? <Link className="font-semibold underline-offset-2 hover:underline" href={`/documents/generated/${a.instance_id}`}>{a.number}</Link> : a.code}</td></tr>)}</tbody></table></div>{!read.data.items.length ? <p className="p-6 text-sm text-neutral-700">No entries match.</p> : null}<Pages path={PATH} params={params} total={read.data.total} /></div>}</div>;
}
