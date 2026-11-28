"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { FINANCE_ROLES } from "@/lib/financials/finance-commands";
import { parseTallyTrialBalance } from "@/lib/financials/trial-balance";
import { SheetError } from "@/lib/master-data/import/spreadsheet";
import { createClient } from "@/lib/supabase/server";

export async function importTallyTrialBalance(form: FormData) {
  const ctx = await getSessionContext();
  if (ctx.dealerId || !FINANCE_ROLES.includes(ctx.role)) return { success: false as const, error: "This action is for accounts." };
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).safeParse(form.get("period_end"));
  const file = form.get("file");
  if (!day.success || !(file instanceof File) || !/\.csv$/i.test(file.name) || file.size > 900000) {
    return { success: false as const, error: "Choose the closing date and a CSV file under 900 KB." };
  }
  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    const balances = parseTallyTrialBalance(bytes.toString("utf8"));
    const supabase = await createClient();
    const { error } = await supabase.rpc("fs_finance_tally", { p_command: "import_trial",
      p_payload: { period_end: day.data, balances, file_sha256: createHash("sha256").update(bytes).digest("hex") } });
    if (error) return { success: false as const, error: error.message?.startsWith("AP: ") ? error.message.slice(4) : "The trial balance could not be imported." };
    revalidatePath("/invoices/tally");
    revalidatePath("/invoices/periods");
    return { success: true as const };
  } catch (error) {
    return { success: false as const, error: error instanceof SheetError ? error.message : "The trial balance could not be read." };
  }
}
