import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { AvailabilityAnswer } from "@/components/modules/trade/availability";
import { Empty, Filters, Problem, Search, UUID, one, panel, type Query } from "@/components/modules/trade/parts";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Do we have it?" };
type Hit = { id: string; sku: string; name: string; finish: string | null; colour: string | null; match: string | null; recent: boolean };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  await requireTrade("view"); const t = await tradeText(), q = await searchParams, search = one(q, "search"), chosen = UUID.test(one(q, "product_id")) ? one(q, "product_id") : "", found = chosen ? null : await tradeRead("products", { search, size: 12, recent: true }), hits = (found?.ok ? found.data.rows : []) as Hit[], list = search ? hits : hits.filter(h => h.recent);
  // One clear answer opens at once. A suggestion never does: the person confirms it.
  const clear = search && hits[0] && hits[0].match !== "near" && (hits.length === 1 || (hits[0].match === "number" && hits[1].match !== "number")) ? hits[0].id : "", id = chosen || clear, r = id ? await tradeRead("availability", { product_id: id }) : null, href = (h: Hit) => `/ims/availability?product_id=${h.id}`;
  return <><PageHeader density="compact" title={t("Do we have it?")} description={t("What is free at every site, and by when the customer can have it.")} />
    <div className="mx-auto max-w-3xl space-y-4"><section className={panel}><Filters path="/ims/availability"><Search value={search} label="Section number, name or other name" /></Filters><p className="text-sm text-slate-600">{t("Spaces, other names and one wrong digit do not matter.")}</p></section>
      {found && !found.ok ? <Problem text={found.error} /> : null}
      {r ? !r.ok ? <Problem text={r.error} /> : <><div className="flex flex-wrap items-baseline justify-between gap-2"><h2 className="text-lg font-bold">{r.data.product.sku} <span className="text-sm font-normal text-slate-700">{[r.data.product.name, r.data.product.finish, r.data.product.colour].filter(Boolean).join(" · ")}</span></h2>{clear && hits.length > 1 ? <Link className="text-sm font-bold underline" href={`/ims/stock?view=products&search=${encodeURIComponent(search)}`}>{t("See the other matches")}</Link> : null}</div><AvailabilityAnswer key={id} product={r.data.product} rows={r.data.rows} /></>
        : list.length ? <section className={panel}><h2 className="mb-2 font-bold">{t(search ? "Which one?" : "What you used lately")}</h2><ul className="divide-y divide-slate-100">{list.map(h => <li key={h.id}><Link className="flex min-h-12 flex-wrap items-center gap-x-3 py-2 text-sm" href={href(h)}><b>{h.sku}</b><span className="min-w-0 flex-1">{[h.name, h.finish, h.colour].filter(Boolean).join(" · ")}</span>{h.match === "near" ? <span className="font-semibold text-amber-900">{t("Did you mean this?")}</span> : h.match === "other_name" ? <span className="text-sky-800">{t("other name")}</span> : null}</Link></li>)}</ul></section>
        : search && found?.ok ? <Empty>{t("No product matches “{a}”.", { a: search })}</Empty> : null}</div></>;
}
