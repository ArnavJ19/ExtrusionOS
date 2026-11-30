"use client";

import Link from "next/link";
import { useState } from "react";
import { runFoundryCommand } from "@/lib/actions/foundry-workstream";
import { COUNT_OPERATORS, INSTRUMENT_MANAGERS, QUALITY_REVIEWERS, hasFoundryRole, instrumentKinds, parseFoundryCsv, weight, type Specification } from "@/lib/foundry/workstream";
import { Choice, Facts, Field, FoundryActionForm, FoundryPanel, foundryNumber, foundryText } from "./workstream-controls";

const fields = "grid gap-3 sm:grid-cols-2 lg:grid-cols-3";
const metalForms = ["Raw charge metal", "Billets", "Work in progress", "Metal at finishers", "Finished metal", "Scrap", "Dross"];
const dateTime = (text: string) => new Date(text).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });

export function AlloySpecificationRegister({ rows, actor, role }: { rows: Specification[]; actor: string; role: string }) {
  const canReview = hasFoundryRole(role, QUALITY_REVIEWERS);
  return <>
    {canReview ? <FoundryPanel title="Propose an alloy revision">
      <FoundryActionForm label="Save draft specification" submit={form => runFoundryCommand("draft_foundry_alloy_spec", {
        p_alloy: foundryText(form, "alloy"), p_standard: foundryText(form, "standard"), p_limits: parseFoundryCsv(foundryText(form, "limits"), "limits")
      })}>
        <div className={fields}><Field name="alloy" label="Alloy grade" /><Field name="standard" label="Omalco standard or procedure reference" /></div>
        <label className="block"><span className="form-label">Element limits (Element, Min %, Max %, Review band %)</span>
          <textarea className="form-input" name="limits" required rows={4} maxLength={16000} placeholder="Element,Min,Max,Review band" /></label>
      </FoundryActionForm>
    </FoundryPanel> : null}
    <FoundryPanel title="Specification revisions">
      {rows.length ? <div className="space-y-3">{rows.map(row => <article key={row.id} className="space-y-2 rounded-xl border p-3">
        <h3 className="font-bold">{row.alloy} · Revision {row.revision} · {row.status}</h3><p className="text-sm">{row.standard_reference}</p>
        <div className="flex flex-wrap gap-2">{Object.entries(row.limits).map(([element, limit]) => <span key={element} className="rounded-lg bg-slate-100 px-2 py-1 text-sm">
          {element} {limit.min}–{limit.max}%{limit.review_band ? ` · review ±${limit.review_band}% at limits` : ""}</span>)}</div>
        {canReview && row.status === "draft" && row.created_by !== actor
          ? <FoundryActionForm label="Approve specification revision" submit={() => runFoundryCommand("approve_foundry_alloy_spec", { p_spec: row.id })} /> : null}
      </article>)}</div> : <p className="text-sm text-slate-600">No alloy revisions match this register.</p>}
    </FoundryPanel>
  </>;
}
type Movement = { id: string; movement: string; source_id: string | null; quantity_kg: number; balance_kg: number; posted_at: string; reference: string | null };
type YardCount = { id: string; weighed_kg: number; recorded_at: string; reference: string; instrument_event_id: string | null };
type ScalePacket = { id: string; instrument_code: string; packet_id: string; readings: { weight_kg: number } };

export function LotAssay({ id, kind, role, assay }: {
  id: string; kind: "scrap" | "external"; role: string;
  assay: { composition: Record<string, number>; certificate_reference: string } | null;
}) {
  return <FoundryPanel title="Lot analysis">
    {assay ? <><p className="text-sm">Certificate · {assay.certificate_reference}</p>
      <Facts items={Object.entries(assay.composition).map(([element, percent]) => [element, `${percent}%`])} /></>
      : <p className="text-sm text-slate-600">No lot certificate recorded.</p>}
    {hasFoundryRole(role, QUALITY_REVIEWERS) ? <FoundryActionForm label="Record lot assay" submit={form => runFoundryCommand("record_foundry_lot_assay", {
      p_kind: kind, p_lot: id, p_assay: parseFoundryCsv(foundryText(form, "elements"), "assay"), p_reference: foundryText(form, "reference")
    })}>
      <div className={fields}><Field name="reference" label="Lot certificate reference" />
        <label className="block"><span className="form-label">Measured elements (Element, Percent)</span>
          <textarea className="form-input" name="elements" required rows={3} maxLength={16000} /></label></div>
    </FoundryActionForm> : null}
  </FoundryPanel>;
}

