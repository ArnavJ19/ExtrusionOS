"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { mesAction } from "@/lib/actions/mes";
import type { JobRecord, RecordGap } from "@/lib/production/job-record";
import { NUMERIC_SETTINGS, SETTING_LABEL, type DeviationAnalysis } from "@/lib/production/recipe-deviation";
import { DEVICE_KIND_LABEL, deviceHealth, type DeviceList } from "@/lib/workflow/mes";

const num = (v: number | null | undefined, unit = "") => v === null || v === undefined ? "—" : `${v.toLocaleString("en-IN", { maximumFractionDigits: 2 })}${unit}`;
const when = (v: string | null) => v ? new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "—";
const box = "rounded-3xl border border-slate-200 bg-white p-5";

function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  return <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-[minmax(0,14rem)_1fr]">
    {rows.map(([k, v]) => <div key={k} className="contents"><dt className="text-slate-500">{k}</dt><dd className="min-w-0 break-words font-semibold">{v}</dd></div>)}
  </dl>;
}

/** §21 execution record of one job, read from the evidence each step already writes. */
export function JobExecutionRecord({ record, gaps, unexplained }: { record: JobRecord; gaps: RecordGap[]; unexplained: number | null }) {
  const r = record;
  return <div className="space-y-4">
    {gaps.length ? <div role="alert" className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><b>Missing from the record</b>
      <ul className="mt-1 list-disc pl-5">{gaps.map((g) => <li key={g.element}><b>{g.element}:</b> {g.detail}</li>)}</ul></div>
      : <p className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-900">The record is complete for a {r.job.status.replaceAll("_", " ")} job.</p>}
    <section className={box}><h2 className="mb-2 font-bold">What was made</h2><Facts rows={[
      ["Order", r.order?.order_number ?? "—"], ["Order lines", r.lines.length ? r.lines.map((l) => `${num(l.actual_kg, " kg")} of ${num(l.planned_kg, " kg")}`).join(" · ") : "—"],
      ["Profile", r.profile ? `${r.profile.code ?? ""} ${r.profile.name ?? ""}`.trim() : "—"], ["Alloy / temper", r.profile ? `${r.profile.alloy ?? "—"} / ${r.profile.temper ?? "—"}` : "—"],
      ["Drawing revision", r.job.drawing_revision ?? (r.job.approved_drawing_revision_id ? "Approved revision linked" : "—")],
      ["Press / die", `${r.machine?.name ?? "—"} / ${r.die?.die_number ?? "—"}`], ["Shift / operator", `${r.job.shift ?? "—"} / ${r.job.operator_name ?? "—"}`]]} /></section>
    <section className={box}><h2 className="mb-2 font-bold">How it ran</h2><Facts rows={[
      ["Billets issued", `${r.billets.issued} (${num(r.billets.kg, " kg")})${r.billets.heats.length ? ` · heats ${r.billets.heats.join(", ")}` : ""}${r.billets.outsourced ? ` · ${r.billets.outsourced} outsourced` : ""}`],
      ["Pushes", `${r.pushes.count}${r.pushes.voided ? ` (${r.pushes.voided} voided)` : ""} · ${when(r.pushes.first_at)} to ${when(r.pushes.last_at)}`],
      ["Billet diameters", r.pushes.billet_diameters_mm.length ? r.pushes.billet_diameters_mm.map((d) => num(d, " mm")).join(", ") : "—"],
      ["Breakthrough pressure (avg)", num(r.measurements.breakthrough_bar_avg, " bar")], ["Ram speed (avg)", num(r.measurements.ram_speed_mm_s_avg, " mm/s")],
      ["Recipe in force", r.recipe.revision ? `Revision ${r.recipe.revision.revision}${r.recipe.revision.quench_requirement ? ` · quench: ${r.recipe.revision.quench_requirement}` : ""}` : "None"],
      ["Recorded conditions", r.recipe.actuals ? NUMERIC_SETTINGS.filter((k) => typeof r.recipe.actuals?.[k] === "number").map((k) => `${SETTING_LABEL[k]} ${r.recipe.actuals?.[k]}`).join(" · ") + (r.recipe.actuals.quench_type ? ` · quench ${String(r.recipe.actuals.quench_type)}` : "") : "Not recorded"],
      ["Downtime", `${num(r.downtime.minutes, " min")}${Object.keys(r.downtime.by_reason).length ? ` (${Object.entries(r.downtime.by_reason).map(([k, v]) => `${k.replaceAll("_", " ")} ${v} min`).join(", ")})` : ""}${r.downtime.open ? ` · ${r.downtime.open} open` : ""}`]]} /></section>
    <section className={box}><h2 className="mb-2 font-bold">Output, loss and quality</h2><Facts rows={[
      ["Billet input", num(r.output.input_billet_kg, " kg")], ["Produced", `${num(r.output.actual_kg, " kg")} · ${num(r.output.pieces, " pcs")} · ${num(r.output.meters, " m")}`],
      ["Rejected / rework", `${num(r.output.rejected_kg, " kg")} / ${num(r.output.rework_kg, " kg")}`],
      ["Scrap", `${num(r.scrap.recoverable_kg, " kg")} recoverable · ${num(r.scrap.irrecoverable_kg, " kg")} irrecoverable`],
      ["Not accounted for", unexplained === null ? "—" : num(unexplained, " kg")],
      ["Corrections", r.corrections.length ? r.corrections.map((c) => `${when(c.at)}: ${num(c.prior_kg, " kg")} → ${num(c.corrected_kg, " kg")} (${c.reason ?? "no reason"})`).join("; ") : "None"],
      ["Inspections", `${r.quality.inspections}${Object.keys(r.quality.statuses).length ? ` (${Object.entries(r.quality.statuses).map(([k, v]) => `${v} ${k}`).join(", ")})` : ""} · instrument tests ${r.quality.device_tests}`],
      ["Final QC", r.quality.final_qc.records ? `${num(r.quality.final_qc.accepted_kg, " kg")} accepted · ${num(r.quality.final_qc.rejected_kg, " kg")} rejected` : "Not recorded"],
      ["Rework decisions", r.rework.count ? `${r.rework.count} (${num(r.rework.approved_kg, " kg")} approved)` : "None"],
      ["Handed to", `${r.handoffs.finishing} finishing · ${r.handoffs.packaging} packing · ${r.handoffs.stock_batches} stock batches`]]} /></section>
    {r.status_history.length ? <section className={box}><h2 className="mb-2 font-bold">Status history</h2>
      <ol className="space-y-1 text-sm">{r.status_history.map((h, k) => <li key={k}>{when(h.at)} · {h.from ?? "—"} → {h.to ?? "—"}{h.reason ? ` · ${h.reason}` : ""}</li>)}</ol></section> : null}
  </div>;
}

/** §22 deviation of recorded actuals from the approved recipe. */
export function RecipeDeviationView({ analysis }: { analysis: DeviationAnalysis }) {
  const rev = analysis.revision;
  return <section className={`${box} space-y-3`}>
    <h2 className="font-bold">{rev ? `Approved revision ${rev.revision}` : "No approved revision"}</h2>
    {rev ? <p className="text-sm text-slate-600">Scope: {[rev.applies_alloy && `alloy ${rev.applies_alloy}`, rev.applies_temper && `temper ${rev.applies_temper}`,
      rev.applies_billet_diameter_mm && `billet ${rev.applies_billet_diameter_mm} mm`, rev.applies_die_id && "one die", rev.quench_requirement && `quench: ${rev.quench_requirement}`,
      rev.heat_treatment_requirement && `heat treatment: ${rev.heat_treatment_requirement}`].filter(Boolean).join(" · ") || "not set"} · {analysis.runs_on_revision} runs recorded</p> : null}
    {analysis.settings.length ? <div className="overflow-x-auto"><table className="w-full min-w-[40rem] text-left text-sm">
      <thead><tr className="text-xs uppercase text-slate-500"><th>Setting</th><th>Setpoint</th><th>Approved limits</th><th>Runs</th><th>Mean actual</th><th>Mean deviation</th><th>Outside limits</th></tr></thead>
      <tbody>{analysis.settings.map((s) => <tr key={s.key} className="border-t"><td>{s.label}</td><td>{num(s.setpoint)}</td>
        <td>{s.min === null ? "Not set" : `${s.min} – ${s.max}`}</td><td>{s.runs}</td><td>{num(s.mean_actual)}</td><td>{num(s.mean_deviation)}</td>
        <td className={s.outside ? "font-bold text-red-700" : ""}>{s.min === null ? "—" : s.outside}</td></tr>)}</tbody></table></div> : null}
    <ul className="list-disc space-y-1 pl-5 text-sm">{analysis.findings.map((x) => <li key={x}>{x}</li>)}</ul>
  </section>;
}

/** Draft revisions take a scope and approved limits; the database refuses limits without a source or around the setpoint. */
export function RecipeScopeForm({ revisionId, settings }: { revisionId: string; settings: Record<string, unknown> }) {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  const submit = (form: FormData) => start(async () => {
    const text = (k: string) => String(form.get(k) ?? "").trim();
    const limits: Record<string, { min: number; max: number }> = {};
    for (const key of NUMERIC_SETTINGS) {
      const lo = text(`${key}_min`), hi = text(`${key}_max`);
      if (lo || hi) {
        if (!lo || !hi) { setMessage(`${SETTING_LABEL[key]}: give both a minimum and a maximum, or neither.`); return; }
        limits[key] = { min: Number(lo), max: Number(hi) };
      }
    }
    const r = await mesAction({ command: "recipe.scope", revision_id: revisionId, applies_alloy: text("alloy") || undefined, applies_temper: text("temper") || undefined,
      applies_billet_diameter_mm: text("billet") ? Number(text("billet")) : null, quench_requirement: text("quench") || undefined,
      heat_treatment_requirement: text("heat") || undefined, limits, limits_source: text("source") || undefined });
    setMessage(r.success ? "Scope and limits saved on the draft." : r.error);
    if (r.success) router.refresh();
  });
  const field = "form-input";
  return <form action={submit} className={`${box} space-y-3`}>
    <h2 className="font-bold">Scope and approved limits for the draft</h2>
    <p className="text-sm text-slate-600">Enter limits only from an approved engineering specification or a validated trial, and name it. Leave a setting blank when no limit is approved.</p>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="text-sm"><span className="form-label">Alloy</span><input name="alloy" className={field} placeholder="6063" /></label>
      <label className="text-sm"><span className="form-label">Temper</span><input name="temper" className={field} placeholder="T5" /></label>
      <label className="text-sm"><span className="form-label">Billet diameter mm</span><input name="billet" type="number" step="0.1" className={field} /></label>
      <label className="text-sm sm:col-span-3"><span className="form-label">Quench requirement</span><input name="quench" className={field} /></label>
      <label className="text-sm sm:col-span-3"><span className="form-label">Heat treatment / ageing requirement</span><input name="heat" className={field} /></label>
    </div>
    <div className="overflow-x-auto"><table className="w-full min-w-[32rem] text-left text-sm"><thead><tr className="text-xs uppercase text-slate-500"><th>Setting</th><th>Setpoint</th><th>Minimum</th><th>Maximum</th></tr></thead>
      <tbody>{NUMERIC_SETTINGS.map((k) => <tr key={k} className="border-t"><td>{SETTING_LABEL[k]}</td><td>{typeof settings[k] === "number" ? String(settings[k]) : "—"}</td>
        <td><input aria-label={`${SETTING_LABEL[k]} minimum`} name={`${k}_min`} type="number" step="0.001" className={field} /></td>
        <td><input aria-label={`${SETTING_LABEL[k]} maximum`} name={`${k}_max`} type="number" step="0.001" className={field} /></td></tr>)}</tbody></table></div>
    <label className="block text-sm"><span className="form-label">Source of the limits</span><input name="source" className={field} placeholder="e.g. Die trial report DT-0912 rev B" /></label>
    <Button type="submit" disabled={busy}>{busy ? "Saving…" : "Save scope and limits"}</Button>
    {message ? <p role="status" className="text-sm font-semibold">{message}</p> : null}
  </form>;
}

const HEALTH_LABEL = { receiving: "Receiving", quiet: "No reading in the last hour", never_seen: "No reading yet", disabled: "Disabled" } as const;
const MODE_LABEL = { simulated: "Simulated — readings are not evidence", commissioned: "Commissioned", not_confirmed: "Not confirmed" } as const;

/** §23 connection health and simulated/commissioned status of every registered device. */
export function DeviceHealthPanel({ list }: { list: DeviceList }) {
  const [message, setMessage] = useState(""); const [busy, start] = useTransition(); const router = useRouter();
  const confirm = (id: string, form: FormData) => start(async () => {
    const r = await mesAction({ command: "device.mode", device_id: id, mode: String(form.get("mode")) as "simulated" | "commissioned", reference: String(form.get("reference") ?? "") });
    setMessage(r.success ? "Device status recorded." : r.error);
    if (r.success) router.refresh();
  });
  if (!list.devices.length) return <p className="text-sm text-slate-600">No devices are registered.</p>;
  return <section className={`${box} space-y-3`}>
    <h2 className="font-bold">Device health</h2>
    <p className="text-sm text-slate-600">ExtrusionOS only reads equipment. It does not control presses, furnaces or ovens, and it does not replace PLC interlocks or safety systems.</p>
    <div className="overflow-x-auto"><table className="w-full min-w-[48rem] text-left text-sm">
      <thead><tr className="text-xs uppercase text-slate-500"><th>Device</th><th>Status</th><th>Connection</th><th>Accepted / repeated / refused</th><th>Last refusal</th><th>Calibration</th></tr></thead>
      <tbody>{list.devices.map((d) => <tr key={d.id} className="border-t align-top">
        <td><b>{d.code}</b><br />{d.label}<br /><span className="text-slate-500">{DEVICE_KIND_LABEL[d.kind] ?? d.kind}</span></td>
        <td>{MODE_LABEL[d.mode]}{d.mode_reference ? <><br /><span className="text-slate-500">{d.mode_reference}</span></> : null}
          {list.can_manage ? <form action={(fd) => confirm(d.id, fd)} className="mt-2 flex flex-wrap gap-1">
            <select name="mode" aria-label={`${d.code} status`} className="form-input w-auto" defaultValue={d.mode === "simulated" ? "simulated" : "commissioned"}>
              <option value="commissioned">Commissioned</option><option value="simulated">Simulated</option></select>
            <input name="reference" aria-label={`${d.code} commissioning record`} className="form-input w-44" placeholder="Commissioning record" />
            <Button type="submit" disabled={busy}>Record</Button></form> : null}</td>
        <td>{HEALTH_LABEL[deviceHealth(d)]}<br /><span className="text-slate-500">{when(d.last_accepted_at)}</span></td>
        <td>{d.accepted_count} / {d.duplicate_count} / {d.rejected_count}</td>
        <td>{d.last_rejection ? <>{d.last_rejection}<br /><span className="text-slate-500">{when(d.last_rejected_at)}</span></> : "—"}</td>
        <td className={d.calibration_current ? "" : "font-bold text-red-700"}>{d.calibration_until ?? "Not required"}{d.calibration_current ? "" : " (expired)"}</td></tr>)}</tbody></table></div>
    {message ? <p role="status" className="text-sm font-semibold">{message}</p> : null}
  </section>;
}
