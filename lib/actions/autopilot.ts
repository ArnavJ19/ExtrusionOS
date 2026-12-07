"use server";

// Autopilot gateway (batches 1 and 2). Every command is allow-listed and validated here, then re-checked by the database
// function, which takes the company and the actor from the session. Only messages the database marks with "AP: "
// (and the accounting-lock and GSTIN messages, which name the rule) are shown to people.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { calendarExceptionInputSchema, calendarSettingsSchema } from "@/lib/calendar/working-time";
import { cutoverCommandSchemas } from "@/lib/cutover/cutover";
import { JOB_KEYS } from "@/lib/jobs/registry";
import { HOME_KIND_KEYS } from "@/lib/navigation/home-work";
import { NAV_ROLES, navigationSaveSchema } from "@/lib/navigation/role-navigation";
import { seriesConfirmSchema } from "@/lib/numbering/financial-year";
import { periodCommandSchemas } from "@/lib/periods/periods";
import { PROPOSAL_TYPE_KEYS, decideBatchInputSchema, decideInputSchema } from "@/lib/proposals/proposals";
import { dieCommands, pmCommands, pressCommands, samplingCommands, scrapCommands } from "@/lib/press/press-floor";
import { assetPerformanceCommands, pressExecutionCommands } from "@/lib/press/asset-performance";
import { CASH_READS, billingCommands, cashCommands, creditCommands, dupeCommands, jobDraftCommands, quoteCommands } from "@/lib/order-to-cash/commands";
import { DISPATCH_READS, GATE_ROLES, dispatchCommands, ewayCommands, freightCommands, hasRole, shareCommands, tallyCommands } from "@/lib/dispatch-autopilot/commands";
import { BATCH5_READS, finishingCommands, quoteSalesCommands, usualCommands } from "@/lib/autopilot-batch5/commands";
import { OPERATIONS_READS, accountsCommands, digestCommands, planningCommands, stockCommands } from "@/lib/autopilot-batch5/operations";
import { BATCH6_READS, billetLengthCommands, einvoiceCommands, healthCommands, ncrCommands, offlineCommands, pressPlanCommands, reorderCommands, repriceCommands, tdsCommands, weightCommands } from "@/lib/autopilot-batch6/commands";
import { BATCH7_READS, delayCommands, priceCommands, qualityCommands, statementCommands } from "@/lib/autopilot-batch7/commands";
import { BATCH8_READS, capacityCommands, customerHealthCommands, dieWindowCommands, mtcCommands, spcCommands, viewCommands } from "@/lib/autopilot-batch8/commands";
import { BATCH9_READS, cashForecastCommands, enquiryCommands, geometryCommands, languageCommands, rateCardCommands, registerCommands, scaleCommands, scrapSaleCommands, weightNoteCommands } from "@/lib/autopilot-batch9/commands";
import { SCRAP_RECEIPT_READS, scrapReceiptCommands } from "@/lib/foundry/scrap-receiving";
import { FLOOR_READS, floorCommands } from "@/lib/floor/shop-floor";
import { COMMS_READS, commsCommands } from "@/lib/comms/commands";
import { BATCH10_READS, coatingCommands, crewCommands, cutCombineCommands, energyCommands, equivalentCommands, stockRunCommands, systemsOrderCommands, undoCommands } from "@/lib/autopilot-batch10/commands";
import { FINANCE_READS, financeBankCommands, financeCollectionCommands, financePurchaseCommands, financeTallyCommands } from "@/lib/financials/finance-commands";
import { invoicePaymentLink } from "@/lib/financials/payment-link";
import { readPrintedDocumentLink } from "@/lib/pdf/verification";

export type ApResult<T = unknown> = { success: true; data: T } | { success: false; error: string; unavailable?: boolean };

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const page = z.number().int().min(1).max(100000).optional();
const id = z.object({ id: z.string().guid() }).strict();
const batch = z.object({ batch_id: z.string().guid() }).strict();

