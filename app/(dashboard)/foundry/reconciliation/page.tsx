import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { MetalCountControls } from "@/components/modules/foundry/foundry-registers";
import { getSessionContext } from "@/lib/auth";
import { weight } from "@/lib/foundry/workstream";
import { createClient } from "@/lib/supabase/server";

const views = { plant: "Plant statement", melting: "Melting", extrusion: "Extrusion", finishing: "Finishing", dispatch: "Dispatch", scrap: "Scrap and remelt" } as const;
type View = keyof typeof views;
type StageRow = { id: string; label: string; record_date: string; basis_kg: number | null; accounted_kg: number | null;
  difference_kg: number | null; tolerance_kg: number | null; state: string };
type ScrapRow = { alloy: string; category: string; opening_kg: number; generated_kg: number; received_kg: number; remelted_kg: number;
  sold_kg: number; processor_kg: number; adjustment_kg: number; closing_kg: number; stock_change_inr: number | null };
const sourcePaths: Partial<Record<View, string>> = { melting: "/foundry", extrusion: "/production", finishing: "/production/finishing", dispatch: "/dispatches" };
const reportDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d));
const money = (value: number | null | undefined) => value == null ? "Pending" : value.toLocaleString("en-IN", { style: "currency", currency: "INR" });
const th = "whitespace-nowrap px-3 py-2";

