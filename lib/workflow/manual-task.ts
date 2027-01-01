import type { UserRole } from "@/types/app";

// Who may create a manual task and which statuses a person may set. The database checks the same rules again
// (public.create_manual_task and public.set_manual_task_status).
const STATUSES = ["open", "in_progress", "completed", "cancelled"] as const;
export type ManualTaskStatus = (typeof STATUSES)[number];
type Person = { role: UserRole; userId: string; dealerId?: string | null };

export function canCreateManualTask({ role, dealerId }: Pick<Person, "role" | "dealerId">) {
  return dealerId ? role === "dealer_admin" || role === "dealer_staff" : role === "owner" || role === "admin";
}

/** The statuses this person may give this task; empty when they may only read it. */
export function manualTaskStatuses(person: Person, task: { status: string; assigned_to?: string | null; dealership_id?: string | null }): readonly ManualTaskStatus[] {
  const { role, userId, dealerId } = person, own = task.assigned_to === userId;
  if (dealerId) return task.dealership_id === dealerId && (role === "dealer_admin" || (role === "dealer_staff" && own)) ? STATUSES : [];
  if (role === "owner" || role === "admin") return STATUSES;
  if (!own || role === "viewer" || role === "dealer_admin" || role === "dealer_staff") return [];
  if (role === "sales_manager" || role === "factory_manager") return STATUSES;
  return task.status === "cancelled" ? [] : ["open", "in_progress", "completed"];
}
