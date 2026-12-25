import type { DieAmortizationType, FinishingChargeType } from "@/types/app";
import { getBusinessDateBoundaries } from "../utils/business-date.ts";
import { roundMoney, roundWeight } from "./pcda/rounding.ts";

export type QuoteItemInput = {
  quantity_pieces: number;
  length_per_piece_m: number;
  section_weight_kg_per_m: number;
  scrap_allowance_percent?: number;
  expected_recovery_percent?: number;
  perimeter_mm?: number | null;
  gst_percent?: number | null;
  minimum_billing_weight_kg?: number;
  billet_rate_per_kg: number;
  conversion_charge_per_kg: number;
  finishing_charge_type: FinishingChargeType;
  finishing_charge: number;
  die_charge: number;
  die_amortization_type?: DieAmortizationType;
  die_amortization_quantity_kg?: number;
  packing_charge: number;
  transport_charge: number;
  other_charges: number;
  margin_percent: number;
  sales_price_override?: number | null;
  minimum_margin_percent?: number;
};

export type QuoteItemCalculated = QuoteItemInput & {
  total_meters: number;
  total_weight_kg: number;
  effective_weight_kg: number;
  billing_weight_kg: number;
  billet_input_kg: number;
  surface_area_sqft: number;
  costing_complete: boolean;
  raw_material_cost: number;
  conversion_cost: number;
  finishing_cost: number;
  die_amortization_type: DieAmortizationType;
  die_amortization_quantity_kg: number;
  die_amortization_amount: number;
  line_subtotal: number;
  margin_amount: number;
  line_total_before_gst: number;
  sales_price_override: number | null;
  minimum_margin_percent: number;
  approval_required: boolean;
  estimated_profit_amount: number;
  estimated_profit_percent: number;
  price_per_kg: number;
  price_per_meter: number;
  invoice_rate_per_kg: number;
  charges_billed_separately: boolean;
  separately_billed_charges: number;
};

export type QuoteSummary = {
  subtotal: number;
  total_margin_amount: number;
  total_before_gst: number;
  gst_percent: number;
  gst_amount: number;
  grand_total: number;
  total_weight_kg: number;
  total_billing_weight_kg: number;
  total_meters: number;
  estimated_profit_amount: number;
  estimated_profit_percent: number;
  low_margin_approval_required: boolean;
  average_price_per_kg: number;
  average_price_per_meter: number;
};

export type QuoteWarningSeverity = "info" | "warning" | "critical";

export type QuoteWarning = {
  code: string;
  severity: QuoteWarningSeverity;
  message: string;
};

const n = (value: number | null | undefined) => Number.isFinite(Number(value)) ? Number(value) : 0;
const nonNegative = (value: number | null | undefined) => Math.max(0, n(value));
const money = (value: number) => roundMoney(nonNegative(value));
const signedMoney = (value: number) => roundMoney(n(value));
const qty = (value: number) => roundWeight(nonNegative(value));

// The recovery billet planning uses (order_billet_requirements.extrusion_efficiency_percent). New quote lines start
// from it, so a quote buys the same metal the factory will plan for.
export const PLANNING_RECOVERY_PERCENT = 75;

export const SQFT_PER_M2 = 10.76391041671;

// UPGRADE_EOS feature 84: area m2 = total length m x coating perimeter mm / 1,000, then sq ft.
// Uses the same arithmetic as calculateQuoteItem so the explanation matches the costed line.
export function explainFinishingArea(totalMeters: number, perimeterMm: number | null | undefined, ratePerSqft: number) {
  const perimeter = perimeterMm === null || perimeterMm === undefined ? null : Number(perimeterMm);
  if (perimeter === null || !Number.isFinite(perimeter) || perimeter <= 0) {
    return { ok: false as const, reason: "Coating perimeter is not recorded on this profile, so the finishing charge is incomplete (not zero)." };
  }
  if (!Number.isFinite(totalMeters) || totalMeters <= 0) return { ok: false as const, reason: "Enter pieces and cut length to calculate the coated area." };
  const areaM2 = totalMeters * perimeter / 1000;
  const areaSqft = areaM2 * SQFT_PER_M2;
  return { ok: true as const, totalMeters, perimeterMm: perimeter, areaM2: roundWeight(areaM2), areaSqft: roundWeight(areaSqft), charge: calculateFinishingCost("per_sqft", ratePerSqft, 0, totalMeters, areaSqft) };
}

