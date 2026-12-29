"use client";

import { ShowMore } from "@/components/ui/show-more";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { autopilotAction } from "@/lib/actions/autopilot";
import { ASSET_STAGES, formatRatio, optionalReading, type AssetEnergyRow } from "@/lib/press/asset-performance";
import { fmtKg } from "@/lib/press/types";
import { Button } from "@/components/ui/button";

type MeterData = { machines: { id: string; name: string; kind: string; shifts: string[] }[]; rows: AssetEnergyRow[] };

export function AssetEnergy({ today, canWrite }: { today: string; canWrite: boolean }) {
  const [day, setDay] = useState(today);
  const [machine, setMachine] = useState("");
  const [stage, setStage] = useState<keyof typeof ASSET_STAGES>("melting");
  const [fuel, setFuel] = useState<"electricity" | "natural_gas">("electricity");
  const [view, setView] = useState<MeterData | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<string | null>(null);
  const dayRef = useRef(day);

  const load = useCallback(async () => {
    if (!day) return;
    const result = await autopilotAction("fs_asset_performance", "energy", { day });
    if (dayRef.current !== day) return;
    setError(result.success ? "" : result.error);
    setView(result.success ? result.data as MeterData : null);
  }, [day]);
  useEffect(() => { void load(); }, [load]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const shift = String(form.get("shift_name") ?? "");
    const reference = String(form.get("throughput_reference") ?? "").trim();
    const factorSource = String(form.get("factor_source") ?? "").trim();
    request.current ??= crypto.randomUUID();
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await autopilotAction("fs_asset_performance", "energy.save", {
        id: request.current, machine_id: machine, day, stage, energy_type: fuel,
        opening: optionalReading(form, "opening"), closing: optionalReading(form, "closing"), ...(shift ? { shift_name: shift } : {}),
        throughput_kg: optionalReading(form, "throughput_kg"), ...(reference ? { throughput_reference: reference } : {}),
        factor: optionalReading(form, "factor"), ...(factorSource ? { factor_source: factorSource } : {}),
        gas_ncv_mj_sm3: optionalReading(form, "gas_ncv_mj_sm3"),
      });
      if (!result.success) { setError(result.error); return; }
      setMessage("Meter period saved.");
      request.current = null;
      setAdding(false);
      await load();
    } finally {
      setBusy(false);
    }
  }

  const selected = view?.machines?.find(row => row.id === machine);
  return <section id="asset-energy" aria-labelledby="asset-energy-heading" className="space-y-4 rounded-2xl border bg-white p-4 sm:p-5">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="max-w-3xl"><h2 id="asset-energy-heading" className="text-lg font-bold">Energy and gas per tonne</h2>
        <p className="text-sm text-slate-600">Daily and shift readings by asset and stage. CO₂ per tonne is an estimate based on the stated factor.</p></div>
      <label className="text-sm font-semibold">Meter day<input className="form-input" type="date" max={today} value={day} onChange={event => {
        dayRef.current = event.target.value; setDay(event.target.value); setView(null); setError(""); setMessage(""); setAdding(false); request.current = null;
      }} /></label>
    </div>
    {canWrite && view ? <Button type="button" variant="secondary" onClick={() => { setAdding(!adding); request.current = null; }}>
      {adding ? "Close meter form" : "Log asset meter"}
    </Button> : null}
    {adding ? <form onSubmit={save} className="space-y-3 rounded-xl bg-slate-50 p-3">
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <label className="text-sm font-semibold">Machine<select className="form-input" value={machine} required onChange={event => {
          const value = event.target.value;
          const kind = view?.machines.find(row => row.id === value)?.kind;
          setMachine(value); setStage(kind === "extrusion_press" ? "press" : kind === "aging_oven" ? "ageing" : "melting");
          if (kind === "extrusion_press") setFuel("natural_gas");
        }}><option value="">Choose machine</option>{view?.machines.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
        <label className="text-sm font-semibold">Stage<select className="form-input" value={stage} onChange={event => setStage(event.target.value as keyof typeof ASSET_STAGES)}>
          {Object.entries(ASSET_STAGES).filter(([value]) => selected?.kind === "extrusion_press" ? value === "press"
            : selected?.kind === "aging_oven" ? value === "ageing" || value === "homogenising" : value !== "press" && value !== "ageing")
            .map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="text-sm font-semibold">Period<select className="form-input" name="shift_name" key={machine}>
          <option value="">Whole day</option>{selected?.shifts.map(shift => <option key={shift}>{shift}</option>)}
        </select></label>
        <label className="text-sm font-semibold">Meter type<select className="form-input" value={fuel} onChange={event => setFuel(event.target.value as typeof fuel)}>
          {stage !== "press" ? <option value="electricity">Electricity (kWh)</option> : null}<option value="natural_gas">Natural gas (Sm³)</option>
        </select></label>
        <label className="text-sm font-semibold">Opening reading<input name="opening" className="form-input" type="number" min={0} step="0.001" required /></label>
        <label className="text-sm font-semibold">Closing reading<input name="closing" className="form-input" type="number" min={0} step="0.001" required /></label>
        {stage === "melting" || stage === "compressed_air" ? <>
          <label className="text-sm font-semibold">Weighed stage output (kg)<input name="throughput_kg" className="form-input" type="number" min={0} step="0.001" /></label>
          <label className="text-sm font-semibold">Output evidence reference<input name="throughput_reference" className="form-input" maxLength={160} /></label>
        </> : null}
        {fuel === "natural_gas" ? <label className="text-sm font-semibold">Supplier net calorific value (MJ/Sm³)<input name="gas_ncv_mj_sm3" className="form-input" type="number" min={0.01} max={100} step="any" /></label>
          : <>
            <label className="text-sm font-semibold">Published factor (kg CO₂/kWh)<input name="factor" className="form-input" type="number" min={0.000001} max={10} step="any" /></label>
            <label className="text-sm font-semibold">Factor source and year<input name="factor_source" className="form-input" maxLength={200} /></label>
          </>}
      </fieldset>
      {stage === "press" ? <p className="text-sm text-slate-600">Record press electricity in the shift meter register on this page.</p> : null}
      <Button disabled={busy}>{busy ? "Saving…" : "Save meter period"}</Button>
    </form> : null}
    {error ? <p role="alert" className="text-sm font-semibold text-rose-800">{error}</p> : null}
    {message ? <p role="status" className="text-sm font-semibold text-emerald-800">{message}</p> : null}
    {!day ? <p className="text-sm text-slate-600">Choose a meter day.</p>
      : !view && !error ? <p role="status" className="text-sm">Loading meter readings…</p>
      : view && !view.rows.length ? <p className="rounded-xl border border-dashed p-3 text-sm text-slate-600">No closed meter readings for this day.</p>
      : <ul className="grid gap-3 xl:grid-cols-2"><ShowMore as="li" noun="assets" initial={6}>{view?.rows.map(row => <li key={row.id} className="min-w-0 space-y-2 rounded-xl border p-3">
        <h3 className="font-bold">{row.machine} · {ASSET_STAGES[row.stage]}</h3>
        <p className="text-sm text-slate-600">{row.shift_name ?? "Whole day"} · {row.energy_type === "natural_gas" ? "Natural gas" : "Electricity"} · {formatRatio(row.consumption, ` ${row.unit}`)}</p>
        <dl className="grid gap-2 text-sm sm:grid-cols-3">
          <div><dt className="text-slate-600">Throughput</dt><dd className="font-semibold">{row.throughput_kg === null ? "Pending" : fmtKg(row.throughput_kg, 3)}</dd></div>
          <div><dt className="text-slate-600">Energy intensity</dt><dd className="font-semibold">{formatRatio(row.units_per_tonne, ` ${row.unit}/t`)}</dd></div>
          <div><dt className="text-slate-600">Estimated CO₂</dt><dd className="font-semibold">{formatRatio(row.estimated_kg_co2_per_tonne, " kg/t")}</dd></div>
        </dl>
        {row.throughput_source || row.factor_source ? <p className="text-xs text-slate-600 [overflow-wrap:anywhere]">{[row.throughput_source, row.factor_source].filter(Boolean).join(" · ")}</p> : null}
      </li>)}</ShowMore></ul>}
  </section>;
}
