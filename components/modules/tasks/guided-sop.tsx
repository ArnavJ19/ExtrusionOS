"use client";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ScanField } from "@/components/modules/tasks/scan-field";
import { scanEvidence } from "@/lib/sop/scan";
import { guidedSopAction } from "@/lib/actions/guided-sop";
import { uploadSopDocument, uploadSopPhoto } from "@/lib/sop/evidence-upload";
import { SCAN_TARGETS, SOURCE_TYPES, STEP_KIND_LABEL, VERIFICATION_ROLES, planProblem, type ExecutionStep, type PlanLoad, type RunView, type StepKind } from "@/lib/workflow/guided-sop";

function useCommand() {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  return { busy, message, setMessage, send: (payload: object) => start(async () => { const r = await guidedSopAction(payload); setMessage(r.success ? "Recorded." : r.error); if (r.success) router.refresh(); }) };
}
const labelRole = (role: string) => role.replaceAll("_", " ");
const istTime = (value: string) => new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });

/** Changing the evidence kind keeps the step's modifiers (wait, condition, group). */
function withKind(s: ExecutionStep, kind: StepKind): ExecutionStep {
  const keep = { step_no: s.step_no, ...(s.wait_minutes !== undefined ? { wait_minutes: s.wait_minutes } : {}), ...(s.when ? { when: s.when } : {}), ...(s.group ? { group: s.group } : {}) };
  if (kind === "measurement") return { ...keep, kind, min: 0, max: 1, unit: "mm" };
  if (kind === "transaction") return { ...keep, kind, source_type: "production_job", states: ["completed"] };
  if (kind === "scan") return { ...keep, kind, scan_of: "die" };
  return { ...keep, kind };
}

