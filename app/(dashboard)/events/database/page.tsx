import { PageHeader } from "@/components/layout/page-header";
import { EventsDatabase } from "@/components/modules/comms/events";
import { EVENT_CONSOLE_ROLES } from "@/lib/comms/commands";
import { commsPage } from "@/lib/comms/page-access";

export default async function EventsDatabasePage() {
  await commsPage(EVENT_CONSOLE_ROLES);
  return <div className="space-y-5"><PageHeader title="Event database" description="Search, filter and sort every business event." backHref="/events" backLabel="Back to events" /><EventsDatabase /></div>;
}
