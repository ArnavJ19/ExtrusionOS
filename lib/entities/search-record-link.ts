import { can, type Resource } from "../auth/permissions.ts";
import { hasRouteAccess } from "../auth/route-permissions.ts";
import type { UserRole } from "../../types/app.ts";
import { entityLink, entityType, type entityTypes } from "./registry.ts";

// Standard detail pages use these resource checks in addition to their route rules.
const detailResource: Partial<Record<(typeof entityTypes)[number]["type"], Resource>> = {
  customer: "customers",
  dealer_order: "dealer_orders",
  die: "dies",
  dispatch: "dispatches",
  expense: "financials",
  finishing_job: "production",
  foundry_batch: "foundry",
  foundry_billet: "foundry",
  foundry_external_source: "foundry",
  inventory_item: "inventory",
  invoice: "financials",
  machine: "machine_maintenance",
  order: "orders",
  outsourced_billet_batch: "foundry",
  packaging_job: "packaging",
  packaging_material: "packaging",
  packaging_purchase: "packaging",
  packed_bundle: "dispatches",
  payment: "financials",
  production_job: "production",
  profile: "profiles",
  quote: "quotes",
  task: "tasks",
  vendor: "vendors",
};

export function searchRecordLink(type: string, id: string, role: UserRole) {
  const entry = entityType(type);
  if (!entry) return null;
  const resource = detailResource[entry.type];
  if (resource && !can(role, "read", resource)) return null;
  const link = entityLink(entry.type, id);
  return link && hasRouteAccess(link.href, role) ? { ...link, table: entry.table } : null;
}
