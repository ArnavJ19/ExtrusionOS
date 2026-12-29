import Link from "next/link";
import type { ReactNode } from "react";
import type { z } from "zod";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { QualityMutationForm } from "@/components/modules/quality/workstream-form";
import {
  qualityInput, qualityLink, traceHref, traceLabels, tracePath, statusLabel, percentLabel,
  type traceRead, type recallDetail, type custodyRead, type dataHealth, type monthlyTrace, type reworkReport, type caseRead,
} from "@/lib/quality/workstream";
import { formatCurrency, formatDate, formatWeight } from "@/lib/utils/format";

export function QualityField({ label, children }: { label: string; children: ReactNode }) {
  return <label className="block min-w-0 space-y-1 text-sm font-semibold text-slate-700"><span>{label}</span>{children}</label>;
}

export function QualityCard({ title, children }: { title: string; children: ReactNode }) {
  return <Card><CardHeader><h2 className="section-title">{title}</h2></CardHeader><CardContent>{children}</CardContent></Card>;
}

function Facts({ data }: { data: Record<string, unknown> }) {
  return <dl className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
    {Object.entries(data).filter(([, value]) => value !== null && value !== "").map(([key, value]) =>
      <div key={key} className="min-w-0"><dt className="text-xs font-medium text-slate-500">{statusLabel(key)}</dt>
        <dd className="break-words font-medium text-slate-800">{key === "weight_kg" && typeof value === "number" ? formatWeight(value)
          : key === "date" && typeof value === "string" ? formatDate(value) : typeof value === "object" ? JSON.stringify(value) : String(value)}</dd></div>)}
  </dl>;
}

export function TraceResults({ data, canReport, canCertify, canLogComplaint }: {
  data: z.infer<typeof traceRead>; canReport: boolean; canCertify: boolean; canLogComplaint: boolean;
}) {
  if (!data.matches.length) return <QualityCard title="No matching trace"><p>Check the bundle, heat, job or invoice number.</p></QualityCard>;
  if (data.matches.length > 1) return <QualityCard title="Choose the record to trace"><ul className="space-y-3">
    {data.matches.map(row => <li key={`${row.kind}:${row.id}`}><Link href={traceHref(row.id, row.kind)} className={qualityLink}>
      {row.label || row.id} · {traceLabels[row.kind] ?? row.kind}</Link></li>)}
  </ul></QualityCard>;
  const selected = data.nodes.find(node => node.direction === "selected");
  if (!selected) return null;
  const byId = new Map(data.nodes.map(node => [`${node.kind}:${node.id}`, node.label || node.id]));
  return <>
    <QualityCard title={selected.label || selected.id}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3 text-sm"><span className="font-semibold">{traceLabels[selected.kind] ?? selected.kind}</span>
          {selected.status && <Badge value={selected.status} />}</div>
        <Facts data={selected.detail} />
        {selected.hold && <p className="text-sm font-semibold text-red-800">{selected.hold}</p>}
        <p className="rounded-lg bg-slate-100 p-3 text-sm">
          {data.bundle_count ? <><strong>{data.fully_traced} of {data.bundle_count} packed bundles</strong> trace to a heat with recorded chemistry.</> :
            `Pack-to-heat coverage is pending. ${(data.total ?? 0) - 1} linked records are available.`}
        </p>
        {selected.kind === "dispatch" && canReport && <div className="flex flex-wrap gap-4 text-sm">
          <a className={qualityLink} href={`/api/pdf/quality-trace/${selected.id}`}>Genealogy PDF</a>
          {canCertify ? <a className={qualityLink} href={`/api/pdf/quality-trace/${selected.id}?kind=certificate`}>Mill test certificate</a>
            : <span className="text-slate-600">Mill test certificate awaits passing evidence and release clearance.</span>}
        </div>}
        {selected.kind === "invoice" && canLogComplaint && <Link className={qualityLink} href={`${tracePath}?view=complaint&invoice=${selected.id}`}>Record bundle complaint</Link>}
      </div>
    </QualityCard>
    {(data.total ?? 0) > data.nodes.length && <p role="status" className="text-sm text-slate-600">Showing {data.nodes.length} of {data.total} linked records. Open a record to focus on its branch.</p>}
    <div className="grid items-start gap-4 xl:grid-cols-2">
      {["upstream", "downstream"].map(direction => <QualityCard key={direction} title={direction === "upstream" ? "Upstream sources" : "Downstream records"}>
        {data.nodes.some(node => node.direction === direction) ? <ul className="divide-y divide-slate-200">
          {data.nodes.filter(node => node.direction === direction).map(node => <li key={`${node.kind}:${node.id}`} className="space-y-2 py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap justify-between gap-x-3 gap-y-1 text-sm">
              <Link className={qualityLink} href={traceHref(node.id, node.kind)}>{node.label || node.id}</Link>
              <span className="text-slate-600">{traceLabels[node.kind] ?? node.kind}</span>
            </div>
            <Facts data={node.detail} />
            {node.hold && <p className="text-sm font-semibold text-red-800">{node.hold}</p>}
          </li>)}
        </ul> : <p className="text-sm text-slate-600">No keyed {direction} records.</p>}
      </QualityCard>)}
    </div>
    {data.edges.length > 0 && <QualityCard title="Material and document links">
      <ul className="divide-y divide-slate-200 text-sm">
        {data.edges.map((edge, index) => <li key={index} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
          <span>{byId.get(`${edge.parent_kind}:${edge.parent_id}`)} <small className="text-slate-500">({traceLabels[edge.parent_kind]})</small>
            {" → "}{byId.get(`${edge.child_kind}:${edge.child_id}`)} <small className="text-slate-500">({traceLabels[edge.child_kind]})</small></span>
          <span className="tabular-nums text-slate-600">{edge.quantity_kg == null ? "Quantity unavailable" : formatWeight(edge.quantity_kg)}</span>
        </li>)}
      </ul>
    </QualityCard>}
    {data.quality.length > 0 && <QualityCard title="Inspection evidence">
      <ul className="divide-y divide-slate-200 text-sm">
        {data.quality.map(row => <li key={`${row.kind}:${row.id}`} className="space-y-1 py-3">
          <div className="flex flex-wrap items-center gap-3">
            {row.kind === "final" ? <Link className={qualityLink} href={`/quality/${row.id}`}>Final inspection</Link> : <span className="font-semibold">{statusLabel(row.kind)}</span>}
            <Badge value={row.outcome} /><span>{formatDate(row.inspected_at)}</span>
            {row.quantity_kg != null && <span>{formatWeight(row.quantity_kg)}</span>}
          </div>
          {Array.isArray(row.readings) ? row.readings.map((reading, index) => <Facts data={typeof reading === "object" && reading !== null ? reading : { value: reading }} key={index} />)
            : row.readings != null && typeof row.readings === "object" && <Facts data={row.readings as Record<string, unknown>} />}
        </li>)}
      </ul>
    </QualityCard>}
  </>;
}