export function ExecutionPlanEditor({ versionId, data, userId }: { versionId: string; data: PlanLoad; userId: string }) {
  const state = useCommand(); const p = data.plan;
  const [steps, setSteps] = useState<ExecutionStep[]>(p?.steps ?? data.instructions.map((_, n) => ({ step_no: n + 1, kind: "check" as const })));
  const [id] = useState(() => p?.id ?? crypto.randomUUID());
  const update = (n: number, next: ExecutionStep) => setSteps(previous => previous.map((s, i) => i === n ? next : s));
  const problem = planProblem(steps);
  const measurements = steps.filter(s => s.kind === "measurement");
  return <div className="space-y-4">
    <p className="text-sm text-slate-600">Configure the evidence for each instruction. Measurements inside the inclusive range continue; results outside it stop for independent rework review. High or urgent tasks and any out-of-range result require the elevated verification role. Steps run in order unless they share a parallel group; a waiting period counts from the previous step&apos;s evidence; a condition makes a step apply only when an earlier measurement is above or below a value.</p>
    {p?.status === "released" ? <p className="rounded-xl bg-emerald-50 p-3 text-sm">Released by {p.reviewer_name}. The execution rules are retained with this version.</p> : null}
    <form className="space-y-4" onSubmit={e => { e.preventDefault(); const d = new FormData(e.currentTarget); state.send({ command: "plan.save", version_id: versionId, id, steps, normal_role: d.get("normal") || null, elevated_role: d.get("elevated"), required_competency_id: d.get("competency") || null, ...(p ? { expected_revision: p.revision } : {}) }); }}>
      <fieldset disabled={state.busy || !data.can_manage || p?.status === "released"} className="space-y-4">
        {steps.map((s, n) => <div key={n} className="space-y-2 rounded-2xl border border-slate-200 p-4">
          <p className="font-semibold">{n + 1}. {data.instructions[n]?.text}</p>
          <label className="block text-sm">Required evidence<select className="form-input" value={s.kind} onChange={e => update(n, withKind(s, e.target.value as StepKind))}>
            {(Object.keys(STEP_KIND_LABEL) as StepKind[]).map(k => <option key={k} value={k}>{STEP_KIND_LABEL[k]}</option>)}</select></label>
          {s.kind === "measurement" ? <div className="grid gap-2 sm:grid-cols-4">
            <label className="text-sm">Minimum<input type="number" step="any" required className="form-input" value={s.min} onChange={e => update(n, { ...s, min: Number(e.target.value) })} /></label>
            <label className="text-sm">Maximum<input type="number" step="any" required className="form-input" value={s.max} onChange={e => update(n, { ...s, max: Number(e.target.value) })} /></label>
            <label className="text-sm">Unit<input required maxLength={20} className="form-input" value={s.unit} onChange={e => update(n, { ...s, unit: e.target.value })} /></label>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={s.instrument ?? false} onChange={e => update(n, { ...s, instrument: e.target.checked || undefined })} />Calibrated instrument required</label>
          </div> : s.kind === "transaction" ? <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-sm">Transaction type<select className="form-input" value={s.source_type} onChange={e => update(n, { ...s, source_type: e.target.value as typeof s.source_type })}>{SOURCE_TYPES.map(t => <option key={t} value={t}>{labelRole(t)}</option>)}</select></label>
            <label className="text-sm">Accepted states (comma separated)<input required className="form-input" value={s.states.join(",")} onChange={e => update(n, { ...s, states: e.target.value.split(",").map(v => v.trim()) })} /></label>
          </div> : s.kind === "scan" ? <label className="block text-sm">The scan identifies<select className="form-input" value={s.scan_of} onChange={e => update(n, { ...s, scan_of: e.target.value as typeof s.scan_of })}>{SCAN_TARGETS.map(t => <option key={t} value={t}>{t}</option>)}</select></label> : null}
          <details className="text-sm"><summary className="cursor-pointer font-semibold text-slate-700">Timing, condition and parallel work</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              <label>Wait after previous step (minutes)<input type="number" min={1} max={10080} step={1} className="form-input" value={s.wait_minutes ?? ""} disabled={n === 0}
                onChange={e => update(n, { ...s, wait_minutes: e.target.value === "" ? undefined : Number(e.target.value) })} /></label>
              <label>Parallel group (same name on neighbouring steps)<input className="form-input" maxLength={20} pattern="[a-z0-9]{1,20}" value={s.group ?? ""}
                onChange={e => update(n, { ...s, group: e.target.value === "" ? undefined : e.target.value.toLowerCase() })} /></label>
              <div className="space-y-1">
                <label className="block">Applies only when<select className="form-input" value={s.when?.step_no ?? ""} onChange={e => update(n, { ...s, when: e.target.value === "" ? undefined : { step_no: Number(e.target.value), op: s.when?.op ?? "gt", value: s.when?.value ?? 0 } })}>
                  <option value="">Always</option>{measurements.filter(m => m.step_no < s.step_no).map(m => <option key={m.step_no} value={m.step_no}>step {m.step_no} measurement</option>)}</select></label>
                {s.when ? <div className="flex gap-2"><select aria-label="Comparison" className="form-input" value={s.when.op} onChange={e => update(n, { ...s, when: { ...s.when!, op: e.target.value as "gt" | "lt" } })}><option value="gt">is above</option><option value="lt">is below</option></select>
                  <input aria-label="Threshold" type="number" step="any" className="form-input" value={s.when.value} onChange={e => update(n, { ...s, when: { ...s.when!, value: Number(e.target.value) } })} /></div> : null}
              </div>
            </div>
          </details>
        </div>)}
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm">Normal task verification<select name="normal" className="form-input" defaultValue={p?.normal_role ?? ""}><option value="">Performer may complete after evidence checks</option>{VERIFICATION_ROLES.map(r => <option key={r} value={r}>{labelRole(r)}</option>)}</select></label>
          <label className="text-sm">Elevated risk verification<select name="elevated" className="form-input" defaultValue={p?.elevated_role ?? "quality"}>{VERIFICATION_ROLES.map(r => <option key={r} value={r}>{labelRole(r)}</option>)}</select></label>
          <label className="text-sm">Performer qualification<select name="competency" className="form-input" defaultValue={p?.required_competency_id ?? ""}><option value="">No qualification required</option>{data.competencies.map(c => <option key={c.id} value={c.id}>{c.code} / {c.name}</option>)}</select></label>
        </div>
        {problem ? <p role="alert" className="text-sm font-semibold text-red-800">{problem}</p> : null}
        <Button disabled={!!problem}>Save execution plan</Button>
      </fieldset>
    </form>
    {p?.status === "draft" && data.can_manage ? <Button disabled={state.busy || p.author_id === userId} variant="secondary" onClick={() => state.send({ command: "plan.release", version_id: versionId, expected_revision: p.revision })}>{p.author_id === userId ? "Another reviewer must release this plan" : "Review and release execution rules"}</Button> : null}
    {state.message ? <p role="status" className="text-sm">{state.message}</p> : null}
  </div>;
}

