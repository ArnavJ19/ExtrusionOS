"use server";

import { profileIdentities } from "@/lib/data/record-reads";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { can } from "@/lib/auth/permissions";
import { loadReservationConsumptionTotals } from "@/lib/inventory/reservation-consumption";
import { loadDispatchPackingTotals } from "@/lib/dispatches/packing-history";
import { loadFinishedProductionReadiness } from "@/lib/dispatches/finishing-readiness";
import { buildVerifiedPackingListItems, type VerifiedDispatchBundleInput } from "@/lib/pcda/dispatch";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { dispatchSchema } from "@/lib/validations/schemas";
import { indexDispatchReadiness } from "@/lib/dispatches/readiness-index";
import { duplicateGate, duplicateMessage, type DuplicateConfirmation, type DuplicateMatch } from "@/lib/order-to-cash/duplicates";
import { measureDispatchBundle, summarizeDispatchBundles } from "@/lib/calculations/dispatch-measurements";

const deliveryStatusSchema = dispatchSchema.shape.delivery_status;
const sharedDispatchLines = z.object({
  id: z.string().guid(), job: z.string().guid(), order_line: z.string().guid(), label: z.string(),
  weight: z.number().nonnegative(), pieces: z.number().int().nonnegative(), metres: z.number().nonnegative(), released: z.boolean(),
}).array();
const dispatchQualityHoldSchema = z.array(z.object({
  source_kind: z.enum(["production", "reservation", "dealer_stock"]), source_id: z.string().guid(),
  reason: z.enum(["stock_hold", "sample_due", "sample_failed", "laboratory_hold", "finishing_receipt_open", "finishing_custody_mismatch", "finishing_inspection_hold"]),
}));
const qualityHoldText = {
  stock_hold: "A finished-stock source is on QC hold or has been rejected.",
  sample_due: "A production source has required in-process samples awaiting review.",
  sample_failed: "A production source needs a passing retest for a failed sample.",
  laboratory_hold: "A production source is waiting for laboratory release.",
  finishing_receipt_open: "A stock source is waiting for a final accepted finishing receipt.",
  finishing_custody_mismatch: "A finishing receipt differs from its custody ledger.",
  finishing_inspection_hold: "The latest inspection has placed a finishing receipt on hold.",
};


type SaveDispatchInput = Omit<z.input<typeof dispatchSchema>, "number_of_bundles" | "total_weight_kg" | "bundle_tare_weights_kg"> & {
  editing_id?: string | null;
  loading_session_id?: string;
  bundles?: VerifiedDispatchBundleInput[];
  confirm_duplicate?: DuplicateConfirmation;
};
// `held: "finance"`: the dispatch is recorded but stays pending until its payment terms are met or accounts release it.
type DispatchActionResult = { success: true; dispatchId?: string; held?: "finance" | "loading" } | { success: false; error: string; duplicates?: DuplicateMatch[] };

function revalidateDispatchPaths(dispatchId?: string, orderId?: string) {
  revalidatePath("/dispatches");
  revalidatePath("/dispatches/database");
  revalidatePath("/orders");
  revalidatePath("/orders/database");
  if (dispatchId) revalidatePath(`/dispatches/${dispatchId}`);
  if (orderId) revalidatePath(`/orders/${orderId}`);
}