const COMMANDS: Record<string, Record<string, z.ZodTypeAny>> = {
  fs_press_execution: pressExecutionCommands, fs_asset_performance: assetPerformanceCommands,
  fs_finance_bank: financeBankCommands,
  fs_finance_collections: financeCollectionCommands,
  fs_finance_purchasing: financePurchaseCommands,
  fs_finance_tally: financeTallyCommands,
  ap_calendar: {
    read: z.object({ from: day.optional(), to: day.optional() }).strict(),
    add_working_days: z.object({ start: day, days: z.number().int().min(0).max(730) }).strict(),
    save_settings: calendarSettingsSchema, add_exception: calendarExceptionInputSchema, remove_exception: id
  },
  ap_series: { list: z.object({}).strict(), confirm: seriesConfirmSchema },
  ap_proposals: {
    list: z.object({ status: z.enum(["open", "decided", "all"]).optional(), type: z.enum(PROPOSAL_TYPE_KEYS).optional(), page,
      target: z.string().min(1).max(80).optional(), target_prefix: z.string().regex(/^[0-9a-f-]{36}:?$/).optional() }).strict(),
    decide: decideInputSchema, decide_batch: decideBatchInputSchema, pending_count: z.object({}).strict()
  },
  ap_jobs: {
    overview: z.object({}).strict(),
    runs: z.object({ page, job_key: z.enum(JOB_KEYS).optional(), status: z.enum(["running", "succeeded", "failed"]).optional() }).strict(),
    run_now: z.object({ job_key: z.enum(JOB_KEYS) }).strict()
  },
  ap_navigation: {
    visit: z.object({ route: z.string().max(80) }).strict(), layout: z.object({}).strict(), usage: z.object({}).strict(),
    save: navigationSaveSchema, reset: z.object({ role: z.enum(NAV_ROLES) }).strict()
  },
  ap_period: periodCommandSchemas,
  ap_import: {
    list: z.object({ page, master: z.enum(["customers", "vendors", "transporters", "profiles", "dies", "machines"]).optional() }).strict(),
    get: batch, commit: batch, discard: batch,
    reverse: z.object({ batch_id: z.string().guid(), reason: z.string().trim().min(10, "Give a reason of at least 10 characters").max(300) }).strict()
  },
  ap_cutover: cutoverCommandSchemas,
  ap_home_work: {
    record: z.object({ kind: z.enum(HOME_KIND_KEYS), id: z.string().guid() }).strict(),
    attention: z.object({ limit: z.number().int().min(1).max(20).optional() }).strict()
  },
  // Batch 2: press floor capture.
  ap_press: pressCommands, ap_scrap: scrapCommands, ap_dies: dieCommands, ap_pm: pmCommands, ap_sampling: samplingCommands,
  // Batch 3: order-to-cash.
  ap_credit: creditCommands, ap_jobdrafts: jobDraftCommands, ap_billing: billingCommands, ap_cash: cashCommands, ap_quotes: quoteCommands, ap_dupes: dupeCommands,
  // Batch 4: dispatch and compliance (file exports go through lib/actions/dispatch-autopilot, which builds the file first).
  ap_dispatch: dispatchCommands, ap_freight: freightCommands, ap_eway: ewayCommands, ap_tally: tallyCommands, ap_share: shareCommands,
  // Batch 5: usual choices, finishing vendor chase, quotation follow-ups and floor prices.
  ap_usual: usualCommands, ap_finishing: finishingCommands, ap_quote_sales: quoteSalesCommands,
  ap_stock: stockCommands, ap_planning: planningCommands, ap_accounts: accountsCommands, ap_digest: digestCommands,
  // Batch 6: weight drift, repricing, system health, reorder points, NCRs, TDS, e-invoice, billet length, offline queue and press plan drafts.
  // E-invoice export/import, TDS statement import and the billet length choice go through lib/actions/autopilot-batch6, which builds or computes first.
  ap_weight: weightCommands, ap_reprice: repriceCommands, ap_health: healthCommands, ap_reorder: reorderCommands, ap_ncr: ncrCommands, ap_tds: tdsCommands,
  ap_einvoice: einvoiceCommands, ap_billet_length: billetLengthCommands, ap_offline: offlineCommands, ap_press_plan: pressPlanCommands,
  // Batch 7: automation quality, purchase price checks, customer delay notices and monthly statements
  // (a statement emailed through the provider goes through lib/actions/autopilot-batch7).
  ap_quality: qualityCommands, ap_price: priceCommands, ap_delay: delayCommands, ap_statement: statementCommands,
  // Batch 8: saved views, die availability, sellable capacity, customer health, control charts and mill certificates
  // (a certificate draft is written by lib/actions/autopilot-batch8 after it read the uploaded file).
  ap_views: viewCommands, ap_die_window: dieWindowCommands, ap_capacity: capacityCommands, ap_customer_health: customerHealthCommands, ap_spc: spcCommands, ap_mtc: mtcCommands,
  // Batch 9: rate cards, scrap sales, weight-difference notes, cash forecast, floor language, WhatsApp enquiries, shift registers,
  // scale captures and drawing geometry (enquiry text, register photos, drawings and scale records go through lib/actions/autopilot-batch9).
  ap_rate_card: rateCardCommands, ap_scrap_sale: scrapSaleCommands, ap_weight_note: weightNoteCommands, ap_cash_forecast: cashForecastCommands, ap_language: languageCommands,
  ap_enquiry: enquiryCommands, ap_register: registerCommands, ap_scale: scaleCommands, ap_geometry: geometryCommands,
  // Batch 10: press energy, crew sign-ins, equivalent profiles, make-to-stock runs, coating runs, combined cut patterns, configurator orders and undo
  // (the coating run order, the cut pattern and the configurator order go through lib/actions/autopilot-batch10, which computes first).
  ap_energy: energyCommands, ap_crew: crewCommands, ap_equivalents: equivalentCommands, ap_stock_runs: stockRunCommands, ap_coating: coatingCommands,
  ap_cut_combine: cutCombineCommands, ap_systems_order: systemsOrderCommands, ap_undo: undoCommands,
  // Foundry scrap receiving: requests, the guided receipt, exit approval and the accounts bill (photos and bills are uploaded first).
  ap_scrap_receipt: scrapReceiptCommands,
  // Shop floor operation and safety (FS-33/34/35/59/60/87): operator PIN, help calls, incidents, permits, checklists, PPE, photo and voice.
  ap_floor: floorCommands,
  fs_comms: commsCommands
};
const READS = new Set(["read", "add_working_days", "list", "get", "overview", "runs", "layout", "usage", "pending_count", "flags", "record", "attention", "visit",
  "station", "push", "undo", "job", "expected", "cycle_times", "floor", "downtime", "die_changes", "settings", "reconcile", "service", "options", "plans", "compliance",
  "triggers", "samples", "sample", "queue", "evidence", "machine", "heat", "stages", "energy", ...CASH_READS, ...DISPATCH_READS, ...BATCH5_READS, ...OPERATIONS_READS, ...BATCH6_READS, ...BATCH7_READS, ...BATCH8_READS, ...BATCH9_READS, ...BATCH10_READS, ...SCRAP_RECEIPT_READS, ...FINANCE_READS, ...FLOOR_READS, ...COMMS_READS]);
