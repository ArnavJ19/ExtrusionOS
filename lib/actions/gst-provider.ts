"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { buildEinvoice, parseIrnResponse, validateEinvoiceSource, type EinvoiceSource } from "@/lib/compliance/e-invoice";
import { buildEwayBill, validateEwaySource, type EwaySource } from "@/lib/compliance/eway-bill";
import { ewayOperations, gstProviderConfiguration, submitGstDocument } from "@/lib/compliance/gst-provider";
import { EWAY_ROLES } from "@/lib/dispatch-autopilot/commands";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { checkGstin } from "@/lib/validations/gstin";

const uuid = z.string().uuid();
const command = z.object({
  operation: z.enum(["generate_irn", ...ewayOperations]),
  id: uuid,
  vehicle: z.string().trim().max(20).optional(),
  reason: z.string().trim().max(300).optional(),
  place: z.string().trim().max(80).optional(),
  pincode: z.string().regex(/^[1-9][0-9]{5}$/).optional(),
  remaining_km: z.number().int().min(0).max(4000).optional(),
}).strict();

export type GstProviderInput = z.input<typeof command>;

export async function runGstProviderAction(input: GstProviderInput) {
  const parsed = command.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Check the shipment document and requested operation." };
  const { id, operation, reason, place, pincode, remaining_km } = parsed.data;
  try {
    const context = await getSessionContext();
    const roles = operation === "generate_irn" ? ["owner", "admin", "accounts"] : EWAY_ROLES;
    if (context.dealerId || !roles.some(role => role === context.role) ||
      ((operation === "extend_eway" || operation === "cancel_eway") && context.role === "dispatch")) {
      return { ok: false, message: "This role cannot perform the selected GST operation." };
    }
    const config = gstProviderConfiguration(context.companyId);
    if (!config) return { ok: false, message: "This company does not have a configured GST provider." };
    const db = await createClient();
    if (operation === "generate_irn") {
      const read = await db.rpc("ap_einvoice", { p_command: "sources", p_payload: { invoice_ids: [id] } });
      const source = (read.data?.invoices as EinvoiceSource[] | undefined)?.[0];
      if (read.error || !source || source.invoice_id !== id) return { ok: false, message: "Select an issued invoice eligible for IRP submission." };
      const issues = validateEinvoiceSource(source).map(issue => issue.message);
      if (!checkGstin(String(source.supplier?.gst_number ?? "")).valid || !checkGstin(String(source.customer?.gst_number ?? "")).valid) {
        issues.push("Both saved GSTINs must pass their check digit verification.");
      }
      const interstate = source.supplier_state_code !== source.place_of_supply_state_code;
      const cgst = Number(source.cgst_amount) || 0;
      const sgst = (Number(source.sgst_amount) || 0) + (Number(source.utgst_amount) || 0);
      const igst = Number(source.igst_amount) || 0;
      if ((interstate ? cgst !== 0 || sgst !== 0 : igst !== 0 || Math.abs(cgst - sgst) > 0.02)
        || Math.abs(cgst + sgst + igst - Number(source.tax_total)) > 0.02) {
        issues.push("The stored GST split does not match the place of supply and invoice tax total.");
      }
      if (issues.length) return { ok: false, message: issues.join(" ") };
      const response = await submitGstDocument(config, context.companyId, operation, id, source.invoice_number, buildEinvoice(source));
      const body = JSON.stringify(response.irn);
      const receipt = parseIrnResponse(body);
      if (receipt.rows.length !== 1 || receipt.problems.length || receipt.rows[0].doc_no !== source.invoice_number) {
        return { ok: false, message: "The IRP acknowledgement and signed QR could not be matched to this invoice." };
      }
      if (config.mode === "sandbox") return { ok: true, message: `Sandbox IRN received for ${source.invoice_number}.` };
      const saved = await db.rpc("ap_einvoice", { p_command: "import_irn", p_payload: {
        file_sha256: createHash("sha256").update(body).digest("hex"), rows: receipt.rows,
      } });
      if (saved.error || !saved.data?.results?.some((row: { state: string }) => ["recorded", "already_recorded"].includes(row.state))) {
        return { ok: false, message: "The provider acknowledged the invoice, but the IRN was not recorded. Retry the same request after checking the invoice." };
      }
      revalidatePath("/invoices/einvoice");
      revalidatePath(`/invoices/${id}`);
      return { ok: true, message: `IRN and signed QR recorded for ${source.invoice_number}.` };
    }

    const read = await db.rpc("ap_eway", { p_command: "sources", p_payload: { dispatch_ids: [id] } });
    const source = (read.data as EwaySource[] | null)?.[0];
    if (read.error || !source?.invoice || source.dispatch_id !== id) return { ok: false, message: "The dispatch needs an issued, linked invoice." };
    const current = await db.rpc("fs_eway_provider_status", { p_dispatch: id });
    if (current.error) return { ok: false, message: "The current e-way bill status could not be checked." };
    const vehicle = parsed.data.vehicle?.toUpperCase().replace(/[^A-Z0-9]/g, "") ?? "";
    let details: object;
    if (operation === "generate_eway") {
      const issues = validateEwaySource(source);
      if (issues.length) return { ok: false, message: issues.map(issue => issue.message).join(" ") };
      details = buildEwayBill(source);
    } else {
      if (!source.eway_bill_number || current.data?.state === "cancelled" || !reason || reason.length < 10) {
        return { ok: false, message: "Select an active e-way bill and enter the reason for the change." };
      }
      if (operation === "update_part_b" && !/^[A-Z0-9]{4,15}$/.test(vehicle)) return { ok: false, message: "Enter the replacement vehicle number." };
      if (operation === "extend_eway" && (!place || !pincode || remaining_km === undefined)) {
        return { ok: false, message: "Enter the current place, PIN code and remaining distance." };
      }
      details = { number: source.eway_bill_number, reason, vehicle: vehicle || undefined, place, pincode, remaining_km };
    }
    const receipt = await submitGstDocument(config, context.companyId, operation, id, source.invoice.number, details);
    if (!receipt.eway || (operation !== "generate_eway" && receipt.eway.number !== source.eway_bill_number) ||
      (operation === "update_part_b" && receipt.eway.vehicle !== vehicle)) return { ok: false, message: "The provider receipt does not match this dispatch change." };
    if (config.mode === "sandbox") return { ok: true, message: `Sandbox e-way bill response received for ${source.invoice.number}.` };
    const saved = await createAdminClient().rpc("fs_record_eway_provider", {
      p_company: context.companyId, p_actor: context.userId, p_dispatch: id, p_operation: operation,
      p_request_id: receipt.request_id, p_previous: current.data?.id ?? null, p_document_number: source.invoice.number, p_receipt: receipt.eway,
    });
    if (saved.error) return { ok: false, message: "The provider acknowledged the request. Reload the dispatch and check its latest e-way bill before retrying." };
    revalidatePath("/dispatches/eway");
    revalidatePath("/dispatches/gate");
    return { ok: true, message: `E-way bill ${receipt.eway.number} · ${receipt.eway.state}.` };
  } catch (error) {
    const message = error instanceof Error && error.message.startsWith("GST provider returned HTTP")
      ? error.message
      : "The GST submission could not be confirmed. Check the provider log and retry with the same details if required.";
    return { ok: false, message };
  }
}
