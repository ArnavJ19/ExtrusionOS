"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { GATE_ROLES } from "@/lib/dispatch-autopilot/commands";
import { createClient } from "@/lib/supabase/server";

export async function saveGateVisitAction(dispatchId: string | null, _previous: string, data: FormData) {
  try {
    const session = await getSessionContext();
    if (session.dealerId || !GATE_ROLES.some(role => role === session.role)) return "Gate access is required.";
    const target = dispatchId === null ? null : z.string().guid().parse(dispatchId);
    const departure = z.string().guid().safeParse(data.get("visit_id"));
    const input = departure.success ? { id: departure.data } : z.object({
      kind: z.enum(["vehicle", "visitor"]),
      name: z.string().trim().min(2).max(100),
      purpose: z.string().trim().min(5).max(200),
      vehicle: z.string().trim().max(20).nullable(),
      po_number: z.string().trim().max(80).nullable(),
      pass_number: z.string().trim().max(80).nullable(),
      dispatch_id: z.string().guid().nullable(),
    }).parse({
      kind: data.get("kind"), name: data.get("name"), purpose: data.get("purpose"), vehicle: data.get("vehicle"),
      po_number: data.get("po_number"), pass_number: data.get("pass_number"), dispatch_id: target,
    });
    const client = await createClient();
    const result = await client.rpc("fs_gate_register", { p_command: departure.success ? "depart" : "arrive", p_payload: input });
    if (result.error) return result.error.message.startsWith("AP: ") ? result.error.message.slice(4) : "The gate visit could not be recorded.";
    revalidatePath("/dispatches/gate");
    revalidatePath("/dispatches/gate/visits");
    return result.data.message as string;
  } catch {
    return "Check the gate visit fields and try again.";
  }
}
