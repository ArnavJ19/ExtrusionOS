"use client";
import { useState } from "react";
import { CADENCE_LABEL, ROLE_LABEL } from "@/lib/documents/presentation";
import { Feedback, input, solid, useDocument } from "./controls";

export function RoleBoxes({ name, chosen, legend }: { name: string; chosen: string[]; legend: string }) {
  return <fieldset><legend className="text-sm font-semibold">{legend}</legend><div className="mt-1 flex flex-wrap gap-x-4">{Object.entries(ROLE_LABEL).map(([r, l]) => <label key={r} className="inline-flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" name={name} value={r} defaultChecked={chosen.includes(r)} className="h-5 w-5" />{l}</label>)}</div></fieldset>;
}
export function ScheduleForm({ reports, today }: { reports: { code: string; title: string }[]; today: string }) {
  const { pending, error, done, run } = useDocument(), [cadence, setCadence] = useState("daily");
  return <form className="grid gap-3 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const form = e.currentTarget, f = new FormData(form); run("schedule_save", { code: String(f.get("code")).split(" ")[0], cadence, recipient_roles: f.getAll("roles"), ...(cadence === "custom" ? { every_days: Number(f.get("every_days")) } : {}), ...(f.get("next") ? { next_run_on: f.get("next") } : {}) }, () => { form.reset(); setCadence("daily"); return "Scheduled."; }); }}>
    <label className="text-sm font-semibold sm:col-span-2">Report<input name="code" list="schedule-reports" required pattern="[A-Z]{2,3}-[0-9]{2}.*" placeholder="Type a code or title" className={`${input} mt-1`} /><datalist id="schedule-reports">{reports.map(r => <option key={r.code} value={`${r.code} ${r.title}`} />)}</datalist></label>
    <label className="text-sm font-semibold">How often<select value={cadence} onChange={e => setCadence(e.target.value)} className={`${input} mt-1`}>{Object.entries(CADENCE_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
    {cadence === "custom" ? <label className="text-sm font-semibold">Every how many days<input name="every_days" type="number" min={2} max={366} required className={`${input} mt-1`} /></label> : null}
    <label className="text-sm font-semibold">First run (optional)<input name="next" type="date" min={today} className={`${input} mt-1`} /></label>
    <div className="sm:col-span-2"><RoleBoxes name="roles" chosen={[]} legend="Tell these roles in the app when it is ready" /></div><div className="space-y-2 sm:col-span-2"><p className="text-sm text-neutral-700">Someone who may not open the report is not told about it.</p><Feedback error={error} done={done} /><button disabled={pending} className={solid}>{pending ? "Saving…" : "Schedule report"}</button></div></form>;
}
