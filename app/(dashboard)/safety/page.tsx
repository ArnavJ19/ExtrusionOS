import { PageHeader } from "@/components/layout/page-header";
import { SafetyOverview } from "@/components/modules/safety/safety";
import { floorPage } from "@/lib/floor/page-access";

// FS-60: what needs attention in safety right now.
export default async function SafetyPage() {
  await floorPage();
  return <div className="space-y-5"><PageHeader title="Safety" description="Incidents and near-misses, permits to work, daily checks and PPE — for a foundry and press shop." /><SafetyOverview /></div>;
}
