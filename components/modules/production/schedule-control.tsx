"use client";
import { ShowMore } from "@/components/ui/show-more";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { apsAction } from "@/lib/actions/aps";
import { roundHalfUp } from "@/lib/calculations/pcda/rounding";
import { MACHINE_TYPE_LABEL, loadBand, type ApsCommand, type Forecast, type ScheduleRequest } from "@/lib/workflow/aps";

const ist = (value: string | null | undefined) => value ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
/** The form asks for factory time, whatever time zone the browser is set to. */
const fromIst = (value: FormDataEntryValue | null) => new Date(`${String(value ?? "").slice(0, 16)}:00+05:30`);
const kg = (value: number) => `${value.toLocaleString("en-IN", { maximumFractionDigits: 1 })} kg`;

function useSend() {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  const send = (payload: ApsCommand, done = "Recorded.") => start(async () => { const r = await apsAction(payload); setMessage(r.success ? done : r.error); if (r.success) router.refresh(); });
  return { busy, message, send };
}

/** Owner/admin set the frozen horizon. Unset means no fence: nothing is assumed for the factory. */
export function FrozenHorizonForm({ forecast }: { forecast: Forecast }) {
  const s = useSend();
  return (
    <div className="space-y-2">
      <p className="text-sm">{forecast.frozen_horizon_hours === null ? "No frozen horizon is set. Scheduled slots can be changed by planners at any time."
        : `Frozen for the next ${forecast.frozen_horizon_hours} hours (until ${ist(forecast.frozen_until)}). Inside it a planner asks; a different manager approves. Managers' own changes are recorded.`}</p>
      {forecast.can_set_policy ? <form className="flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); const v = String(new FormData(e.currentTarget).get("hours") ?? "").trim();
        s.send({ command: "policy.set", frozen_horizon_hours: v === "" ? null : Number(v) }, "Frozen horizon saved."); }}>
        <label className="text-sm">Frozen horizon (hours, blank for none)<input name="hours" type="number" min={1} max={336} step={1} className="form-input" defaultValue={forecast.frozen_horizon_hours ?? ""} /></label>
        <Button disabled={s.busy}>Save</Button>
      </form> : null}
      {s.message ? <p role="status" className="text-sm">{s.message}</p> : null}
    </div>
  );
}

export function FrozenSlots({ forecast }: { forecast: Forecast }) {
  const s = useSend(); const [open, setOpen] = useState<string | null>(null);
  if (!forecast.frozen_slots.length && forecast.frozen_horizon_hours === null) return null;
  if (!forecast.frozen_slots.length) return <p className="text-sm text-slate-600">No frozen schedule or held press commitment needs a change.</p>;
  return (
    <div className="space-y-2">
      <ul className="space-y-2 text-sm"><ShowMore as="li" noun="fixed slots" initial={10}>{forecast.frozen_slots.map(slot => <li key={slot.id} className="rounded-xl border border-slate-200 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span><b>{slot.job_number ?? "Job"}</b> · {slot.machine_name ?? "Press"} · {ist(slot.planned_start_at)} to {ist(slot.planned_end_at)}{slot.capacity_kg !== null ? ` · ${kg(slot.capacity_kg)}` : ""}{slot.held_released ? <span className="block text-xs text-amber-900">Released press slot, job on hold</span> : null}</span>
          {slot.pending_request ? <span className="text-xs font-semibold text-amber-900">Request pending</span>
            : <button type="button" className="text-xs font-bold underline" onClick={() => setOpen(open === slot.id ? null : slot.id)}>{open === slot.id ? "Close" : "Request a change"}</button>}
        </div>
        {open === slot.id ? <form className="mt-2 grid gap-2 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const d = new FormData(e.currentTarget); const reason = String(d.get("reason") ?? "");
          if (d.get("kind") === "cancel") { s.send({ command: "request.create", slot_id: slot.id, kind: "cancel", reason }, "Request sent for approval."); return; }
          const start = fromIst(d.get("start")), end = fromIst(d.get("end"));
          if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return;
          s.send({ command: "request.create", slot_id: slot.id, kind: "move", planned_start_at: start.toISOString(), planned_end_at: end.toISOString(), reason }, "Request sent for approval."); }}>
          <label>Change<select name="kind" className="form-input"><option value="move">Move to a new time</option>{slot.held_released ? null : <option value="cancel">Cancel the slot</option>}</select></label>
          <label>Reason<input name="reason" required minLength={5} maxLength={500} className="form-input" /></label>
          <label>New start (IST)<input name="start" type="datetime-local" className="form-input" /></label>
          <label>New end (IST)<input name="end" type="datetime-local" className="form-input" /></label>
          <Button disabled={s.busy} className="sm:col-span-2">Send for manager approval</Button>
        </form> : null}
      </li>)}</ShowMore></ul>
      {s.message ? <p role="status" className="text-sm">{s.message}</p> : null}
    </div>
  );
}

