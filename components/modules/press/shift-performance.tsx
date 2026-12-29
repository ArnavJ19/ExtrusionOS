"use client";

import { ShowMore } from "@/components/ui/show-more";
import Link from "next/link";
import { useEffect, useState } from "react";
import { autopilotAction } from "@/lib/actions/autopilot";
import { ASSET_MANAGERS, formatRatio, pressReasonLabel, type PressPeriod, type PressShift } from "@/lib/press/asset-performance";
import { fmtClock, fmtKg, fmtNum } from "@/lib/press/types";
import { visibleInterval } from "@/lib/hooks/visible-interval";

export function PressPeriodMeasures({ period }: { period: PressPeriod }) {
  return <>
    <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      {([["Availability", period.availability], ["Performance", period.performance], ["Quality", period.quality], ["OEE", period.oee]] as const)
        .map(([label, value]) => <div className="rounded-xl bg-slate-50 px-3 py-2" key={label}>
          <dt className="text-xs font-medium text-slate-600">{label}</dt>
          <dd className="text-lg font-black tabular-nums">{formatRatio(value, "%")}</dd>
        </div>)}
    </dl>
    <p className="text-sm text-slate-700">{fmtNum(period.running_minutes, 1)} of {fmtNum(period.planned_minutes, 1)} planned min running · {period.weighed_pushes} of {period.pushes} pushes weighed
      {period.gross_kg !== null ? ` · ${fmtKg(period.good_kg, 3)} good / ${fmtKg(period.gross_kg, 3)} total` : ""}</p>
    {period.unclassified_minutes > 0 || period.missing_standard_minutes > 0 || period.conflicting_pushes > 0 ? <p className="text-sm font-semibold text-amber-900">
      {[
        period.unclassified_minutes > 0 && `${period.unclassified_minutes} min unclassified`,
        period.missing_standard_minutes > 0 && `${period.missing_standard_minutes} running min without one approved rate`,
        period.conflicting_pushes > 0 && `${period.conflicting_pushes} pushes outside recorded running time`,
      ].filter(Boolean).join(" · ")}
    </p> : null}
    <ul aria-label="Time by reason" className="flex flex-wrap gap-2">
      {Object.entries(period.reasons).map(([reason, minutes]) => <li key={reason} className={`rounded-full px-2.5 py-1 text-xs font-semibold ${reason === "running" ? "bg-emerald-50 text-emerald-900" : "bg-slate-100 text-slate-700"}`}>
        {pressReasonLabel(reason)} {fmtNum(minutes, 1)} min
      </li>)}
    </ul>
  </>;
}

export function ShiftPerformance({ today, role }: { today: string; role: string }) {
  const [day, setDay] = useState(today);
  const [result, setResult] = useState<{ rows: PressShift[]; error?: string } | null>(null);
  useEffect(() => {
    if (!day) return;
    let active = true;
    const load = async () => {
      const response = await autopilotAction("fs_press_execution", "shifts", { day });
      if (!active) return;
      setResult(response.success ? { rows: (response.data as { shifts: PressShift[] }).shifts ?? [] } : { rows: [], error: response.error });
    };
    void load();
    const stopPoll = visibleInterval(() => void load(), 30000);
    return () => { active = false; stopPoll(); };
  }, [day]);
  return <section id="shift-oee" aria-labelledby="shift-oee-heading" className="space-y-4 rounded-2xl border bg-white p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="max-w-3xl"><h2 id="shift-oee-heading" className="text-lg font-bold">Shift OEE</h2>
        <p className="text-sm text-slate-600">Elapsed planned time, recorded stoppages, approved profile and press rates, and weighed billet output.</p>
      </div>
      <label className="block text-sm font-semibold">Shift day<input className="form-input" type="date" value={day} max={today}
        onChange={event => { setDay(event.target.value); setResult(null); }} /></label>
    </div>
    <div className="flex flex-wrap gap-4 text-sm font-semibold underline">
      <Link href="/production/handover">Shift handover</Link>
      <Link href="/energy/press-meters">Energy per tonne</Link>
      <Link href="/production/maintenance">Press maintenance</Link>
    </div>
    {!day ? <p className="text-sm text-slate-600">Choose the day the shift started.</p>
      : result?.error ? <p role="alert" className="text-sm text-rose-800">{result.error}</p>
      : !result ? <p role="status" className="text-sm">Loading shift performance…</p>
      : !result.rows.length ? <p className="rounded-xl border border-dashed p-3 text-sm text-slate-600">No press shifts are configured for this day.</p>
      : <div className="grid gap-3 xl:grid-cols-2">
        <ShowMore as="div" noun="press shifts" initial={6}>{result.rows.map(row => <article key={`${row.machine_id}:${row.shift_name}`} className="min-w-0 space-y-3 rounded-xl border p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-bold">{ASSET_MANAGERS.includes(role) ? <Link className="underline" href={`/machines/${row.machine_id}#asset-performance`}>{row.machine}</Link> : row.machine} · {row.shift_name}</h3>
            <p className="text-sm text-slate-500">{fmtClock(row.starts_at)}–{fmtClock(row.ends_at)} IST</p>
          </div>
          <PressPeriodMeasures period={row} />
        </article>)}</ShowMore>
      </div>}
  </section>;
}
