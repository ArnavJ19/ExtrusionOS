import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { OpenOmalco } from "@/components/modules/trade/incoming";
import { Empty, Pager, Problem, Status, Table, Tabs, one, pageOf, panel, type Query } from "@/components/modules/trade/parts";
import { DISPATCH_STAGES, day, dispatchState, qty, when } from "@/lib/trade/model";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "Dispatches from Omalco" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText();
  await requireTrade("receive", "replenish", "procure", "finance_view"); const q = await searchParams, status = DISPATCH_STAGES.some(([k]) => k === one(q, "status")) ? one(q, "status") : "", page = pageOf(q);
  const [r, old] = await Promise.all([tradeRead("omalco.dispatches", { page, ...(status ? { status } : {}) }), tradeRead("omalco.incoming")]);
  return <><PageHeader density="compact" title={t("Dispatches from Omalco")} description={t("Every dispatch Omalco has made to you. Open one to see the vehicle, the driver, the papers and every bundle.")} />
    <Tabs label={t("Stage")} items={[["", "All"], ...DISPATCH_STAGES].map(([k, l]) => ({ href: `/ims/incoming${k ? `?status=${k}` : ""}`, label: t(l), on: k === status }))} />
    {!r.ok ? <Problem text={r.error} /> : <section className={panel}>{r.data.rows.length ? <Table caption="Dispatches from Omalco" rows={r.data.rows} cols={[{ label: "Dispatch", cell: x => <Link className="inline-flex min-h-11 items-center font-bold underline" href={`/ims/incoming/${x.id}`}>{x.number}</Link> }, { label: "Status", cell: x => <Status value={dispatchState(x)} /> }, { label: "Left Omalco", cell: x => x.left_at ? when(x.left_at) : t("Not left yet") }, { label: "Expected", cell: x => day(x.expected_at) },
      { label: "Store", cell: x => x.site ?? t("Not chosen") }, { label: "Vehicle", cell: x => x.vehicle || "—" }, { label: "Bundles", num: true, cell: x => qty(x.bundles) }, { label: "Weight", num: true, cell: x => qty(x.kg, "kg") }]} /> : <Empty>{status ? t("No dispatch is at this stage.") : t("Omalco has not made a dispatch to you yet.")}</Empty>}<Pager path="/ims/incoming" query={q} page={r.data.page} size={r.data.size} total={r.data.total} /></section>}
    {old.ok && old.data.transfers.length ? <section className={`${panel} mt-4`}><h2 className="mb-3 font-bold">{t("Earlier warehouse transfers still on the way")}</h2><Table caption="Transfers" rows={old.data.transfers} cols={[{ label: "Transfer", cell: x => <b>{x.number}</b> }, { label: "To", cell: x => x.site }, { label: "Issued", cell: x => when(x.issued_at) }, { label: "Document", cell: x => x.document || "—" }, { label: "Bundles", num: true, cell: x => qty(x.bundles) }, { label: "", cell: x => x.receipt_id ? <Link className="font-bold underline" href={`/ims/documents/${x.receipt_id}`}>{t("Open the receipt")}</Link> : <OpenOmalco kind="omalco_transfer" id={x.id} site={x.site_id} /> }]} /></section> : null}</>;
}
