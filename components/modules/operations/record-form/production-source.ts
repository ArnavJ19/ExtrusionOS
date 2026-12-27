// FS-92: what a new production job takes from its order. Reading and deciding only; the form applies the result.
import { profileIdentities } from "@/lib/data/record-reads";
import { calculateRequiredBilletCount } from "@/lib/calculations/foundry";
import type { createClient } from "@/lib/supabase/browser";
import { isUsableProductionDieForProfile } from "@/lib/workflow/production-dies";
import type { FormValues, LookupMap, ProductionOrderItem } from "./values";

export type ProductionLineSource = { id: string; label: string; revision?: string; requiredBillets?: number; remarks?: string };

export async function readProductionSource(supabase: ReturnType<typeof createClient>, companyId: string, orderId: string) {
  const { data: order, error: orderError } = await supabase
    .from("orders_authorized")
    .select("id, order_number, updated_at, quote_id, expected_dispatch_date, priority, notes, production_profile_id, production_die_id, production_quantity_kg, production_pieces, production_notes, billets_required, billets_allocated, billets_short, billet_allocation_status")
    .eq("company_id", companyId)
    .eq("id", orderId)
    .single();
  if (orderError) throw orderError;

  let items: ProductionOrderItem[] = [];
  const { data: orderItems, error: orderItemsError } = await supabase
    .from("order_items_authorized")
    .select("id, profile_id, die_id, item_description, quantity_pieces, length_per_piece_m, section_weight_kg_per_m, quantity_kg, dealer_fulfilled_weight_kg, manufacturing_weight_kg")
    .eq("company_id", companyId)
    .eq("order_id", orderId)
    .order("created_at", { ascending: true });
  if (orderItemsError) throw orderItemsError;
  const profileIds = [...new Set((orderItems ?? []).map((item: any) => item.profile_id).filter(Boolean))];
  const dieIds = [...new Set((orderItems ?? []).map((item: any) => item.die_id).filter(Boolean))];
  const [profilesResult, diesResult] = await Promise.all([
    profileIds.length ? profileIdentities(supabase, companyId).in("id", profileIds) : { data: [], error: null },
    dieIds.length ? supabase.from("dies").select("id, die_number, rack_location, profile_id, die_status").eq("company_id", companyId).in("id", dieIds) : { data: [], error: null },
  ]);
  if (profilesResult.error) throw profilesResult.error;
  if (diesResult.error) throw diesResult.error;
  const profilesById = new Map((profilesResult.data ?? []).map((profile: any) => [profile.id, profile]));
  const diesById = new Map((diesResult.data ?? []).map((die: any) => [die.id, die]));
  items = (orderItems ?? []).map((item: any) => ({
    ...item,
    total_weight_kg: item.quantity_kg,
    billing_weight_kg: item.manufacturing_weight_kg ?? item.quantity_kg,
    aluminium_profiles: profilesById.get(item.profile_id) ?? null,
    dies: diesById.get(item.die_id) ?? null,
  })) as unknown as ProductionOrderItem[];
  if (!items.length && order?.quote_id) {
    throw new Error("This converted order has no order lines. Repair the quote-to-order conversion before planning production.");
  }
  if (!items.length && order?.production_profile_id) {
    items = [{
      id: null,
      profile_id: order.production_profile_id,
      die_id: order.production_die_id ?? null,
      item_description: order.production_notes || order.notes || "Direct order production requirement",
      quantity_pieces: null,
      production_pieces: order.production_pieces ?? null,
      length_per_piece_m: null,
      total_weight_kg: order.production_quantity_kg ?? null,
      billing_weight_kg: order.production_quantity_kg ?? null
    }];
  }

  const { count: linkedBilletCount, error: billetError } = await supabase
    .from("foundry_billets")
    .select("id", { count: "exact", head: true })
    .eq("company_id", companyId)
    .eq("order_id", orderId)
    .in("status", ["allocated", "issued"]);
  if (billetError) throw billetError;
  return { order, items, linkedBilletCount };
}

/** The exact order line when one is chosen, else the line for the profile, else the first line. */
export function pickProductionLine(items: ProductionOrderItem[], profileId?: string | null, sourceLineId?: string | null) {
  return (sourceLineId
    ? items.find((entry) => entry.id === sourceLineId)
    : profileId
      ? items.find((entry) => entry.profile_id === profileId)
      : items[0]) ?? null;
}