async function loadDispatchSourceLines(
  supabase: any,
  companyId: string,
  orderId: string,
  editingId: string | null,
  requestedWeightKg = 0
) {
  const [productionResult, fulfillmentResult, reservationResult, featureResult] = await Promise.all([
    supabase
      .from("production_jobs_authorized")
      .select("id, company_id, order_id, machine_id, die_id, profile_id, job_number, planned_date, shift, planned_quantity_kg, actual_quantity_kg, actual_meters, status, operator_name, remarks, created_at, updated_at, completed_at, branch_id, plant_id, created_by, pieces, extrusion_efficiency_percent, required_billet_count, length_per_piece_m, actual_pieces, finishing_type, source_record_id, source_line_id, section_number, section_code, section_name, component_description, drawing_document_id, drawing_revision, drawing_approval_status, alloy_standard_id, alloy_id, temper_id, cl_uom, cl_per_uom, cl_meter, order_uom, order_quantity, quantity_kg, section_weight_kg_per_m, min_weight, max_weight, weight_tolerance, quantity_calculation_method, invoice_calc_uom, standard_length, cut_length, bundle_quantity, pieces_per_m_per_kg_per_bundle, packing_in_conversion, include_packing_in_basic, theoretical_weight, actual_weight, revision_number, material_price, value_added_service_price, basic_price, freight_charge, die_cost, die_service_charge, gst_percent, discount, net_rate, final_line_value, margin, internal_cost, supplier_rate, internal_note")
      .eq("company_id", companyId)
      .eq("order_id", orderId)
      .eq("status", "completed")
      .order("updated_at", { ascending: true }),
    supabase
      .from("order_dealer_stock_fulfillments_authorized")
      .select("id, order_id, profile_id, profile_stock_batch_id, quote_item_id, order_item_id, finishing_type, fulfilled_weight_kg, fulfilled_pieces, fulfilled_length_m, credited_at, created_at")
      .eq("company_id", companyId)
      .eq("order_id", orderId)
      .is("credited_at", null)
      .order("created_at", { ascending: true }),
    supabase
      .from("profile_stock_reservations")
      .select("id, order_id, profile_id, profile_stock_batch_id, reserved_weight_kg, reserved_length_m, reserved_pieces, status, created_at")
      .eq("company_id", companyId)
      .eq("order_id", orderId)
      .eq("status", "active")
      .order("created_at", { ascending: true }),
    supabase
      .from("feature_flags")
      .select("is_enabled")
      .eq("company_id", companyId)
      .eq("module_name", "quality_compliance")
      .maybeSingle()
  ]);
  for (const result of [productionResult, fulfillmentResult, reservationResult, featureResult]) {
    if (result.error) throw result.error;
  }

  const jobs = productionResult.data ?? [];
  const jobIds = jobs.map((job: any) => job.id);
  const finishedJobs = jobs.filter((job: any) => String(job.finishing_type ?? "mill_finish") !== "mill_finish");
  type JobLine = {
    allocation_id: string; production_job_id: string; order_item_id: string; actual_quantity_kg: number | null;
    actual_pieces: number | null; actual_meters: number | null;
    order_items?: { section_number?: string | null; item_description?: string | null } | null;
  };
  const allocationResult = jobIds.length ? await supabase.from("production_job_lines")
    .select("allocation_id, production_job_id, order_item_id, actual_quantity_kg, actual_pieces, actual_meters, order_items(section_number, item_description)", { count: "exact" })
    .eq("company_id", companyId).in("production_job_id", jobIds) : { data: [], count: 0, error: null };
  if (allocationResult.error) throw allocationResult.error;
  const allocations: JobLine[] = allocationResult.data ?? [];
  if (allocations.length !== allocationResult.count) throw new Error("Production line output is incomplete. Refresh before preparing dispatch.");
  const linesByJob = new Map<string, JobLine[]>();
  for (const line of allocations) {
    const lines = linesByJob.get(line.production_job_id) ?? [];
    lines.push(line);
    linesByJob.set(line.production_job_id, lines);
  }
  const sharedSources = new Map([...linesByJob].filter(([, lines]) => lines.length > 1)
    .map(([id, lines]) => [id, new Map(lines.map(line => [line.order_item_id, line.allocation_id]))]));

  const sharedFinishingJobs = finishedJobs.filter((job: any) => sharedSources.has(job.id));
  const [qualityResult, packagingResult, packingTotals, consumptionTotals, finishingReadiness, sharedRelease, qualityHolds, lotRelease, sharedResult] = await Promise.all([
    jobIds.length
      ? supabase.from("quality_inspections").select("production_job_id, finishing_job_id, quantity_checked_kg, status, profile_id").eq("company_id", companyId).in("production_job_id", jobIds)

      : Promise.resolve({ data: [], error: null }),
    jobIds.length
      ? supabase.from("packaging_jobs").select("id, production_job_id, status, profile_weight_kg").eq("company_id", companyId).eq("order_id", orderId).in("production_job_id", jobIds)
      : Promise.resolve({ data: [], error: null }),
    jobs.length || (fulfillmentResult.data ?? []).length
      ? loadDispatchPackingTotals(supabase, companyId, orderId, editingId)
      : Promise.resolve(new Map<string, {weightKg: number; lengthM: number; pieces: number}>()),
    loadReservationConsumptionTotals(supabase, (reservationResult.data ?? []).map((reservation: any) => String(reservation.id))),
    loadFinishedProductionReadiness(supabase, companyId, orderId, finishedJobs),
    sharedSources.size ? supabase.rpc("get_shared_dispatch_release", { p_order_id: orderId }) : { data: [], error: null },
    jobs.length || (reservationResult.data ?? []).length || (fulfillmentResult.data ?? []).length
      ? supabase.rpc("get_dispatch_quality_holds", { p_order_id: orderId }, { count: "exact" }) : { data: [], error: null, count: 0 },
    sharedFinishingJobs.length ? supabase.rpc("get_shared_finishing_release", { p_order: orderId }, { count: "exact" }) : { data: [], count: 0, error: null },
    jobs.length ? supabase.rpc("get_shared_dispatch_lines", { p_order: orderId, ...(editingId ? { p_edit: editingId } : {}) }) : { data: [], error: null },
  ]);
  for (const result of [qualityResult, packagingResult, sharedRelease, qualityHolds, lotRelease, sharedResult]) {
    if (result.error) throw result.error;
  }
  const sharedReadiness = z.array(z.object({ production_job_id: z.string().guid(), released: z.boolean() })).parse(sharedRelease.data);
  const lotReadiness = z.array(z.object({ allocation_id: z.string().guid(), released_kg: z.number().positive() })).parse(lotRelease.data);
  if (lotRelease.count !== lotReadiness.length) throw new Error("Finishing lot release evidence is incomplete. Refresh before preparing dispatch.");
  const releasedByAllocation = new Map(lotReadiness.map(row => [row.allocation_id, row.released_kg]));
  const releasedSharedJobs = new Set(sharedReadiness.filter(row => row.released).map(row => row.production_job_id));
  const holds = dispatchQualityHoldSchema.parse(qualityHolds.data);
  if (qualityHolds.count !== holds.length) throw new Error("Quality hold evidence is incomplete. Refresh before preparing dispatch.");
  const heldSources = new Set(holds.map(row => `${row.source_kind}:${row.source_id}`));
  const qualityNotice = [...new Set(holds.map(row => qualityHoldText[row.reason]))].join(" ");
  const sharedByJob = new Map<string, z.infer<typeof sharedDispatchLines>>();
  for (const line of sharedDispatchLines.parse(sharedResult.data ?? [])) {
    const rows = sharedByJob.get(line.job) ?? [];
    rows.push(line);
    sharedByJob.set(line.job, rows);
  }


  const packagingJobs = packagingResult.data ?? [];
  const packagingIds = packagingJobs.map((job: any) => job.id);
  const materialsResult = packagingIds.length
    ? await supabase
      .from("packaging_job_materials")
      .select("job_id, quantity_required")
      .eq("company_id", companyId)
      .in("job_id", packagingIds)
    : { data: [], error: null };
  if (materialsResult.error) throw materialsResult.error;
  const readiness = indexDispatchReadiness(qualityResult.data ?? [], packagingJobs, materialsResult.data ?? []);

  const qualityRequired = featureResult.data?.is_enabled ?? true;
  const blockers: string[] = qualityNotice ? [qualityNotice] : [];
  const reservationSources = (reservationResult.data ?? []).flatMap((reservation: any) => {
    if (heldSources.has(`reservation:${reservation.id}`)) return [];
    const consumed = consumptionTotals.get(String(reservation.id));
    if (!consumed) throw new Error("Reservation consumption totals are incomplete. Refresh before preparing dispatch.");
    const availableWeight = Math.max(Number(reservation.reserved_weight_kg ?? 0) - consumed.weightKg, 0);
    return availableWeight > 0 && reservation.profile_id && reservation.profile_stock_batch_id
      ? [{
        ...reservation,
        reservation_id: reservation.id,
        source_kind: "reservation",
        available_weight_kg: availableWeight,
        available_length_m: Math.max(Number(reservation.reserved_length_m ?? 0) - consumed.lengthM, 0),
        available_pieces: Math.max(Number(reservation.reserved_pieces ?? 0) - consumed.pieces, 0),
        actual_quantity_kg: Number(reservation.reserved_weight_kg ?? 0)
      }]
      : [];
  });
  const stockSources = (fulfillmentResult.data ?? []).flatMap((fulfillment: any) => {
    if (heldSources.has(`dealer_stock:${fulfillment.id}`)) return [];
    const availableWeight = Math.max(
      Number(fulfillment.fulfilled_weight_kg ?? 0) - (packingTotals.get(fulfillment.id)?.weightKg ?? 0),
      0
    );
    return availableWeight > 0 && fulfillment.profile_id
      ? [{
        ...fulfillment,
        source_kind: "dealer_stock",
        available_weight_kg: availableWeight,
        available_pieces: Math.max(Number(fulfillment.fulfilled_pieces ?? 0) - (packingTotals.get(fulfillment.id)?.pieces ?? 0), 0),
        available_length_m: Math.max(Number(fulfillment.fulfilled_length_m ?? 0) - (packingTotals.get(fulfillment.id)?.lengthM ?? 0), 0)
      }]
      : [];
  });
  const productionSources = jobs.flatMap((job: any) => {
    if (heldSources.has(`production:${job.id}`)) return [];
    const actualWeight = Number(job.actual_quantity_kg ?? 0);
    if (!job.profile_id || actualWeight <= 0) {
      blockers.push(`${job.job_number ?? "Production job"} has no actual output.`);
      return [];
    }


    const finishType = String(job.finishing_type ?? "mill_finish");
    let releasedWeight: number;
    if (finishType !== "mill_finish") {
      releasedWeight = finishingReadiness.get(String(job.id).toLowerCase()) ?? 0;
      if (releasedWeight <= 0) {
        blockers.push(`${job.job_number ?? "Production job"} is waiting for accepted finishing receipts, QC release or completed packaging.`);
        return [];
      }
    } else {
      const approvedWeight = qualityRequired ? readiness.approvedByJobKg.get(job.id) ?? 0 : actualWeight;
      if (approvedWeight <= 0) {
        blockers.push(`${job.job_number ?? "Production job"} has no QC-released quantity.`);
        return [];
      }
      const packagedWeight = readiness.packagedByJobKg.get(job.id) ?? 0;
      if (packagedWeight <= 0) {
        blockers.push(`${job.job_number ?? "Production job"} is waiting for completed packaging with issued material.`);
        return [];
      }
      releasedWeight = Math.min(actualWeight, approvedWeight, packagedWeight);
    }

    const shared = sharedByJob.get(String(job.id));
    if (sharedSources.has(job.id) && !shared?.length) {
      blockers.push(`${job.job_number ?? "Shared job"} has incomplete line release evidence.`);
      return [];
    }
    if (shared?.length) {
      if (releasedWeight + 0.001 < actualWeight || shared.some(line => !line.released)
        || (sharedSources.has(job.id) && !releasedSharedJobs.has(job.id))) {
        blockers.push(`${job.job_number ?? "Shared job"} needs QC and packaging release for its full weighed output.`);
        return [];
      }
      return shared.flatMap(line => {
        const weight = finishType === "mill_finish" ? line.weight : Math.min(line.weight, releasedByAllocation.get(line.id) ?? 0);
        return weight > 0 && line.pieces > 0 && line.metres > 0 ? [{
          ...job, id: line.id, job_number: `${job.job_number || "Production job"} / ${line.label}`,
          production_job_id: job.id, production_order_item_id: line.order_line, order_item_id: line.order_line, source_kind: "production",
          available_weight_kg: weight, available_pieces: line.pieces, available_length_m: line.metres,
        }] : [];
      });
    }

    const availableWeight = Math.max(
      Math.min(actualWeight, releasedWeight) - (packingTotals.get(job.id)?.weightKg ?? 0),
      0
    );
    return availableWeight > 0
      ? [{
        ...job,
        source_kind: "production",
        available_weight_kg: availableWeight,
        available_pieces: Math.max(Number(job.actual_pieces ?? 0) - (packingTotals.get(job.id)?.pieces ?? 0), 0),
        available_length_m: Math.max(Number(job.actual_meters ?? 0) - (packingTotals.get(job.id)?.lengthM ?? 0), 0)
      }]
      : [];
  });

  const readySources = [...reservationSources, ...stockSources, ...productionSources];
  const readyWeight = readySources.reduce((sum, source) => sum + Number(source.available_weight_kg ?? 0), 0);
  if (requestedWeightKg > 0 && readyWeight + 0.01 < requestedWeightKg) {
    const reason = blockers.slice(0, 3).join(" ");
    throw new Error(
      `Only ${readyWeight.toFixed(3)} kg is ready and unshipped for this order.${reason ? ` ${reason}` : ""}`
    );
  }
  return { readySources, qualityNotice };
}

