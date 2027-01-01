"use client";
import { RecordPicker } from "@/components/ui/record-picker";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { dieEngineeringAction } from "@/lib/actions/die-engineering";
import {
  APPROVAL_KINDS, APPROVAL_LABEL, CONDITION_METRICS, FAILURE_LABEL, FAILURE_MODES, FAILURE_OUTCOMES, METRIC_LABEL, OUTCOME_LABEL, PRIORITIES, SOURCE_KINDS,
  SOURCE_LABEL, canIssueWorkOrderSpare, dieEngineeringCommandSchema, fitnessSchema, fitnessSummary, kg, workOrderActions, type DieFitness, type DiePassport, type WorkOrder,
} from "@/lib/dies/engineering";
import { box, day, when } from "./engineering-display";
import type { z } from "zod";
import type { breachSchema, ruleListSchema } from "@/lib/dies/engineering";

const field = "min-h-10 field-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950";
const label = "block min-w-0 text-sm font-semibold";
type Option = { id: string; label: string };

function useCommand() {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  const run = (input: Record<string, unknown>, done: string, after?: (data: unknown) => void) => start(async () => {
    const r = await dieEngineeringAction(input);
    setMessage(r.success ? done : r.error);
    if (r.success) { after?.(r.data); router.refresh(); }
  });
  return { busy, message, run, setMessage };
}
function Message({ text }: { text: string }) {
  return text ? <p role="status" aria-live="polite" className="text-sm font-semibold text-slate-700">{text}</p> : null;
}
function Select({ name, value, onChange, options, empty }: { name: string; value: string; onChange: (v: string) => void; options: Option[]; empty?: string }) {
  return <select name={name} className={field} value={value} onChange={(e) => onChange(e.target.value)}>
    {empty !== undefined ? <option value="">{empty}</option> : null}
    {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
  </select>;
}

/** §27 blocking reasons and advisories for a die, each in words. */
export function FitnessView({ fitness }: { fitness: DieFitness }) {
  return <div className="space-y-2" aria-live="polite">
    <p className={`rounded-2xl p-3 text-sm font-bold ${fitness.fit ? "bg-emerald-50 text-emerald-900" : "bg-rose-50 text-rose-900"}`}>{fitnessSummary(fitness)}</p>
    {fitness.blocking.length ? <ul className="list-disc space-y-1 pl-5 text-sm text-rose-900">{fitness.blocking.map((b, i) => <li key={`b${i}`}>{b.reason}</li>)}</ul> : null}
    {fitness.advisories.length ? <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">{fitness.advisories.map((b, i) => <li key={`a${i}`}>{b.reason}</li>)}</ul> : null}
    <p className="text-xs text-slate-500">{fitness.policy}</p>
  </div>;
}

export function FitnessCheck({ dieId, machines }: { dieId: string; machines: Option[] }) {
  const [machine, setMachine] = useState(""); const [alloy, setAlloy] = useState(""); const [billet, setBillet] = useState("");
  const [result, setResult] = useState<DieFitness | null>(null);
  const { busy, message, run } = useCommand();
  return <section className={`${box} space-y-3`}>
    <h2 className="font-bold">Check a planned run</h2>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className={label}>Press<Select name="machine" value={machine} onChange={setMachine} options={machines} empty="Any press" /></label>
      <label className={label}>Alloy<input className={field} value={alloy} onChange={(e) => setAlloy(e.target.value)} placeholder="e.g. 6063" /></label>
      <label className={label}>Billet diameter (mm)<input className={field} inputMode="decimal" value={billet} onChange={(e) => setBillet(e.target.value)} /></label>
    </div>
    <Button type="button" variant="secondary" disabled={busy} onClick={() => run({ command: "fitness", die_id: dieId, machine_id: machine, alloy, billet_diameter_mm: billet },
      "Checked.", (data) => setResult(fitnessSchema.safeParse(data).data ?? null))}>Check</Button>
    <Message text={message} />
    {result ? <FitnessView fitness={result} /> : null}
  </section>;
}

export function ApprovalForm({ dieId, machines, trials }: { dieId: string; machines: Option[]; trials: Option[] }) {
  const [kind, setKind] = useState<(typeof APPROVAL_KINDS)[number]>("press");
  const [v, setV] = useState<Record<string, string>>({});
  const set = (k: string) => (value: string) => setV((s) => ({ ...s, [k]: value }));
  const { busy, message, run } = useCommand();
  return <section className={`${box} space-y-3`}>
    <h2 className="font-bold">Record an approval</h2>
    <p className="text-sm text-slate-600">Approve the die on a press, an alloy or a billet size, preferably against a passed trial.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className={label}>Approves<select className={field} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
        {APPROVAL_KINDS.map((k) => <option key={k} value={k}>{APPROVAL_LABEL[k]}</option>)}</select></label>
      {kind === "press" ? <label className={label}>Press<Select name="machine" value={v.machine_id ?? ""} onChange={set("machine_id")} options={machines} empty="Choose" /></label> : null}
      {kind === "alloy" ? <label className={label}>Alloy<input className={field} value={v.alloy ?? ""} onChange={(e) => set("alloy")(e.target.value)} placeholder="e.g. 6063" /></label> : null}
      {kind === "billet" ? <>
        <label className={label}>Billet diameter (mm)<input className={field} inputMode="decimal" value={v.billet_diameter_mm ?? ""} onChange={(e) => set("billet_diameter_mm")(e.target.value)} /></label>
        <label className={label}>Shortest billet (mm, optional)<input className={field} inputMode="decimal" value={v.billet_length_min_mm ?? ""} onChange={(e) => set("billet_length_min_mm")(e.target.value)} /></label>
        <label className={label}>Longest billet (mm, optional)<input className={field} inputMode="decimal" value={v.billet_length_max_mm ?? ""} onChange={(e) => set("billet_length_max_mm")(e.target.value)} /></label>
      </> : null}
      <label className={label}>Evidence trial (optional)<Select name="trial" value={v.evidence_trial_id ?? ""} onChange={set("evidence_trial_id")} options={trials} empty="No trial" /></label>
      <label className={`${label} sm:col-span-2`}>Basis<input className={field} value={v.note ?? ""} onChange={(e) => set("note")(e.target.value)}
        placeholder="What the approval rests on" /></label>
    </div>
    <Button type="button" disabled={busy} onClick={() => run({
      command: "approval.add", die_id: dieId, approval_kind: kind, note: v.note ?? "", evidence_trial_id: v.evidence_trial_id ?? "",
      ...(kind === "press" ? { machine_id: v.machine_id ?? "" } : {}), ...(kind === "alloy" ? { alloy: v.alloy ?? "" } : {}),
      ...(kind === "billet" ? { billet_diameter_mm: v.billet_diameter_mm ?? "", billet_length_min_mm: v.billet_length_min_mm ?? "", billet_length_max_mm: v.billet_length_max_mm ?? "" } : {}),
    }, "Approval recorded.", () => setV({}))}>Record approval</Button>
    <Message text={message} />
  </section>;
}

export function RevokeApproval({ id }: { id: string }) {
  const [open, setOpen] = useState(false); const [reason, setReason] = useState("");
  const { busy, message, run } = useCommand();
  if (!open) return <button type="button" className="text-sm font-semibold underline" onClick={() => setOpen(true)}>Revoke</button>;
  return <div className="flex flex-wrap items-end gap-2">
    <label className={`${label} min-w-0 flex-1 basis-48`}>Reason<input className={field} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <Button type="button" variant="danger" disabled={busy} onClick={() => run({ command: "approval.revoke", id, reason }, "Approval revoked.")}>Revoke</Button>
    <Message text={message} />
  </div>;
}

export function ObservationForm({ dieId, jobs, trials }: { dieId: string; jobs: Option[]; trials: Option[] }) {
  const [v, setV] = useState<Record<string, string>>({});
  const set = (k: string) => (value: string) => setV((s) => ({ ...s, [k]: value }));
  const { busy, message, run } = useCommand();
  const num = (k: string, text: string) => <label className={label}>{text}<input className={field} inputMode="decimal" value={v[k] ?? ""} onChange={(e) => set(k)(e.target.value)} /></label>;
  return <section className={`${box} space-y-3`}>
    <h2 className="font-bold">Record a dimensional observation</h2>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className={label}>Characteristic<input className={field} value={v.characteristic ?? ""} onChange={(e) => set("characteristic")(e.target.value)} placeholder="e.g. Wall thickness A" /></label>
      {num("nominal_mm", "Nominal (mm)")}{num("lower_tolerance_mm", "Minus tolerance (mm)")}{num("upper_tolerance_mm", "Plus tolerance (mm)")}{num("observed_mm", "Measured (mm)")}
      <label className={label}>From job (optional)<Select name="job" value={v.production_job_id ?? ""} onChange={set("production_job_id")} options={jobs} empty="None" /></label>
      <label className={label}>From trial (optional)<Select name="trial" value={v.trial_id ?? ""} onChange={set("trial_id")} options={trials} empty="None" /></label>
      <label className={`${label} sm:col-span-2`}>Note (optional)<input className={field} value={v.note ?? ""} onChange={(e) => set("note")(e.target.value)} /></label>
    </div>
    <Button type="button" disabled={busy} onClick={() => run({ command: "observation.add", die_id: dieId, characteristic: v.characteristic ?? "", nominal_mm: v.nominal_mm ?? "",
      lower_tolerance_mm: v.lower_tolerance_mm ?? "", upper_tolerance_mm: v.upper_tolerance_mm ?? "", observed_mm: v.observed_mm ?? "",
      production_job_id: v.production_job_id ?? "", trial_id: v.trial_id ?? "", note: v.note ?? "" }, "Observation recorded.", () => setV({}))}>Record observation</Button>
    <Message text={message} />
  </section>;
}

export function FailureForm({ dieId, machines, jobs }: { dieId: string; machines: Option[]; jobs: Option[] }) {
  const [v, setV] = useState<Record<string, string>>({ failure_mode: "crack" });
  const set = (k: string) => (value: string) => setV((s) => ({ ...s, [k]: value }));
  const { busy, message, run } = useCommand();
  return <section className={`${box} space-y-3`}>
    <h2 className="font-bold">Record a die failure</h2>
    <p className="text-sm text-slate-600">An open failure makes the die unfit to run until it is closed. The die status itself is changed on the die record.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className={label}>When<input type="datetime-local" className={field} value={v.occurred_at ?? ""} onChange={(e) => set("occurred_at")(e.target.value)} /></label>
      <label className={label}>Failure<select className={field} value={v.failure_mode} onChange={(e) => set("failure_mode")(e.target.value)}>
        {FAILURE_MODES.map((m) => <option key={m} value={m}>{FAILURE_LABEL[m]}</option>)}</select></label>
      <label className={label}>Press (optional)<Select name="machine" value={v.machine_id ?? ""} onChange={set("machine_id")} options={machines} empty="Not recorded" /></label>
      <label className={label}>Job (optional)<Select name="job" value={v.production_job_id ?? ""} onChange={set("production_job_id")} options={jobs} empty="Not recorded" /></label>
      <label className={`${label} sm:col-span-2`}>What happened<textarea className={field} rows={3} value={v.description ?? ""} onChange={(e) => set("description")(e.target.value)} /></label>
    </div>
    <Button type="button" disabled={busy || !v.occurred_at} onClick={() => run({ command: "failure.record", die_id: dieId, failure_mode: v.failure_mode,
      occurred_at: v.occurred_at ? new Date(`${v.occurred_at}:00+05:30`).toISOString() : "", machine_id: v.machine_id ?? "", production_job_id: v.production_job_id ?? "",
      description: v.description ?? "" }, "Failure recorded.", () => setV({ failure_mode: "crack" }))}>Record failure</Button>
    <Message text={message} />
  </section>;
}

export function CloseFailure({ id, canSeeCost }: { id: string; canSeeCost: boolean }) {
  const [open, setOpen] = useState(false); const [v, setV] = useState<Record<string, string>>({ outcome: "corrected" });
  const { busy, message, run } = useCommand();
  if (!open) return <button type="button" className="text-sm font-semibold underline" onClick={() => setOpen(true)}>Close failure</button>;
  return <div className="grid gap-2 sm:grid-cols-3">
    <label className={label}>Outcome<select className={field} value={v.outcome} onChange={(e) => setV((s) => ({ ...s, outcome: e.target.value }))}>
      {FAILURE_OUTCOMES.map((o) => <option key={o} value={o}>{OUTCOME_LABEL[o]}</option>)}</select></label>
    <label className={label}>Note<input className={field} value={v.note ?? ""} onChange={(e) => setV((s) => ({ ...s, note: e.target.value }))} /></label>
    {canSeeCost ? <label className={label}>Repair cost (₹, optional)<input className={field} inputMode="decimal" value={v.repair_cost ?? ""} onChange={(e) => setV((s) => ({ ...s, repair_cost: e.target.value }))} /></label> : null}
    <div className="sm:col-span-3"><Button type="button" disabled={busy} onClick={() => run({ command: "failure.close", id, outcome: v.outcome, note: v.note ?? "",
      repair_cost: v.repair_cost ?? "" }, "Failure closed.")}>Close</Button></div>
    <Message text={message} />
  </div>;
}

/** §28 raise a work order from any source; the database checks that the source belongs to the asset. */
export function WorkOrderCreateForm({ machines, initial }: { machines: Option[]; initial?: Record<string, string> }) {
  const router = useRouter();
  const [v, setV] = useState<Record<string, string>>({ asset_kind: "machine", source_kind: "manual", priority: "normal", ...initial });
  const set = (k: string) => (value: string) => setV((s) => ({ ...s, [k]: value }));
  const { busy, message, run } = useCommand();
  return <section className={`${box} space-y-3`}>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className={label}>Asset<select className={field} value={v.asset_kind} onChange={(e) => set("asset_kind")(e.target.value)}>
        <option value="machine">Machine</option><option value="die">Die</option></select></label>
      {v.asset_kind === "machine" ? <label className={label}>Machine<Select name="machine" value={v.machine_id ?? ""} onChange={set("machine_id")} options={machines} empty="Choose" /></label>
        : <div className={label}>Die<RecordPicker kind="die" label="Die" value={v.die_id ?? ""} onChange={set("die_id")} /></div>}
      <label className={label}>Source<select className={field} value={v.source_kind} onChange={(e) => set("source_kind")(e.target.value)}>
        {SOURCE_KINDS.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}</select></label>
      {v.source_kind !== "manual" ? <label className={label}>Source record ID<input className={field} value={v.source_id ?? ""} onChange={(e) => set("source_id")(e.target.value)}
        placeholder="Open the breakdown, schedule or booking and copy its ID" /></label> : null}
      <label className={`${label} sm:col-span-2`}>Work to do<input className={field} value={v.title ?? ""} onChange={(e) => set("title")(e.target.value)} /></label>
      <label className={label}>Priority<select className={field} value={v.priority} onChange={(e) => set("priority")(e.target.value)}>
        {PRIORITIES.map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</select></label>
      <label className={label}>Due (optional)<input type="date" className={field} value={v.due_on ?? ""} onChange={(e) => set("due_on")(e.target.value)} /></label>
    </div>
    <Button type="button" disabled={busy} onClick={() => run({ command: "work_order.create", asset_kind: v.asset_kind, title: v.title ?? "", priority: v.priority,
      source_kind: v.source_kind, source_id: v.source_kind === "manual" ? "" : v.source_id ?? "", due_on: v.due_on ?? "",
      ...(v.asset_kind === "machine" ? { machine_id: v.machine_id ?? "" } : { die_id: v.die_id ?? "" }) }, "Work order raised.",
      (data) => { const id = (data as { id?: string } | null)?.id; if (id) router.push(`/maintenance/work-orders/${id}`); })}>Raise work order</Button>
    <Message text={message} />
  </section>;
}

export function WorkOrderActions({ workOrder, role, technicians, parts }: { workOrder: WorkOrder; role: string; technicians: Option[]; parts: Option[] }) {
  const can = workOrderActions(workOrder, role);
  const canIssue = canIssueWorkOrderSpare(workOrder, role);
  const [v, setV] = useState<Record<string, string>>({ technician_id: workOrder.technician_id ?? "" });
  const [issueRequest, setIssueRequest] = useState<Record<string, string> | null>(null);
  const set = (k: string) => (value: string) => setV((s) => ({ ...s, [k]: value }));
  const { busy, message, run, setMessage } = useCommand();
  const id = workOrder.id;
  if (!Object.values(can).some(Boolean) && !canIssue) return null;
  return <section className={`${box} space-y-4`}>
    <h2 className="font-bold">Actions</h2>
    {can.assign ? <div className="flex flex-wrap items-end gap-2">
      <label className={`${label} min-w-0 flex-1 basis-48`}>Technician<Select name="technician" value={v.technician_id ?? ""} onChange={set("technician_id")} options={technicians} empty="Choose" /></label>
      <label className={`${label} basis-40`}>Due (optional)<input type="date" className={field} value={v.due_on ?? ""} onChange={(e) => set("due_on")(e.target.value)} /></label>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => run({ command: "work_order.assign", id, technician_id: v.technician_id ?? "", due_on: v.due_on ?? "" }, "Assigned.")}>Assign</Button>
    </div> : null}
    {can.start ? <Button type="button" disabled={busy} onClick={() => run({ command: "work_order.start", id }, "Started.")}>Start work</Button> : null}
    {can.parts ? <div className="flex flex-wrap items-end gap-2">
      <label className={`${label} min-w-0 flex-1 basis-48`}>Spare part needed<Select name="part" value={v.spare_part_id ?? ""} onChange={set("spare_part_id")} options={parts} empty="Choose" /></label>
      <label className={`${label} basis-32`}>Quantity<input className={field} inputMode="decimal" value={v.quantity_required ?? ""} onChange={(e) => set("quantity_required")(e.target.value)} /></label>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => run({ command: "work_order.part", id, spare_part_id: v.spare_part_id ?? "", quantity_required: v.quantity_required ?? "" },
        "Part requirement saved.")}>Add part</Button>
    </div> : null}
    {canIssue && workOrder.parts.length > 0 ? <div className="space-y-2">
      <h3 className="font-semibold">Record actual spare issue</h3>
      <div className="grid gap-2 sm:grid-cols-3">
        <label className={label}>Required spare<select className={field} value={v.issue_part ?? ""} disabled={Boolean(issueRequest) || busy}
          onChange={(event) => set("issue_part")(event.target.value)}>
          <option value="">Choose</option>{workOrder.parts.map(part => <option key={part.id} value={part.spare_part_id}>{part.part_name ?? part.part_code}</option>)}
        </select></label>
        <label className={label}>Issued quantity<input className={field} inputMode="decimal" value={v.issue_quantity ?? ""} disabled={Boolean(issueRequest) || busy}
          onChange={(event) => set("issue_quantity")(event.target.value)} /></label>
        <label className={label}>Issue reason<input className={field} value={v.issue_note ?? ""} disabled={Boolean(issueRequest) || busy}
          onChange={(event) => set("issue_note")(event.target.value)} /></label>
      </div>
      <Button type="button" disabled={busy || (!issueRequest && (!v.issue_part || !v.issue_quantity || (v.issue_note ?? "").trim().length < 5))}
        onClick={() => {
          const request = issueRequest ?? { command: "work_order.issue", id, request_id: crypto.randomUUID(), spare_part_id: v.issue_part,
            quantity_used: v.issue_quantity, note: v.issue_note };
          // A value the form itself can refuse was never sent, so it stays open for correction. A sent request keeps its identity.
          const checked = dieEngineeringCommandSchema.safeParse(request);
          if (!checked.success) { setMessage(checked.error.issues[0]?.message ?? "Check the quantity and the reason."); return; }
          setIssueRequest(request);
          run(request, "Spare issue recorded or previously confirmed. Review the stock ledger.", () => {
            setIssueRequest(null);
            setV(previous => ({ ...previous, issue_part: "", issue_quantity: "", issue_note: "" }));
          });
        }}>{issueRequest ? "Retry same issue" : "Confirm spare issue"}</Button>
      {issueRequest ? <p className="text-xs text-slate-500">Retry keeps the issue identity. After a refused request, refresh the work order before changing the observation.</p> : null}
    </div> : null}
    {can.complete ? <div className="grid gap-2 sm:grid-cols-3">
      <label className={label}>Labour hours<input className={field} inputMode="decimal" value={v.labour_hours ?? ""} onChange={(e) => set("labour_hours")(e.target.value)} /></label>
      <label className={label}>Outside cost (₹, optional)<input className={field} inputMode="decimal" value={v.external_cost ?? ""} onChange={(e) => set("external_cost")(e.target.value)} /></label>
      <label className={label}>What was done<input className={field} value={v.note ?? ""} onChange={(e) => set("note")(e.target.value)} /></label>
      <div className="sm:col-span-3"><Button type="button" disabled={busy} onClick={() => run({ command: "work_order.complete", id, labour_hours: v.labour_hours ?? "",
        external_cost: v.external_cost ?? "", note: v.note ?? "" }, "Work order completed.")}>Complete</Button></div>
    </div> : null}
    {can.cancel ? <div className="flex flex-wrap items-end gap-2">
      <label className={`${label} min-w-0 flex-1 basis-48`}>Reason to cancel<input className={field} value={v.reason ?? ""} onChange={(e) => set("reason")(e.target.value)} /></label>
      <Button type="button" variant="danger" disabled={busy} onClick={() => run({ command: "work_order.cancel", id, reason: v.reason ?? "" }, "Work order cancelled.")}>Cancel work order</Button>
    </div> : null}
    <Message text={message} />
    <p className="text-xs text-slate-500">Adding a part records its requirement. Stores can confirm an actual issue for an in-progress breakdown work order through the stock ledger. Other work orders require an approved issue workflow.</p>
  </section>;
}

export function RaiseFromBreach({ breach }: { breach: z.infer<typeof breachSchema> }) {
  const router = useRouter();
  const { busy, message, run } = useCommand();
  if (breach.open_work_order) return <a className="text-sm font-semibold underline" href={`/maintenance/work-orders/${breach.open_work_order.id}`}>{breach.open_work_order.number}</a>;
  return <div className="space-y-1">
    <Button type="button" variant="secondary" disabled={busy} onClick={() => run({ command: "work_order.create", asset_kind: breach.asset_kind,
      ...(breach.asset_kind === "machine" ? { machine_id: breach.asset_id } : { die_id: breach.asset_id }), source_kind: "condition", source_id: breach.rule_id,
      priority: "high", title: `${METRIC_LABEL[breach.metric].label}: ${breach.asset_label}`.slice(0, 160) }, "Work order raised.",
      (data) => { const id = (data as { id?: string } | null)?.id; if (id) router.push(`/maintenance/work-orders/${id}`); })}>Raise work order</Button>
    <Message text={message} />
  </div>;
}

export function RuleProposeForm() {
  const [v, setV] = useState<Record<string, string>>({ metric: CONDITION_METRICS[0] });
  const { busy, message, run } = useCommand();
  const metric = METRIC_LABEL[v.metric as (typeof CONDITION_METRICS)[number]];
  return <section className={`${box} space-y-3`}>
    <h2 className="font-bold">Propose a condition rule</h2>
    <p className="text-sm text-slate-600">A rule lists every die or machine that reaches it. A second person approves it before it applies.</p>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className={label}>Condition<select className={field} value={v.metric} onChange={(e) => setV((s) => ({ ...s, metric: e.target.value }))}>
        {CONDITION_METRICS.map((m) => <option key={m} value={m}>{METRIC_LABEL[m].label}</option>)}</select></label>
      <label className={label}>At or above ({metric.unit})<input className={field} inputMode="decimal" value={v.threshold ?? ""} onChange={(e) => setV((s) => ({ ...s, threshold: e.target.value }))} /></label>
      <label className={label}>Why<input className={field} value={v.rationale ?? ""} onChange={(e) => setV((s) => ({ ...s, rationale: e.target.value }))} /></label>
    </div>
    <Button type="button" disabled={busy} onClick={() => run({ command: "rule.propose", metric: v.metric, threshold: v.threshold ?? "", rationale: v.rationale ?? "" },
      "Rule proposed. A second person approves it.", () => setV({ metric: v.metric }))}>Propose rule</Button>
    <Message text={message} />
  </section>;
}

export function RuleRow({ rule, actorId, canManage }: { rule: z.infer<typeof ruleListSchema>[number]; actorId: string; canManage: boolean }) {
  const [note, setNote] = useState("");
  const { busy, message, run } = useCommand();
  const meta = METRIC_LABEL[rule.metric];
  return <li className="space-y-2 border-t py-3 first:border-t-0">
    <p className="font-semibold">{meta.label} ≥ {rule.threshold} {meta.unit} <span className="text-xs font-normal text-slate-500">· {rule.status}</span></p>
    <p className="text-sm text-slate-700">{rule.rationale}</p>
    <p className="text-xs text-slate-500">Proposed by {rule.proposed_by ?? "—"} {when(rule.proposed_at)}{rule.approved_by ? ` · approved by ${rule.approved_by} ${when(rule.approved_at)}` : ""}</p>
    {canManage && rule.status !== "retired" ? <div className="flex flex-wrap items-end gap-2">
      <label className={`${label} min-w-0 flex-1 basis-48`}>{rule.status === "proposed" ? "Approval note" : "Reason to retire"}<input className={field} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      {rule.status === "proposed" && rule.proposed_by_id !== actorId ? <Button type="button" disabled={busy} onClick={() => run({ command: "rule.approve", id: rule.id, note }, "Rule approved.")}>Approve</Button> : null}
      {rule.status === "proposed" && rule.proposed_by_id === actorId ? <span className="text-xs text-slate-500">Another person approves your proposal.</span> : null}
      <Button type="button" variant="secondary" disabled={busy} onClick={() => run({ command: "rule.retire", id: rule.id, reason: note }, "Rule retired.")}>Retire</Button>
    </div> : null}
    <Message text={message} />
  </li>;
}

export function LabourRateForm({ current }: { current: number | null }) {
  const [rate, setRate] = useState(current === null ? "" : String(current)); const [reason, setReason] = useState("");
  const { busy, message, run } = useCommand();
  return <div className="flex flex-wrap items-end gap-2">
    <label className={`${label} basis-40`}>Labour rate (₹ per hour)<input className={field} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></label>
    <label className={`${label} min-w-0 flex-1 basis-48`}>Reason<input className={field} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <Button type="button" variant="secondary" disabled={busy} onClick={() => run({ command: "settings.labour_rate", labour_rate_per_hour: rate, reason }, "Labour rate saved.")}>Save rate</Button>
    <Message text={message} />
  </div>;
}

export function PassportSummary({ passport }: { passport: DiePassport }) {
  const p = passport.performance;
  const rows: [string, string][] = [
    ["Pushes since new", p.pushes === null ? "—" : p.pushes.toLocaleString("en-IN")],
    ["Good output", p.output_kg === null ? "—" : kg(p.output_kg)],
    ["Rated life", p.rated_life_kg === null ? "Not set" : kg(p.rated_life_kg)],
    ["Remaining life", p.remaining_life_kg === null ? "—" : `${kg(p.remaining_life_kg)} (${p.life_used_percent}% used)`],
    ["Average recovery", p.average_recovery_percent === null ? "—" : `${p.average_recovery_percent}%`],
    ["Recovery trend", p.recent_recovery_percent === null ? "Not enough runs" : `${p.previous_recovery_percent}% → ${p.recent_recovery_percent}% (${p.recovery_trend ?? "—"})`],
    ["Average extrusion speed", p.average_extrusion_speed === null ? "—" : String(p.average_extrusion_speed)],
    ["Next nitriding", day(p.next_nitriding_due_date)],
  ];
  return <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">{rows.map(([k, val]) => <div key={k} className="flex min-w-0 justify-between gap-3 border-b border-slate-100 py-1">
    <dt className="text-slate-500">{k}</dt><dd className="min-w-0 break-words text-right font-semibold">{val}</dd></div>)}</dl>;
}
