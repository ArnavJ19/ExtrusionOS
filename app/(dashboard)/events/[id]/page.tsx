import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { EventDetail } from "@/components/modules/comms/events";
import { EVENT_CONSOLE_ROLES } from "@/lib/comms/commands";
import { commsPage } from "@/lib/comms/page-access";

export default async function EventPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await commsPage(EVENT_CONSOLE_ROLES);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  return <div className="space-y-5"><PageHeader title="Event" description="What happened and what each subscriber did with it." backHref="/events/database" backLabel="Back to event database" /><EventDetail id={id} canAdmin={["owner", "admin"].includes(me.role)} /></div>;
}
