import { SyncConflicts } from "@/components/modules/floor/floor-admin";
import { floorPage } from "@/lib/floor/page-access";
import { SAFETY_SUPERVISORS } from "@/lib/floor/shop-floor";

// FS-34: phone entries the server refused after they synced, for supervisors (never dropped silently).
export default async function FloorSyncPage() {
  await floorPage(SAFETY_SUPERVISORS);
  return <SyncConflicts />;
}
