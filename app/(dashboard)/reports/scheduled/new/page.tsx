import { PageHeader } from "@/components/layout/page-header";
import { ScheduleForm } from "@/components/modules/comms/reports";
import { commsPage } from "@/lib/comms/page-access";
import { reportModulesFor } from "@/lib/comms/report-modules";

export default async function NewScheduledReportPage({ searchParams }: { searchParams: Promise<{ module?: string; view?: string }> }) {
  const me = await commsPage();
  const { module, view } = await searchParams;
  const safeView = typeof view === "string" && view.length <= 1500 && /^[A-Za-z0-9_.~%&=+-]*$/.test(view) ? view : "";
  return <div className="space-y-5"><PageHeader title="New scheduled report" description="Choose the list and view, when to send it and to whom." backHref="/reports/scheduled" backLabel="Back to scheduled reports" />
    <ScheduleForm modules={reportModulesFor(me.role)} me={me.userId} initial={{ module, view: safeView }} /></div>;
}