export function RecallRecord({ data, canClose }: { data: z.infer<typeof recallDetail>; canClose: boolean }) {
  return <>
    <QualityCard title={data.label || traceLabels[data.source_kind] || "Recall"}>
      <div className="space-y-3">
        <div className="flex flex-wrap gap-3"><Badge value={data.closed_at ? "closed" : "on_hold"} />
          <span className="text-sm">{data.owner_name || "Owner unassigned"} · {formatDate(data.opened_at)}</span></div>
        <p className="text-sm">{data.reason}</p>
        <Link className={qualityLink} href={traceHref(data.source_id, data.source_kind)}>Open the source trace</Link>
        {data.closure_note && <p className="text-sm">{data.closure_note} · {formatDate(data.closed_at)}</p>}
      </div>
    </QualityCard>
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <QualityCard title="Affected material and shipments">
        <ul className="divide-y divide-slate-200 text-sm">
          {data.affected.map(row => <li key={`${row.kind}:${row.id}`} className="space-y-2 py-3">
            <div className="flex flex-wrap justify-between gap-2"><Link href={traceHref(row.id, row.kind)} className={qualityLink}>{row.label || row.id}</Link>
              <span>{traceLabels[row.kind]} · {statusLabel(row.status ?? "unknown")}</span></div>
            <Facts data={row.detail} />
          </li>)}
        </ul>
      </QualityCard>
      <QualityCard title="Customer follow-up">
        {data.tasks.length ? <ul className="divide-y divide-slate-200">
          {data.tasks.map(task => <li key={task.id} className="space-y-2 py-3 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2"><Link href={`/tasks/${task.id}`} className={qualityLink}>{task.title}</Link><Badge value={task.status} /></div>
            <p>{task.description}</p>
          </li>)}
        </ul> : <p className="text-sm">No shipped bundles require customer notification.</p>}
      </QualityCard>
    </div>
    {canClose && !data.closed_at && <QualityCard title="Close recall">
      <QualityMutationForm operation="recall.close" label="Record closure" ids={{ id: data.id }}>
        <QualityField label="Release evidence"><textarea name="evidence" minLength={10} required className={qualityInput} /></QualityField>
      </QualityMutationForm>
    </QualityCard>}
  </>;
}

