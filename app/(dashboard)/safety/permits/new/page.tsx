import { machineIdentities } from "@/lib/data/record-reads";
import { PageHeader } from "@/components/layout/page-header";
import { PermitNew } from "@/components/modules/safety/safety";
import { floorPage } from "@/lib/floor/page-access";
import { FLOOR_ROLES } from "@/lib/floor/shop-floor";
import { createClient } from "@/lib/supabase/server";

export default async function SafetyPermitNewPage() {
  const p = await floorPage(FLOOR_ROLES);
  const supabase = await createClient();
  const { data } = await machineIdentities(supabase, p.companyId).eq("is_active", true).order("machine_name").limit(200);
  return <div className="space-y-5"><PageHeader title="Request a permit to work" backHref="/safety/permits" backLabel="Permits" /><PermitNew machines={(data ?? []).map(m => ({ id: m.id as string, name: m.machine_name as string }))} /></div>;
}
