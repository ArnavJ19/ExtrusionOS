import { PageHeader } from "@/components/layout/page-header";
import { Inbox } from "@/components/modules/comms/whatsapp";
import { WHATSAPP_ROLES } from "@/lib/comms/commands";
import { commsPage } from "@/lib/comms/page-access";

export default async function WhatsAppInboxPage() {
  await commsPage(WHATSAPP_ROLES);
  return <div className="space-y-5"><PageHeader title="WhatsApp replies" description="Replies from customers and employees; each lands on the customer record and STOP opts the customer out." backHref="/communications/business" backLabel="Back to WhatsApp Business" /><Inbox /></div>;
}
