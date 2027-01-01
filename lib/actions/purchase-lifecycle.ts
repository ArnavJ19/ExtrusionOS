"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { factoryAssistantEnabled, readFactoryIntake } from "@/lib/ai/factory-assistant-server";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";
import { PRICE_READERS, priceCommands } from "@/lib/autopilot-batch7/commands";
import {
  parseSupplierInvoiceText,
  purchaseLifecycleInputSchema,
  purchaseLifecycleResultSchema,
  supplierDocumentProposalSchema,
  type PurchaseLifecycleInput,
  type PurchaseLifecycleResult,
} from "@/lib/workflow/purchase-lifecycle";

type ActionResult<T> = { success: true; data: T } | { success: false; error: string; uncertain?: boolean };

const extractedDocumentInputSchema = z.object({
  fileName: z.string().trim().min(1).max(240),
  text: z.string().min(1).max(750_000)
}).strict();

async function runPurchaseLifecycleCommand(input: PurchaseLifecycleInput): Promise<ActionResult<PurchaseLifecycleResult>> {
  let mutationSubmitted = false;
  try {
    const parsed = purchaseLifecycleInputSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Check the purchasing details." };
    const context = await getSessionContext();
    if (!context.companyId || !context.userId || context.dealerId) return { success: false, error: "Purchasing requires an authenticated company employee." };
    const role = context.role;
    const readCommands = ["dashboard.load", "orders.list", "bills.list", "order.load", "bill.load", "document.load"];
    const receiptCommands = ["receipt.record"];
    if (readCommands.includes(parsed.data.command) && !["owner", "admin", "accounts", "inventory_manager", "viewer"].includes(role)) {
      return { success: false, error: "Your role cannot view purchasing records." };
    }
    if (receiptCommands.includes(parsed.data.command) && !["owner", "admin", "inventory_manager"].includes(role)) {
      return { success: false, error: "Your role cannot record purchase receipts." };
    }
    if (!readCommands.includes(parsed.data.command) && !receiptCommands.includes(parsed.data.command) && !["owner", "admin", "accounts"].includes(role)) {
      return { success: false, error: "Your role cannot manage purchase orders or supplier bills." };
    }
    const supabase = await createClient();
    mutationSubmitted = !readCommands.includes(parsed.data.command);
    const result = await supabase.rpc("purchase_lifecycle_command", {
      p_command: parsed.data.command,
      p_payload: parsed.data.payload
    });
    if (result.error || !result.data) throw result.error ?? new Error("Purchasing action returned no result");
    const data = purchaseLifecycleResultSchema.parse(result.data);
    if (mutationSubmitted) revalidatePath("/vendors/purchasing");
    if (data.kind === "bill_posted") {
      revalidatePath("/expenses");
      revalidatePath("/expenses/database");
      revalidatePath("/expenses/pending-approvals");
      revalidatePath("/expenses/payments");
      revalidatePath("/analytics");
    }
    return { success: true, data };
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
    const confirmedRejection = /^(22|23|40|42)/.test(code) || code === "P0001";
    return { success: false, error: getErrorMessage(error, "Could not complete the purchasing action").replace(/^AP: /, ""), uncertain: mutationSubmitted && !confirmedRejection };
  }
}

export async function purchaseLifecycleAction(input: PurchaseLifecycleInput): Promise<ActionResult<PurchaseLifecycleResult>> {
  return runPurchaseLifecycleCommand(input);
}

const PRICE_COMMANDS = ["history", "order_checks", "justify"] as const;
/** AP-057: earlier prices for a draft line, the price checks of a purchase order, and a reason for a flagged price. */
export async function purchasePriceAction(command: (typeof PRICE_COMMANDS)[number], payload: unknown): Promise<ActionResult<unknown>> {
  try {
    if (!PRICE_COMMANDS.includes(command)) return { success: false, error: "Unknown request." };
    const parsed = priceCommands[command].safeParse(payload ?? {});
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Check the details." };
    const context = await getSessionContext();
    if (!context.companyId || context.dealerId || !(PRICE_READERS as readonly string[]).includes(context.role)) return { success: false, error: "Price history is visible to purchase and management roles only." };
    const supabase = await createClient();
    const result = await supabase.rpc("ap_price", { p_command: command, p_payload: parsed.data });
    if (result.error) {
      const message = result.error.message ?? "";
      if (["PGRST202", "42883", "42P01"].includes(result.error.code ?? "")) return { success: false, error: "This feature is not available yet. Existing workflows remain available." };
      return { success: false, error: message.startsWith("AP: ") ? message.slice(4) : "The price check could not be read." };
    }
    if (command === "justify") revalidatePath("/vendors/purchasing");
    return { success: true, data: result.data };
  } catch {
    return { success: false, error: "The price check could not be read. Check your session and retry." };
  }
}