export function calculateFinishingCost(chargeType: FinishingChargeType, charge: number, billingWeightKg: number, totalMeters: number, surfaceAreaSqft?: number) {
  if (chargeType === "per_kg") return money(billingWeightKg * nonNegative(charge));
  if (chargeType === "per_meter") return money(totalMeters * nonNegative(charge));
  if (chargeType === "fixed") return money(charge);
  if (chargeType === "per_sqft") {
    return money(nonNegative(surfaceAreaSqft) * nonNegative(charge));
  }
  return 0;
}

// Margin is on the selling price: price = cost / (1 - margin%). 250 at 20% margin is 312.50
// (a 25% markup). A margin of 100% or more has no price.
export function sellingPriceFromMargin(cost: number, marginPercent: number) {
  return marginPercent < 100 ? money(nonNegative(cost) / (1 - nonNegative(marginPercent) / 100)) : 0;
}

/** The markup on cost that gives a margin on price: 20% margin is a 25% markup. */
export function marginToMarkup(marginPercent: number) {
  const margin = nonNegative(marginPercent);
  return margin < 100 ? Math.round((margin / (100 - margin)) * 1000000) / 10000 : null;
}

export function calculateDieAmortization(input: { dieCharge: number; billingWeightKg: number; type?: DieAmortizationType; quantityKg?: number }) {
  const type = input.type ?? "full_die_charge";
  const dieCharge = nonNegative(input.dieCharge);
  if (type === "waived" || type === "customer_paid") return 0;
  if (type === "per_kg") {
    const spreadQuantity = nonNegative(input.quantityKg);
    return spreadQuantity > 0 ? money((dieCharge / spreadQuantity) * nonNegative(input.billingWeightKg)) : 0;
  }
  return money(dieCharge);
}

export function calculateQuoteItem(input: QuoteItemInput): QuoteItemCalculated {
  const quantity_pieces = nonNegative(input.quantity_pieces);
  const length_per_piece_m = nonNegative(input.length_per_piece_m);
  const section_weight_kg_per_m = nonNegative(input.section_weight_kg_per_m);
  const scrap_allowance_percent = nonNegative(input.scrap_allowance_percent);
  const expected_recovery_percent = input.expected_recovery_percent === undefined ? PLANNING_RECOVERY_PERCENT : nonNegative(input.expected_recovery_percent);
  const minimum_billing_weight_kg = nonNegative(input.minimum_billing_weight_kg);
  const die_amortization_type = input.die_amortization_type ?? "full_die_charge";
  const die_amortization_quantity_kg = nonNegative(input.die_amortization_quantity_kg);
  const sales_price_override = input.sales_price_override === null || input.sales_price_override === undefined || nonNegative(input.sales_price_override) === 0 ? null : money(input.sales_price_override);
  const minimum_margin_percent = nonNegative(input.minimum_margin_percent);
  const total_meters = qty(quantity_pieces * length_per_piece_m);
  const total_weight_kg = qty(total_meters * section_weight_kg_per_m);
  const effective_weight_kg = qty(total_weight_kg * (1 + scrap_allowance_percent / 100));
  const billing_weight_kg = qty(Math.max(effective_weight_kg, minimum_billing_weight_kg));
  const recoveryValid = expected_recovery_percent > 0 && expected_recovery_percent <= 100;
  const billetInput = recoveryValid ? billing_weight_kg / (expected_recovery_percent / 100) : 0;
  const billet_input_kg = qty(billetInput);
  const surface_area_sqft = total_meters * nonNegative(input.perimeter_mm) / 1000 * SQFT_PER_M2;
  const costing_complete = recoveryValid && input.margin_percent >= 0 && input.margin_percent < 100
    && (input.finishing_charge_type !== "per_sqft" || surface_area_sqft > 0);
  const raw_material_cost = money(billetInput * nonNegative(input.billet_rate_per_kg));
  const conversion_cost = money(billing_weight_kg * nonNegative(input.conversion_charge_per_kg));
  const finishing_cost = calculateFinishingCost(input.finishing_charge_type, input.finishing_charge, billing_weight_kg, total_meters, surface_area_sqft);
  const die_amortization_amount = calculateDieAmortization({ dieCharge: input.die_charge, billingWeightKg: billing_weight_kg, type: die_amortization_type, quantityKg: die_amortization_quantity_kg });
  const line_subtotal = money(raw_material_cost + conversion_cost + finishing_cost + die_amortization_amount + nonNegative(input.packing_charge) + nonNegative(input.transport_charge) + nonNegative(input.other_charges));
  const calculatedSellingBeforeGst = sellingPriceFromMargin(line_subtotal, input.margin_percent);
  const margin_amount = signedMoney(calculatedSellingBeforeGst - line_subtotal);
  const line_total_before_gst = sales_price_override ?? calculatedSellingBeforeGst;
  const estimated_profit_amount = signedMoney(line_total_before_gst - line_subtotal);
  const estimated_profit_percent = line_total_before_gst > 0 ? Math.round((estimated_profit_amount / line_total_before_gst) * 10000) / 100 : 0;
  const approval_required = estimated_profit_percent < minimum_margin_percent || estimated_profit_amount < 0;
  return {
    ...input,
    quantity_pieces,
    length_per_piece_m,
    section_weight_kg_per_m,
    scrap_allowance_percent,
    expected_recovery_percent,
    minimum_billing_weight_kg,
    total_meters,
    total_weight_kg,
    effective_weight_kg,
    billing_weight_kg,
    billet_input_kg,
    surface_area_sqft,
    costing_complete,
    raw_material_cost,
    conversion_cost,
    finishing_cost,
    die_amortization_type,
    die_amortization_quantity_kg,
    die_amortization_amount,
    line_subtotal,
    margin_amount,
    line_total_before_gst,
    sales_price_override,
    minimum_margin_percent,
    approval_required,
    estimated_profit_amount,
    estimated_profit_percent,
    price_per_kg: billing_weight_kg > 0 ? money(line_total_before_gst / billing_weight_kg) : 0,
    price_per_meter: total_meters > 0 ? money(line_total_before_gst / total_meters) : 0,
    ...invoiceBasis(line_total_before_gst, total_weight_kg, billing_weight_kg, die_amortization_amount, nonNegative(input.transport_charge))
  };
}

