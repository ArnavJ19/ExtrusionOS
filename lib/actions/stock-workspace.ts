"use server";

import { revalidatePath } from "next/cache";
import { getSessionContext } from "@/lib/auth";
import { stockMutation, stockReaders, type StockActionState } from "@/lib/inventory/warehouse";
import { createClient } from "@/lib/supabase/server";
import { getErrorMessage } from "@/lib/utils/errors";

export async function stockWorkspaceAction(_previous: StockActionState, form: FormData): Promise<StockActionState> {
  try {
    const context = await getSessionContext();
    if (context.dealerId || !stockReaders.includes(context.role)) return { ok: false, message: "Warehouse changes require staff access." };
    const parsed = stockMutation.safeParse(Object.fromEntries(form));
    if (!parsed.success) return { ok: false, message: "Check the required values and try again." };
    const { command, ...payload } = parsed.data;
    const db = await createClient();
    let message: string;
    if (parsed.data.command === "billet.map") {
      const { legacy, lot_kind, lot_number, evidence } = parsed.data;
      const source = await db.from(lot_kind === "foundry" ? "foundry_batches" : "outsourced_billet_batches")
        .select("id").eq("company_id", context.companyId).eq("batch_number", lot_number).limit(2);
      if (source.error) throw source.error;
      if (source.data?.length !== 1) return { ok: false, message: "Enter the exact lot number from Foundry or Outsourced Billets." };
      const id = source.data[0].id;
      const result = await db.rpc("reconcile_billet_lot_identity", {
        p_legacy: legacy, p_foundry: lot_kind === "foundry" ? id : null, p_outsourced: lot_kind === "purchased" ? id : null, p_reason: evidence,
      });
      if (result.error) throw result.error;
      message = "Physical billet lot linked.";
    } else if (parsed.data.command === "toll.return") {
      const { customer, job, quantity, reference, request } = parsed.data;
      const result = await db.rpc("record_toll_profile_return", {
        p_customer: customer, p_job: job, p_kg: quantity, p_challan: reference, p_request: request,
      });
      if (result.error) throw result.error;
      revalidatePath(`/tasks/specialist/tolling/${customer}`);
      message = "Profile return recorded.";
    } else if (parsed.data.command === "toll.billing") {
      const { dispatch, challan, statement, sac, gst, note } = parsed.data;
      const result = await db.rpc("approve_conversion_billing", {
        p_dispatch: dispatch, p_challan: challan, p_statement: statement, p_sac: sac, p_gst: gst, p_note: note,
      });
      if (result.error) throw result.error;
      revalidatePath(`/dispatches/${dispatch}`);
      revalidatePath("/invoices");
      message = "Conversion billing approved.";
    } else if (parsed.data.command === "clearance.rate") {
      const result = await db.rpc("set_stock_clearance_rate", {
        p_profile: parsed.data.profile, p_rate: parsed.data.rate, p_evidence: parsed.data.evidence,
      });
      if (result.error) throw result.error;
      revalidatePath("/dealer-inventory/short-lengths");
      message = "Clearance rate approved.";
    } else {
      const result = await db.rpc("stock_workspace_command", { p_command: command, p_payload: payload });
      if (result.error) throw result.error;
      message = result.data?.message ?? "Stock record saved.";
      if (parsed.data.command === "transfer.document") revalidatePath(`/tasks/specialist/transfers/${parsed.data.transfer}`);
    }
    revalidatePath("/inventory/warehouse");
    return { ok: true, message };
  } catch (error) {
    return { ok: false, message: getErrorMessage(error, "The stock change could not be saved.") };
  }
}
