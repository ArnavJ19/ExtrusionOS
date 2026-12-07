"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const uuid = z.string().guid();

export async function saveScrapWeighingAction(sale: string, session: string | null, _previous: string, data: FormData) {
  try {
    const actor = await getSessionContext();
    if (actor.dealerId || !["owner","admin","factory_manager","inventory_manager","accounts"].includes(actor.role)) return "This role cannot post scrap weighing.";
    const sale_id = uuid.parse(sale);
    const command = session === null ? "open" : "post";
    const payload = session === null ? {
      sale_id, vehicle:z.string().trim().min(4).max(20).parse(data.get("vehicle")),
      instrument:z.string().trim().min(2).max(60).parse(data.get("instrument")),
      calibration:z.string().date().parse(data.get("calibration")),
    } : { sale_id,session_id:uuid.parse(session),lot_id:uuid.parse(data.get("lot_id")) };
    const db = await createClient();
    const saved = await db.rpc("fs_scrap_sale_weighbridge", { p_command:command,p_payload:payload });
    if (saved.error) return saved.error.message.startsWith("AP: ") ? saved.error.message.slice(4) : "The scrap weighbridge record could not be saved.";
    revalidatePath(`/foundry/scrap-sales/${sale_id}`);
    return command === "open" ? "Weighbridge session opened." : "Net weight posted to the scrap sale and lot ledger.";
  } catch { return "Check the scrap weighing details and try again."; }
}