// Invoice basis of a saved quote line, for printing. net_rate is the stored invoice rate per actual kg.
// Whatever the quoted quantity at that rate leaves of the line amount (beyond paisa rounding) is the
// die and freight billed once (20261021330000); lines that carry them inside the rate leave nothing.
// The split into die and freight is shown only when the viewer may see those amounts.
export function savedLineInvoiceBasis(item: { net_rate?: unknown; total_weight_kg?: unknown; line_total_before_gst?: unknown; die_service_charge?: unknown; freight_charge?: unknown }) {
  const rate = nonNegative(Number(item.net_rate));
  const kg = nonNegative(Number(item.total_weight_kg));
  const remainder = nonNegative(Number(item.line_total_before_gst)) - rate * kg;
  const oneOffCharges = rate > 0 && remainder > 0.005 * kg + 0.01 ? money(remainder) : 0;
  const die = nonNegative(Number(item.die_service_charge));
  const freight = nonNegative(Number(item.freight_charge));
  const split = oneOffCharges > 0 && Math.abs(die + freight - oneOffCharges) <= 0.005 * kg + 0.01;
  return { invoiceRatePerKg: rate, oneOffCharges, dieCharge: split ? money(die) : null, freightCharge: split ? money(freight) : null };
}

// Invoices bill actual net kg, so the invoice rate is the line amount per physical kg and
// shipping the quoted quantity invoices the quoted amount (EXOS-AUD-026). Die and freight
// are billed once as separate invoice lines, so the per-kg rate excludes them. Mirrors
// public.recalculate_quote_item_financials.
function invoiceBasis(lineTotal: number, physicalKg: number, billingKg: number, dieCharge: number, freightCharge: number) {
  const separately_billed_charges = money(dieCharge + freightCharge);
  const charges_billed_separately = physicalKg > 0 && separately_billed_charges > 0 && lineTotal - separately_billed_charges > 0;
  const invoice_rate_per_kg = charges_billed_separately
    ? money((lineTotal - separately_billed_charges) / physicalKg)
    : physicalKg > 0 ? money(lineTotal / physicalKg) : billingKg > 0 ? money(lineTotal / billingKg) : 0;
  return { invoice_rate_per_kg, charges_billed_separately, separately_billed_charges: charges_billed_separately ? separately_billed_charges : 0 };
}

