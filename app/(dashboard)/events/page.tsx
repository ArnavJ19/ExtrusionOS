import { PageHeader } from "@/components/layout/page-header";
import { EventsOverview } from "@/components/modules/comms/events";
import { EVENT_CONSOLE_ROLES } from "@/lib/comms/commands";
import { commsPage } from "@/lib/comms/page-access";

// FS-13: the business events the system has acted on, and whether every subscriber is keeping up.
export default async function EventsPage() {
  const me = await commsPage(EVENT_CONSOLE_ROLES);
  return <div className="space-y-5"><PageHeader title="Events" description="Every confirmed order, failed inspection, breakdown, gate-out, invoice and payment — and what tasks, alerts and WhatsApp messages each one produced." />
    <EventsOverview canAdmin={["owner", "admin"].includes(me.role)} /></div>;
}
