import { PageHeader } from "@/components/layout/page-header";
import { EventsDatabase } from "@/components/modules/comms/events";
import { EVENT_CONSOLE_ROLES } from "@/lib/comms/commands";
import { commsPage } from "@/lib/comms/page-access";

export default async function EventsDatabasePage({ searchParams }: { searchParams: Promise<{ event_type?: string }> }) {
  await commsPage(EVENT_CONSOLE_ROLES);
  const { event_type } = await searchParams;
  return <div className="space-y-5"><PageHeader title="Event database" description="Search, filter and sort every business event." backHref="/events" backLabel="Back to events" /><EventsDatabase initialType={event_type} /></div>;
}
