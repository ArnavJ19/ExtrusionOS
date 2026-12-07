import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { metalReviewRoles } from "@/lib/workflow/metal-materials";

const bridgeRow = z.object({
  alloy: z.string().nullable(), category: z.string().nullable(),
  opening_kg: z.number(), observed_kg: z.number(), generated_kg: z.number(), received_kg: z.number(),
  remelted_kg: z.number(), furnace_return_kg: z.number(), sold_kg: z.number(), reworked_kg: z.number(),
  supplier_return_kg: z.number(), other_net_kg: z.number(), closing_kg: z.number(), yard_projection_kg: z.number().nullable(),
});
const report = z.object({
  month: z.string().date(), through: z.string().date(), is_current: z.boolean(), total: z.number().int(),
  totals: bridgeRow, rows: z.array(bridgeRow), cast_dross_kg: z.number().nullable(), observed_openings: z.number().int(),
  charge_checks: z.object({
    heats: z.number().int(), charge_kg: z.number(), posted_kg: z.number(), mismatches: z.number().int(),
    rows: z.array(z.object({ id: z.string().guid(), label: z.string(), record_date: z.string().date(),
      charge_scrap_kg: z.number(), posted_scrap_kg: z.number(), difference_kg: z.number() })),
  }),
});
const kg = (value: number | null) => value === null ? "Unavailable" : formatFixedDecimal(value, 3) + " kg";

export default async function FoundryMetalBalancePage({ searchParams }: { searchParams: Promise<{ month?: string; page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !metalReviewRoles.includes(context.role)) redirect("/dashboard");
  const input = await searchParams;
  const current = getBusinessDateBoundaries().today.slice(0, 7);
  const month = typeof input.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(input.month) ? input.month : current;
  const page = Math.max(1, Math.min(Number.parseInt(input.page ?? "", 10) || 1, 100000));
  const result = await (await createClient()).rpc("get_foundry_scrap_reconciliation", { p_month: month + "-01", p_page: page });
  const parsed = report.safeParse(result.data);
  const data = !result.error && parsed.success ? parsed.data : null;
  const pageHref = (one: number) => "?month=" + month + "&page=" + one;
  return <div className="space-y-5">
    <PageHeader title="Foundry Scrap and Remelt" description="Reconcile weighed scrap receipts, furnace charge sheets, sales and the scrap yard balance."
      actions={<Link href="/production/metal-balance" className="font-semibold underline">Metal balance</Link>} />
    <form className="flex flex-wrap items-end gap-3 rounded-2xl border bg-white p-4 text-sm">
      <label>Month<input type="month" className="form-input" required name="month" defaultValue={month} max={current} /></label>
      <button type="submit" className="rounded-xl border px-4 py-2 font-semibold">Show month</button>
    </form>
    {!data ? <p role="alert">The foundry reconciliation is unavailable. Check the selected month and try again.</p> : <>
      <section className="space-y-3 rounded-2xl border bg-white p-4">
        <h2 className="font-bold">Yard balance through {data.through}</h2>
        <dl className="grid grid-cols-2 gap-3 text-sm lg:grid-cols-4">
          {([
            ["Opening ledger", data.totals.opening_kg], ["Generated", data.totals.generated_kg],
            ["Net remelt", data.totals.remelted_kg - data.totals.furnace_return_kg], ["Sold", data.totals.sold_kg],
            ["Received from suppliers", data.totals.received_kg], ["Rework withdrawals", data.totals.reworked_kg],
            ["Supplier returns", data.totals.supplier_return_kg], ["Other ledger changes", data.totals.other_net_kg],
            ["Observed openings added", data.totals.observed_kg], ["Yard closing ledger", data.totals.closing_kg],
            ...(data.totals.yard_projection_kg === null ? [] : [
              ["Recorded yard stock", data.totals.yard_projection_kg],
              ["Recorded stock less ledger", data.totals.yard_projection_kg - data.totals.closing_kg],
            ]),
          ] as [string, number][]).map(([label, value]) => <div className="rounded-xl bg-slate-50 p-3" key={label}>
            <dt className="text-slate-600">{label}</dt><dd className="mt-1 font-semibold">{kg(value)}</dd>
          </div>)}
        </dl>
        {data.observed_openings > 0 ? <p className="text-sm text-amber-900">{data.observed_openings} historical lot balances were observed at ledger cutover and still require physical reconciliation.</p> : null}
      </section>
      <section className="space-y-3">
        <h2 className="font-bold">Breakdown by alloy and scrap category</h2>
        <div className="overflow-x-auto rounded-xl border bg-white">
          <table className="industrial-table">
            <thead><tr><th scope="col">Alloy and category</th><th scope="col">Opening</th><th scope="col">Generated</th>
              <th scope="col">Net remelt</th><th scope="col">Sold</th><th scope="col">Yard closing</th></tr></thead>
            <tbody>{data.rows.map(row => <tr key={JSON.stringify([row.alloy, row.category])}>
              <th scope="row">{row.alloy ?? "Unclassified alloy"}<p className="text-sm font-normal capitalize">{row.category?.replaceAll("_", " ") ?? "Unclassified category"}</p></th>
              <td>{kg(row.opening_kg)}</td><td>{kg(row.generated_kg)}</td><td>{kg(row.remelted_kg - row.furnace_return_kg)}</td>
              <td>{kg(row.sold_kg)}</td><td>{kg(row.closing_kg)}</td>
            </tr>)}{!data.rows.length ? <tr><td colSpan={6}>No scrap lots match this month and page.</td></tr> : null}</tbody>
          </table>
        </div>
      </section>
      <section className="space-y-3 rounded-2xl border bg-white p-4 text-sm">
        <h2 className="font-bold">Furnace charge checks</h2>
        <p>{data.charge_checks.heats} heats · {kg(data.charge_checks.charge_kg)} on charge sheets · {kg(data.charge_checks.posted_kg)} posted from bins.</p>
        <p>Recorded cast dross {kg(data.cast_dross_kg)}. Dross enters the yard balance when it is weighed into a scrap lot.</p>
        <p>{data.charge_checks.mismatches} heat records have an unexplained scrap charge difference.</p>
        {data.charge_checks.rows.length ? <ul className="divide-y">{data.charge_checks.rows.map(row =>
          <li className="py-2" key={row.id}><Link className="font-semibold underline" href={"/foundry/" + row.id}>{row.label}</Link> ·
            {" "}{kg(row.charge_scrap_kg)} charged, {kg(row.posted_scrap_kg)} posted, {kg(row.difference_kg)} difference.</li>
        )}</ul> : null}
      </section>
      <nav className="flex gap-4 text-sm" aria-label="Foundry reconciliation pages">
        {page > 1 ? <Link href={pageHref(page - 1)}>Previous</Link> : null}<span>Page {page}</span>
        {page * 10 < Math.max(data.total, data.charge_checks.mismatches) ? <Link href={pageHref(page + 1)}>Next</Link> : null}
      </nav>
    </>}
  </div>;
}