export async function getDispatchSourcesAction(orderId: string, editingId?: string | null) {
  try {
    const parsedOrderId = z.string().guid().safeParse(orderId);
    if (!parsedOrderId.success) return { success: false as const, error: "Select an order to load physical stock sources." };
    const context = await getSessionContext();
    if (!can(context.role, "create", "dispatches") && !can(context.role, "update", "dispatches")) {
      return { success: false as const, error: "You do not have permission to prepare dispatch bundles." };
    }
    const supabase = await createClient();
    const { readySources: sourceLines, qualityNotice } = await loadDispatchSourceLines(supabase, context.companyId, parsedOrderId.data, editingId ?? null);
    const profileIds = Array.from(new Set(sourceLines.map((line: any) => line.profile_id).filter(Boolean)));
    const batchIds = Array.from(new Set(sourceLines.map((line: any) => line.profile_stock_batch_id).filter(Boolean)));
    const [profilesResult, batchesResult] = await Promise.all([
      profileIds.length
        ? profileIdentities(supabase, context.companyId).in("id", profileIds)
        : Promise.resolve({ data: [], error: null }),
      batchIds.length
        ? supabase.from("profile_stock_batches").select("id, bundle_number, location, quantity_pieces, total_weight_kg").eq("company_id", context.companyId).in("id", batchIds)
        : Promise.resolve({ data: [], error: null })
    ]);
    if (profilesResult.error) throw profilesResult.error;
    if (batchesResult.error) throw batchesResult.error;
    const profiles = new Map((profilesResult.data ?? []).map((row: any) => [row.id, row]));
    const batches = new Map((batchesResult.data ?? []).map((row: any) => [row.id, row]));
    return {
      success: true as const,
      qualityNotice,
      sources: sourceLines.map((line: any) => {
        const profile = profiles.get(line.profile_id) as any;
        const batch = batches.get(line.profile_stock_batch_id) as any;
        const availableWeightKg = Number(line.available_weight_kg ?? 0);
        const availablePieces = Number(line.available_pieces ?? line.actual_pieces ?? line.fulfilled_pieces ?? batch?.quantity_pieces ?? 0);
        const availableLengthM = Number(line.available_length_m ?? line.actual_meters ?? line.fulfilled_length_m ?? line.reserved_length_m ?? 0);
        return {
          id: String(line.id),
          sourceKind: String(line.source_kind ?? "production"),
          sourceLabel: String(line.job_number ?? line.bundle_number ?? line.id),
          profileId: String(line.profile_id),
          profileLabel: [profile?.profile_code, profile?.profile_name].filter(Boolean).join(" - ") || String(line.profile_id),
          stockBatchId: line.profile_stock_batch_id ? String(line.profile_stock_batch_id) : null,
          stockBatchLabel: batch?.bundle_number ? `${batch.bundle_number}${batch.location ? ` - ${batch.location}` : ""}` : null,
          availableWeightKg,
          availablePieces,
          availableLengthM,
          ...(line.source_kind === "production" && line.finishing_type && line.finishing_type !== "mill_finish" ? { needsFinishingReceipt: true } : {}),
          ...(line.production_job_id ? { exactProductionLine: true } : {})
        };
      })
    };
  } catch (error) {
    return { success: false as const, error: getErrorMessage(error, "Could not load dispatch-ready sources") };
  }
}

