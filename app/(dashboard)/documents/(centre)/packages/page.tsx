import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { PackageChooser } from "@/components/modules/documents/package-chooser";
import { InstanceTable, Problem, card, linkButton } from "@/components/modules/documents/parts";
import { readDocuments } from "@/lib/documents/server";
import { PACKAGES, type GenealogyView, type PackageView } from "@/lib/documents/views";

const KIND: Record<string, string> = { production_job: "Production job", foundry_batch: "Melt batch", order: "Sales order", dispatch: "Dispatch", billet_batch: "Billet batch", stock_batch: "Finished stock", packing_item: "Packed bundle", prepared_bundle: "Bundle", customer: "Customer" };
const HREF: Record<string, string> = { production_job: "/production/", foundry_batch: "/foundry/", order: "/orders/", customer: "/customers/" };
const kind = (t: string) => KIND[t] ?? (t[0].toUpperCase() + t.slice(1)).replaceAll("_", " ");
export default async function PackagesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const raw = await searchParams, key = typeof raw.package === "string" ? raw.package : "", id = typeof raw.id === "string" && /^[0-9a-f-]{36}$/i.test(raw.id) ? raw.id : "", pack = PACKAGES.find(p => p.key === key);
  const chosen = pack && id, [read, tree] = chosen ? await Promise.all([readDocuments<PackageView>("package", { anchor: pack.anchor, id, codes: pack.codes.join(",") }), pack.anchor === "inspection" ? null : readDocuments<GenealogyView>("genealogy", { anchor: pack.anchor, id })]) : [null, null];
  const nodes = tree?.ok ? [...tree.data.graph.nodes].sort((a, b) => a.depth - b.depth) : [], edge = (n: { key: string }) => tree?.ok ? tree.data.graph.edges.filter(e => e.from === n.key || e.to === n.key).reduce((s, e) => s ?? e.kg, null as number | null) : null;
  const url = `/api/pdf/documents?package=${key}&id=${id}`;
  return <div className="space-y-6"><PageHeader density="compact" title="Packages and genealogy" description="Every document for one job, melt batch, inspection or dispatch, and the metal's path from source to customer." />
    <section className={`${card} p-4`}><PackageChooser packages={PACKAGES.map(({ key: k, label, anchor }) => ({ key: k, label, anchor }))} selected={key} /></section>
    {read ? !read.ok ? <Problem>{read.error}</Problem> : <section aria-labelledby="h-pack" className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-3"><h2 id="h-pack" className="text-lg font-bold">{pack!.label} documents for {read.data.label}</h2>{read.data.items.length ? <div className="flex flex-wrap gap-2"><a className={linkButton} href={url} target="_blank" rel="noreferrer">One PDF</a><a className={linkButton} href={`${url}&format=zip`}>ZIP</a><a className={linkButton} href={`${url}&format=xlsx`}>Excel register</a></div> : null}</div>
      {read.data.withheld ? <p className="text-sm text-neutral-700">{read.data.withheld} more {read.data.withheld === 1 ? "document is" : "documents are"} left out because your role may not open {read.data.withheld === 1 ? "it" : "them"}.</p> : null}
      {(() => { const have = new Set(read.data.items.map(i => i.code)), gaps = pack!.codes.filter(c => !have.has(c)); return gaps.length ? <p className="text-sm text-neutral-700">Not created, or not open to your role: {gaps.map(c => <Link key={c} className="mr-2 font-semibold underline" href={`/documents/reports/${c}`}>{c}</Link>)}</p> : null; })()}
      <InstanceTable rows={read.data.items} /></section> : null}
    {tree ? !tree.ok ? <Problem>{tree.error}</Problem> : <section aria-labelledby="h-tree" className="space-y-3"><h2 id="h-tree" className="text-lg font-bold">Material genealogy</h2>
      <div className="grid gap-4 md:grid-cols-2">{([["backward", "Where it came from"], ["forward", "Where it went"]] as const).map(([dir, title]) => <div key={dir} className={`${card} p-4`}><h3 className="font-bold">{title}</h3><ol className="mt-2 space-y-2 text-sm">{nodes.filter(n => n.direction === dir).map(n => <li key={n.key} className="border-l-2 border-orange/40 pl-3" style={{ marginLeft: `${Math.min(n.depth - 1, 5) * 0.75}rem` }}><span className="text-xs text-neutral-600">{kind(n.type)}</span><span className="block font-semibold">{HREF[n.type] ? <Link className="underline-offset-2 hover:underline" href={`${HREF[n.type]}${n.id}`}>{n.label}</Link> : n.label}{edge(n) !== null ? <span className="font-normal text-neutral-700">, {Number(edge(n)).toLocaleString("en-IN")} kg</span> : null}</span></li>)}</ol>{nodes.some(n => n.direction === dir) ? null : <p className="mt-2 text-sm text-neutral-700">Nothing is recorded.</p>}</div>)}</div>
      {tree.data.graph.unknown.length ? <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"><p className="font-bold">Gaps in the trail</p><ul className="list-disc pl-5">{tree.data.graph.unknown.map((u, n) => <li key={n}>{u.label}: {u.note}</li>)}</ul></div> : null}
      <Link className="text-sm font-semibold underline" href="/quality/trace">Open the full trace and recall tool</Link></section> : null}
  </div>;
}
