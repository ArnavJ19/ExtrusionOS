import { PageHeader } from "@/components/layout/page-header";
import { DeliveriesClient } from "@/components/modules/comms/notify";
import { commsPage } from "@/lib/comms/page-access";

// FS-127: every alert sent outside the app by push, email, WhatsApp or the digest, with its result.
export default async function NotificationDeliveriesPage() {
  const me = await commsPage();
  return <div className="space-y-5"><PageHeader title="Alert deliveries" description={["owner", "admin"].includes(me.role) ? "Everything sent outside the app, for every employee." : "Everything sent to you outside the app."} backHref="/notifications" backLabel="Back to notifications" /><DeliveriesClient /></div>;
}