export default async function FoundryReconciliationPage({ searchParams }: { searchParams: Promise<{ tab?: string; date?: string; period?: string; page?: string }> }) {
  const context = await getSessionContext();
  const query = await searchParams;
  const tab: View = query.tab && Object.hasOwn(views, query.tab) ? query.tab as View : "plant";
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const day = query.date && reportDate(query.date) && query.date <= today ? query.date : today;
  const period = query.period === "day" ? "day" : "month";
  const from = period === "day" && tab !== "scrap" ? day : `${day.slice(0, 7)}-01`;
  const monthEnd = new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const to = period === "day" && tab !== "scrap" ? day : (monthEnd < today ? monthEnd : today);
  const page = Math.min(10000, Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1));
  const db = await createClient();
  const report = tab === "plant" ? db.rpc("get_foundry_metal_statement", { p_from: from, p_to: to })
    : tab === "scrap" ? db.rpc("get_foundry_scrap_bridge", { p_month: from, p_page: page })
      : db.rpc("get_foundry_stage_balance", { p_stage: tab, p_from: from, p_to: to, p_page: page });
  const openingDate = new Date(Date.parse(from) - 86400000).toISOString().slice(0, 10);
  const [result, counts] = await Promise.all([report, tab === "plant" ? db.from("metal_count_sheets")
    .select("id,close_date,reference,counted_by,approved_by").eq("company_id", context.companyId).in("close_date", [openingDate, to])
    .order("counted_at", { ascending: false }).limit(10) : null]);
  const data = result.data;
  const destination = (view: View, number = 1) => `?tab=${view}&date=${day}&period=${period}&page=${number}`;
  return <div className="space-y-5">
    <PageHeader title="Metal reconciliation" description="Daily and monthly metal balances, from charge to dispatch." backHref="/foundry" backLabel="Foundry" />
    <nav className="flex flex-wrap gap-2" aria-label="Metal reports">
      {Object.entries(views).map(([key, caption]) => <Link key={key} href={destination(key as View)} aria-current={key === tab ? "page" : undefined}
        className={`rounded-xl border px-3 py-2 text-sm font-bold ${key === tab ? "bg-slate-900 text-white" : "bg-white"}`}>{caption}</Link>)}
    </nav>
    <form className="flex flex-wrap items-end gap-3">
      <input type="hidden" name="tab" value={tab} />
      <label><span className="form-label">Report date</span><input type="date" className="form-input" name="date" defaultValue={day} max={today} required /></label>
      {tab !== "scrap" ? <label><span className="form-label">Period</span><select className="form-input" name="period" defaultValue={period}>
        <option value="month">Month</option><option value="day">Day</option></select></label> : null}
      <button className="rounded-xl border bg-white px-4 py-2 text-sm font-bold" type="submit">Show report</button>
    </form>
    <section className="min-w-0 space-y-4 rounded-2xl border bg-white p-4 sm:p-5">
      <h2 className="section-title">{views[tab]} · {from}{from !== to ? ` to ${to}` : ""}</h2>
      {result.error ? <p role="alert">The metal report could not be loaded. {result.error.message}</p> : data && tab === "plant" ? <>
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {([["Approved opening", weight(data.opening_kg)], ["Metal receipts", weight(data.purchase_kg)],
            ["Packed metal dispatched", weight(data.dispatch_kg)], ["Scrap sales", weight(data.scrap_sales_kg)],
            ["Documented losses", weight(data.documented_loss_kg)], ["Approved closing", weight(data.closing_kg)],
            ["Unexplained difference", weight(data.unexplained_kg)], ["Value of difference", money(data.unexplained_inr)]] as const).map(([label, value]) =>
            <div key={label} className="rounded-xl bg-slate-50 p-3"><dt className="text-xs font-semibold text-slate-600">{label}</dt>
              <dd className="mt-1 font-bold">{value}</dd></div>)}
        </dl>
        <p className="text-sm">{data.opening_reference && data.closing_reference
          ? `Count evidence · ${data.opening_reference} → ${data.closing_reference}. Approved tolerance ${weight(data.tolerance_kg)}.`
          : "The statement needs independently approved counts at the opening and closing boundaries."}</p>
      </> : data && tab === "scrap" ? <>
        <p className="text-sm">Projected bin stock <strong>{weight(data.projected_kg)}</strong> · Approved billet value basis {money(data.rate_per_kg)} per kg</p>
        {data.unlinked_sale_kg > 0 ? <p className="text-sm text-amber-900">Legacy yard sale allocations without a lot · {weight(data.unlinked_sale_kg)}</p> : null}
        {(data.rows as ScrapRow[]).length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
          <thead className="bg-slate-50"><tr>{["Alloy / category", "Opening", "Generated", "Received", "Remelted", "Sold", "Processor", "Other", "Closing", "Change value"].map(c => <th key={c} className={th}>{c}</th>)}</tr></thead>
          <tbody>{(data.rows as ScrapRow[]).map(row => <tr key={`${row.alloy}/${row.category}`} className="border-b">
            <th className={th}>{row.alloy} / {row.category.replaceAll("_", " ")}</th>
            {[row.opening_kg, row.generated_kg, row.received_kg, row.remelted_kg, row.sold_kg, row.processor_kg, row.adjustment_kg, row.closing_kg].map((kg, i) =>
              <td className={th} key={i}>{weight(kg)}</td>)}<td className={th}>{money(row.stock_change_inr)}</td>
          </tr>)}</tbody></table></div> : <p className="text-sm">No scrap lots posted in this period.</p>}
      </> : data ? (data.rows as StageRow[]).length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <thead className="bg-slate-50"><tr>{["Record", "Input", "Accounted", "Unexplained", "Tolerance", "Status"].map(c => <th key={c} className={th}>{c}</th>)}</tr></thead>
        <tbody>{(data.rows as StageRow[]).map(row => <tr className="border-b" key={row.id}>
          <th className={th}><Link className="underline" href={`${sourcePaths[tab]}/${row.id}`}>{row.label}</Link><p className="font-normal text-slate-500">{row.record_date}</p></th>
          {[row.basis_kg, row.accounted_kg, row.difference_kg, row.tolerance_kg].map((kg, i) => <td key={i} className={th}>{weight(kg)}</td>)}
          <td className={th}>{row.state}</td></tr>)}</tbody></table></div> : <p className="text-sm">No stage records found for this period.</p> : null}
    </section>
    {tab !== "scrap" ? <MetalCountControls from={from} to={to} actor={context.userId} role={context.role} counts={counts?.data ?? []} policyStage={tab} /> : null}
    <nav className="flex gap-3 text-sm font-semibold underline" aria-label="Report pages">
      {page > 1 ? <Link href={destination(tab, page - 1)}>Previous</Link> : null}
      {(data?.total ?? 0) > page * 10 ? <Link href={destination(tab, page + 1)}>Next</Link> : null}
    </nav>
  </div>;
}
