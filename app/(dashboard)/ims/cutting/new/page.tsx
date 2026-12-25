import { EntryPage } from "@/components/modules/trade/simple";
import { UUID, one, type Query } from "@/components/modules/trade/parts";
import { CutForm } from "@/components/modules/trade/stock-forms";
import { requireTrade, tradeRead } from "@/lib/trade/server";
export const metadata = { title: "Cut material" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  await requireTrade("cut"); const id = one(await searchParams, "lot"), r = UUID.test(id) ? await tradeRead("lot.get", { id }) : null, d = r?.ok ? r.data : null;
  return <EntryPage title="Cut material" description="The pieces, the remnant, the saw kerf and the scrap always add up to the bar you cut." back="/ims/documents?type=cut" backLabel="Cutting records"><CutForm lot={d ? { id: d.lot.id, lot_code: d.lot.lot_code, sku: d.sku, length_mm: d.lot.length_mm, qty: d.lot.qty, free: Number(d.lot.qty) - Number(d.reserved), location: d.location } : undefined} /></EntryPage>;
}