type Step = RunView["steps"][number];
function evidenceText(s: Step) {
  const e = s.evidence; if (!e) return null;
  const extra = s.kind === "measurement" && e.value !== null ? ` / ${e.value} ${s.unit}${e.evidence_ref ? ` on ${e.evidence_ref}` : ""}`
    : s.kind === "scan" || s.kind === "signature" ? ` / ${e.evidence_ref ?? ""}` : s.kind === "photo" || s.kind === "document" ? " / file stored" : "";
  return `${e.note}${extra} / ${e.actor_name}`;
}

function StepForm({ step, taskId, view, companyId, reviewMode, performer, state }: {
  step: Step; taskId: string; view: RunView; companyId: string; reviewMode: boolean; performer: boolean; state: ReturnType<typeof useCommand>;
}) {
  const run = view.run!;
  const [requestId] = useState(() => crypto.randomUUID());
  const [scan, setScan] = useState("");
  const [uploading, setUploading] = useState(false);
  // The database enforces the wait; the screen re-checks when the mandatory waiting period ends so the step can be confirmed.
  const availableAt = step.available_at ? new Date(step.available_at).getTime() : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (availableAt === null || availableAt <= now) return;
    // setTimeout caps at about 24.8 days; a longer wait simply re-checks then.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(availableAt - now + 250, 2_000_000_000));
    return () => clearTimeout(timer);
  }, [availableAt, now]);
  const waiting = availableAt !== null && availableAt > now;
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    const base = { task_id: taskId, expected_revision: run.revision, id: requestId, step_no: step.step_no, note: d.get("note") };
    if (reviewMode) { state.send({ ...base, command: "step.retry" }); return; }
    const evidence: Record<string, unknown> = {};
    if (step.kind === "measurement") { evidence.value = Number(d.get("value")); if (step.instrument) evidence.instrument_id = d.get("instrument"); }
    if (step.kind === "transaction") evidence.source_id = d.get("source");
    if (step.kind === "signature") evidence.signature = d.get("signature");
    if (step.kind === "scan") { const s = scanEvidence(scan); if ("error" in s) { state.setMessage(s.error); return; } Object.assign(evidence, s); }
    if (step.kind === "photo" || step.kind === "document") {
      const file = d.get("file");
      if (!(file instanceof File) || file.size === 0) { state.setMessage("Choose the file first."); return; }
      setUploading(true);
      try { evidence.evidence_path = step.kind === "photo" ? await uploadSopPhoto(companyId, run.id, file) : await uploadSopDocument(companyId, run.id, file); }
      catch (error) { state.setMessage(error instanceof Error ? error.message : "The file could not be uploaded."); return; }
      finally { setUploading(false); }
    }
    state.send({ ...base, command: "step.record", ...evidence });
  }
  return (
    <form className="space-y-3 rounded-2xl border border-slate-200 p-4" onSubmit={submit}>
      <h3 className="font-bold">{reviewMode ? `Independent rework decision for step ${step.step_no}` : `Record step ${step.step_no}`}</h3>
      {waiting && !reviewMode ? <p className="text-sm text-amber-900">Mandatory waiting period: this step can be recorded from {istTime(step.available_at!)}.</p> : null}
      {step.evidence?.outcome === "review" && performer && !reviewMode ? (
        <p className="text-sm text-amber-900">This result is outside the approved range. A different authorized employee must route rework before another measurement.</p>
      ) : (
        <fieldset disabled={state.busy || uploading} className="space-y-2">
          {!reviewMode && step.kind === "measurement" ? <>
            <label className="block text-sm">Actual measurement ({step.unit}); accepted {step.min} to {step.max}<input name="value" required type="number" step="any" className="form-input" /></label>
            {step.instrument ? <label className="block text-sm">Instrument used<select name="instrument" required className="form-input"><option value="">Select a calibrated instrument</option>{step.options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select>
              {step.options.length === 0 ? <span className="text-xs text-red-800">No active instrument has a passed, current calibration. Record a calibration check first.</span> : null}</label> : null}
          </> : null}
          {!reviewMode && step.kind === "transaction" ? <label className="block text-sm">Related {labelRole(step.source_type ?? "transaction")} reference ID<select name="source" required className="form-input"><option value="">Select a related transaction</option>{step.options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select><span className="text-xs text-slate-500">Accepted states: {step.states?.join(", ")}. The record and its relationship are verified again on completion.</span></label> : null}
          {!reviewMode && step.kind === "photo" ? <label className="block text-sm">Photograph<input name="file" type="file" accept="image/*" capture="environment" required className="form-input" /></label> : null}
          {!reviewMode && step.kind === "document" ? <label className="block text-sm">Document (PDF, photo, CSV or Excel, up to 10 MB)<input name="file" type="file" accept=".pdf,.csv,.xlsx,image/*" required className="form-input" /></label> : null}
          {!reviewMode && step.kind === "signature" ? <label className="block text-sm">Sign by typing your full name as registered<input name="signature" required minLength={2} maxLength={120} autoComplete="off" className="form-input" /></label> : null}
          {!reviewMode && step.kind === "scan" ? <ScanField label={`Scan the ${step.scan_of} label or type its code`} value={scan} setValue={setScan} /> : null}
          <label className="block text-sm">{reviewMode ? "Rework instruction" : "Observation"}<textarea name="note" required minLength={3} maxLength={500} className="form-input" /></label>
          <Button disabled={!!waiting && !reviewMode}>{uploading ? "Uploading…" : reviewMode ? "Route rework and allow a new measurement" : "Confirm step"}</Button>
        </fieldset>
      )}
    </form>
  );
}

export function GuidedExecution({ taskId, view, instructions, userId, role, companyId }: { taskId: string; view: RunView; instructions: { text: string; check?: string }[]; userId: string; role: string; companyId: string }) {
  const state = useCommand();
  const run = view.run;
  const [chosen, setChosen] = useState<number | null>(null);
  if (!run) return <div className="space-y-3"><p className="text-sm">Start the reviewed procedure for this task. Progress is retained after each confirmed step.</p>
    {view.required_competency ? <p className="text-sm">Requires the qualification {view.required_competency.name}.</p> : null}
    <Button disabled={state.busy || !view.can_start} onClick={() => state.send({ command: "run.start", task_id: taskId })}>Start guided work</Button>{!view.can_start ? <p className="text-sm">Only the assigned employee can start this procedure.</p> : null}{state.message ? <p role="status">{state.message}</p> : null}</div>;
  const allowed = view.allowed_steps.length ? view.allowed_steps : view.next_step ? [view.next_step] : [];
  const currentNo = chosen !== null && allowed.includes(chosen) ? chosen : allowed[0];
  const current = view.steps.find(s => s.step_no === currentNo);
  const performer = run.performer_id === userId && view.can_start;
  const reviewer = run.performer_id !== userId && (role === run.required_role || ["owner", "admin"].includes(role));
  const ready = view.task_status === "in_progress";
  const base = { task_id: taskId, expected_revision: run.revision };
  const reviewMode = current?.evidence?.outcome === "review" && reviewer;
  return (
    <div className="space-y-4">
      <p className="text-sm">Attempt {run.attempt} / {run.performer_name} / {run.status} / {run.elevated ? "Elevated risk" : "Normal risk"}{run.required_role ? ` / verification by ${labelRole(run.required_role)}` : ""}{view.required_competency ? ` / qualification ${view.required_competency.code}` : ""}</p>
      {view.can_start && run.status !== "completed" && (!ready || run.performer_id !== userId) ? (
        <div className="space-y-2 rounded-2xl bg-amber-50 p-4 text-sm">
          <p>{run.performer_id !== userId ? "This work was reassigned to you. Start a new attempt; the earlier employee's evidence remains in the history." : "Resume this task to recheck its start prerequisites before continuing."}</p>
          <Button disabled={state.busy} onClick={() => state.send({ command: "run.start", task_id: taskId })}>{run.performer_id !== userId ? "Start my assigned attempt" : "Resume guided work"}</Button>
        </div>
      ) : null}
      <ol className="space-y-2">
        {view.steps.map(s => (
          <li key={s.step_no} className={`rounded-2xl border p-3 text-sm ${s.skipped ? "border-slate-200 bg-slate-50 text-slate-500" : s.valid ? "border-emerald-200 bg-emerald-50" : allowed.includes(s.step_no) ? "border-orange bg-orange/5" : "border-slate-200"}`}>
            <p className="font-semibold">{s.step_no}. {instructions[s.step_no - 1]?.text}{s.group ? <span className="ml-2 text-xs font-normal">(parallel group {s.group})</span> : null}</p>
            {instructions[s.step_no - 1]?.check ? <p>Check: {instructions[s.step_no - 1].check}</p> : null}
            <p className="text-xs text-slate-600">{STEP_KIND_LABEL[s.kind]}{s.wait_minutes ? ` / wait ${s.wait_minutes} min after the previous step` : ""}{s.when ? ` / only when step ${s.when.step_no} is ${s.when.op === "gt" ? "above" : "below"} ${s.when.value}` : ""}</p>
            {s.skipped ? <p className="mt-1 text-xs">Not applicable: the condition was not met.</p> : s.evidence ? <p className="mt-1 text-xs">{s.valid ? "Confirmed" : s.evidence.outcome === "review" ? "Outside range: review required" : "Evidence required"}: {evidenceText(s)}{s.current_source_state ? ` / source now ${s.current_source_state}` : ""}</p> : null}
          </li>
        ))}
      </ol>
      {ready && current && run.status === "active" && (performer || reviewMode) ? <>
        {allowed.length > 1 ? <label className="block text-sm">These steps can be done in any order<select className="form-input" value={currentNo} onChange={e => setChosen(Number(e.target.value))}>{allowed.map(n => <option key={n} value={n}>{n}. {instructions[n - 1]?.text}</option>)}</select></label> : null}
        <StepForm key={`${current.step_no}:${run.revision}`} step={current} taskId={taskId} view={view} companyId={companyId} reviewMode={!!reviewMode} performer={performer} state={state} />
      </> : null}
      {ready && !current && run.status !== "completed" ? (
        <div className="space-y-3">
          {run.status === "review" ? reviewer ? (
            <form className="space-y-2" onSubmit={e => { e.preventDefault(); const d = new FormData(e.currentTarget); state.send({ ...base, command: "run.verify", note: d.get("note") }); }}>
              <label className="block text-sm">Independent verification finding<textarea name="note" required minLength={3} maxLength={500} className="form-input" /></label>
              <Button disabled={state.busy}>Verify evidence</Button>
            </form>
          ) : <p className="text-sm">Waiting for an independent {labelRole(run.required_role ?? "reviewer")}.</p> : performer ? (
            <div className="flex flex-wrap gap-2">{run.required_role && !run.verification_current ? <Button disabled={state.busy} onClick={() => state.send({ ...base, command: "run.submit" })}>Submit for verification</Button> : <Button disabled={state.busy} onClick={() => state.send({ ...base, command: "run.complete" })}>Complete task with current evidence</Button>}</div>
          ) : null}
        </div>
      ) : null}
      {ready && run.status === "review" && (performer || reviewer) ? (
        <form className="space-y-2 rounded-2xl border border-slate-200 p-4" onSubmit={e => { e.preventDefault(); const d = new FormData(e.currentTarget); state.send({ ...base, command: "run.return", note: d.get("note"), step_no: Number(d.get("step")) }); }}>
          <label className="block text-sm">First step to redo<select name="step" className="form-input" defaultValue={current?.step_no ?? 1}>{view.steps.map(s => <option key={s.step_no} value={s.step_no}>{s.step_no}. {instructions[s.step_no - 1]?.text}</option>)}</select></label>
          <p className="text-xs text-slate-600">This step and the steps after it need new evidence. Earlier observations remain in the history.</p>
          <label className="block text-sm">Correction or withdrawal reason<textarea name="note" required minLength={3} maxLength={500} className="form-input" /></label>
          <Button variant="secondary" disabled={state.busy}>{performer ? "Withdraw submission for correction" : "Return for correction"}</Button>
        </form>
      ) : null}
      {run.verified_by_name ? <p className="text-sm text-emerald-800">{run.verification_current ? "Verified" : "Earlier verification"} by {run.verified_by_name}: {run.verification_note}</p> : null}
      {view.verification_history.length ? <details className="text-sm"><summary className="cursor-pointer font-semibold">Verification history</summary><ul className="mt-2 space-y-1">{view.verification_history.map((h, n) => <li key={n}>{h.decision} at evidence revision {h.evidence_revision} / {h.actor_name}: {h.note}</li>)}</ul></details> : null}
      {state.message ? <p role="status" className="text-sm">{state.message}</p> : null}
    </div>
  );
}
