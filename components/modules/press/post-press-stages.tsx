"use client";

import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { autopilotAction } from "@/lib/actions/autopilot";
import { HARDNESS_ROLES, optionalReading, PRESS_ASSET_ROLES } from "@/lib/press/asset-performance";
import { fmtKg, fmtTime } from "@/lib/press/types";
import { Button } from "@/components/ui/button";

type Stage = "stretching" | "cutting";
type Data = {
  is_completed: boolean; press_kg: number; recipe_id: string | null;
  stages: { stage: Stage; input_kg: number; good_kg: number; loss_kg: number; reference: string; recorded_at: string }[];
  ageing: {
    id: string; batch_id: string; batch_number: string; status: string; machine_name: string; recipe_name: string;
    quantity_kg: number; accepted_kg: number | null; rejected_kg: number | null; retreat_kg: number | null;
    hardness: { observed_hw: number; required_min_hw: number; passed: boolean; instrument_reference: string } | null;
  }[];
};

export function PostPressStages({ jobId, role }: { jobId: string; role: string }) {
  const [view, setView] = useState<Data | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [hardnessFor, setHardnessFor] = useState("");
  const request = useRef<string | null>(null);
  const load = useCallback(async () => {
    const reply = await autopilotAction("fs_asset_performance", "stages", { job_id: jobId });
    if (reply.success && Array.isArray((reply.data as Data)?.stages)) setView(reply.data as Data);
    else if (!reply.success) setMessage({ error: true, text: reply.error });
  }, [jobId]);
  useEffect(() => { void load(); }, [load]);

  async function save(event: FormEvent<HTMLFormElement>, stage: Stage | null) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    request.current ??= crypto.randomUUID();
    const base = { job_id: jobId, id: request.current, reference: String(data.get("reference") ?? "").trim() };
    setBusy(true);
    try {
      const result = stage
        ? await autopilotAction("fs_asset_performance", "stage.save", { ...base, stage, good_kg: optionalReading(data, "good_kg") })
        : await autopilotAction("fs_asset_performance", "hardness.save", { ...base, input_id: hardnessFor, hardness_webster: optionalReading(data, "hardness_webster") });
      setMessage({ error: !result.success, text: result.success ? (stage ? "Stage output saved." : "Hardness check saved.") : result.error });
      if (result.success) { request.current = null; setHardnessFor(""); await load(); }
    } finally { setBusy(false); }
  }

  const stretch = view?.stages.find(row => row.stage === "stretching");
  const cut = view?.stages.find(row => row.stage === "cutting");
  const nextStage = stretch ? cut ? null : "cutting" : "stretching";
  const inputKg = nextStage === "cutting" ? stretch?.good_kg : view?.press_kg;
  const floorCanWrite = (PRESS_ASSET_ROLES as readonly string[]).includes(role);
  return <section id="post-press-stages" aria-labelledby="post-press-heading" className="space-y-4 rounded-2xl border bg-white p-4 sm:p-5">
    <div><h2 id="post-press-heading" className="text-lg font-bold">Stretching, cutting and ageing</h2>
      {view?.is_completed ? <p className="text-sm text-slate-600">Press output {fmtKg(view.press_kg, 3)}</p> : null}
    </div>
    {message ? <p role={message.error ? "alert" : "status"} className="text-sm font-semibold">{message.text}</p> : null}
    {!view && !message ? <p role="status" className="text-sm">Loading stage records…</p> : null}
    {view && !view.is_completed ? <p className="text-sm text-slate-600">Finish the press job to record its downstream weights.</p> : null}
    {view?.stages.length ? <ul className="grid gap-2 sm:grid-cols-2">{view.stages.map(row => <li key={row.stage} className="rounded-xl border p-3 text-sm">
      <h3 className="font-bold capitalize">{row.stage}</h3>
      <p>{fmtKg(row.good_kg, 3)} good · {fmtKg(row.loss_kg, 3)} loss · {fmtKg(row.input_kg, 3)} in</p>
      <p className="text-xs text-slate-600">{row.reference} · {fmtTime(row.recorded_at)}</p>
    </li>)}</ul> : null}
    {view?.is_completed && floorCanWrite && nextStage && (inputKg ?? 0) > 0 ? <form key={nextStage} className="grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-2" onSubmit={event => void save(event, nextStage)}>
      <p className="text-sm font-semibold capitalize sm:col-span-2">Record {nextStage}</p>
      <label className="text-sm font-semibold">Good output (kg)<input className="form-input" name="good_kg" type="number" min={0} max={inputKg} step="0.001" required /></label>
      <label className="text-sm font-semibold">Weighing reference<input className="form-input" name="reference" minLength={3} maxLength={120} required /></label>
      <div className="sm:col-span-2"><Button disabled={busy}>{busy ? "Saving…" : "Save stage output"}</Button></div>
    </form> : null}
    {view && (view.recipe_id || view.ageing.length) ? <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-3"><h3 className="font-bold">Ageing loads</h3>
        <Link href="/production/workflows/heat-treatment" className="text-sm font-semibold underline">Oven and recipe register</Link></div>
      {!view.ageing.length ? <p className="text-sm text-slate-600">Load the cut output using the approved ageing recipe.</p> : null}
      {view.ageing.map(row => <article key={row.id} className="space-y-2 rounded-xl border p-3 text-sm">
        <p><Link className="font-bold underline" href={`/tasks/specialist/treatment/${row.batch_id}`}>{row.batch_number}</Link> · {row.machine_name} · {row.recipe_name} · {row.status.replaceAll("_", " ")}</p>
        <p>{fmtKg(row.quantity_kg, 3)} loaded{row.accepted_kg !== null ? ` · ${fmtKg(row.accepted_kg, 3)} accepted · ${fmtKg(row.rejected_kg, 3)} rejected · ${fmtKg(row.retreat_kg, 3)} for retreatment` : ""}</p>
        <p className={row.hardness?.passed ? "font-semibold text-emerald-800" : "font-semibold text-amber-900"}>
          {row.hardness ? `${row.hardness.observed_hw} HW / ${row.hardness.required_min_hw} HW minimum · ${row.hardness.passed ? "Passed" : "Below minimum"} · ${row.hardness.instrument_reference}` : "Hardness pending"}
        </p>
        {HARDNESS_ROLES.includes(role) && ["ended", "interrupted"].includes(row.status) ? <button type="button" className="min-h-11 rounded-lg border px-3 font-bold"
          aria-expanded={hardnessFor === row.id} onClick={() => { setHardnessFor(hardnessFor === row.id ? "" : row.id); request.current = null; }}>
          Record Webster hardness
        </button> : null}
        {hardnessFor === row.id ? <form className="grid gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-2" onSubmit={event => void save(event, null)}>
          <label className="font-semibold">Hardness (HW)<input className="form-input" name="hardness_webster" type="number" min={0} max={20} step="0.01" required /></label>
          <label className="font-semibold">Instrument reference<input className="form-input" name="reference" minLength={3} maxLength={120} required /></label>
          <div className="sm:col-span-2"><Button disabled={busy}>{busy ? "Saving…" : "Save hardness check"}</Button></div>
        </form> : null}
      </article>)}
    </div> : null}
  </section>;
}
