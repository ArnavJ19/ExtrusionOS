import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { ScheduleDetail } from "@/components/modules/comms/reports";
import { commsPage } from "@/lib/comms/page-access";
import { reportModulesFor } from "@/lib/comms/report-modules";

export default async function ScheduledReportPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await commsPage();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  return <div className="space-y-5"><PageHeader title="Scheduled report" description="When it goes, to whom, and how each send went." backHref="/reports/scheduled" backLabel="Back to scheduled reports" /><ScheduleDetail id={id} modules={reportModulesFor(me.role)} me={me.userId} /></div>;
}