export function productionLineSuggestion(item: ProductionOrderItem, lookups: LookupMap, form: FormValues, source?: ProductionLineSource) {
  const plannedWeight = Number(item.manufacturing_weight_kg ?? item.billing_weight_kg ?? item.total_weight_kg ?? 0);
  const linkedDie = item.dies ?? lookups.die_id?.find((option) => option.value === item.die_id);
  const fallbackDie = lookups.die_id?.find((option) => isUsableProductionDieForProfile(option, item.profile_id))?.value ?? null;
  // An explicit order-line die needs review if unusable; do not silently replace it.
  const dieId = item.die_id ? (isUsableProductionDieForProfile(linkedDie, item.profile_id) ? item.die_id : null) : fallbackDie;
  const billetWeight = Number(form.billet_weight_kg ?? 0) || 0;
  const estimatedBillets = calculateRequiredBilletCount(plannedWeight, billetWeight, Number(form.extrusion_efficiency_percent ?? 75));
  const suggestions = {
    source_line_id: item.id ?? "",
    profile_id: item.profile_id,
    die_id: dieId ?? "",
    planned_quantity_kg: plannedWeight > 0 ? plannedWeight : "",
    pieces: item.quantity_pieces ?? item.production_pieces ?? 0,
    length_per_piece_m: item.length_per_piece_m ?? "",
    required_billet_count: source?.requiredBillets ?? (estimatedBillets > 0 ? estimatedBillets : form.required_billet_count),
    remarks: item.item_description ? `From order quote item: ${item.item_description}` : source?.remarks ?? ""
  };
  return { dieId, suggestions };
}

export function summarizeProductionItem(item: ProductionOrderItem, itemCount: number, lookups: LookupMap) {
  const profileLookup = item.profile_id ? lookups.profile_id?.find((option) => option.value === item.profile_id) : null;
  const dieLookup = item.die_id ? lookups.die_id?.find((option) => option.value === item.die_id) : null;
  const profile = item.aluminium_profiles ? [item.aluminium_profiles.profile_code, item.aluminium_profiles.profile_name].filter(Boolean).join(" · ") : profileLookup?.label ?? "linked profile";
  const die = item.die_id ? `, die ${item.dies?.die_number ?? dieLookup?.label ?? "selected"}` : ", die missing";
  const pieces = item.quantity_pieces ? `, ${item.quantity_pieces} pcs` : "";
  const length = item.length_per_piece_m ? ` x ${item.length_per_piece_m} m` : "";
  const location = item.dies?.rack_location || dieLookup?.rack_location ? ` Die location: ${item.dies?.rack_location ?? dieLookup?.rack_location}.` : "";
  const multiple = itemCount > 1 ? ` This order has ${itemCount} production lines; choose the exact order line below.` : "";
  return `Auto-filled ${profile}${die}${pieces}${length}.${location}${multiple}`;
}

/** Billet allocation, shortage and dispatch date, in words. */
export function productionSourceNotes(order: FormValues | null, linkedBilletCount: number | null) {
  const requiredBilletCount = Number(order?.billets_required ?? 0);
  const allocatedBilletCount = Number(order?.billets_allocated ?? linkedBilletCount ?? 0);
  const allocationSummary = requiredBilletCount > 0
    ? ` Full-order requirement: ${requiredBilletCount}. Allocated to the order: ${allocatedBilletCount}. Linked and available for jobs: ${linkedBilletCount ?? 0}.`
    : linkedBilletCount
      ? ` ${linkedBilletCount} linked billet${linkedBilletCount === 1 ? "" : "s"} found for this order.`
      : "";
  const shortageSummary = Number(order?.billets_short ?? 0) > 0
    ? ` Billet shortage: ${order?.billets_short} more billet${Number(order?.billets_short) === 1 ? "" : "s"} required before full production.`
    : "";
  const dispatchDeadlineSummary = order?.expected_dispatch_date
    ? ` Customer dispatch is due ${String(order?.expected_dispatch_date).slice(0, 10)}. Choose a production date early enough for finishing, quality, and packing.`
    : "";
  return `${allocationSummary}${shortageSummary}${dispatchDeadlineSummary}`;
}
