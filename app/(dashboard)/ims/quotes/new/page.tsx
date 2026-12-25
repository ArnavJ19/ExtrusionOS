import { EntryPage } from "@/components/modules/trade/simple";
import { Problem, UUID, one, type Query } from "@/components/modules/trade/parts";
import { SellForm, type SellMode } from "@/components/modules/trade/sell-form";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "New sales document" };
const LABEL = { quotation: "quotation", proforma: "proforma invoice", order: "sales order" } as const;
export default async function Page({ searchParams }: { searchParams: Promise<Query> }) {
  const t = await tradeText();
  const q = await searchParams, type = (["quotation", "proforma", "order"].includes(one(q, "type")) ? one(q, "type") : "quotation") as Exclude<SellMode, "counter">, again = UUID.test(one(q, "again")) ? one(q, "again") : "", from = again || (UUID.test(one(q, "from")) ? one(q, "from") : "");
  await requireTrade(type === "order" ? "order" : "quote"); const r = from ? await tradeRead("doc.get", { id: from }) : null, d = r?.ok ? r.data : null, draft = d && ["draft", "approval"].includes(d.status);
  // "Again" copies what was bought and for whom. Prices, stock and tax are read anew, and nothing links back to the old paper.
  const edit = d ? { ...(again ? {} : draft ? { id: d.id } : { revises_id: d.id, doc_type: d.doc_type }), site_id: d.site_id, note: again ? "" : d.note, customer: { id: d.customer_id, name: d.party_name, phone: d.party_phone, gstin: d.data?.party?.gstin },
    lines: d.lines.filter((l: any) => l.status !== "charge").map((l: any) => ({ key: l.id, p: { id: l.product_id, sku: l.sku, name: l.name, kind: l.kind, uom: l.uom, lengths: l.length_mm ? [Number(l.length_mm)] : [], stock: [] }, length: l.length_mm ? String(Number(l.length_mm)) : "", unit: "mm", qty: String(l.data?.requested?.qty ?? Number(l.qty)), uom: l.data?.requested?.uom ?? l.uom, kg: "", disc: !again && Number(l.discount_pct) ? String(Number(l.discount_pct)) : "" })),
    charges: again ? [] : d.lines.filter((l: any) => l.status === "charge").map((l: any) => ({ key: l.id, kind: l.data?.charge ?? "other", amount: String(Number(l.gross_amount)) })) } : undefined;
  return <EntryPage title={d && !again ? `${t(draft ? "Edit" : "Revise")} ${d.doc_no}` : t("New {a}", { a: t(LABEL[type]) })} description={d && again ? t("Copied from {a}. Prices, stock and GST are today's.", { a: d.doc_no }) : "Prices, weights and GST come from the approved masters."} back={`/ims/documents?type=${type}`} backLabel="Back to the list">{r && !r.ok ? <Problem text={r.error} /> : d && !again && d.doc_type === type && ["revised", "accepted", "converted"].includes(d.status) ? <Problem text={d.status === "revised" ? `${d.doc_no} was already revised as ${d.data?.superseded_by}` : `${d.doc_no} is accepted and can no longer be revised`} /> : <SellForm mode={type} edit={edit} />}</EntryPage>;
}