export async function openAssistedSupplierReviewAction(requestId: string): Promise<ActionResult<{ href: string }>> {
  const id = z.string().guid().safeParse(requestId);
  if (!id.success) return { success: false, error: "Select a current supplier proposal." };
  try {
    const actor = await getSessionContext();
    if (actor.dealerId || !["owner", "admin", "accounts"].includes(actor.role)
      || !await factoryAssistantEnabled(await createClient(), actor)) {
      return { success: false, error: "Supplier bill review is unavailable to this session." };
    }
    const source = await readFactoryIntake(actor, id.data, "supplier_bill");
    if (!source) return { success: false, error: "The supplier proposal is unavailable." };
    const extracted = parseSupplierInvoiceText(source.text);
    const result = await runPurchaseLifecycleCommand({ command: "document.create", payload: {
      source_hash: source.sourceHash, source_name: source.sourceName,
      proposal: supplierDocumentProposalSchema.parse(extracted.proposal), uncertain_fields: extracted.uncertainFields,
    } });
    if (!result.success) return result;
    if (result.data.kind !== "document") return { success: false, error: "The proposal could not be opened for review." };
    const query = new URLSearchParams({ source_id: result.data.id, source_hash: result.data.source_hash, assistant: id.data });
    return { success: true, data: { href: `/vendors/purchasing?${query}` } };
  } catch {
    return { success: false, error: "The supplier review could not be opened. Retry the same proposal." };
  }
}

export async function extractSupplierDocumentAction(input: { fileName: string; text: string }): Promise<ActionResult<{
  source_id: string;
  source_hash: string;
  source_name: string;
  proposal: ReturnType<typeof supplierDocumentProposalSchema.parse>;
  uncertain_fields: string[];
  review_revision: number;
  review_hash: string | null;
  reviewed_payload: Record<string, unknown> | null;
}>> {
  try {
    const context = await getSessionContext();
    if (!context.companyId || !context.userId || context.dealerId || !["owner", "admin", "accounts"].includes(context.role)) {
      return { success: false, error: "Your role cannot review supplier documents." };
    }
    const parsed = extractedDocumentInputSchema.safeParse(input);
    if (!parsed.success) return { success: false, error: parsed.error.issues[0]?.message ?? "Select a supported supplier invoice file." };
    const sourceName = parsed.data.fileName.replace(/[\\/]/g, "_").trim().slice(0, 180);
    const extension = sourceName.toLowerCase().split(".").pop();
    if (extension !== "txt" && extension !== "csv") return { success: false, error: "Upload a text or CSV invoice. PDF and image OCR are not configured." };
    if (Buffer.byteLength(parsed.data.text, "utf8") > 750_000 || parsed.data.text.includes("\0")) {
      return { success: false, error: "Supplier text files must be under 750 KB and contain readable text." };
    }
    const { proposal: proposed, uncertainFields } = parseSupplierInvoiceText(parsed.data.text);
    const proposal = supplierDocumentProposalSchema.parse(proposed);
    const sourceHash = createHash("sha256").update(parsed.data.text, "utf8").digest("hex");
    const created = await runPurchaseLifecycleCommand({
      command: "document.create",
      payload: { source_hash: sourceHash, source_name: sourceName, proposal, uncertain_fields: uncertainFields }
    });
    if (!created.success) return created;
    if (created.data.kind !== "document") return { success: false, error: "Supplier source document was not saved." };
    return {
      success: true,
      data: {
        source_id: created.data.id,
        source_hash: created.data.source_hash,
        source_name: created.data.source_name,
        proposal: created.data.proposal,
        uncertain_fields: created.data.uncertain_fields,
        review_revision: created.data.review_revision,
        review_hash: created.data.review_hash,
        reviewed_payload: created.data.reviewed_payload
      }
    };
  } catch (error) {
    return { success: false, error: getErrorMessage(error, "Could not extract supplier text") };
  }
}
