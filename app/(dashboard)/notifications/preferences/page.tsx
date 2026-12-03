import { PageHeader } from "@/components/layout/page-header";
import { PreferencesClient } from "@/components/modules/comms/notify";
import { commsPage } from "@/lib/comms/page-access";
import { vapidConfig } from "@/lib/communications/web-push";

// FS-86: how each urgency level reaches this person (within what their role requires).
export default async function NotificationPreferencesPage() {
  await commsPage();
  return <div className="space-y-5"><PageHeader title="My alert settings" description="Act now, today and FYI — choose how each reaches you, set quiet hours and your daily digest." backHref="/notifications" backLabel="Back to notifications" />
    <PreferencesClient pushPublicKey={vapidConfig()?.publicKey ?? null} /></div>;
}
