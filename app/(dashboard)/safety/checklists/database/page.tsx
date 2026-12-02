import { PageHeader } from "@/components/layout/page-header";
import { ChecklistHistory } from "@/components/modules/safety/safety";
import { floorPage } from "@/lib/floor/page-access";

export default async function SafetyChecklistDatabasePage() {
  await floorPage();
  return <div className="space-y-5"><PageHeader title="Daily safety checks" description="Every check done, with points not OK and the task raised for each." backHref="/safety/checklists" backLabel="Today" /><ChecklistHistory /></div>;
}
