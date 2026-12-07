import { PressLabels } from "@/components/modules/floor/floor-admin";
import { floorPage } from "@/lib/floor/page-access";
import { SAFETY_SUPERVISORS } from "@/lib/floor/shop-floor";

// FS-33: printable press QR labels for scan-to-select on the floor stations.
export default async function FloorLabelsPage() {
  await floorPage(SAFETY_SUPERVISORS);
  return <PressLabels />;
}
