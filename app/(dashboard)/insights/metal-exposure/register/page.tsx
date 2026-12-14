import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { getSessionContext } from "@/lib/auth";
import { commercialControlAction } from "@/lib/actions/commercial-control";
import { FINANCE_ROLES, inr, kg, metalPageSchema } from "@/lib/finance/commercial-control";

const box = "min-w-0 rounded-3xl border border-slate-200 bg-white p-5";
const alert = "rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900";
const words = (v: string) => v.replace(/_/g, " ");
const yes = (on: boolean, text: string) => <span className={`rounded-full px-2 text-xs font-bold ${on ? "bg-emerald-100 text-emerald-900" : "bg-slate-100 text-slate-600"}`}>{text}</span>;

// Phase 11 §33: per open order, customer acceptance, advance, metal reserved and price protection side by side, with the
// movement of today's reference rate against the quoted metal rate.
export default async function MetalRegisterPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const context = await getSessionContext();
  if (context.dealerId || !(FINANCE_ROLES as readonly string[]).includes(context.role)) redirect("/insights");
  const page = Math.max(1, Math.min(1000, Number.parseInt((await searchParams).page ?? "1", 10) || 1));
  const result = await commercialControlAction({ command: "metal.register", page });
  const data = result.success ? metalPageSchema.safeParse(result.data).data : undefined;
  const pages = data ? Math.max(1, Math.ceil(data.total / 10)) : 1;
  return <div className="space-y-5">
    <PageHeader title="Metal exposure register" description="Each open order's metal position. Customer acceptance, advance money, metal reserved and price protection are separate facts here; one never stands in for another."
      backHref="/insights/metal-exposure" backLabel="Metal price exposure" />
    {!result.success ? <p role="alert" className={alert}>{result.error}</p> : !data ? <p role="alert" className={alert}>The register could not be read. Refresh and retry.</p> : <>
      <section className={`${box} grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-6`} aria-label="Totals">
        {[["Open orders", String(data.totals.orders)], ["Open kg", kg(data.totals.open_kg)], ["Uncovered on fixed price", kg(data.totals.uncovered_fixed_kg)],
          ["Price-protected", kg(data.totals.protected_kg)], ["Advance on account", inr(data.totals.advance_received)], ["Contribution at risk", inr(data.totals.exposure)]]
          .map(([name, value]) => <div key={name}><p className="text-xs text-slate-500">{name}</p><p className="font-bold">{value}</p></div>)}
        {data.totals.basis_not_recorded > 0 ? <p className="text-xs text-amber-800 sm:col-span-3 lg:col-span-6">{data.totals.basis_not_recorded} order(s) have no metal basis recorded and are treated as fixed price.</p> : null}
      </section>
      <section className={`${box} space-y-3`} aria-labelledby="orders-heading">
        <h2 id="orders-heading" className="font-bold">Orders, largest exposure first</h2>
        {data.rows.length === 0 ? <p className="text-sm text-slate-600">No open order has metal still to produce.</p> : <ul className="divide-y">
          {data.rows.map((r) => <li key={r.order_id} className="space-y-1 py-3 text-sm">
            <p className="font-semibold"><Link className="underline" href={`/orders/${r.order_id}`}>{r.order_number ?? r.order_id.slice(0, 8)}</Link> · {r.customer_name ?? "—"} · {words(r.basis)}
              {r.alloy ? ` · ${r.alloy}` : ""} · open {kg(r.open_kg)}, uncovered {kg(r.uncovered_kg)}</p>
            <p className="flex flex-wrap gap-2">
              {yes(r.accepted === "quotation_accepted" || r.accepted === "order_without_quotation", `Acceptance: ${words(r.accepted)}`)}
              {yes(r.advance_received > 0, `Advance on account ${inr(r.advance_received)}`)}
              {yes(r.reserved_billets > 0 || r.po_booked_kg > 0, `Metal reserved: ${r.reserved_billets} billets, ${kg(r.po_booked_kg)} on purchase orders`)}
              {yes(r.protected_kg > 0, `Price-protected ${kg(r.protected_kg)}${r.protected_rate !== null ? ` at ${inr(r.protected_rate)}/kg` : ""}`)}
            </p>
            <p className="text-slate-600">Quoted metal {r.quoted_rate !== null ? `${inr(r.quoted_rate)}/kg (${r.quoted_source ?? "source not recorded"}${r.quoted_rate_date ? `, ${r.quoted_rate_date}` : ""})` : "not recorded"}
              {" · "}today {r.reference_rate !== null ? `${inr(r.reference_rate)}/kg (${r.reference_source ?? ""}${r.reference_date ? `, ${r.reference_date}` : ""})` : "no reference"}
              {r.movement_per_kg !== null ? ` · movement ${inr(r.movement_per_kg)}/kg` : ""}
              {r.exposure !== null ? <span className={`ml-1 font-semibold ${r.exposure > 0 ? "text-rose-800" : "text-emerald-800"}`}>· contribution at risk {inr(r.exposure)}</span> : null}</p>
            {r.notes.length ? <ul className="list-disc pl-5 text-xs text-amber-800">{r.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
          </li>)}
        </ul>}
        {data.total > 10 ? <nav aria-label="Pages" className="flex items-center justify-between text-sm"><span>Page {page} of {pages} · {data.total} orders</span>
          <span className="flex gap-2">{page > 1 ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={`/insights/metal-exposure/register?page=${page - 1}`}>Previous</Link> : null}
            {page < pages ? <Link className="rounded-xl border bg-white px-3 py-2 font-semibold" href={`/insights/metal-exposure/register?page=${page + 1}`}>Next</Link> : null}</span></nav> : null}
        <p className="text-xs text-slate-500">{data.basis}</p>
      </section>
    </>}
  </div>;
}
