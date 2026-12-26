import { notFound } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { PermitDetail } from "@/components/modules/safety/safety";
import { floorPage } from "@/lib/floor/page-access";
import { RecordHistory } from "@/components/modules/shared/record-history";

export default async function SafetyPermitPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const p = await floorPage();
  return <div className="space-y-5"><PageHeader title="Permit to work" backHref="/safety/permits" backLabel="Permits" /><PermitDetail id={id} companyId={p.companyId} /><RecordHistory type="safety_permit" id={id} /></div>;
}
