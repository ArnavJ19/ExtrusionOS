import { EntryPage } from "@/components/modules/trade/simple";
import { ReceiptForm } from "@/components/modules/trade/stock-forms";
import { requireTrade, tradeRead } from "@/lib/trade/server";
export const metadata = { title: "Receive material" };
export default async function Page() {
  await requireTrade("receive");
  const lists = await Promise.all(["sent", "partly_received"].map(status => tradeRead("docs", { doc_type: "purchase_order", status, size: 100 })));
  return <EntryPage title="Receive material" description="First what should arrive. You verify the real material on the next page. Omalco deliveries are opened from Incoming from Omalco." back="/ims/documents?type=receipt" backLabel="Goods receipts"><ReceiptForm orders={lists.flatMap(r => r.ok ? r.data.rows : [])} /></EntryPage>;
}