export function VendorCustody({ data, canSetPolicy }: { data: z.infer<typeof custodyRead>; canSetPolicy: boolean }) {
  return <>
    <QualityCard title="Job-work challans">
      {data.rows.length ? <div className="overflow-x-auto"><table className="w-full min-w-[780px] text-left text-sm">
        <thead className="border-b bg-slate-50 text-xs uppercase text-slate-600"><tr>
          {["Vendor and challan", "Sent", "Good", "Rejected", "Outstanding", "Age / due", "Shade"].map(label => <th className="px-2 py-3" key={label}>{label}</th>)}
        </tr></thead><tbody className="divide-y divide-slate-200">{data.rows.map(row => <tr key={row.id}>
          <td className="px-2 py-3"><Link href={`/production/finishing/${row.id}`} className={qualityLink}>{row.vendor_name}</Link>
            <div className="mt-1 text-xs"><a className={qualityLink} href={`/api/pdf/quality-trace/${row.id}?kind=challan`}>Challan PDF</a></div>
            {(row.disputed_loss_kg ?? 0) > 0 ? <p className="mt-1 text-xs font-semibold text-amber-900">{formatWeight(row.disputed_loss_kg ?? 0)} disputed loss</p> : null}
            {(row.legacy_unposted_adjustment_kg ?? 0) > 0 ? <p className="mt-1 text-xs font-semibold text-amber-900">{formatWeight(row.legacy_unposted_adjustment_kg ?? 0)} historical explanation requires reconciliation</p> : null}</td>
          {[row.sent_kg, row.good_kg, row.rejected_kg, row.outstanding_kg].map((kg, index) => <td key={index} className="whitespace-nowrap px-2 py-3 tabular-nums">{formatWeight(kg)}</td>)}
          <td className="px-2 py-3">{row.age_days} days{row.due_on && <p className={row.outstanding_kg > 0 && row.due_on < data.today ? "font-semibold text-red-800" : "text-slate-600"}>{formatDate(row.due_on)}</p>}</td>
          <td className="px-2 py-3">{[row.color_code, row.shade_name].filter(Boolean).join(" · ") || statusLabel(row.finishing_type)}</td>
        </tr>)}</tbody></table></div> : <p className="text-sm">No issued challans match this search.</p>}
    </QualityCard>
    <QualityCard title="Vendor scorecard">
      {data.vendors.length ? <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data.vendors.map(row => <div key={row.vendor_name} className="rounded-lg border border-slate-200 p-3">
          <h3 className="mb-2 font-semibold">{row.vendor_name}</h3>
          <Facts data={{ jobs: row.jobs, turnaround: row.turnaround_days == null ? "Awaiting returns" : `${row.turnaround_days} days`,
            rejection: percentLabel(row.rejection_percent), shade_acceptance: percentLabel(row.shade_percent) }} />
        </div>)}
      </div> : <p className="text-sm">Scorecards appear after a vendor challan is issued.</p>}
    </QualityCard>
    {canSetPolicy && <QualityCard title="Return window">
      <p className="mb-3 text-sm">{data.policy ? `Current window is ${data.policy.return_days} days. Warnings start ${data.policy.warning_days} days before due.` : "Enter the return window approved by accounts."}</p>
      <QualityMutationForm operation="custody.policy" label="Save return window">
        <QualityField label="Return days"><input name="days" required type="number" min={1} max={2000} defaultValue={data.policy?.return_days} className={qualityInput} /></QualityField>
        <QualityField label="Warning days"><input name="warning" required type="number" min={1} defaultValue={data.policy?.warning_days} className={qualityInput} /></QualityField>
        <QualityField label="Approval reference"><input name="evidence" required minLength={8} maxLength={240} defaultValue={data.policy?.evidence} className={qualityInput} /></QualityField>
      </QualityMutationForm>
    </QualityCard>}
  </>;
}