export function ScrapBinRegister({ id, role, label, category, balance, movements, counts, packets }: {
  id: string; role: string; label: string | null; category: string | null; balance: number | null;
  movements: Movement[]; counts: YardCount[]; packets: ScalePacket[];
}) {
  const latest = counts[0];
  const knownProjection = latest ? movements.find(row => row.posted_at <= latest.recorded_at)?.balance_kg : undefined;
  const canCount = hasFoundryRole(role, [...COUNT_OPERATORS, "production"]);
  const [scale, setScale] = useState("");
  return <FoundryPanel title="Scrap bin ledger">
    <Facts items={[["Bin label", label || "Unlabelled"], ["Current lot balance", weight(balance)], ["Latest physical count", weight(latest?.weighed_kg)],
      ["Count variance at weighing", weight(latest && knownProjection != null ? latest.weighed_kg - knownProjection : null)]]} />
    {latest ? <p className="text-sm">{dateTime(latest.recorded_at)} · {latest.instrument_event_id ? "Device" : "Manual"} · {latest.reference}</p> : null}
    {canCount ? <FoundryActionForm label="Record bin weighing" submit={form => {
      const p_label = foundryText(form, "label");
      if (scale) return runFoundryCommand("record_instrument_scrap_count", { p_lot: id, p_label, p_event: scale });
      return runFoundryCommand("record_scrap_bin_count", { p_lot: id, p_label, p_kg: foundryNumber(form, "kg"), p_reference: foundryText(form, "reference") });
    }}><div className={fields}>
      <Field name="label" label="Bin label" value={label ?? ""} />
      {packets.length ? <label><span className="form-label">Platform scale packet</span>
        <select className="form-input" value={scale} onChange={event => setScale(event.target.value)}><option value="">Manual count</option>
          {packets.map(p => <option key={p.id} value={p.id}>{p.instrument_code} · {p.packet_id} · {weight(p.readings.weight_kg)}</option>)}</select></label> : null}
      {!scale ? <><Field name="kg" label="Physical weight kg" type="number" min={0} step="0.001" /><Field name="reference" label="Manual count or slip reference" /></> : null}
    </div></FoundryActionForm> : null}
    {canCount && role !== "production" && category === "dross" && (balance ?? 0) > 0 ? <FoundryActionForm label="Send dross to processor" submit={form =>
      runFoundryCommand("send_foundry_dross", { p_lot: id, p_request: crypto.randomUUID(), p_kg: foundryNumber(form, "kg"), p_challan: foundryText(form, "challan") })}>
      <div className={fields}><Field name="kg" label="Dross sent kg" type="number" min={0.001} step="0.001" max={balance ?? undefined} /><Field name="challan" label="Processor challan" /></div>
    </FoundryActionForm> : null}
    {movements.length ? <div className="overflow-x-auto"><table className="w-full whitespace-nowrap text-left text-sm">
      <thead className="bg-slate-50"><tr>{["Posting", "Reference", "Movement", "Balance", "Recorded"].map(column => <th className="px-3 py-2" key={column}>{column}</th>)}</tr></thead>
      <tbody>{movements.map(row => <tr key={row.id} className="border-b">
        <td className="px-3 py-2 font-semibold">{row.movement.replaceAll("_", " ")}</td>
        <td className="px-3 py-2">{row.source_id && ["remelt", "remelt_return"].includes(row.movement) ? <Link className="underline" href={`/foundry/${row.source_id}`}>Open heat</Link>
          : row.source_id && ["sale", "sale_return"].includes(row.movement) ? <Link className="underline" href={`/foundry/scrap-sales/${row.source_id}`}>Open sale</Link> : row.reference ?? "—"}</td>
        <td className="px-3 py-2">{weight(row.quantity_kg)}</td><td className="px-3 py-2">{weight(row.balance_kg)}</td><td className="px-3 py-2">{dateTime(row.posted_at)}</td>
      </tr>)}</tbody></table></div> : <p className="text-sm text-slate-600">No movements recorded for this bin.</p>}
  </FoundryPanel>;
}

