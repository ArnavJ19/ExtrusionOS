"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { changeFoundryHeatStatus, findFoundryChargeLots, runFoundryCommand } from "@/lib/actions/foundry-workstream";
import { CHEMISTRY_OPERATORS, HEAT_OPERATORS, QUALITY_REVIEWERS, hasFoundryRole, parseFoundryCsv, weight, type Specification } from "@/lib/foundry/workstream";
import { Choice, Facts, Field, FoundryActionForm, FoundryPanel, foundryNumber, foundryText, foundryTime, useFoundryFormReady } from "./workstream-controls";

type Heat = { id: string; batch_number: string; alloy: string; temper: string; furnace_number: string; status: string;
  charge_basis: string; billet_count: number; required_furnace_charge_kg: number; total_billet_weight_density_kg: number };
type ChargeLine = { label: string; kg: number; reference: string; lot_id: string; kind: "scrap" | "external"; reading_id?: string | null };
type Prediction = Record<string, { percent: number | null; covered_kg: number }>;
type Reviewed = { charged_kg: number; prediction: Prediction; lines: ChargeLine[]; fingerprint: string };
type Sheet = { charged_kg: number; predicted_chemistry: Prediction; weighed_lots: ChargeLine[] };
type Lot = { id: string; kind: "scrap" | "external"; label: string; available: number };
type Packet = { id: string; kind: string; instrument_code: string; packet_id: string; readings: { weight_kg?: number } };
type Cast = { good_billet_count: number; measured_good_weight_kg: number; measured_reject_kg: number | null; dross_kg: number; dross_lot_id: string | null;
  reject_scrap_lot_id: string | null; unexplained_kg: number | null; melt_loss_kg: number | null; tolerance_kg: number | null;
  recorded_by: string; weighing_reference: string | null };
type Sample = { id: string; result: string; sample_stage: string; capture_source: string; specification_id: string | null;
  spectrometer_reference: string | null; concession_reason: string | null; approved_by: string | null;
  tested_by: string; tested_at: string; element_results: Record<string, { percent: number; min: number; max: number; result: string }> | null };
type Run = { id: string; status: string; recipe_id: string; machine_id: string; loaded_kg: number; started_at: string;
  ended_at: string | null; loaded_by: string; review_note: string | null; evidence_reference: string };
type Observation = { id: string; run_id: string; temperature_c: number; source: string; observed_at: string };
type Treatment = { id: string; treatment: string; value: number; unit: string; reference: string };
type Option = readonly [string, string];
type DraftLine = { key: string; lot: string; kg: string; reference: string; reading: string };

const steps = [["degassing", "Degassing (minutes)"], ["fluxing", "Fluxing (kg)"], ["grain_refiner", "Grain refiner (kg)"],
  ["holding", "Holding temperature (°C)"], ["casting", "Casting speed (mm/min)"]] as const;
const labels: Record<string, string> = { planned: "Planned", melting: "Melting", cast: "Cast", homogenizing: "Homogenising", ready: "Released", issued: "Issued", cancelled: "Cancelled" };
const inputs = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3";
const timeLabel = (value: string) => new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

