import type { createClient } from "@/lib/supabase/browser";
import { usableProductionDieStatuses } from "@/lib/workflow/production-dies";
import type { FieldConfig, ModuleKey } from "../module-config";
import { cleanLookupSearch, toLookupOptions, type FormValues } from "./values";

type LookupScope = { supabase: ReturnType<typeof createClient>; companyId: string; moduleKey: ModuleKey };

function lookupRequest({ supabase, companyId, moduleKey }: LookupScope, field: FieldConfig, values: FormValues) {
  const lookup = field.lookup!;
  let request: any = supabase.from(lookup.table as any).select(lookup.select).eq("company_id", companyId);
  Object.entries(lookup.filter ?? {}).forEach(([key, value]) => { request = request.eq(key, value); });
  if (lookup.table === "dies") {
    const profileId = field.name === "production_die_id" ? values.production_profile_id : field.name === "die_id" ? values.profile_id : "";
    if (profileId) request = request.eq("profile_id", profileId);
    if (moduleKey === "production" || moduleKey === "orders") request = request.in("die_status", usableProductionDieStatuses);
  }
  if (["quality", "packaging"].includes(moduleKey) && field.name === "finishing_job_id") {
    if (values.production_job_id) request = request.eq("production_job_id", values.production_job_id);
    if (moduleKey === "packaging" && values.order_id) request = request.eq("order_id", values.order_id);
  }
  if (moduleKey === "packaging" && field.name === "production_job_id" && values.order_id) request = request.eq("order_id", values.order_id);
  if (moduleKey === "quality" && field.name === "profile_stock_batch_id") {
    request = request.is("dealer_id", null).in("status", ["available", "reserved", "rejected"]).in("qc_status", ["on_hold", "released", "rejected"]);
  }
  return request;
}

/** At most 40 matches, plus the value already chosen even when it falls outside them. */
export async function readLookupOptions(scope: LookupScope, field: FieldConfig, query: string, selectedValue: string, values: FormValues) {
  const { supabase, companyId, moduleKey } = scope, lookup = field.lookup!;
  const term = cleanLookupSearch(query);
  let searchRequest = lookupRequest(scope, field, values);
  if (term) {
    const searchFields = lookup.searchFields ?? lookup.labelFields;
    searchRequest = searchRequest.or(searchFields.map((name) => `${name}.ilike.*${term}*`).join(","));
  }
  searchRequest = searchRequest.order(lookup.orderBy, { ascending: true }).limit(40);

  const selectedRequest = selectedValue
    ? supabase.from(lookup.table as any).select(lookup.select).eq("company_id", companyId).eq("id", selectedValue).limit(1)
    : Promise.resolve({ data: [], error: null });
  const [result, selectedResult] = await Promise.all([searchRequest, selectedRequest]);
  const lookupError = result.error ?? selectedResult.error;
  if (lookupError) throw lookupError;
  const rows = [...(selectedResult.data ?? []), ...(result.data ?? [])];
  return toLookupOptions(moduleKey === "quality" && field.name === "profile_stock_batch_id"
    ? rows.filter(row => row.id === selectedValue || Number(row.total_weight_kg) > 0) : rows, lookup.labelFields);
}
