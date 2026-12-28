import { formatMoney } from "@/lib/utils/format";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { CostStandards, LotValueForm } from "@/components/modules/foundry/foundry-intel";
import { getSessionContext } from "@/lib/auth";
import { foundryIntelAction } from "@/lib/actions/foundry-intel";
import { costListSchema } from "@/lib/workflow/foundry-intel";

const COST_ROLES = ["owner", "admin", "accounts"];
const inr = (v: number | null) => formatMoney(v, { decimals: "auto" });

export default async function HeatCostingPage() {
  const context = await getSessionContext();
  if (context.dealerId || !COST_ROLES.includes(context.role)) redirect("/foundry");
  const result = await foundryIntelAction({ command: "cost.list" });
  const list = result.success ? costListSchema.safeParse(result.data).data : undefined;
  return (
    <div className="space-y-5">
      <PageHeader title="Heat costing" description="Actual cost per kg of accepted billet for each heat, from the weighed charge, conversion costs and credits, against the approved standard." backHref="/foundry" backLabel="Foundry" />
      {!list ? <p role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-semibold text-amber-900">{result.success ? "Heat costing could not be read." : result.error}</p> : <>
        <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Cast heats awaiting a cost</h2>
          {list.awaiting.length ? <ul className="space-y-1 text-sm">{list.awaiting.map((h) => <li key={h.heat_id}>
            <Link className="font-bold underline" href={`/foundry/costing/${h.heat_id}`}>{h.heat_number ?? "Heat"}</Link> · {h.alloy ?? "—"} · {h.production_date ?? "—"} · {h.status}</li>)}</ul>
            : <p className="text-sm text-slate-600">Every cast heat with a weighed result is costed.</p>}</section>
        <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Costed heats</h2>
          {list.costed.length ? <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr className="text-xs uppercase text-slate-500"><th>Heat</th><th>Alloy</th><th>Accepted kg</th><th>Actual ₹/kg</th><th>Standard ₹/kg</th><th>Variance ₹/kg</th></tr></thead>
            <tbody>{list.costed.map((c) => <tr key={c.heat_id} className="border-t"><td><Link className="underline" href={`/foundry/costing/${c.heat_id}`}>{c.heat_number ?? "Heat"}</Link></td><td>{c.alloy}</td>
              <td>{c.accepted_kg.toLocaleString("en-IN")}</td><td>{inr(c.actual_per_kg)}</td><td>{inr(c.standard_per_kg)}</td><td>{inr(c.variance_per_kg)}</td></tr>)}</tbody></table></div>
            : <p className="text-sm text-slate-600">No heat is costed yet.</p>}</section>
        <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Cost standards</h2><CostStandards standards={list.standards} /></section>
        <section className="space-y-3 rounded-3xl border border-slate-200 bg-white p-5"><h2 className="font-bold">Value of an in-house scrap lot</h2>
          <p className="text-sm text-slate-600">Rejected billets and dross from a costed heat carry their credit automatically. Other in-house scrap (saw cuts, butt ends, finishing rejects) needs a value once before a heat that remelts it can be costed.</p>
          <LotValueForm /></section>
      </>}
    </div>
  );
}
