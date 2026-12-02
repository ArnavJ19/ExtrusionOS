import { MyPin } from "@/components/modules/floor/floor-admin";
import { floorPage } from "@/lib/floor/page-access";
import { SAFETY_SUPERVISORS } from "@/lib/floor/shop-floor";

// FS-33: the employee's own floor PIN; supervisors also issue operator badges here.
export default async function FloorPinPage() {
  const p = await floorPage();
  return <MyPin lang={p.lang} bilingual={p.bilingual} canIssueBadges={(SAFETY_SUPERVISORS as readonly string[]).includes(p.role)} />;
}
