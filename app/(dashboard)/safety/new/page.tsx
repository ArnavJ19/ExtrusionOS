import { IncidentNewScreen } from "@/components/modules/floor/screens";
import { floorPage } from "@/lib/floor/page-access";
import { FLOOR_ROLES } from "@/lib/floor/shop-floor";

// FS-60: report an incident or near-miss from any phone in under a minute.
export default async function SafetyNewPage() {
  const p = await floorPage(FLOOR_ROLES);
  return <IncidentNewScreen companyId={p.companyId} userId={p.userId} userName={p.userName} lang={p.lang} bilingual={p.bilingual} />;
}
