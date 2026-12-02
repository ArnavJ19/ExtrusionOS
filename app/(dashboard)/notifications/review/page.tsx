import { PageHeader } from "@/components/layout/page-header";
import { ReviewClient } from "@/components/modules/comms/notify";
import { COMMS_ADMIN_ROLES } from "@/lib/comms/commands";
import { commsPage } from "@/lib/comms/page-access";

// FS-86: the monthly review of which alerts are opened, the channels each role must keep, and escalation.
export default async function NotificationReviewPage() {
  await commsPage(COMMS_ADMIN_ROLES);
  return <div className="space-y-5"><PageHeader title="Notification review" description="Remove the alerts nobody opens, and decide what must reach a phone and who hears when nobody acts." backHref="/notifications" backLabel="Back to notifications" /><ReviewClient /></div>;
}
