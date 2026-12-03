import type { SessionContext } from "@/types/app";

export function taskListVisibility(context: SessionContext) {
  if (context.dealerId) return `dealership_id.eq.${context.dealerId},assigned_to.eq.${context.userId},created_by.eq.${context.userId}`;
  if (["owner", "admin", "sales_manager", "factory_manager", "inventory_manager"].includes(context.role)) return null;
  return `assigned_to.eq.${context.userId},assigned_to.is.null`;
}
