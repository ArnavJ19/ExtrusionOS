import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { ActionButton } from "@/components/modules/documents/controls";
import { Problem, card } from "@/components/modules/documents/parts";
import { ScheduleForm } from "@/components/modules/documents/schedule-form";
import { Badge } from "@/components/ui/badge";
import { CADENCE_LABEL, ROLE_LABEL, istToday, when } from "@/lib/documents/presentation";
import { readDocuments } from "@/lib/documents/server";
import type { ScheduleView } from "@/lib/documents/views";

export default async function SchedulesPage() {
  const read = await readDocuments<ScheduleView>("schedules");
  return <div className="space-y-6"><PageHeader density="compact" title="Scheduled reports" description="Reports the system creates by itself and announces in the app. They are not emailed." />
    {!read.ok ? <Problem>{read.error}</Problem> : <><ul className={`${card} divide-y divide-neutral-100`}>{read.data.items.map(s => <li key={s.id} className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm"><div className="min-w-0 space-y-1"><p className="flex flex-wrap items-center gap-2"><Link className="font-bold hover:underline" href={`/documents/reports/${s.code}`}>{s.code} {s.title}</Link><Badge value={s.error ? "failed" : s.active ? "active" : "inactive"} label={s.error ? "Last run failed" : s.active ? "On" : "Off"} />{!s.ready ? <Badge value="pending" label="Template not approved" /> : null}</p>
      <p>{s.cadence === "custom" ? `Every ${s.every_days} days` : CADENCE_LABEL[s.cadence]}{s.active ? `, next on ${when(s.next_run_on)}` : ""}. Last run: {when(s.last_run_at) || "never"}.</p><p className="text-neutral-700">Tells: {s.roles.length ? s.roles.map(r => ROLE_LABEL[r] ?? r).join(", ") : "nobody"}</p>{s.error ? <p className="font-semibold text-red-700">{s.error}</p> : null}</div>
      {read.data.can_edit ? <div className="flex flex-wrap gap-2"><ActionButton command="schedule_save" payload={{ id: s.id, run_now: true }} label="Run now" message="Started." /><ActionButton command="schedule_save" payload={{ id: s.id, active: !s.active }} label={s.active ? "Turn off" : "Turn on"} /></div> : null}</li>)}{!read.data.items.length ? <li className="p-6 text-sm text-neutral-700">No reports are scheduled.</li> : null}</ul>
      {read.data.can_edit ? <section aria-labelledby="h-add" className={`${card} space-y-3 p-4`}><h2 id="h-add" className="text-lg font-bold">Schedule another report</h2><ScheduleForm reports={read.data.reports} today={istToday()} /></section> : null}</>}
  </div>;
}
