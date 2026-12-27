import type { createClient } from "@/lib/supabase/server";

export type RecordClient = Awaited<ReturnType<typeof createClient>>;

export const customerIdentityColumns = "id, customer_name, company_name";
export const profileIdentityColumns = "id, profile_code, profile_name";
export const profileSummaryColumns = `${profileIdentityColumns}, section_weight_kg_per_m`;
export const activeStaffColumns = "id, full_name";
export const assignableStaffColumns = "id, full_name, role";
export const machineIdentityColumns = "id, machine_name";
export const orderDispatchColumns = "id, order_number, current_stage, expected_dispatch_date, priority, billet_allocation_status, billets_short";
export const closedDispatchStages = ["dispatched", "delivered", "payment_pending", "closed", "cancelled"];
export const jobRecoveryColumns = "id, job_number, profile_id, die_id, planned_date, input_billet_weight, output_good_weight";
export const dieIdentityColumns = "id, die_number, die_status, rack_location";

export function customerIdentities(db: RecordClient, companyId: string) {
  return db.from("customers").select(customerIdentityColumns).eq("company_id", companyId);
}

export function profileIdentities(db: RecordClient, companyId: string) {
  return db.from("aluminium_profiles").select(profileIdentityColumns).eq("company_id", companyId);
}

export function profileSummaries(db: RecordClient, companyId: string) {
  return db.from("aluminium_profiles").select(profileSummaryColumns).eq("company_id", companyId);
}

export function listActiveStaff(db: RecordClient, companyId: string) {
  return db.from("app_users").select(activeStaffColumns).eq("company_id", companyId).eq("is_active", true).is("dealer_id", null);
}

/** Everyone at the factory who can be given work: active staff, never a dealer login. */
export function assignableStaff(db: RecordClient, companyId: string) {
  return db.from("app_users").select(assignableStaffColumns).eq("company_id", companyId).eq("is_active", true).is("dealer_id", null);
}

export function machineIdentities(db: RecordClient, companyId: string) {
  return db.from("machines").select(machineIdentityColumns).eq("company_id", companyId);
}

export function dieIdentities(db: RecordClient, companyId: string) {
  return db.from("dies").select(dieIdentityColumns).eq("company_id", companyId).is("deleted_at", null);
}

export function orderDispatchRecords(db: RecordClient, companyId: string, count = false) {
  return db.from("orders_authorized").select(orderDispatchColumns, count ? { count: "exact" } : undefined).eq("company_id", companyId).is("deleted_at", null);
}

export function overdueDispatchRecords(db: RecordClient, companyId: string, today: string) {
  return orderDispatchRecords(db, companyId, true).lt("expected_dispatch_date", today)
    .not("current_stage", "in", `(${closedDispatchStages.join(",")})`);
}

export function jobRecoveryRecords(db: RecordClient, companyId: string) {
  return db.from("production_jobs_authorized").select(jobRecoveryColumns).eq("company_id", companyId)
    .eq("status", "completed").gt("input_billet_weight", 0).gt("output_good_weight", 0);
}
