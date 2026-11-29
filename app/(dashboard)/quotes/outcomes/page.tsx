import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatCurrency, todayIso } from "@/lib/utils/format";

type Outcome = { outcome: string; reason: string; salesperson: string; product: string; quotes: number; value: number };

export default async function QuoteOutcomesPage({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "sales_manager"].includes(context.role)) redirect("/quotes");
  const { month } = await searchParams;
  const selected = typeof month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : todayIso().slice(0, 7);
  const result = await (await createClient()).rpc("sales_outcome_summary", { p_command: "month", p_payload: { month: `${selected}-01` } });
  const rows: Outcome[] = result.data?.rows ?? [];
  return <div className="space-y-5">
    <PageHeader title="Quotation outcomes" description="Monthly quotation outcomes by reason, salesperson and product."
      actions={<Link href="/tasks/commercial/database?view=outcomes" className="text-sm font-bold underline">Review lost and withdrawn quotations</Link>} />
    <form className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1 text-sm font-semibold">Month<input type="month" name="month" className="form-input" defaultValue={selected} /></label>
      <button className="rounded-xl bg-charcoal px-4 py-3 text-sm font-bold text-white">Show month</button>
    </form>
    {result.error ? <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-800">{result.error.message}</p> :
      rows.length ? <div className="overflow-x-auto rounded-xl border bg-white">
        <table className="industrial-table w-full min-w-[580px] text-sm">
          <thead><tr><th>Outcome</th><th>Reason</th><th>Salesperson</th><th>Product</th><th>Quotes</th><th>Value before GST</th></tr></thead>
          <tbody>{rows.map((row) => <tr key={JSON.stringify([row.outcome, row.reason, row.salesperson, row.product])}>
            <td className="capitalize">{row.outcome.replaceAll("_", " ")}</td><td className="capitalize">{row.reason.replaceAll("_", " ")}</td>
            <td>{row.salesperson}</td><td>{row.product}</td><td>{row.quotes}</td><td>{formatCurrency(row.value)}</td>
          </tr>)}</tbody>
        </table>
      </div> : <p className="rounded-xl border bg-white p-4 text-sm text-slate-600">No confirmed orders or recorded losses in this month.</p>}
  </div>;
}
