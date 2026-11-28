import { PageHeader } from "@/components/layout/page-header";
import { Outbox } from "@/components/modules/comms/whatsapp";
import { WHATSAPP_ROLES } from "@/lib/comms/commands";
import { commsPage } from "@/lib/comms/page-access";

export default async function WhatsAppOutboxPage() {
  await commsPage(WHATSAPP_ROLES);
  return <div className="space-y-5"><PageHeader title="WhatsApp outbox" description="Every WhatsApp message: queued, sent, delivered, read or failed." backHref="/communications/business" backLabel="Back to WhatsApp Business" /><Outbox /></div>;
}