export function ConnectionHealth({ data, trend }: { data: z.infer<typeof dataHealth>; trend: z.infer<typeof monthlyTrace> }) {
  return <>
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <QualityCard title="Monthly shipment trace score">
        {trend.length ? <ul className="divide-y divide-slate-200 text-sm">
          {trend.map(row => <li key={row.month} className="flex flex-wrap justify-between gap-2 py-2"><span>{row.month.slice(0, 7)} · {row.shipments} shipments</span>
            <strong>{percentLabel(row.average_percent)}</strong></li>)}
        </ul> : <p className="text-sm">Trace scores appear after shipments are recorded.</p>}
      </QualityCard>
      <QualityCard title="Nightly connection checks">
        {data.trend.length ? <ul className="divide-y divide-slate-200 text-sm">
          {data.trend.map(row => <li key={row.business_date} className="flex flex-wrap justify-between gap-2 py-2"><span>{formatDate(row.business_date)}</span>
            <strong>{Object.values(row.issue_counts).reduce((total, count) => total + count, 0)} unresolved links or balances</strong></li>)}
        </ul> : <p className="text-sm">The nightly stock job has not recorded its first connection check.</p>}
      </QualityCard>
    </div>
    <QualityCard title={`Current exceptions (${data.total})`}>
      <ul className="divide-y divide-slate-200 text-sm">
        {data.rows.map((row, index) => <li key={`${row.category}:${row.id}:${index}`} className="space-y-1 py-3">
          <Link href={traceHref(row.id, row.kind)} className={qualityLink}>{row.label || row.id}</Link><p>{row.reason}</p>
        </li>)}
        {!data.rows.length && <li>No current exceptions for this filter.</li>}
      </ul>
    </QualityCard>
  </>;
}

export function ReworkSummary({ rows }: { rows: z.infer<typeof reworkReport> }) {
  return <QualityCard title="Rework by cause">
    <ul className="divide-y divide-slate-200">
      {rows.map(row => <li key={`${row.cause}:${row.method}`} className="space-y-2 py-3">
        <h3 className="font-semibold">{row.cause} · {statusLabel(row.method)}</h3>
        <Facts data={{ orders: row.orders, released: row.released, input: formatWeight(row.input_kg),
          recovered: row.good_kg == null ? null : formatWeight(row.good_kg), rejected: row.rejected_kg == null ? null : formatWeight(row.rejected_kg),
          loss: row.loss_kg == null ? null : formatWeight(row.loss_kg), cost: row.cost_inr == null ? null : formatCurrency(row.cost_inr) }} />
      </li>)}
      {!rows.length && <li className="text-sm">No rework orders for this month.</li>}
    </ul>
  </QualityCard>;
}