type Device = { id: string; code: string; label: string; kind: keyof typeof instrumentKinds; enabled: boolean; calibration_until: string | null };
type InstrumentEvent = { id: string; kind: keyof typeof instrumentKinds; instrument_code: string; subject_kind: string;
  subject_id: string; packet_id: string; measured_at: string; readings: Record<string, unknown> };

export function InstrumentRegister({ devices, events, machines, role }: {
  devices: Device[]; events: InstrumentEvent[]; machines: [string, string][]; role: string;
}) {
  const [credential, setCredential] = useState<{ id: string; token: string }>();
  const [kind, setKind] = useState<keyof typeof instrumentKinds>("weighbridge");
  const needsMachine = ["press_plc", "oven", "energy_meter"].includes(kind);
  const canManage = hasFoundryRole(role, INSTRUMENT_MANAGERS);
  return <>
    {canManage ? <FoundryPanel title="Register or rotate an instrument">
      <FoundryActionForm label="Generate instrument credential" submit={async form => {
        const result = await runFoundryCommand("configure_foundry_instrument", { p_code: foundryText(form, "code"), p_label: foundryText(form, "label"),
          p_kind: kind, p_machine: foundryText(form, "machine") || null, p_calibration: foundryText(form, "calibration") || null });
        if (result.ok) setCredential(result.data as { id: string; token: string });
        return result;
      }}>
        <div className={fields}>
          <Field name="code" label="Instrument code" /><Field name="label" label="Instrument name and model" />
          <label><span className="form-label">Instrument type</span><select className="form-input" value={kind}
            onChange={event => setKind(event.target.value as keyof typeof instrumentKinds)}>
            {Object.entries(instrumentKinds).map(([key, caption]) => <option key={key} value={key}>{caption}</option>)}</select></label>
          {needsMachine ? <Choice name="machine" label="Machine" options={machines} /> : null}
          <Field name="calibration" label="Calibration valid until" type="date" required={["weighbridge", "platform_scale", "spectrometer", "oven"].includes(kind)} />
        </div>
      </FoundryActionForm>
      {credential ? <div className="space-y-2 rounded-xl bg-amber-50 p-3 text-sm">
        <p className="font-bold">Copy these credentials to the on-site agent. The token is shown once.</p>
        <p>Device ID <code className="break-all">{credential.id}</code></p><p>Token <code className="break-all">{credential.token}</code></p>
        <button className="font-bold underline" type="button" onClick={() => setCredential(undefined)}>Hide credential</button>
      </div> : null}
    </FoundryPanel> : null}
    <FoundryPanel title="Registered instruments">
      {devices.length ? <div className="grid gap-3 md:grid-cols-2">{devices.map(device => <article className="space-y-2 rounded-xl border p-3" key={device.id}>
        <h3 className="font-bold">{device.label}</h3><p className="text-sm">{device.code} · {instrumentKinds[device.kind]} · {device.enabled ? "Enabled" : "Disabled"}</p>
        {device.calibration_until ? <p className="text-sm">Calibration valid until {device.calibration_until}</p> : null}
        {canManage && device.enabled ? <FoundryActionForm label={`Disable ${device.code}`} submit={() =>
          runFoundryCommand("disable_foundry_instrument", { p_device: device.id })} /> : null}
      </article>)}</div> : <p className="text-sm text-slate-600">No instruments registered.</p>}
    </FoundryPanel>
    <FoundryPanel title="Verified instrument readings">
      {events.length ? <div className="space-y-2">{events.map(event => <article key={event.id} className="min-w-0 rounded-xl border p-3 text-sm">
        <strong>{event.instrument_code} · {instrumentKinds[event.kind]}</strong><p>{event.packet_id} · {dateTime(event.measured_at)}</p>
        <p className="mt-1 break-words">{Object.entries(event.readings).filter(([, value]) => typeof value !== "object")
          .map(([key, value]) => `${key.replaceAll("_", " ")} ${String(value)}`).join(" · ") || "Element percentages recorded"}</p>
        {event.subject_kind === "heat" || event.subject_kind === "scrap_bin" || event.subject_kind === "production_job" ?
          <Link className="font-semibold underline" href={event.subject_kind === "production_job" ? `/production/${event.subject_id}`
            : `/foundry/${event.subject_kind === "scrap_bin" ? "scrap/" : ""}${event.subject_id}`}>Open source record</Link> : null}
      </article>)}</div> : <p className="text-sm text-slate-600">No verified readings for this page.</p>}
    </FoundryPanel>
  </>;
}

