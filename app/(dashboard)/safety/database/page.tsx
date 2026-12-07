import { PageHeader } from "@/components/layout/page-header";
import { IncidentDatabase } from "@/components/modules/safety/safety";
import { floorPage } from "@/lib/floor/page-access";

// FS-60: every incident and near-miss, searched, filtered and paged by the database.
export default async function SafetyDatabasePage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  await floorPage();
  const { status } = await searchParams;
  const initial = ["reported", "investigating", "action_open", "closed", "open"].includes(status ?? "") ? status! : "";
  return <div className="space-y-5"><PageHeader title="Incident database" description="All incident and near-miss reports." backHref="/safety" backLabel="Safety" /><IncidentDatabase initialStatus={initial} /></div>;
}
