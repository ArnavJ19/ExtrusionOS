import Link from "next/link";
import { roundHalfUp } from "@/lib/calculations/pcda/rounding";
import type { PressOption, PressRecommendation } from "@/lib/calculations/press-selection";

const limits: Record<PressOption["ram_limited_by"], string> = {
  surface: "Set by surface quality", temperature: "Held back by exit temperature", force: "Held back by tonnage", press: "Held back by top ram speed"
};

function Value({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><dt className="text-xs text-slate-600">{label}</dt><dd className="break-words font-bold tabular-nums text-slate-950">{value}</dd></div>;
}

/** Every press side by side with its calculated settings. The planner is free to choose any of them. */
export function PressRecommendationPanel({ result, chosen, onChoose, title = "Recommended press" }: {
  result: PressRecommendation; chosen?: string; onChoose?: (machineId: string) => void; title?: string;
}) {
  if (!result.ok) return <section aria-label={title} className="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950"><p className="font-bold">No press recommendation</p><p className="mt-1">{result.message}</p></section>;
  const best = result.options.find(o => o.machine_id === result.recommended);
  const assumed = [...new Set(result.options.flatMap(o => o.assumed))];
  return <section aria-label={title} className="space-y-3">
    <div>
      <h3 className="font-black text-slate-950">{best ? `${title}: ${best.machine_name}` : title}</h3>
      <p className="mt-1 text-sm text-slate-700">{result.reason}</p>
    </div>
    <div className="grid gap-3 lg:grid-cols-2">
      {result.options.map(o => <article key={o.machine_id} aria-label={`${o.machine_name} settings`} className={`min-w-0 rounded-2xl border bg-white p-4 ${o.machine_id === result.recommended ? "border-emerald-600" : "border-slate-200"}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-black text-slate-950">{o.machine_name}</h4>
          <span className={`rounded-full px-2.5 py-1 text-xs font-bold ${o.machine_id === result.recommended ? "bg-emerald-100 text-emerald-900" : o.suitable ? "bg-slate-100 text-slate-800" : "bg-rose-100 text-rose-900"}`}>
            {o.machine_id === result.recommended ? "Recommended" : o.suitable ? "Can run it" : "Not suitable"}</span>
        </div>
        <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
          <Value label="Ram speed" value={`${o.ram_speed_mm_s} mm/s`} />
          <Value label="Exit speed" value={`${o.exit_speed_m_min} m/min`} />
          <Value label="Force needed" value={`${o.force_ton} t (${o.load_percent}%)`} />
          <Value label="Billet" value={`${roundHalfUp(o.billet_diameter_mm / 25.4, 2)} in × ${o.billet_length_mm} mm`} />
          <Value label="Extrusion ratio" value={`${o.extrusion_ratio} (${o.cavities} ${o.cavities === 1 ? "cavity" : "cavities"})`} />
          <Value label="Pieces per push" value={`${o.pieces_per_push} × ${o.cut_length_m} m`} />
          <Value label="Good output" value={`${o.kg_per_hour} kg/hour`} />
          <Value label="Recovery" value={`${o.recovery_percent}%`} />
          <Value label={o.hours === null ? "Cycle per billet" : "Time for this job"} value={o.hours === null ? `${o.cycle_seconds} s` : `${o.hours} hours`} />
          <Value label="Billet / exit temperature" value={`${o.billet_temperature_c} / ${o.exit_temperature_c} °C`} />
          <Value label="Container / die" value={`${o.container_temperature_c} / ${o.die_temperature_c} °C`} />
          <Value label="Ram speed range" value={o.ram_speed_range} />
        </dl>
        <p className="mt-3 text-xs text-slate-600">{limits[o.ram_limited_by]}.</p>
        {[...o.blockers, ...o.cautions].length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
          {o.blockers.map(b => <li key={b} className="font-bold text-rose-800">{b}</li>)}{o.cautions.map(c => <li key={c} className="text-amber-900">{c}</li>)}
        </ul>}
        {onChoose && (chosen === o.machine_id ? <p className="mt-3 text-sm font-bold text-emerald-800">Chosen for this slot</p>
          : <button type="button" className="mt-3 min-h-11 rounded-xl border border-slate-300 px-4 text-sm font-bold text-slate-900 hover:bg-slate-50" onClick={() => onChoose(o.machine_id)}>Choose {o.machine_name}</button>)}
      </article>)}
    </div>
    {result.skipped.length > 0 && <p className="text-sm text-amber-900">Not compared: {result.skipped.join(", ")}. Enter its capacity and billet diameter in Machines.</p>}
    <details className="text-sm text-slate-700"><summary className="cursor-pointer font-bold">How this is worked out</summary>
      <p className="mt-2">Starting values calculated from the section weight, size, wall and alloy. The die trial and press readings decide the final recipe.</p>
      {assumed.length > 0 && <p className="mt-1">Typical figures are used for: {assumed.join(", ")}. Enter the press&apos;s own sizes under <Link className="font-bold underline" href="/production/billet-length">Billet length</Link> to replace the ones it lists.</p>}
    </details>
  </section>;
}