export async function saveDispatchAction(input: SaveDispatchInput): Promise<DispatchActionResult> {
  try {
    const context = await getSessionContext();
    const editingId = input.editing_id || null;
    if (!can(context.role, editingId ? "update" : "create", "dispatches")) return { success: false, error: "You do not have permission to save dispatches." };

    if (!input.bundles?.length) {
      return { success: false, error: "Scan or enter every physical bundle before recording the dispatch." };
    }
    const measured = summarizeDispatchBundles(input.bundles);
    const parsed = dispatchSchema.safeParse({
      ...input,
      number_of_bundles: input.bundles.length,
      total_weight_kg: measured.net,
      bundle_tare_weights_kg: input.bundles.map((bundle) => measureDispatchBundle(bundle).tare_weight_kg).join("\n")
    });
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Please check dispatch details." };

    const supabase = await createClient();
    const [orderResult, currentDispatchResult] = await Promise.all([
      supabase.from("orders").select("id").eq("company_id", context.companyId).eq("id", parsed.data.order_id).maybeSingle(),
      editingId ? supabase.from("dispatches").select("id, company_id, order_id, dispatch_number, dispatch_date, number_of_bundles, total_weight_kg, transporter_name, vehicle_number, driver_name, driver_phone, eway_bill_number, lr_number, delivery_status, proof_of_delivery_url, packing_list_url, remarks, created_at, updated_at, created_by, branch_id, last_status_changed_at, delivered_at, total_tare_weight_kg").eq("company_id", context.companyId).eq("id", editingId).maybeSingle() : Promise.resolve({ data: null, error: null })
    ]);
    if (orderResult.error) throw orderResult.error;
    if (currentDispatchResult.error) throw currentDispatchResult.error;
    if (!orderResult.data) return { success: false, error: "Selected order is not available for this company." };
    if (editingId && !currentDispatchResult.data) return { success: false, error: "Dispatch not found for this company." };

    const currentDispatch = currentDispatchResult.data;
    const payload = {
      ...parsed.data,
      total_tare_weight_kg: measured.tare,
      transporter_name: parsed.data.transporter_name || null,
      vehicle_number: parsed.data.vehicle_number || null,
      driver_name: parsed.data.driver_name || null,
      driver_phone: parsed.data.driver_phone || null,
      eway_bill_number: parsed.data.eway_bill_number || null,
      lr_number: parsed.data.lr_number || null,
      proof_of_delivery_url: parsed.data.proof_of_delivery_url || null,
      packing_list_url: parsed.data.packing_list_url || null,
      remarks: parsed.data.remarks || null,
      ...(editingId ? { dispatch_number: currentDispatch?.dispatch_number } : {})
    };
    const { readySources: sourceLines } = await loadDispatchSourceLines(
      supabase,
      context.companyId,
      parsed.data.order_id,
      editingId,
      parsed.data.total_weight_kg
    );
    const verifiedManifest = buildVerifiedPackingListItems(sourceLines, context.companyId, input.bundles);
    if (Math.abs(verifiedManifest.totalNetWeightKg - parsed.data.total_weight_kg) > 0.001) {
      return { success: false, error: "Bundle gross and tare measurements do not match the dispatch net weight." };
    }
    if (!editingId) {
      // AP-097: the same load recorded twice for one order (checked only once the load itself is valid).
      const gate = await duplicateGate(supabase, "dispatch", { order_id: parsed.data.order_id, total_weight_kg: parsed.data.total_weight_kg }, input.confirm_duplicate);
      if (gate.blocked) return { success: false, error: duplicateMessage(gate.matches), duplicates: gate.matches };
    }
    const dispatch = { ...payload, delivery_status: editingId ? currentDispatch?.delivery_status : "pending" };
    const loadingSessionId = input.loading_session_id;
    if (loadingSessionId !== undefined && (editingId || !z.string().guid().safeParse(loadingSessionId).success)) {
      return { success: false, error: "Select an open loading session for a new dispatch." };
    }
    const result = loadingSessionId
      ? await supabase.rpc("fs_complete_loading", {
        p_session_id: loadingSessionId, p_dispatch: dispatch, p_items: verifiedManifest.items
      })
      : await supabase.rpc("save_ready_dispatch_atomic", {
        p_dispatch_id: editingId, p_dispatch: dispatch, p_items: verifiedManifest.items
      });

    if (result.error || !result.data) throw result.error ?? new Error("Could not save dispatch");
    const dispatchId = String(result.data);
    const saved = await supabase.from("dispatches").select("delivery_status").eq("company_id", context.companyId).eq("id", dispatchId).maybeSingle();
    let held: "finance" | "loading" | undefined;
    if (saved.data?.delivery_status === "pending") {
      const clearance = await supabase.rpc("dispatch_finance_command", { p_command: "status", p_payload: { dispatch_id: dispatchId } });
      if (!clearance.error && clearance.data?.state === "blocked") held = "finance";
      else if (loadingSessionId) held = "loading";
    }

    revalidateDispatchPaths(dispatchId, parsed.data.order_id);
    try { revalidatePath("/dispatches/clearance"); } catch { /* the dispatch is recorded either way */ }
    return held ? { success: true, dispatchId, held } : { success: true, dispatchId };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not save dispatch") };
  }
}

