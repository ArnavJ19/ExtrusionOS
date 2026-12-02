import { PageHeader } from "@/components/layout/page-header";
import { BusinessConsole } from "@/components/modules/comms/whatsapp";
import { WHATSAPP_ROLES } from "@/lib/comms/commands";
import { commsPage } from "@/lib/comms/page-access";
import { providerStatus } from "@/lib/communications/delivery-server";

// FS-48: WhatsApp Business message types, templates, provider set-up, outbox and replies.
export default async function WhatsAppBusinessPage() {
  await commsPage(WHATSAPP_ROLES);
  const s = providerStatus();
  return <div className="space-y-5"><PageHeader title="WhatsApp Business" description="Order confirmations, dispatch notices with tracking links, payment receipts and reminders, owner briefs and approval buttons — each switchable, only to people who opted in." />
    <BusinessConsole providers={{ email: s.email, whatsapp: s.whatsapp, whatsapp_webhook: s.whatsapp_webhook, push: s.push }} /></div>;
}
