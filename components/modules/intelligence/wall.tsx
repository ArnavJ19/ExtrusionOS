"use client";

// FS-36: the production-office wall. Large type for a TV; refreshes itself when pushes, jobs, plan slots or
// breakdowns change. Stoppages are shown in red.
// FS-59 / FS-60: a press with an open help call turns amber (who was called, for how long), and the days without a
// recordable incident run across the top; both refresh live with help calls and incidents.
import { useCallback, useEffect, useState } from "react";
import { floorCall } from "@/components/modules/floor/floor-kit";
import { minutesSince } from "@/lib/floor/shop-floor";
import { kgText } from "@/lib/intelligence/format";
import { Failure, Loading, useFsRead } from "./shared";
import { LiveRefresh } from "./live";

type Press = { machine_id: string; press: string; code: string | null; job: { id: string; job_number: string | null; profile_code: string | null; die_number: string | null; planned_kg: number | null } | null;
  shift: string | null; target_kg: number | null; output_kg: number | null; pushes: number | null; last_push_at: string | null; target_kg_per_hour: number | null; output_kg_per_hour: number | null;
  next: { job_number: string | null; die_number: string | null; starts_at: string } | null; stoppage: { since: string; issue: string | null } | null };

type FloorWall = { calls: { id: string; department: string; station: string; machine_id: string | null; status: string; raised_at: string }[]; days_since_incident: number | null; active_permits: number };
const DEPT: Record<string, string> = { maintenance: "Maintenance", die_shop: "Die shop", quality: "Quality", material: "Material" };

export function WallClient() {
  const [key, setKey] = useState(0);
  const d = useFsRead<{ as_of: string; presses: Press[]; basis: string }>("fs_wall", "board", {}, [key]);
  const [floor, setFloor] = useState<FloorWall | null>(null);
  const loadFloor = useCallback(async () => { const r = await floorCall<FloorWall>("wall"); if (r.success) setFloor(r.data); }, []);
  useEffect(() => { void loadFloor(); }, [loadFloor, key]);
  const callsFor = (machine: string) => (floor?.calls ?? []).filter(c => c.machine_id === machine);
  return <div className="space-y-4">
    {floor ? <p className="rounded-3xl bg-emerald-700 px-5 py-3 text-2xl font-black text-white">{floor.days_since_incident === null ? "No recordable incident logged" : `${floor.days_since_incident} days without a recordable incident`}
      {floor.active_permits ? <span className="ml-3 text-lg font-bold text-emerald-100">· {floor.active_permits} permit{floor.active_permits === 1 ? "" : "s"} to work open</span> : null}</p> : null}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <LiveRefresh name="wall" tables={["production_push_events", "production_jobs", "production_plan_slots", "breakdown_logs", "floor_help_calls", "safety_incidents"]} onChange={() => setKey(k => k + 1)} />
      {d.data ? <p className="text-xs text-neutral-500">{d.data.basis}</p> : null}
    </div>
    {d.loading && !d.data ? <Loading what="the presses" /> : d.error ? <Failure text={d.error} /> : d.data ? d.data.presses.length ? <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
      {d.data.presses.map(p => { const behind = p.target_kg_per_hour !== null && p.output_kg_per_hour !== null && p.output_kg_per_hour < p.target_kg_per_hour * 0.9;
        const calls = callsFor(p.machine_id);
        return <article key={p.machine_id} className={`min-w-0 rounded-3xl border-2 p-5 ${p.stoppage ? "border-rose-600 bg-rose-50" : calls.length ? "border-amber-500 bg-amber-50" : "border-neutral-200 bg-white"}`}>
          <h2 className="text-3xl font-black">{p.press}</h2>
          {calls.map(c => <p key={c.id} className="mt-2 rounded-xl bg-amber-500 px-3 py-1 text-xl font-black text-slate-950">{DEPT[c.department] ?? c.department} called · {minutesSince(c.raised_at)} min{c.status === "acknowledged" ? " · on the way" : ""}</p>)}
          {p.stoppage ? <p className="mt-2 text-2xl font-black text-rose-700">STOPPED since {new Date(p.stoppage.since).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}{p.stoppage.issue ? ` — ${p.stoppage.issue}` : ""}</p> : null}
          <p className="mt-2 text-xl">{p.job ? <><b>{p.job.job_number ?? "Job"}</b> · {p.job.profile_code ?? "—"} · die {p.job.die_number ?? "—"}</> : <span className="text-neutral-500">No job running</span>}</p>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div><p className="text-sm font-bold uppercase text-neutral-500">Now kg/h</p><p className={`text-4xl font-black tabular-nums ${behind ? "text-rose-700" : ""}`}>{p.output_kg_per_hour ?? "—"}</p></div>
            <div><p className="text-sm font-bold uppercase text-neutral-500">Target kg/h</p><p className="text-4xl font-black tabular-nums">{p.target_kg_per_hour ?? "—"}</p></div>
          </div>
          <p className="mt-2 text-base text-neutral-700">{p.shift ? `Shift ${p.shift}: ${kgText(p.output_kg)} of ${p.target_kg === null ? "no plan" : kgText(p.target_kg)} · ${p.pushes ?? 0} pushes` : "No shift running"}</p>
          <p className="mt-1 text-base">Next die: <b>{p.next?.die_number ?? "—"}</b>{p.next ? ` (${p.next.job_number ?? "job"} at ${new Date(p.next.starts_at).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })})` : ""}</p>
        </article>; })}
    </div> : <p className="text-lg">No active extrusion press is recorded.</p> : null}
  </div>;
}
