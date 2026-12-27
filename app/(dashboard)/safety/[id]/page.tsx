import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { IncidentDetail } from "@/components/modules/safety/safety";
import { floorPage } from "@/lib/floor/page-access";
import { RecordHistory } from "@/components/modules/shared/record-history";

// FS-60: one incident — what happened, evidence, investigation, corrective actions and closure.
export default async function SafetyIncidentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const p = await floorPage();
  return <div className="space-y-5"><PageHeader title="Incident" backHref="/safety" backLabel="Safety" /><IncidentDetail id={id} companyId={p.companyId} /><RecordHistory type="safety_incident" id={id} /></div>;
}
