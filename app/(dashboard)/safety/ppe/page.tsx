import { PageHeader } from "@/components/layout/page-header";
import { PpeRegister } from "@/components/modules/safety/safety";
import { floorPage } from "@/lib/floor/page-access";

// FS-60: PPE issue register (stores and supervisors issue; quality reads).
export default async function SafetyPpePage() {
  await floorPage(["owner", "admin", "factory_manager", "production_manager", "inventory_manager", "quality"]);
  return <div className="space-y-5"><PageHeader title="PPE register" description="Who was given which safety equipment, and when it is due for replacement." backHref="/safety" backLabel="Safety" /><PpeRegister /></div>;
}
