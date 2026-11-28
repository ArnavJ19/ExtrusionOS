import { PageHeader } from "@/components/layout/page-header";
import { ScheduledList } from "@/components/modules/comms/reports";
import { commsPage } from "@/lib/comms/page-access";
import { reportModulesFor } from "@/lib/comms/report-modules";

// FS-78: database views sent on a schedule as Excel.
export default async function ScheduledReportsPage() {
  const me = await commsPage();
  return <div className="space-y-5"><PageHeader title="Scheduled reports" description="Any list, with its filters, sent as an Excel file every day, week or month." /><ScheduledList modules={reportModulesFor(me.role)} /></div>;
}