const REVALIDATE: Record<string, string[]> = {
  fs_press_execution: ["/production/floor", "/production/schedule", "/maintenance", "/dies"],
  fs_asset_performance: ["/maintenance", "/energy/press-meters"],
  fs_finance_bank: ["/payments/bank", "/payments/cash-forecast", "/invoices/periods"],
  fs_finance_collections: ["/payments/collections", "/payments/cash-forecast"],
  fs_finance_purchasing: ["/vendors/purchasing", "/payments/cash-forecast", "/invoices/periods"],
  ap_calendar: ["/production/calendar"], ap_series: ["/invoices/numbering"], ap_proposals: ["/dashboard", "/settings/navigation", "/invoices/numbering", "/invoices/periods", "/production", "/production/floor", "/dies", "/maintenance"],
  ap_jobs: ["/automation"], ap_navigation: ["/settings/navigation"], ap_period: ["/invoices/periods"], ap_import: ["/settings/data/import"],
  ap_cutover: ["/settings/data/cutover"], ap_home_work: [],
  ap_press: ["/production/floor"], ap_scrap: ["/production/scrap-standards"], ap_dies: ["/dies"], ap_pm: ["/maintenance"], ap_sampling: ["/quality/samples"],
  ap_credit: ["/orders/credit", "/orders"], ap_jobdrafts: ["/production/drafts", "/production"], ap_billing: ["/invoices/drafts", "/invoices/tax-rules", "/invoices"],
  ap_cash: ["/payments/bank", "/payments/reminders", "/payments/receipts", "/payments"], ap_quotes: ["/quotes"], ap_dupes: [],
  ap_dispatch: ["/dispatches", "/dispatches/loading", "/dispatches/gate", "/dispatches/labels", "/dispatches/ready", "/dispatches/packing"], ap_freight: ["/dispatches/freight"],
  ap_eway: ["/dispatches/eway"], ap_tally: ["/invoices/tally"], ap_share: [],
  ap_usual: [], ap_finishing: ["/production/finishing/chase"], ap_quote_sales: ["/quotes", "/quotes/followups", "/quotes/floors"],
  ap_stock: ["/inventory", "/inventory/movements"], ap_planning: ["/production/billet-forecast", "/orders/at-risk", "/dashboard"],
  ap_accounts: ["/invoices/periods", "/payments/msme"], ap_digest: ["/dashboard"],
  ap_weight: ["/dies", "/dies/weight-drift"], ap_reprice: ["/quotes", "/quotes/reprice"], ap_health: [], ap_reorder: ["/inventory/reorder", "/inventory"],
  ap_ncr: ["/quality", "/quality/ncrs"], ap_tds: ["/payments/tds", "/payments", "/invoices"], ap_einvoice: ["/invoices/einvoice"], ap_billet_length: ["/production"],
  ap_offline: ["/mobile", "/production/floor"], ap_press_plan: ["/production/schedule", "/production/schedule/draft"],
  ap_quality: ["/settings/automation-quality"], ap_price: ["/vendors/purchasing", "/vendors/purchasing/prices"], ap_delay: ["/orders/delay-notices", "/orders"],
  ap_statement: ["/payments/statements"],
  ap_views: [], ap_die_window: ["/dies", "/production/schedule", "/production/capacity"], ap_capacity: ["/quotes"], ap_customer_health: ["/crm"],
  ap_spc: ["/quality", "/quality/spc"], ap_mtc: ["/quality/certificates"],
  ap_rate_card: ["/quotes/rate-cards"], ap_scrap_sale: ["/foundry/scrap-sales"], ap_weight_note: ["/invoices/weight-notes"], ap_cash_forecast: ["/payments/cash-forecast"], ap_language: [],
  ap_enquiry: ["/quotes/enquiries"], ap_register: ["/production/registers"], ap_scale: ["/dispatches/bundles/weights"], ap_geometry: ["/profiles"],
  ap_energy: ["/energy/press-meters"], ap_crew: ["/production/crew"], ap_equivalents: ["/profiles", "/orders/equivalents"], ap_stock_runs: ["/production/capacity/stock-runs"],
  ap_coating: ["/production/finishing/coating-runs"], ap_cut_combine: ["/production/cutting/combine"], ap_systems_order: ["/systems-configurator"], ap_undo: [],
  ap_scrap_receipt: ["/foundry", "/foundry/scrap", "/foundry/scrap/receipts", "/foundry/scrap/requests", "/foundry/metal-finance", "/foundry/external-sources"],
  ap_floor: ["/floor", "/floor/help", "/safety", "/safety/permits", "/safety/checklists", "/safety/ppe", "/production/wall"],
  fs_comms: ["/events", "/notifications", "/notifications/preferences", "/notifications/review", "/communications/business", "/reports/scheduled"]
};

