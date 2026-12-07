import { PageHeader } from "@/components/layout/page-header";
import { HelpHistory, HelpReport, HelpRoutes } from "@/components/modules/floor/floor-admin";
import { floorPage } from "@/lib/floor/page-access";

// FS-59: response and resolution time by department, every call, and who each department's calls go to.
export default async function FloorHelpDatabasePage() {
  await floorPage();
  return <div className="space-y-6">
    <PageHeader title="Help calls" description="How long the floor waits for maintenance, the die shop, quality and material." backHref="/floor/help" backLabel="Live board" />
    <HelpReport /><HelpHistory /><HelpRoutes />
  </div>;
}
