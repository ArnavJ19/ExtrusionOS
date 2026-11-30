import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { formatCurrency } from "@/lib/utils/format";
import { stockQuantity } from "@/lib/inventory/warehouse";
import { ApproveConversionBilling } from "./warehouse-forms";

const panel = "min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-4";
const conversion = z.discriminatedUnion("state", [
  z.object({ state: z.literal("review") }),
  z.object({ state: z.literal("await_dispatch") }),
  z.object({ state: z.literal("approved"), basis: z.enum(["input_kg", "output_kg"]), billed_kg: z.number(), rate: z.number(), challan: z.string(), statement: z.string() }),
]);

export async function ConversionBillingPanel({ dispatch }: { dispatch: string }) {
  const db = await createClient();
  const result = await db.rpc("get_conversion_billing", { p_dispatch: dispatch });
  const parsed = conversion.safeParse(result.data);
  if (!parsed.success) return null;
  const data = parsed.data;
  return <section className={panel}>
    <h2 className="font-bold">Job-work conversion billing</h2>
    {data.state === "approved" ? <p className="text-sm text-slate-700">
      <b>{stockQuantity(data.billed_kg)}</b> {data.basis === "input_kg" ? "input" : "output"} × {formatCurrency(data.rate)}/kg · Challan {data.challan} · Statement {data.statement}
    </p> : data.state === "await_dispatch" ? <p className="text-sm text-slate-600">Record dispatch and the customer’s profile return before approving the conversion bill.</p> :
      <ApproveConversionBilling dispatch={dispatch} />}
  </section>;
}

export async function InvoiceWeightEvidence({ invoice }: { invoice: string }) {
  const db = await createClient();
  const result = await db.rpc("get_invoice_stock_weight_evidence", { p_invoice: invoice });
  const rows = z.array(z.object({
    id: z.string(), item_description: z.string().nullable(), quantity: z.number().nullable(),
    actual_weight: z.number().nullable(), theoretical_weight: z.number().nullable(),
  })).safeParse(result.data);
  if (result.error || !rows.success || !rows.data.length) return null;
  return <section className={panel}><h2 className="font-bold">Invoice weight evidence</h2>
    <div className="overflow-x-auto"><table className="industrial-table min-w-[480px]">
      <thead><tr><th>Invoice line</th><th>Billed</th><th>Actual</th><th>Theoretical</th></tr></thead>
      <tbody>{rows.data.map(row => <tr key={row.id}><td>{row.item_description ?? "Packed bundle"}</td>
        <td>{stockQuantity(row.quantity)}</td><td>{stockQuantity(row.actual_weight)}</td><td>{stockQuantity(row.theoretical_weight)}</td>
      </tr>)}</tbody>
    </table></div>
  </section>;
}