function friendly(error: { code?: string; message?: string } | null | undefined): ApResult<never> {
  const code = error?.code ?? "", message = error?.message ?? "";
  if (["PGRST202", "42883", "42P01"].includes(code)) return { success: false, unavailable: true, error: "This needs the Autopilot database upgrade. Existing workflows remain available." };
  if (code === "42501") return { success: false, error: "This record or action is not available to your current session." };
  if (code === "P0001" && message.startsWith("AP: ")) return { success: false, error: message.slice(4) };
  if (code === "55P03" && message.startsWith("AP: ")) return { success: false, error: message.slice(4) };
  if (code === "23514" && /^(Books are closed|GSTIN|Enter the GSTIN|A party marked|AP: |Billet mass balance)/.test(message)) return { success: false, error: message.replace(/^AP: /, "") };
  if (["23505", "23514", "23503", "22P02", "22007", "22008", "22003"].includes(code)) return { success: false, error: "The details conflict with current records. Reload and review again." };
  return { success: false, error: "The request could not be completed. Check your connection and retry." };
}

export async function autopilotAction(rpc: string, command: string, payload: unknown = {}): Promise<ApResult> {
  try {
    const schema = COMMANDS[rpc]?.[command];
    if (!schema) return { success: false, error: "Unknown request." };
    const parsed = schema.safeParse(payload ?? {});
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Review the details." };
    if (rpc === "ap_offline" && command === "submit") {
      // AP-094: the queued entry is validated as the command it carries; the database then runs that command once.
      const entry = parsed.data as { rpc: string; command: string; payload: unknown };
      const inner = COMMANDS[entry.rpc]?.[entry.command]?.safeParse(entry.payload);
      if (!inner?.success) return { success: false, error: inner?.error.issues[0]?.message ?? "This entry cannot be sent." };
      (parsed.data as { payload: unknown }).payload = inner.data;
    }
    const context = await getSessionContext();
    if (context.dealerId || ["dealer_admin", "dealer_staff"].includes(context.role)) return { success: false, error: "This action is not permitted for your current session." };
    const supabase = await createClient();
    if (rpc === "ap_dispatch" && command === "gate_out") {
      const gate = parsed.data as z.infer<typeof dispatchCommands.gate_out>;
      const value = gate.document_reference;
      if (value && /^https?:\/\//i.test(value)) {
        const reference = readPrintedDocumentLink(value);
        const [kind, company, id] = reference ?? [];
        if (!hasRole(GATE_ROLES, context.role) || company !== context.companyId || !id ||
          (kind !== "invoice" && kind !== "challan") || (kind === "challan" && id !== gate.dispatch_id)) {
          return { success: false, error: "Scan the issued invoice or delivery challan for this dispatch." };
        }
        const verified = kind === "invoice"
          ? await createAdminClient().from("invoices").select("invoice_number").eq("company_id", company)
            .eq("dispatch_id", gate.dispatch_id).eq("id", id).maybeSingle()
          : await supabase.from("dispatches").select("dispatch_number").eq("company_id", company).eq("id", id).maybeSingle();
        if (verified.error) return friendly(verified.error);
        if (!verified.data) return { success: false, error: "Scan the issued invoice or delivery challan for this dispatch." };
        gate.document_reference = "invoice_number" in verified.data ? verified.data.invoice_number : verified.data.dispatch_number;
      }
    }
    const result = await supabase.rpc(rpc, { p_command: command, p_payload: parsed.data });
    if (result.error) return friendly(result.error);
    if (rpc === "fs_finance_collections" && command === "collection_queue" && Array.isArray(result.data?.rows)) {
      return { success: true, data: { ...result.data, rows: result.data.rows.map((row: { id: string; upi_id?: string }) => ({
        ...row, payment_link: row.upi_id ? invoicePaymentLink(row.id) : null,
      })) } };
    }
    if (!READS.has(command)) for (const path of REVALIDATE[rpc] ?? []) { try { revalidatePath(path); } catch { /* the database outcome stands */ } }
    return { success: true, data: result.data };
  } catch {
    return { success: false, error: "The request could not be completed. Check your session and retry." };
  }
}