export function RescheduleRequests({ rows, userId, canDecide }: { rows: ScheduleRequest[]; userId: string; canDecide: boolean }) {
  const s = useSend();
  if (!rows.length) return <p className="text-sm text-slate-600">No reschedule requests in the last 30 days.</p>;
  const describe = (r: ScheduleRequest) => r.kind === "cancel" ? "Cancel" : `Move to ${ist(String(r.proposed.planned_start_at))} to ${ist(String(r.proposed.planned_end_at))}`;
  return (
    <div className="space-y-2">
      <ul className="space-y-2 text-sm"><ShowMore as="li" noun="requests" initial={10}>{rows.map(r => <li key={r.id} className={`rounded-xl border p-3 ${r.status === "pending" ? "border-amber-300 bg-amber-50" : "border-slate-200"}`}>
        <p><b>{r.job_number ?? "Job"}</b> · {r.machine_name ?? "Press"} · {describe(r)} · <span className="font-semibold">{r.status.replaceAll("_", " ")}</span></p>
        <p className="text-xs text-slate-600">Was {ist(String(r.before_state.planned_start_at))}. Asked by {r.requested_by_name} on {ist(r.requested_at)}: {r.reason}</p>
        {r.decided_by_name || r.decision_note ? <p className="text-xs">{r.decided_by_name ? `${r.decided_by_name}: ` : ""}{r.decision_note}</p> : null}
        {r.status === "pending" && canDecide && r.requested_by !== userId ? <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault();
          const d = new FormData(e.currentTarget); const command = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "reject" ? "request.reject" : "request.approve";
          s.send({ command, id: r.id, note: String(d.get("note") ?? "") }, command === "request.approve" ? "Approved and applied." : "Rejected."); }}>
          <label className="grow">Decision note<input name="note" required minLength={3} maxLength={500} className="form-input" /></label>
          <Button disabled={s.busy} value="approve">Approve and apply</Button><Button disabled={s.busy} value="reject" variant="secondary">Reject</Button>
        </form> : null}
        {r.status === "pending" && r.requested_by === userId ? <button type="button" disabled={s.busy} className="mt-1 text-xs font-bold underline" onClick={() => s.send({ command: "request.withdraw", id: r.id }, "Withdrawn.")}>Withdraw my request</button> : null}
      </li>)}</ShowMore></ul>
      {s.message ? <p role="status" className="text-sm">{s.message}</p> : null}
    </div>
  );
}

export function CapacityForecast({ forecast }: { forecast: Forecast }) {
  const weeks = [...new Set(forecast.rows.map(r => r.week_start))];
  if (!forecast.rows.length) return <p className="text-sm text-slate-600">No active machine is recorded.</p>;
  return (
    <div className="space-y-4">{weeks.map(week => <div key={week} className="min-w-0 overflow-x-auto">
      <h3 className="mb-1 text-sm font-bold">Week of {new Date(`${week}T00:00:00+05:30`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}</h3>
      <table className="w-full min-w-[640px] text-left text-sm"><thead className="text-xs text-slate-500"><tr><th className="py-1">Resource</th><th>Recorded capacity</th><th>Scheduled</th><th>Planned, not scheduled</th><th>Load</th></tr></thead>
        <tbody><ShowMore as="tr" columns={5} noun="resources" initial={10}>{forecast.rows.filter(r => r.week_start === week).map(r => { const band = loadBand(r.utilisation); return <tr key={r.machine_id} className="border-t border-slate-100">
          <td className="py-1.5">{r.machine_name}<span className="block text-xs text-slate-500">{MACHINE_TYPE_LABEL[r.machine_type] ?? r.machine_type}{r.press_capacity_ton ? ` · ${r.press_capacity_ton} T` : ""}</span></td>
          <td>{r.measured ? kg(r.capacity_kg) : "Not recorded"}</td><td>{kg(r.scheduled_kg)}{r.unsized_slots ? <span className="block text-xs text-amber-900">{r.unsized_slots} slot(s) without kg</span> : null}</td>
          <td>{kg(r.unscheduled_kg)}</td>
          <td>{band === "not_measured" ? <span className="text-xs text-slate-500">No shift capacity recorded, so load is not measured</span>
            : <span className={band === "over" ? "font-bold text-red-800" : ""}>{roundHalfUp((r.utilisation ?? 0) * 100)} %{band === "over" ? " · over capacity" : ""}{r.bottleneck ? " · bottleneck" : ""}</span>}</td>
        </tr>; })}</ShowMore></tbody></table>
    </div>)}</div>
  );
}
