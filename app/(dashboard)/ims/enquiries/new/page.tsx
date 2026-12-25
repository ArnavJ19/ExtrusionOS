import { EntryPage } from "@/components/modules/trade/simple";
import { WhatsAppImport } from "@/components/modules/trade/master-forms";
import { panel } from "@/components/modules/trade/parts";
import { EnquiryForm } from "@/components/modules/trade/stock-forms";
import { requireTrade, tradeRead, tradeText } from "@/lib/trade/server";
export const metadata = { title: "New enquiry" };
export default async function Page() {
  const t = await tradeText();
  await requireTrade("quote"); const r = await tradeRead("whatsapp.inbox");
  return <EntryPage title="New enquiry" back="/ims/documents?type=enquiry" backLabel="Enquiries"><div className="space-y-4"><EnquiryForm />{r.ok && r.data.rows.length ? <section className={panel}><h2 className="mb-3 font-bold">{t("Waiting WhatsApp messages")}</h2><WhatsAppImport rows={r.data.rows} /></section> : null}</div></EntryPage>;
}