export async function updateDeliveryStatusAction(
  dispatchId: string,
  status: string,
  proofOfDeliveryUrl?: string,
  remarks?: string
): Promise<DispatchActionResult> {
  try {
    const context = await getSessionContext();
    if (!can(context.role, "update", "dispatches")) return { success: false, error: "You do not have permission to update dispatches." };
    const parsedDispatchId = z.string().guid().safeParse(dispatchId);
    if (!parsedDispatchId.success) return { success: false, error: "Invalid dispatch." };
    const parsedStatus = deliveryStatusSchema.safeParse(status);
    if (!parsedStatus.success) return { success: false, error: "Invalid delivery status." };
    if ((parsedStatus.data === "damaged" || parsedStatus.data === "returned") && !remarks?.trim()) {
      return { success: false, error: "Enter the transport event reason before recording damage or return." };
    }
    const proofPath = proofOfDeliveryUrl?.trim() || "";
    const expectedProofPrefix = `${context.companyId}/dispatches/${parsedDispatchId.data}/proof-of-delivery/`;
    if (proofPath && !proofPath.startsWith(expectedProofPrefix)) {
      return { success: false, error: "Proof of delivery must be the private file stored for this company and dispatch." };
    }

    const supabase = await createClient();
    const transitionResult = await supabase.rpc("transition_dispatch_delivery_atomic", {
      p_dispatch_id: parsedDispatchId.data,
      p_status: parsedStatus.data,
      p_proof_of_delivery_url: proofPath || null,
      p_remarks: remarks?.trim() || null
    });
    if (transitionResult.error || !transitionResult.data) {
      throw transitionResult.error ?? new Error("Dispatch not found for this company.");
    }

    revalidateDispatchPaths(parsedDispatchId.data, String(transitionResult.data));
    return { success: true, dispatchId: parsedDispatchId.data };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not update delivery status") };
  }
}
