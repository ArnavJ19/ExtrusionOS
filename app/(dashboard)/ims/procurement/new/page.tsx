import { EntryPage } from "@/components/modules/trade/simple";
import { UUID, one, type Query } from "@/components/modules/trade/parts";
import { SupplyForm } from "@/components/modules/trade/stock-forms";
import { requireTrade, tradeRead } from "@/lib/trade/server";
export const metadata = { title: "New procurement" };
const T = { replenishment: ["Request material from Omalco", "Omalco requests"], requisition: ["New purchase requisition", "Purchase requisitions"], purchase_order: ["New purchase order", "Purchase orders"] } as const;
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const q = await searchParams, type = (Object.hasOwn(T, one(q, "type")) ? one(q, "type") : "requisition") as keyof typeof T; await requireTrade(type === "replenishment" ? "replenish" : "procure");
  const product = UUID.test(one(q, "product")) ? one(q, "product") : "", from = UUID.test(one(q, "requisition")) ? one(q, "requisition") : "", quantity = /^\d{1,7}(\.\d{1,3})?$/.test(one(q, "qty")) ? one(q, "qty") : "";
  const [reqs, p] = await Promise.all([type === "purchase_order" ? tradeRead("docs", { doc_type: "requisition", status: "approved", size: 100 }) : null, product ? tradeRead("product.get", { id: product }) : from ? tradeRead("doc.get", { id: from }) : null]);
  const preset = !p?.ok ? [] : product ? [{ product: { ...p.data, lengths: p.data.standard_lengths_mm ?? [], stock: [] }, qty: quantity }] : p.data.lines.map((l: any) => ({ product: { id: l.product_id, sku: l.sku, name: l.name, kind: l.kind, uom: l.uom, finish: l.finish, colour: l.colour, kg_per_m: null, lengths: l.length_mm ? [Number(l.length_mm)] : [], pieces_per_bundle: null, stock: [] }, qty: String(Number(l.qty)) }));
  return <EntryPage title={T[type][0]} back={`/ims/documents?type=${type}`} backLabel={T[type][1]}><SupplyForm type={type} requisitions={reqs?.ok ? reqs.data.rows : []} preset={preset} requisition={from} /></EntryPage>;
}
