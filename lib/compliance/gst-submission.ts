import { createHash } from "node:crypto";
import { z } from "zod";
import { checkGstin } from "../validations/gstin.ts";
import { buildEinvoice, parseIrnResponse, validateEinvoiceSource, type EinvoiceSource } from "./e-invoice.ts";
import { buildEwayBill, validateEwaySource, type EwaySource } from "./eway-bill.ts";
import { gstProviderConfiguration, submitGstDocument } from "./gst-provider.ts";

type Config = NonNullable<ReturnType<typeof gstProviderConfiguration>>;

/** The checks an invoice must pass before it goes to the invoice registration portal. */
export function einvoiceProblems(source: EinvoiceSource) {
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
  return issues;
}

/** Submits one invoice and returns the acknowledgement in the shape the IRN import command takes. */
export async function submitEinvoice(config: Config, companyId: string, source: EinvoiceSource, fetcher = fetch) {
  const response = await submitGstDocument(config, companyId, "generate_irn", source.invoice_id, source.invoice_number, buildEinvoice(source), fetcher);
  const body = JSON.stringify(response.irn);
  const receipt = parseIrnResponse(body);
  if (receipt.rows.length !== 1 || receipt.problems.length || receipt.rows[0].doc_no !== source.invoice_number) return null;
  return { file_sha256: createHash("sha256").update(body).digest("hex"), rows: receipt.rows };
}

export const irnRecorded = (value: unknown) => Boolean((value as { results?: { state: string }[] } | null)?.results?.some(row => ["recorded", "already_recorded"].includes(row.state)));

const claimed = z.array(z.object({
  id: z.string().guid(), kind: z.enum(["einvoice", "eway_bill"]), record_id: z.string().guid(), actor_id: z.string().guid(), attempts: z.number().int(),
  source: z.record(z.string(), z.unknown()).nullable(), previous: z.string().guid().nullable(),
}));
type Database = { rpc: (name: string, payload: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message?: string } | null }> };
type Outcome = { state: "accepted" | "tested" | "retry" | "needs_attention"; message: string };

/**
 * FS-24: sends what the database has queued. Without a configured provider nothing is claimed, so documents wait
 * without using up their attempts. A refusal that needs a person is never retried; a network failure is.
 */
export async function submitQueuedGstDocuments(db: Database, env = process.env, fetcher = fetch) {
  const companyId = env.GST_PROVIDER_COMPANY_ID?.trim() ?? "";
  const config = gstProviderConfiguration(companyId, env);
  if (!config) return null;
  const read = await db.rpc("gst_submission_worker", { p_command: "claim", p_payload: { company_id: companyId, limit: 5 } });
  const items = claimed.safeParse(read.data);
  if (read.error || !items.success) return { accepted: 0, waiting: 0, attention: 0, errors: 1 };
  const summary = { accepted: 0, waiting: 0, attention: 0, errors: 0 };
  for (const item of items.data) {
    const outcome = await send(item).catch((error: unknown): Outcome => ({ state: "retry",
      message: error instanceof Error && error.message.startsWith("GST provider returned HTTP") ? error.message : "The provider could not be reached or did not confirm. It will be tried again." }));
    const saved = await db.rpc("gst_submission_worker", { p_command: "finish", p_payload: { id: item.id, ...outcome } });
    if (saved.error) summary.errors++;
    else if (outcome.state === "retry") summary.waiting++;
    else if (outcome.state === "needs_attention") summary.attention++;
    else summary.accepted++;
  }
  return summary;

  async function send(item: z.infer<typeof claimed>[number]): Promise<Outcome> {
    if (item.kind === "einvoice") {
      const source = item.source as EinvoiceSource | null;
      if (!source || source.invoice_id !== item.record_id) return { state: "needs_attention", message: "The issued invoice could not be read." };
      const issues = einvoiceProblems(source);
      if (issues.length) return { state: "needs_attention", message: issues.join(" ") };
      const receipt = await submitEinvoice(config!, companyId, source, fetcher);
      if (!receipt) return { state: "needs_attention", message: "The acknowledgement and signed QR could not be matched to this invoice. Check the provider log." };
      if (config!.mode === "sandbox") return { state: "tested", message: `The test provider accepted ${source.invoice_number}. Nothing was filed.` };
      const saved = await db.rpc("gst_submission_worker", { p_command: "save_irn", p_payload: { id: item.id, receipt } });
      // The provider replays the same request, so trying again records the same number.
      if (saved.error || !irnRecorded(saved.data)) return { state: "retry", message: "The invoice was accepted, but its number was not saved. It will be tried again." };
      return { state: "accepted", message: `E-invoice number and signed QR saved for ${source.invoice_number}.` };
    }
    const source = item.source as EwaySource | null;
    if (!source?.invoice || source.dispatch_id !== item.record_id) return { state: "needs_attention", message: "The dispatch needs an issued, linked invoice." };
    if (source.eway_bill_number) return { state: "accepted", message: `E-way bill ${source.eway_bill_number} is already on the dispatch.` };
    const issues = validateEwaySource(source);
    if (issues.length) return { state: "needs_attention", message: issues.map(issue => issue.message).join(" ") };
    const receipt = await submitGstDocument(config!, companyId, "generate_eway", item.record_id, source.invoice.number, buildEwayBill(source), fetcher);
    if (!receipt.eway) return { state: "needs_attention", message: "The provider answer does not match this dispatch." };
    if (config!.mode === "sandbox") return { state: "tested", message: `The test provider accepted ${source.invoice.number}. Nothing was filed.` };
    const saved = await db.rpc("fs_record_eway_provider", { p_company: companyId, p_actor: item.actor_id, p_dispatch: item.record_id, p_operation: "generate_eway", p_request_id: receipt.request_id,
      p_previous: item.previous, p_document_number: source.invoice.number, p_receipt: receipt.eway });
    if (saved.error) return { state: "needs_attention", message: `The provider issued e-way bill ${receipt.eway.number}, but it could not be saved: ${(saved.error.message ?? "check the dispatch").replace(/^AP: /, "")}` };
    return { state: "accepted", message: `E-way bill ${receipt.eway.number} is active.` };
  }
}