type Count = { id: string; close_date: string; reference: string; counted_by: string; approved_by: string | null };
export function MetalCountControls({ from, to, actor, role, counts, policyStage }: {
  from: string; to: string; actor: string; role: string; counts: Count[]; policyStage: string;
}) {
  const approve = hasFoundryRole(role, ["owner", "admin", "factory_manager", "accounts"]);
  return <>
    {policyStage === "plant" && hasFoundryRole(role, COUNT_OPERATORS) ? <details className="rounded-xl border bg-white p-4">
      <summary className="cursor-pointer font-bold">Record a closing metal count</summary>
      <div className="mt-3"><FoundryActionForm label="Submit count for approval" submit={form => runFoundryCommand("record_metal_count_sheet", {
        p_day: foundryText(form, "day"), p_reference: foundryText(form, "ref"), p_kg: metalForms.map((_, index) => foundryNumber(form, `kg${index}`))
      })}><div className={fields}><Field name="day" label="Count date" type="date" value={to} /><Field name="ref" label="Signed count sheet reference" />
        {metalForms.map((caption, i) => <Field key={caption} name={`kg${i}`} label={`${caption} kg`} type="number" min={0} step="0.001" />)}</div>
      </FoundryActionForm></div></details> : null}
    {policyStage === "plant" && counts.length ? <FoundryPanel title="Count evidence">
      <div className="space-y-2">{counts.map(count => <article className="space-y-2 rounded-lg border p-3 text-sm" key={count.id}>
        <p><strong>{count.close_date}</strong> · {count.reference} · {count.approved_by ? "Approved" : "Waiting for independent approval"}</p>
        {approve && count.counted_by !== actor && !count.approved_by ? <FoundryActionForm label="Approve count sheet" submit={() =>
          runFoundryCommand("approve_metal_count_sheet", { p_sheet: count.id })} /> : null}
      </article>)}</div>
    </FoundryPanel> : null}
    {policyStage === "plant" && (approve || role === "production_manager") ? <FoundryActionForm label="Review period variance"
      submit={() => runFoundryCommand("review_metal_statement", { p_from: from, p_to: to })} /> : null}
    {policyStage === "finishing" && hasFoundryRole(role, ["owner", "admin", "factory_manager", "production_manager", "quality"]) ?
      <details className="rounded-xl border bg-white p-4"><summary className="cursor-pointer font-bold">Document coating gain or loss</summary>
        <div className="mt-3"><FoundryActionForm label="Record coating adjustment" submit={form => runFoundryCommand("record_metal_finishing_change", {
          p_finishing: foundryText(form, "job"), p_gain: foundryNumber(form, "gain"), p_reason: foundryText(form, "reason")
        })}><div className={fields}><Field name="job" label="Finishing job ID" /><Field name="gain" label="Coating gain (+) or loss (−) kg" type="number" step="0.001" />
          <Field name="reason" label="Coating weighing evidence" /></div></FoundryActionForm></div></details> : null}
    {hasFoundryRole(role, INSTRUMENT_MANAGERS) ? <details className="rounded-xl border bg-white p-4">
      <summary className="cursor-pointer font-bold">Approve {policyStage} tolerance</summary>
      <div className="mt-3"><FoundryActionForm label="Approve tolerance revision" submit={form => runFoundryCommand("approve_metal_balance_tolerance", {
        p_stage: policyStage, p_kg: foundryNumber(form, "kg"), p_percent: foundryNumber(form, "percent"), p_reference: foundryText(form, "ref")
      })}><div className={fields}><Field name="kg" label="Fixed kg limit" type="number" min={0} step="0.001" />
        <Field name="percent" label="Percent of input" type="number" min={0} max={100} step="0.0001" /><Field name="ref" label="Tolerance approval reference" /></div>
      <p className="text-sm text-slate-600">The larger of the fixed limit and percentage applies.</p></FoundryActionForm></div></details> : null}
  </>;
}
