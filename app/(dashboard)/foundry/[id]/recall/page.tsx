import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { HeatRecallForm } from "@/components/modules/foundry/heat-recall-form";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatCurrency, formatWeight } from "@/lib/utils/format";
import { heatRecallConfirmRoles, heatRecallReleaseRoles, heatRecallRoles, heatRecallSchema, reworkProcesses } from "@/lib/workflow/heat-recall";

const releaseNames = { owner: "Owner", admin: "Administrator", quality: "Quality", factory_manager: "Factory manager" };

export default async function HeatRecallPage({ params, searchParams }: {
  params: Promise<{ id: string }>; searchParams: Promise<{ page?: string; invoice?: string }>;
}) {
  const { id } = await params;
  if (!z.string().guid().safeParse(id).success) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !heatRecallRoles.includes(context.role)) redirect("/foundry");
  const query = await searchParams;
  const page = Math.max(1, Math.min(Number.parseInt(query.page ?? "", 10) || 1, 100000));
  const client = await createClient();
  const configure = ["owner", "admin"].includes(context.role);
  const [result, staff] = await Promise.all([
    client.rpc("get_heat_recall", { p_heat: id, p_page: page }),
    configure ? client.from("app_users").select("id,full_name,role").eq("company_id", context.companyId)
      .eq("is_active", true).is("dealer_id", null).order("full_name").limit(1000) : null,
  ]);
  if (result.error?.code === "P0002") notFound();
  const parsed = heatRecallSchema.safeParse(result.data);
  if (result.error || !parsed.success) return <p role="alert">Heat recall records are unavailable. Reload and try again.</p>;
  const data = parsed.data;
  const ncr = data.recall;
  const open = Boolean(ncr && !ncr.closed_at);
  return <div className="mx-auto max-w-4xl space-y-5">
    <PageHeader title="Heat Recall and NCR" actions={<Link href={"/foundry/" + id} className="font-semibold underline">Back to heat</Link>} />
    <Link href={"/production/metal-trace?kind=heat&q=" + id} className="inline-block text-sm font-semibold underline">Verify the heat-to-invoice trace</Link>
    <section className="space-y-3 rounded-2xl border bg-white p-4">
      <h2 className="font-bold">Approved hold and release policy</h2>
      <p className="break-words text-sm">{data.policy ?? "No policy has been recorded for this company."}</p>
      {configure ? <details><summary className="cursor-pointer text-sm font-semibold">Record an approved policy revision</summary>
        <div className="mt-3">
          {staff?.error ? <p role="alert">The company staff list is unavailable.</p> : <HeatRecallForm heat={id} command="policy" label="Record approved policy">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">Authorized release role<select name="role" className="form-input" required defaultValue="">
                <option value="">Choose the approved role</option>
                {heatRecallReleaseRoles.map(role => <option key={role} value={role}>{releaseNames[role]}</option>)}
              </select></label>
              <label className="text-sm">Shipment follow-up owner<select name="notificationOwner" className="form-input" required defaultValue="">
                <option value="">Choose a staff member</option>
                {staff?.data?.map(user => <option key={user.id} value={user.id}>{user.full_name} ({user.role})</option>)}
              </select></label>
            </div>
            <EvidenceField name="reference" label="Approved policy document or revision" min={5} max={500} />
          </HeatRecallForm>}
        </div>
      </details> : null}
    </section>
    {!open && data.latest_test?.result === "fail" && data.latest_test.id !== ncr?.chemistry_id && heatRecallConfirmRoles.includes(context.role) ?
      <section className="space-y-3 rounded-2xl border bg-white p-4">
        <h2 className="font-bold">Confirm chemistry rejection and contain the heat</h2>
        <p className="text-sm">Failed test {data.latest_test.reference || data.latest_test.id}. Confirmation holds the traced material and assigns follow-up for shipments already dispatched.</p>
        {data.policy ? <HeatRecallForm heat={id} command="confirm" label="Confirm rejection and apply holds">
          <input type="hidden" name="chemistry" value={data.latest_test.id} />
          <label className="block text-sm">Verified invoice number or ID<input className="form-input" name="invoice" required maxLength={100}
            defaultValue={typeof query.invoice === "string" ? query.invoice.slice(0, 100) : ""} /></label>
          <EvidenceField name="reference" label="Verified trace record or sign-off" min={5} max={500} />
          <EvidenceField name="reason" label="Confirmed rejection reason" min={10} />
        </HeatRecallForm> : null}
      </section> : null}
    {ncr ? <>
      <section className="space-y-2 rounded-2xl border bg-white p-4 text-sm">
        <h2 className="font-bold">NCR {ncr.id.slice(0, 8)} · {open ? "Open" : "Closed"}</h2>
        <p className="break-words">{ncr.rejection_reason}</p>
        <p className="break-words">Policy revision {ncr.policy_revision}. Trace sign-off {ncr.trace_reference}.</p>
        <Link href={"/production/metal-trace?kind=invoice&q=" + ncr.verified_invoice_id} className="font-semibold underline">Verified invoice trace</Link>
        {ncr.root_cause ? <p className="break-words">Root cause. {ncr.root_cause}</p> : null}
        {ncr.corrective_action ? <p className="break-words">Corrective action. {ncr.corrective_action}</p> : null}
        {ncr.effectiveness_reference ? <p className="break-words">Effectiveness evidence. {ncr.effectiveness_reference}</p> : null}
      </section>
      <section className="space-y-3">
        <h2 className="font-bold">Material holds ({data.hold_count})</h2>
        {open && data.quality_recall ? <p role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
          Quality recall open since {new Date(data.quality_recall.opened_at).toLocaleDateString("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" })}: {data.quality_recall.reason}.
          Held material can be reworked or scrapped, but not released, until quality records an approved passing heat retest and closes that recall.{" "}
          <Link href={"/quality/trace?view=recalls&id=" + data.quality_recall.id} className="font-semibold underline">Open the quality recall</Link>
        </p> : null}
        {data.holds.map(hold => {
          const href = hold.stock_id ? "/inventory/stock-balances/" + hold.stock_id : hold.finishing_job_id ?
            "/production/finishing/" + hold.finishing_job_id : "/production/" + hold.production_job_id;
          return <article key={hold.id} className="space-y-3 rounded-2xl border bg-white p-4 text-sm">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <Link href={href} className="break-all font-semibold underline">{hold.label ?? "Source material"}</Link>
              <span className="font-semibold capitalize">{hold.disposition ?? "Held"} · {formatWeight(hold.held_weight_kg)}</span>
            </div>
            {hold.scrap_lot_id ? <Link href={"/foundry/scrap/" + hold.scrap_lot_id} className="font-semibold underline">Open weighed scrap lot</Link> : null}
            {hold.rework_process ? <p>{reworkProcesses[hold.rework_process]} · {formatWeight(hold.rework_input_kg)} input
              {hold.rework_completed_at ? <> · {formatWeight(hold.rework_good_kg)} good · {formatWeight(hold.rework_rejected_kg)} rejected · {formatWeight(hold.rework_loss_kg)} loss · {formatCurrency(hold.rework_cost_inr ?? 0)}</> : null}
            </p> : null}
            {open && !hold.disposition ? <>
              {(!hold.rework_process || !hold.rework_completed_at) ? <details><summary className="cursor-pointer font-semibold">Rework order</summary>
                <div className="mt-3">
                  {hold.rework_process ? <HeatRecallForm heat={id} recall={ncr.id} hold={hold.id} command="complete_rework" label="Record rework results">
                    <div className="grid gap-3 sm:grid-cols-4">
                      <QuantityField name="good" label="Good kg" /><QuantityField name="rejected" label="Rejected kg" />
                      <QuantityField name="loss" label="Process loss kg" /><QuantityField name="cost" label="Cost in INR" step="0.01" />
                    </div>
                    {hold.stock_id ? <div className="grid gap-3 sm:grid-cols-2">
                      <QuantityField name="pieces" label="Good pieces after a quantity change" step="1" optional />
                      <QuantityField name="metres" label="Good metres after a quantity change" optional />
                    </div> : null}
                    <EvidenceField name="reason" label="Completed work or weighing record" />
                  </HeatRecallForm> : <HeatRecallForm heat={id} recall={ncr.id} hold={hold.id} command="start_rework" label="Open rework order">
                    <label className="block">Process<select className="form-input" name="process" required defaultValue="">
                      <option value="">Choose the rework process</option>
                      {Object.entries(reworkProcesses).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
                    </select></label>
                    <EvidenceField name="reason" label="Rework instructions" />
                  </HeatRecallForm>}
                </div>
              </details> : null}
              {data.can_release ? <details><summary className="cursor-pointer font-semibold">Review disposition</summary>
                <div className="mt-3 space-y-4">
                  {data.quality_recall ? null : <HeatRecallForm heat={id} recall={ncr.id} hold={hold.id} command="release" label="Release after passing reinspection">
                    <EvidenceField name="reason" label="Release reason and reinspection reference" />
                  </HeatRecallForm>}
                  {hold.stock_id ? <HeatRecallForm heat={id} recall={ncr.id} hold={hold.id} command="scrap" label="Post weighed bundle to scrap">
                    <QuantityField name="weighed" label="Whole bundle weight in kg" />
                    <EvidenceField name="reason" label="Scrap disposition and weigh sheet" />
                  </HeatRecallForm> : null}
                </div>
              </details> : null}
            </> : null}
          </article>;
        })}
      </section>
      <section className="space-y-3 rounded-2xl border bg-white p-4">
        <h2 className="font-bold">Affected shipments ({data.shipment_count})</h2>
        {data.shipments.map(ship => <div key={ship.dispatch_id} className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <Link className="font-semibold underline" href={"/dispatches/" + ship.dispatch_id}>{ship.dispatch_number ?? "Dispatch"}</Link>
          <Link className="underline" href={"/tasks/" + ship.task_id}>Customer contact task ({ship.status.replaceAll("_", " ")})</Link>
          {ship.invoice_ids.map(invoice => <Link key={invoice} className="underline" href={"/production/metal-trace?kind=invoice&q=" + invoice}>Invoice trace {invoice.slice(-8)}</Link>)}
        </div>)}
      </section>
      <nav aria-label="Recall pages" className="flex gap-4 text-sm">
        {page > 1 ? <Link href={"?page=" + (page - 1)}>Previous</Link> : null}<span>Page {page}</span>
        {page * 10 < Math.max(data.hold_count, data.shipment_count) ? <Link href={"?page=" + (page + 1)}>Next</Link> : null}
      </nav>
      {data.can_release && open ? <section className="space-y-3 rounded-2xl border bg-white p-4">
        <h2 className="font-bold">Close the NCR</h2>
        <HeatRecallForm heat={id} recall={ncr.id} command="close" label="Close after reviewing effectiveness">
          <EvidenceField name="cause" label="Root cause" />
          <EvidenceField name="corrective" label="Corrective action" />
          <EvidenceField name="reason" label="Effectiveness check and evidence reference" />
        </HeatRecallForm>
      </section> : null}
    </> : data.latest_test?.result !== "fail" ? <p className="text-sm">The heat has no confirmed chemistry rejection.</p> : null}
  </div>;
}

function EvidenceField({ name, label, min = 8, max = 1000 }: { name: string; label: string; min?: number; max?: number }) {
  return <label className="block text-sm">{label}<input name={name} className="form-input" required minLength={min} maxLength={max} /></label>;
}

function QuantityField({ name, label, step = "0.001", optional = false }: { name: string; label: string; step?: string; optional?: boolean }) {
  return <label className="block text-sm">{label}<input className="form-input" type="number" name={name} required={!optional} min="0" step={step} /></label>;
}