function ChargeEvidence({ lines, prediction, total }: { lines: ChargeLine[]; prediction: Prediction; total: number }) {
  return <div className="space-y-4">
    <Facts items={[["Total weighed in", weight(total)], ["Lots", lines.length],
      ["Scrap charged", weight(lines.filter(line => line.kind === "scrap").reduce((sum, line) => sum + line.kg, 0))]]} />
    <ul className="divide-y rounded-xl border border-slate-200 px-3 text-sm">
      {lines.map(line => <li key={line.lot_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <div><Link className="font-semibold text-slate-900 underline" href={`/foundry/${line.kind === "scrap" ? "scrap" : "external-sources"}/${line.lot_id}`}>{line.label}</Link>
          <p className="text-xs text-slate-600">{line.reading_id ? "Device" : "Manual"} · {line.reference}</p></div>
        <span className="font-bold">{weight(line.kg)}</span>
      </li>)}
    </ul>
    <h3 className="text-sm font-bold">Predicted chemistry</h3>
    {Object.keys(prediction).length ? <Facts items={Object.entries(prediction).map(([key, row]) =>
      [key, row.percent == null ? `Pending · ${weight(row.covered_kg)} analysed` : `${row.percent}%`])} />
      : <p className="text-sm text-slate-600">Record lot assays to calculate the weighted prediction.</p>}
  </div>;
}

function ChargeForm({ heat, lots, packets }: { heat: string; lots: Lot[]; packets: Packet[] }) {
  const router = useRouter();
  const ready = useFoundryFormReady();
  const [options, setOptions] = useState(lots);
  const [visible, setVisible] = useState(lots);
  const [lines, setLines] = useState<DraftLine[]>([{ key: "first", lot: "", kg: "", reference: "", reading: "" }]);
  const [review, setReview] = useState<{ public: Reviewed; lines: unknown[]; request: string }>();
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();

  function update(key: string, values: Partial<DraftLine>) {
    setLines(previous => previous.map(line => line.key === key ? { ...line, ...values } : line));
    setReview(undefined);
  }

  function save(post: boolean) {
    setMessage("");
    startTransition(async () => {
      const payload = review?.lines ?? lines.map(line => {
        const lot = options.find(option => option.id === line.lot);
        return { kind: lot?.kind, lot_id: lot?.id, kg: Number(line.kg), reference: line.reference.trim(), reading_id: line.reading || null };
      });
      const result = await runFoundryCommand("foundry_charge_sheet", {
        p_heat: heat, p_lines: payload,
        ...(post && review ? { p_request: review.request, p_fingerprint: review.public.fingerprint } : {})
      });
      if (!result.ok) { setMessage(result.error); return; }
      if (post) { router.refresh(); return; }
      setReview({ public: result.data as Reviewed, lines: payload, request: crypto.randomUUID() });
    });
  }

  return <div className="space-y-4">
    <form className="flex flex-wrap items-end gap-2" onSubmit={event => {
      event.preventDefault();
      startTransition(async () => {
        const result = await findFoundryChargeLots(query);
        if (!result.ok) { setMessage(result.error); return; }
        setMessage(result.data.length ? "" : "No available lots match.");
        setVisible(result.data);
        setOptions(previous => [...new Map([...previous, ...result.data].map(lot => [lot.id, lot])).values()]);
      });
    }}>
      <label className="min-w-48 flex-1 space-y-1"><span className="form-label">Find a charge lot</span>
        <input className="form-input" value={query} onChange={event => setQuery(event.target.value)} maxLength={80} /></label>
      <Button type="submit" variant="secondary" disabled={!ready || pending}>Find lots</Button>
    </form>
    <form method="post" className="space-y-3" onSubmit={event => { event.preventDefault(); save(false); }}>
      {lines.map((line, index) => <fieldset key={line.key} className="min-w-0 rounded-xl border border-slate-200 p-3">
        <legend className="px-1 text-sm font-bold">Charge line {index + 1}</legend>
        <div className={inputs}>
          <label className="min-w-0"><span className="form-label">Lot</span>
            <select aria-label="Lot" className="form-input" required value={line.lot} onChange={event => update(line.key, { lot: event.target.value })}>
              <option value="">Select lot</option>
              {[...new Map([...options.filter(lot => lot.id === line.lot), ...visible].map(lot => [lot.id, lot])).values()].map(lot =>
                <option key={lot.id} value={lot.id}>{lot.label} · {weight(lot.available)} available</option>)}
            </select></label>
          <label><span className="form-label">Weighed kg</span><input className="form-input" required type="number" min="0.001" step="0.001"
            readOnly={!!line.reading} value={line.kg} onChange={event => update(line.key, { kg: event.target.value })} /></label>
          <label><span className="form-label">Weighing reference</span><input className="form-input" required maxLength={100}
            readOnly={!!line.reading} value={line.reference} onChange={event => update(line.key, { reference: event.target.value })} /></label>
          {packets.length ? <label><span className="form-label">Scale reading</span><select aria-label="Scale reading" className="form-input" value={line.reading} onChange={event => {
            const packet = packets.find(item => item.id === event.target.value);
            update(line.key, { reading: event.target.value, kg: packet ? String(packet.readings.weight_kg) : "",
              reference: packet ? `${packet.instrument_code} / ${packet.packet_id}`.slice(0, 100) : "" });
          }}><option value="">Manual weight</option>
            {packets.map(packet => <option key={packet.id} value={packet.id}>{packet.instrument_code} · {packet.packet_id} · {weight(packet.readings.weight_kg)}</option>)}
          </select></label> : null}
        </div>
        {lines.length > 1 ? <button className="mt-2 text-sm font-semibold underline" type="button" onClick={() => {
          setLines(current => current.filter(item => item.key !== line.key)); setReview(undefined);
        }}>Remove line {index + 1}</button> : null}
      </fieldset>)}
      <div className="flex flex-wrap gap-2"><Button variant="secondary" type="button" disabled={!ready || lines.length >= 500} onClick={() => {
        setLines(current => [...current, { key: crypto.randomUUID(), lot: "", kg: "", reference: "", reading: "" }]); setReview(undefined);
      }}>Add charge line</Button><Button type="submit" disabled={!ready || pending}>Review weighed charge</Button></div>
    </form>
    {review ? <div className="space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/50 p-3">
      <ChargeEvidence lines={review.public.lines} prediction={review.public.prediction} total={review.public.charged_kg} />
      <Button type="button" disabled={pending} onClick={() => save(true)}>Post charge and start melting</Button>
    </div> : null}
    {message ? <p role="alert" className="text-sm font-semibold text-red-800">{message}</p> : null}
  </div>;
}

export function HeatWorkspace({ heat, actor, role, sheet, lots, packets, result, lossReview, specification, samples, runs, observations, recipes, machines, treatments }: {
  heat: Heat; actor: string; role: string; sheet: Sheet | null; lots: Lot[]; packets: Packet[]; result: Cast | null;
  lossReview: { documented_loss_kg: number; reason: string } | null;
  specification: Specification | null; samples: Sample[]; runs: Run[]; observations: Observation[]; recipes: Option[]; machines: Option[]; treatments: Treatment[];
}) {
  const operate = hasFoundryRole(role, HEAT_OPERATORS);
  const review = hasFoundryRole(role, QUALITY_REVIEWERS);
  const lab = hasFoundryRole(role, CHEMISTRY_OPERATORS);
  const latest = samples[0];
  const running = runs.find(run => run.status !== "rejected");
  const released = ["ready", "issued"].includes(heat.status);
  const canRelease = !!result?.good_billet_count && !!latest?.approved_by && latest.specification_id === specification?.id
    && (heat.charge_basis === "legacy" || (running?.status === "released" && (lossReview || Math.abs(result.unexplained_kg ?? Infinity) <= (result.tolerance_kg ?? -1))));
  const castStage = ["cast", "homogenizing"].includes(heat.status);
  const chemistryPackets = packets.filter(packet => packet.kind === "spectrometer");
  const sampleStages = heat.status === "melting" ? [["melt", "Melt"]] as const
    : [["cast", "Cast"], ["retest", "Retest"]] as const;

  return <div className="space-y-5">
    <Facts items={[["Furnace", heat.furnace_number], ["Alloy and temper", `${heat.alloy} · ${heat.temper}`],
      ["Planned billets", heat.billet_count], ["Heat status", labels[heat.status] ?? heat.status]]} />
    <FoundryPanel title="Weighed charge sheet">
      {sheet ? <ChargeEvidence lines={sheet.weighed_lots} prediction={sheet.predicted_chemistry} total={sheet.charged_kg} />
        : heat.charge_basis === "weighed" && heat.status === "planned" && operate
          ? <ChargeForm heat={heat.id} lots={lots} packets={packets.filter(packet => packet.kind === "platform_scale")} />
          : <p className="text-sm text-slate-600">{heat.charge_basis === "legacy" ? "Legacy single-source reservation. See the batch plan for its estimated charge." : "No charge sheet posted."}</p>}
      {operate && heat.status === "melting" ? <FoundryActionForm label="Mark casting complete" submit={() => changeFoundryHeatStatus(heat.id, "cast")} /> : null}
    </FoundryPanel>
    <FoundryPanel title="Cast yield and metal balance">
      {result ? <>
        <Facts items={[["Good billets", weight(result.measured_good_weight_kg)], ["Reject billets", weight(result.measured_reject_kg)],
          ["Dross", weight(result.dross_kg)], ["Documented melt loss", weight(lossReview?.documented_loss_kg ?? result.melt_loss_kg)],
          ["Unexplained at posting", weight(result.unexplained_kg)], ["Approved tolerance", weight(result.tolerance_kg)],
          ["Weighing evidence", result.weighing_reference ?? "Legacy record"], ["Good billet count", result.good_billet_count]]} />
        <div className="flex flex-wrap gap-4 text-sm font-semibold underline">
          {result.reject_scrap_lot_id ? <Link href={`/foundry/scrap/${result.reject_scrap_lot_id}`}>Open casting reject bin</Link> : null}
          {result.dross_lot_id ? <Link href={`/foundry/scrap/${result.dross_lot_id}`}>Open dross bin</Link> : null}
        </div>
        {lossReview ? <p className="text-sm">Independent loss review · {lossReview.reason}</p> : null}
        {!released && review && actor !== result.recorded_by && result.tolerance_kg != null && !lossReview
          && Math.abs(result.unexplained_kg ?? 0) > result.tolerance_kg ? <FoundryActionForm label="Approve documented loss correction" submit={form =>
            runFoundryCommand("review_foundry_cast_loss", { p_heat: heat.id, p_loss: foundryNumber(form, "kg"), p_reason: foundryText(form, "reason") })}>
          <div className={inputs}><Field name="kg" label="Verified loss kg" type="number" min={0} step="0.001" />
            <Field name="reason" label="Investigation evidence" /></div>
        </FoundryActionForm> : null}
      </> : castStage && operate ? <FoundryActionForm label="Post weighed cast result" submit={form => runFoundryCommand("record_measured_foundry_cast", {
        p_heat: heat.id, p_good: foundryNumber(form, "good"), p_good_kg: foundryNumber(form, "good_kg"),
        p_reject_kg: foundryNumber(form, "reject"), p_dross: foundryNumber(form, "dross"), p_loss: foundryNumber(form, "loss"),
        p_reason: foundryText(form, "reason"), p_reference: foundryText(form, "reference")
      })}>
        <div className={inputs}><Field name="good" label="Good billet count" type="number" min={0} max={heat.billet_count} step="1" value={heat.billet_count} />
          <Field name="good_kg" label="Weighed good billets kg" type="number" min={0} step="0.001" />
          <Field name="reject" label="Weighed rejects kg" type="number" min={0} step="0.001" value={0} />
          <Field name="dross" label="Weighed dross kg" type="number" min={0} step="0.001" value={0} />
          <Field name="loss" label="Documented melt loss kg" type="number" min={0} step="0.001" value={0} />
          <Field name="reference" label="Cast weighing reference" />
          <Field name="reason" label="Reject reason" required={false} /></div>
      </FoundryActionForm> : <p className="text-sm text-slate-600">Cast results appear after casting is complete.</p>}
    </FoundryPanel>
    <FoundryPanel title="Chemistry and quality decision">
      {specification ? <p className="text-sm font-semibold">{specification.alloy} revision {specification.revision} · {specification.standard_reference}</p>
        : <p className="text-sm text-amber-900">Quality approval required for the alloy specification. <Link href="/foundry/specifications" className="underline">Open alloy specifications</Link></p>}
      {latest ? <>
        <Facts items={[["Latest result", latest.result.toUpperCase()], ["Sample", latest.sample_stage],
          ["Source", latest.capture_source.replaceAll("_", " ")], ["Quality decision", latest.approved_by ? latest.concession_reason ? "Concession signed" : "Approved" : "Awaiting approval"]]} />
        {latest.element_results ? <div className="flex flex-wrap gap-2">
          {Object.entries(latest.element_results).map(([element, entry]) => <div key={element} className="rounded-lg border px-3 py-2 text-sm">
            <strong>{element} {entry.percent}%</strong><p>{entry.min}–{entry.max}% · {entry.result}</p></div>)}</div> : null}
        {latest.concession_reason ? <p className="text-sm">{latest.concession_reason}</p> : null}
        {review && latest.tested_by !== actor && !latest.approved_by && latest.result !== "fail" && latest.sample_stage !== "melt"
          && !!specification && latest.specification_id === specification.id ?
          <FoundryActionForm label={latest.result === "borderline" ? "Approve borderline concession" : "Approve passing sample"}
            submit={form => runFoundryCommand("review_foundry_sample", { p_test: latest.id, p_concession: foundryText(form, "reason") || null })}>
            {latest.result === "borderline" ? <Field name="reason" label="Concession reason" /> : null}
          </FoundryActionForm> : null}
        {samples.length > 1 ? <details><summary className="cursor-pointer text-sm font-semibold">Previous samples</summary>
          <ul className="mt-2 divide-y text-sm">{samples.slice(1).map(sample => <li key={sample.id} className="py-2">{timeLabel(sample.tested_at)} · {sample.sample_stage} · {sample.result.toUpperCase()} · {sample.capture_source.replaceAll("_", " ")}</li>)}</ul>
        </details> : null}
      </> : null}
      {lab && specification && !["planned", "cancelled", "issued"].includes(heat.status) ? <details open={!latest}>
        <summary className="cursor-pointer text-sm font-bold">Record chemistry sample</summary>
        <div className="mt-3">
          <FoundryActionForm label="Evaluate and save sample" submit={async form => {
            const stage = foundryText(form, "stage");
            const packet = foundryText(form, "packet");
            if (packet) return runFoundryCommand("record_instrument_foundry_sample", {
              p_heat: heat.id, p_spec: specification.id, p_stage: stage, p_event: packet, p_notes: foundryText(form, "note") });
            const file = form.get("file");
            const imported = file instanceof File && file.size > 0;
            if (imported && file.size > 16000) throw new Error("The sample file exceeds 16 KB.");
            const composition = imported ? parseFoundryCsv(await file.text(), "assay") : Object.fromEntries(
              Object.keys(specification.limits).map(element => {
                const value = foundryText(form, element);
                if (!value) throw new Error(`Enter the measured ${element} percentage.`);
                return [element, Number(value)];
              }));
            return runFoundryCommand("record_foundry_sample", { p_heat: heat.id, p_spec: specification.id, p_stage: stage,
              p_composition: composition, p_reference: foundryText(form, "reference") || (imported ? file.name.slice(0, 160) : ""),
              p_notes: foundryText(form, "note"), p_file: imported });
          }}>
            <div className={inputs}><Choice name="stage" label="Sample stage" options={sampleStages} value={sampleStages[0][0]} />
              {!!chemistryPackets.length && <Choice name="packet" label="Verified spectrometer packet" optional options={chemistryPackets.map(packet => [packet.id, `${packet.instrument_code} · ${packet.packet_id}`])} />}
              <label className="space-y-1"><span className="form-label">Spectrometer CSV (Element, Percent)</span><input className="form-input" type="file" name="file" accept=".csv,.tsv,text/plain" /></label>
              <Field name="reference" label="Sample or instrument reference" required={false} />
              <Field name="note" label="Sample note" required={false} />
              {Object.entries(specification.limits).map(([element, limits]) => <Field key={element} name={element}
                label={`${element} % (${limits.min}–${limits.max})`} type="number" step="any" min={0} max={100} required={false} />)}</div>
          </FoundryActionForm>
        </div>
      </details> : null}
    </FoundryPanel>
    <FoundryPanel title="Furnace treatment log">
      {treatments.length ? <ul className="divide-y rounded-xl border px-3 text-sm">{treatments.map(t =>
        <li key={t.id} className="py-2"><strong>{t.treatment.replaceAll("_", " ")} · {t.value} {t.unit}</strong> <span className="text-slate-600">· {t.reference}</span></li>)}</ul>
        : <p className="text-sm text-slate-600">No treatment observations recorded.</p>}
      {operate && ["melting", "cast", "homogenizing"].includes(heat.status) ? <FoundryActionForm label="Log furnace treatment" submit={form =>
        runFoundryCommand("log_foundry_treatment", { p_heat: heat.id, p_step: foundryText(form, "step"), p_value: foundryNumber(form, "value"),
          p_reference: foundryText(form, "reference") })}>
        <div className={inputs}><Choice name="step" label="Treatment" options={steps} />
          <Field name="value" label="Measured treatment value" type="number" min={0.001} step="0.001" />
          <Field name="reference" label="Treatment reference" /></div>
      </FoundryActionForm> : null}
    </FoundryPanel>
    <FoundryPanel title="Homogenising furnace">
      {runs.map(run => <div key={run.id} className="space-y-2 rounded-xl border border-slate-200 p-3">
        <Facts items={[["Run status", run.status], ["Load", weight(run.loaded_kg)], ["Started", timeLabel(run.started_at)], ["Ended", run.ended_at ? timeLabel(run.ended_at) : "Running"]]} />
        <p className="text-sm">{recipes.find(([id]) => id === run.recipe_id)?.[1] ?? "Linked recipe"} · {machines.find(([id]) => id === run.machine_id)?.[1] ?? "Linked furnace"} · {run.evidence_reference}</p>
        {run.review_note ? <p className="text-sm">Quality review · {run.review_note}</p> : null}
        {observations.filter(obs => obs.run_id === run.id).map(obs => <p key={obs.id} className="text-sm">{timeLabel(obs.observed_at)} · {obs.temperature_c} °C · {obs.source}</p>)}
      </div>)}
      {!running && castStage && !!result?.good_billet_count && operate ? <FoundryActionForm label="Load homogenising furnace" submit={form =>
        runFoundryCommand("load_foundry_homogenising", { p_heat: heat.id, p_recipe: foundryText(form, "recipe"), p_machine: foundryText(form, "machine"),
          p_time: foundryTime(form, "time"), p_reference: foundryText(form, "reference") })}>
        <div className={inputs}><Choice name="recipe" label="Approved homogenising recipe" options={recipes} />
          <Choice name="machine" label="Furnace" options={machines} /><Field name="time" label="Actual load time" type="datetime-local" />
          <Field name="reference" label="Load batch reference" /></div>
      </FoundryActionForm> : null}
      {running?.status === "running" && operate ? <>
        <FoundryActionForm label="Record manual temperature" submit={form => runFoundryCommand("observe_foundry_homogenising", {
          p_run: running.id, p_time: foundryTime(form, "time"), p_temp: foundryNumber(form, "temp"), p_reference: foundryText(form, "ref")
        })}><div className={inputs}><Field name="time" label="Observation time" type="datetime-local" /><Field name="temp" label="Temperature °C" type="number" min={0} step="0.01" />
          <Field name="ref" label="Temperature instrument reference" /></div></FoundryActionForm>
        <FoundryActionForm label="End furnace run" submit={form => runFoundryCommand("close_foundry_homogenising", {
          p_run: running.id, p_action: "end", p_time: foundryTime(form, "end"), p_note: ""
        })}><Field name="end" label="Actual unload time" type="datetime-local" /></FoundryActionForm>
      </> : null}
      {running?.status === "ended" && review && running.loaded_by !== actor ? <FoundryActionForm label="Record furnace decision" submit={form =>
        runFoundryCommand("close_foundry_homogenising", { p_run: running.id, p_action: foundryText(form, "decision"), p_time: null, p_note: foundryText(form, "reason") })}>
        <div className={inputs}><Choice name="decision" label="Quality decision" options={[["release", "Release"], ["reject", "Reject"]]} />
          <Field name="reason" label="Furnace decision evidence" /></div>
      </FoundryActionForm> : null}
      {!runs.length && !result ? <p className="text-sm text-slate-600">Record good cast billets before starting an oven load.</p> : null}
    </FoundryPanel>
    {operate && canRelease && castStage ? <FoundryActionForm label="Release heat to billet stock" submit={() => changeFoundryHeatStatus(heat.id, "ready")} /> : null}
  </div>;
}
