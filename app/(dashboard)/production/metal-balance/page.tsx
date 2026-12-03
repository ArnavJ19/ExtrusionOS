import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { MetalEvidenceForm } from "@/components/modules/production/metal-evidence-form";
import { getSessionContext } from "@/lib/auth";
import { entityLink } from "@/lib/entities/registry";
import { createClient } from "@/lib/supabase/server";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { formatDate } from "@/lib/utils/format";
import { metalBalanceSchema, metalReviewRoles, metalStage, metalStages } from "@/lib/workflow/metal-materials";

const labels = {
  extrusion: { name: "Extrusion", basis: "Billets issued", accounted: "Profile and press scrap", entity: "production_job" },
  finishing: { name: "Finishing", basis: "Finishing input", accounted: "Accepted, rejects and adjustments", entity: "finishing_job" },
  dispatch: { name: "Dispatch", basis: "Packed gross weight", accounted: "Final weighbridge net", entity: "dispatch" }
};
const status = { evidence_pending: "Weight evidence pending", tolerance_pending: "Approval pending",
  outside_tolerance: "Outside tolerance", within_tolerance: "Within tolerance" };
const weight = (value: number | null | undefined) => value == null ? "Unavailable" : `${formatFixedDecimal(value, 3)} kg`;
const date = (value?: string) => z.string().date().safeParse(value).data;

export default async function MetalBalancePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const context = await getSessionContext();
  if (context.dealerId || !metalReviewRoles.includes(context.role)) redirect("/dashboard");
  const input = await searchParams;
  const stage = metalStage.safeParse(input.stage).data ?? "extrusion";
  const selected = labels[stage];
  const id = z.string().uuid().safeParse(input.id).data;
  const page = Math.min(100000, Math.max(1, Number.parseInt(input.page ?? "1", 10) || 1));
  const q = typeof input.q === "string" ? input.q.slice(0, 100) : "";
  const from = date(input.from);
  const to = date(input.to);
  const result = await (await createClient()).rpc("get_metal_balance", { p_stage: stage, p_record: id ?? null,
    p_page: page, p_search: q, p_from: from ?? null, p_to: to ?? null });
  const parsed = metalBalanceSchema.safeParse(result.data);
  const data = !result.error && parsed.success ? parsed.data : null;
  const href = (pg: number) => `?${new URLSearchParams({ stage, page: String(pg), q,
    ...(id ? { id } : {}), ...(from ? { from } : {}), ...(to ? { to } : {}) })}`;

  return <div className="space-y-5">
    <PageHeader title="Metal balance" description="Compare issued billets, finishing receipts and dispatch weights against the plant's approved limits." />
    <nav className="flex flex-wrap gap-4 text-sm font-semibold" aria-label="Metal balance stages">
      {metalStages.map(key => <Link key={key} href={`?stage=${key}`} aria-current={stage === key ? "page" : undefined}
        className={stage === key ? "text-orange underline" : "underline"}>{labels[key].name}</Link>)}
      <Link href="/production/metal-balance/foundry" className="underline">Foundry scrap and remelt</Link>
      <Link href="/production/metal-trace" className="underline">Trace a heat or invoice</Link>
    </nav>
    <form className="grid items-end gap-3 rounded-xl border bg-white p-4 text-sm sm:grid-cols-[2fr_1fr_1fr_auto]">
      <input type="hidden" name="stage" value={stage} />
      <label>Record number<input name="q" className="form-input" maxLength={100} defaultValue={q} /></label>
      <label>From<input type="date" name="from" className="form-input" defaultValue={from} /></label>
      <label>To<input type="date" name="to" className="form-input" defaultValue={to} /></label>
      <button className="rounded-xl border px-4 py-2 font-semibold">Filter balances</button>
    </form>
    {data ? <>
      <section className="space-y-2 rounded-xl border bg-white p-4 text-sm" aria-label="Approved tolerance">
        <h2 className="font-bold">{selected.name} tolerance</h2>
        {data.policy ? <p>Revision {data.policy.revision}. Higher of {weight(data.policy.fixed_kg)} or {data.policy.percent}% of the input weight.
          {data.policy.approved_by ? ` Recorded by ${data.policy.approved_by}.` : ""} {data.policy.approval_reference}</p>
          : <p role="status">Approval pending. Measured differences are shown when the source weights are available.</p>}
      </section>
      {["owner", "admin"].includes(context.role) ? <MetalEvidenceForm key={`${stage}:${data.policy?.revision ?? 0}`} kind="tolerance" stage={stage}
        fixedKg={data.policy?.fixed_kg} percent={data.policy?.percent} /> : null}
      <div className="overflow-x-auto rounded-xl border bg-white"><table className="industrial-table">
        <thead><tr><th scope="col">Record</th><th scope="col">{selected.basis}</th><th scope="col">{selected.accounted}</th>
          <th scope="col">Unexplained</th><th scope="col">Review</th></tr></thead>
        <tbody>{data.rows.map(row => {
          const link = entityLink(selected.entity, row.id);
          const d = row.details;
          return <tr key={row.id}>
            <th scope="row">{link ? <Link className="underline" href={link.href}>{row.label}</Link> : row.label}<p className="text-xs font-normal">{formatDate(row.record_date)}</p></th>
            <td>{weight(row.basis_kg)}</td><td>{weight(row.accounted_kg)}
              {stage === "extrusion" ? <p className="text-xs">{weight(d.profile_kg)} profile / {weight(d.press_scrap_kg)} scrap</p> : null}
              {stage === "finishing" ? <>
                <p className="text-xs">{weight(d.accepted_kg)} accepted / {weight(d.rejected_kg)} rejected / {weight(d.documented_adjustment_kg)} documented</p>
                {d.vendor_custody_kg != null ? <p className="text-xs">{weight(d.vendor_custody_kg)} in vendor custody</p> : null}
                {d.loss_claim_kg ? <p className="text-xs">{weight(d.loss_claim_kg)} subject to a loss claim</p> : null}
                {d.production_job_id ? <Link className="text-xs underline" href={`?stage=extrusion&id=${d.production_job_id}`}>Source press balance</Link> : null}
              </> : null}
              {stage === "dispatch" ? <>
                <p className="text-xs">{weight(d.packed_metal_kg)} metal / {weight(d.packed_tare_kg)} packaging</p>
                {d.weighing_id ? <Link className="text-xs underline" href={`/tasks/specialist/weighing/${d.weighing_id}`}>Weighbridge record</Link> : null}
              </> : null}</td>
            <td className="whitespace-nowrap font-semibold">{weight(row.unexplained_kg)}</td>
            <td className={row.state === "outside_tolerance" ? "font-semibold text-amber-900" : ""}>{status[row.state]}
              {row.tolerance_kg != null ? <p className="text-xs">Limit {weight(row.tolerance_kg)}</p> : null}</td>
          </tr>;
        })}{!data.rows.length ? <tr><td colSpan={5}>No metal balances match this selection.</td></tr> : null}</tbody>
      </table></div>
      <nav aria-label="Metal balance pages" className="flex gap-4 text-sm">
        {page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}<span>Page {page}</span>
        {page * 10 < data.total ? <Link href={href(page + 1)}>Next</Link> : null}
      </nav>
    </> : <p role="alert" className="rounded-xl border bg-white p-4 text-sm">The balance could not be loaded. Check the date range and try again.</p>}
  </div>;
}