export function CaseWorkflow({ id, data, canDecide, readings }: {
  id: string; data: z.infer<typeof caseRead>; canDecide: boolean;
  readings: Record<string, readonly { id: string; characteristic: string; unit: string | null }[]>;
}) {
  const details = data.details;
  return <div className="space-y-4">
    {details && <QualityCard title="Customer, packed bundle and corrective action">
      <div className="space-y-4">
        <div className="flex flex-wrap gap-4 text-sm"><Link href={traceHref(details.bundle_id, "packed")} className={qualityLink}>{details.bundle || "Packed bundle"}</Link>
          <Link href={traceHref(details.invoice_id, "invoice")} className={qualityLink}>{details.invoice}</Link>
          {details.recall_id && <Link href={`${tracePath}?view=recalls&id=${details.recall_id}`} className={qualityLink}>Recall</Link>}
          {details.corrective_task_id && <Link href={`/tasks/${details.corrective_task_id}`} className={qualityLink}>Corrective task · {details.task_status}</Link>}</div>
        <Facts data={{ cost: details.cost_inr == null ? null : formatCurrency(details.cost_inr), review_due: details.check_on,
          reviewed: details.checked_on, effectiveness: details.effectiveness_note, return: details.return_id, credit_note: details.credit_id }} />
        {canDecide && !details.recall_id && <QualityMutationForm operation="case.contain" label="Open containment" ids={{ id }} />}
        {canDecide && !details.corrective_task_id && <QualityMutationForm operation="case.plan" label="Assign corrective action" ids={{ id }}>
          <QualityField label="Root cause"><textarea className={qualityInput} name="cause" required minLength={5} /></QualityField>
          <QualityField label="Corrective action"><textarea className={qualityInput} name="action" required minLength={5} /></QualityField>
          <QualityField label="Cost of poor quality (INR)"><input className={qualityInput} name="cost" required type="number" step="0.01" min={0} /></QualityField>
          <QualityField label="Effectiveness review date"><input className={qualityInput} name="check_on" required type="date" /></QualityField>
        </QualityMutationForm>}
        {canDecide && details.corrective_task_id && !details.checked_on && <QualityMutationForm operation="case.effectiveness" label="Record effectiveness check" ids={{ id }}>
          <QualityField label="Effectiveness evidence"><textarea className={qualityInput} name="evidence" required minLength={8} /></QualityField>
        </QualityMutationForm>}
        {canDecide && <details className="space-y-3"><summary className="cursor-pointer text-sm font-semibold">Link a return or credit note</summary>
          <QualityMutationForm operation="case.link" label="Save references" ids={{ id }}>
            <QualityField label="Return record ID"><input className={qualityInput} name="return_id" /></QualityField>
            <QualityField label="Credit-note record ID"><input className={qualityInput} name="credit_id" /></QualityField>
          </QualityMutationForm>
        </details>}
      </div>
    </QualityCard>}
    {(data.reworks.length > 0 || canDecide && data.eligible.length > 0) && <QualityCard title="Rework orders">
      <div className="space-y-4">
        {canDecide && data.eligible.length > 0 && <QualityMutationForm operation="rework.open" label="Create rework order" ids={{ ncr: id }}>
          <QualityField label="Original inspection"><select className={qualityInput} name="inspection" required>{data.eligible.map(row =>
            <option key={row.id} value={row.id}>{row.label || "Inspection"} · {formatWeight(row.kg)}</option>)}</select></QualityField>
          <QualityField label="Method"><select className={qualityInput} name="method">
            <option value="re_age">Re-age</option><option value="re_finish">Re-finish</option><option value="re_cut">Re-cut</option><option value="other">Other</option>
          </select></QualityField>
          <QualityField label="Rework instructions"><textarea className={qualityInput} name="evidence" required minLength={8} /></QualityField>
        </QualityMutationForm>}
        {data.reworks.map(row => <div key={row.id} className="space-y-3 rounded-xl border border-slate-200 p-4">
          <div className="flex flex-wrap items-center gap-3"><h3 className="font-semibold">{statusLabel(row.method)} · {formatWeight(row.input_kg)}</h3>
            <Badge value={row.resolution_id ? "released" : row.worked_at ? "awaiting_reinspection" : "open"} /></div>
          <p className="text-sm">{row.instructions}</p>
          <Facts data={{ good_kg: row.good_kg, rejected_kg: row.rejected_kg, loss_kg: row.loss_kg, cost: row.cost_inr, evidence: row.work_evidence }} />
          {canDecide && !row.worked_at && <QualityMutationForm operation="rework.record" label="Record rework output" ids={{ id: row.id, ncr: id }}>
            {[["good", "Good kg"], ["rejected", "Rejected kg"], ["loss", "Loss kg"], ["cost", "Cost (INR)"]].map(([name, label]) =>
              <QualityField key={name} label={label}><input className={qualityInput} name={name} required type="number" min={0} step={name === "cost" ? "0.01" : "0.001"} /></QualityField>)}
            <QualityField label="Work evidence"><input className={qualityInput} name="evidence" required minLength={8} /></QualityField>
          </QualityMutationForm>}
          {canDecide && row.worked_at && !row.resolution_id && <QualityMutationForm operation="rework.release" label="Release after re-inspection" ids={{ id: row.id, ncr: id }}>
            {(readings[row.id] ?? []).map(item => <QualityField key={item.id} label={`${item.characteristic}${item.unit ? ` (${item.unit})` : ""}`}>
              {item.unit === "visual" ? <select name={`item:${item.id}`} className={qualityInput} required>
                <option value="">Select result</option><option value="true">Pass</option><option value="false">Fail</option>
              </select> : <input className={qualityInput} name={`item:${item.id}`} type="number" step="any" required />}
            </QualityField>)}
            <QualityField label="Webster hardness"><input className={qualityInput} name="hardness_webster" type="number" step="any" min={0} max={30} /></QualityField>
            <QualityField label="Actual kg per metre"><input className={qualityInput} name="weight_per_meter_actual" type="number" step="any" min={0} /></QualityField>
            <QualityField label="Re-inspection reference"><input className={qualityInput} name="evidence" required minLength={8} /></QualityField>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="passed" value="yes" required /> Verified passing re-inspection</label>
          </QualityMutationForm>}
        </div>)}
      </div>
    </QualityCard>}
  </div>;
}
