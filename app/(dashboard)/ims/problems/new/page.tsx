import { ProblemForm } from "@/components/modules/trade/floor-forms";
import { EntryPage } from "@/components/modules/trade/simple";
import { UUID, one, type Query } from "@/components/modules/trade/parts";
import { requireTrade, tradeRead } from "@/lib/trade/server";
export const metadata = { title: "Report a problem" };
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  await requireTrade("view"); const q = await searchParams, lot = one(q, "lot"), doc = one(q, "doc");
  const l = UUID.test(lot) ? await tradeRead("lot.get", { id: lot }) : null, d = UUID.test(doc) ? await tradeRead("doc.get", { id: doc }) : null;
  return <EntryPage title="Report a problem" back="/ims/problems" backLabel="Problems from the floor"><ProblemForm lot={l?.ok ? { id: lot, lot_code: l.data.lot.lot_code, sku: l.data.sku, site: l.data.site } : undefined} doc={d?.ok && d.data.doc_type === "receipt" ? { id: doc, doc_no: d.data.doc_no, site: d.data.site } : undefined} /></EntryPage>;
}