export function calculateQuoteSummary(items: QuoteItemCalculated[], gstPercent: number): QuoteSummary {
  const subtotal = money(items.reduce((sum, item) => sum + item.line_total_before_gst, 0));
  const total_margin_amount = signedMoney(items.reduce((sum, item) => sum + item.estimated_profit_amount, 0));
  const total_weight_kg = qty(items.reduce((sum, item) => sum + item.total_weight_kg, 0));
  const total_billing_weight_kg = qty(items.reduce((sum, item) => sum + item.billing_weight_kg, 0));
  const total_meters = qty(items.reduce((sum, item) => sum + item.total_meters, 0));
  const gst_amount = money(items.reduce((sum, item) => sum + money(item.line_total_before_gst * nonNegative(item.gst_percent ?? gstPercent) / 100), 0));
  const grand_total = money(subtotal + gst_amount);
  const estimated_profit_amount = total_margin_amount;
  const estimated_profit_percent = subtotal > 0 ? Math.round((estimated_profit_amount / subtotal) * 10000) / 100 : 0;
  return {
    subtotal,
    total_margin_amount,
    total_before_gst: subtotal,
    gst_percent: nonNegative(gstPercent),
    gst_amount,
    grand_total,
    total_weight_kg,
    total_billing_weight_kg,
    total_meters,
    estimated_profit_amount,
    estimated_profit_percent,
    low_margin_approval_required: items.some((item) => item.approval_required),
    average_price_per_kg: total_billing_weight_kg > 0 ? money(subtotal / total_billing_weight_kg) : 0,
    average_price_per_meter: total_meters > 0 ? money(subtotal / total_meters) : 0
  };
}

export function getQuoteItemWarnings(input: QuoteItemCalculated, options: { dieStatus?: string | null; customerGstNumber?: string | null; defaultConversionChargePerKg?: number | null; quoteValidUntil?: string | null } = {}): QuoteWarning[] {
  const warnings: QuoteWarning[] = [];
  const minimumBillingWeightKg = input.minimum_billing_weight_kg ?? 0;
  if (input.section_weight_kg_per_m <= 0) warnings.push({ code: "missing_section_weight", severity: "critical", message: "Missing section weight kg/m. Quote weight and pricing are unreliable." });
  if (input.billet_rate_per_kg <= 0) warnings.push({ code: "missing_billet_rate", severity: "critical", message: "Billet rate is missing. Raw material cost is zero." });
  const recovery = input.expected_recovery_percent ?? PLANNING_RECOVERY_PERCENT;
  if (recovery > PLANNING_RECOVERY_PERCENT && recovery <= 100) {
    const extra = Math.round(input.raw_material_cost * (recovery / PLANNING_RECOVERY_PERCENT - 1));
    warnings.push({ code: "high_recovery", severity: "warning", message: `Recovery ${recovery}% is above the ${PLANNING_RECOVERY_PERCENT}% used for factory planning.${extra > 0 ? ` At ${PLANNING_RECOVERY_PERCENT}%, metal for this line costs Rs ${extra.toLocaleString("en-IN")} more before scrap credit.` : ""}` });
  }
  if (input.estimated_profit_amount < 0) warnings.push({ code: "negative_margin", severity: "critical", message: "Selling price is below estimated base cost." });
  if (input.approval_required && input.estimated_profit_amount >= 0) warnings.push({ code: "low_margin", severity: "warning", message: `Estimated profit ${input.estimated_profit_percent.toFixed(2)}% is below minimum ${input.minimum_margin_percent}%.` });
  if (options.dieStatus && ["inactive", "dead"].includes(options.dieStatus)) warnings.push({ code: "inactive_die", severity: "warning", message: `Selected die is ${options.dieStatus.replace(/_/g, " ")}. Confirm before sending.` });
  if (minimumBillingWeightKg > 0 && input.effective_weight_kg < minimumBillingWeightKg) warnings.push({ code: "minimum_billing_weight", severity: "info", message: "Minimum billing weight is higher than calculated effective weight." });
  if (!options.customerGstNumber) warnings.push({ code: "missing_customer_gst", severity: "info", message: "Customer GST number is missing. Confirm whether GST details are required on the PDF." });
  if (options.defaultConversionChargePerKg && input.conversion_charge_per_kg < options.defaultConversionChargePerKg * 0.75) warnings.push({ code: "low_conversion_charge", severity: "warning", message: "Conversion charge is much lower than the company default." });
  if (input.sales_price_override !== null) warnings.push({ code: "manual_override", severity: "info", message: "Sales price is manually overridden. Profit is calculated from override." });
  if (input.finishing_charge_type === "per_sqft" && input.surface_area_sqft <= 0) warnings.push({ code: "surface_area_missing", severity: "critical", message: "Add the profile perimeter before sending. This line is not fully costed and finishing cost is zero." });
  if (!input.costing_complete && input.finishing_charge_type !== "per_sqft") warnings.push({ code: "invalid_costing", severity: "critical", message: "Recovery must be above 0 and at most 100%; margin must be below 100%." });
  if (options.quoteValidUntil && new Date(options.quoteValidUntil) < new Date(getBusinessDateBoundaries().today)) warnings.push({ code: "expired_quote", severity: "warning", message: "Quote validity date has expired." });
  return warnings;
}
