import type { FieldType } from "./types.ts";

/** Column headings that a plain un-snake-casing would get wrong, with unit. */
const SPECIAL: Record<string, string> = {
  label: "Reference", kwh: "kWh", opening_kwh: "Opening kWh", closing_kwh: "Closing kWh", mtbf_hours: "MTBF h", mttr_minutes: "MTTR min", observed_hw: "Hardness HW", required_min_hw: "Minimum HW", hardness_webster: "Hardness HW",
  si: "Si %", mg: "Mg %", fe: "Fe %", cu: "Cu %", mn: "Mn %", cr: "Cr %", zn: "Zn %", ti: "Ti %", seq: "No.", line_number: "Line", eway_bill_number: "E-way bill", eway_state: "E-way bill", lr_number: "LR number", po_number: "PO number", ncr_number: "NCR", ncrs: "NCRs", open_ncrs: "Open NCRs",
  jobs_without_input: "No input weight", heats_without_result: "No result", per_tonne: "Per tonne", gst_percent: "GST %", raw_tag: "Tag scanned", what: "Document or request", fg_kg: "FG kg", order_number: "Order", job_number: "Job", batch_number: "Batch", dispatch_number: "Dispatch", bundle_number: "Bundle",
  billet_code: "Billet", heat_number: "Heat", source_batch: "Source batch", profile_code: "Profile", die_number: "Die", machine_name: "Machine", vendor_name: "Supplier", customer_name: "Customer", sop: "SOP", measure: "Measure", oven: "Oven", first_pass_percent: "Accepted %", minutes: "Minutes", last_nitrided_on: "Last nitrided"
};
const UNITS: [RegExp, string][] = [[/_kg_per_m$/, "kg/m"], [/_kg$/, "kg"], [/_mm$/, "mm"], [/_m$/, "m"], [/_inch$/, "in"], [/_percent$/, "%"], [/_c$/, "°C"], [/_min(utes)?$/, "min"], [/_hours$/, "h"], [/_days$/, "days"], [/_on$/, "on"], [/_at$/, "at"]];
export function columnLabel(name: string): string {
  if (SPECIAL[name]) return SPECIAL[name];
  let base = name.replace(/_name$/, ""), unit = "";
  for (const [re, u] of UNITS) if (re.test(base)) { base = base.replace(re, ""); unit = u; break; }
  const words = (base || name).replace(/_/g, " ");
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}${unit ? ` ${unit}` : ""}`;
}

/** Same pattern as private.doc_is_money(). A test keeps the two equal. */
export const MONEY_PATTERN = "(^|_)(rate|cost|costs|amount|price|value|margin|subtotal|charge|taxable|outstanding|overdue)($|_)|^(grand_total|tax_total|balance_due|credit_limit|total_before_gst|total_margin_amount|actual_per_kg|line_total|line_total_before_gst)$";
const MONEY = new RegExp(MONEY_PATTERN);
// Rates of metal behaviour and lateness, not money.
export const NOT_MONEY = ["days_overdue", "ordered_quantity", "overdue_days"];
export const isMoneyColumn = (name: string) => !NOT_MONEY.includes(name) && MONEY.test(name);

export function typeOfColumn(name: string, pg: string): FieldType {
  if (/^timestamp/.test(pg)) return "datetime";
  if (pg === "date") return "date";
  if (/^time/.test(pg)) return "time";
  if (pg === "boolean") return "yn";
  if (/^(integer|bigint|smallint)$/.test(pg)) return "int";
  if (/^(numeric|double precision|real)$/.test(pg)) return isMoneyColumn(name) ? "money" : "num";
  return "text";
}

/** Common shop-floor words. A title without its own translation prints in English only, never as a guess. */
export const HINDI: Record<string, string> = {
  "Prepared by": "तैयार किया", "Checked by": "जाँच किया", "Approved by": "स्वीकृत किया", "Operator": "ऑपरेटर", "Supervisor": "सुपरवाइज़र", "Quality": "गुणवत्ता", "Remarks": "टिप्पणी", "Date": "दिनांक", "Time": "समय", "Shift": "शिफ्ट", "Machine": "मशीन",
  "Customer": "ग्राहक", "Order": "ऑर्डर", "Job": "जॉब", "Profile": "प्रोफाइल", "Die": "डाई", "Alloy": "मिश्रधातु", "Temper": "टेम्पर", "Weight": "वज़न", "Quantity": "मात्रा", "Pieces": "नग", "Length": "लंबाई", "Result": "परिणाम", "Decision": "निर्णय", "Reason": "कारण",
  "Batch": "बैच", "Bundle": "बंडल", "Vehicle": "वाहन", "Supplier": "आपूर्तिकर्ता", "Billets": "बिलेट", "Scrap": "स्क्रैप", "Status": "स्थिति", "Yes": "हाँ", "No": "नहीं", "Name": "नाम", "Signature": "हस्ताक्षर", "Page": "पृष्ठ", "Gross": "सकल", "Tare": "टेयर", "Net": "शुद्ध", "Bin": "बिन", "Oven": "ओवन", "Hold": "होल्ड"
};
export const hindiFor = (label: string) => HINDI[label] ?? null;
