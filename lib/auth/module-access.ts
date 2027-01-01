import type { UserRole } from "@/types/app";
import { can, type Resource } from "./permissions.ts";
import { hasRouteAccess } from "./route-permissions.ts";

// These module pages ask can(role, "read", resource) after the route check and send the person to the Dashboard when it
// says no. The menu must ask the same question, or it offers an entry that only leads back.
const MODULE_RESOURCES: Record<string, Resource> = {
  "/customers": "customers", "/dealer-inventory": "dealer_inventory", "/dealer-orders": "dealer_orders", "/dies": "dies",
  "/discrepancies": "dealer_inventory", "/dispatches": "dispatches", "/expenses": "financials", "/foundry": "foundry",
  "/inventory": "inventory", "/invoices": "financials", "/machines": "machine_maintenance", "/orders": "orders",
  "/packaging": "packaging", "/payments": "financials", "/production": "production", "/profiles": "profiles",
  "/quality": "quality", "/quotes": "quotes", "/vendors": "vendors",
};

/** True when the menu may offer this destination: the route is open to the role and the page itself will let it in. */
export function canOpenDestination(href: string, role: UserRole) {
  const resource = MODULE_RESOURCES[href.split(/[?#]/)[0]];
  return hasRouteAccess(href, role) && (!resource || can(role, "read", resource));
}
