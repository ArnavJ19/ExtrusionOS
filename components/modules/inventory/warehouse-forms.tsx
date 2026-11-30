"use client";

import { cloneElement, useActionState, useEffect, useId, useRef, useState, useSyncExternalStore, type ReactElement, type ReactNode } from "react";
import { QrCode } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import { stockWorkspaceAction } from "@/lib/actions/stock-workspace";
import type { WarehouseResult } from "@/lib/inventory/warehouse";

const fieldClass = "form-input min-h-11";
const buttonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl bg-charcoal px-4 py-2 text-sm font-bold text-white disabled:opacity-45";
const secondaryClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-bold text-slate-800";

const subscribe = () => () => {};

export function StockForm({ command, submit, children }: { command: string; submit: string; children?: ReactNode }) {
  const [state, action, pending] = useActionState(stockWorkspaceAction, null);
  const ready = useSyncExternalStore(subscribe, () => true, () => false);
  const attempt = useRef<{ input: string; id: string }>(null);
  return <form action={action} className="space-y-3" onSubmit={event => {
    const request = event.currentTarget.elements.namedItem("request");
    if (request instanceof HTMLInputElement) {
      const fields = new FormData(event.currentTarget);
      fields.delete("request");
      const input = JSON.stringify([...fields]);
      if (attempt.current?.input !== input) attempt.current = { input, id: crypto.randomUUID() };
      request.value = attempt.current.id;
    }
  }}>
    <input type="hidden" name="command" value={command} />
    <fieldset className="flex min-w-0 flex-wrap items-end gap-3" disabled={!ready || pending}>
      {children}<button className={buttonClass}>{pending ? "Saving…" : submit}</button>
    </fieldset>
    {state ? <p role={state.ok ? "status" : "alert"} className={`rounded-lg px-3 py-2 text-sm font-semibold ${state.ok ? "bg-emerald-50 text-emerald-900" : "bg-rose-50 text-rose-900"}`}>{state.message}</p> : null}
  </form>;
}

function Field({ label, children }: { label: string; children: ReactElement<{ id?: string }> }) {
  const id = useId();
  return <div className="grid min-w-0 flex-1 gap-1.5 text-sm font-semibold text-slate-700 sm:min-w-36">
    <label htmlFor={id}>{label}</label>{cloneElement(children, { id })}
  </div>;
}

function RackCamera({ onScan }: { onScan: (value: string) => void }) {
  const reactId = useId();
  const readerId = `stock-rack-camera-${reactId.replace(/[^a-zA-Z0-9-]/g, "")}`;
  const scan = useRef(onScan);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let reader: import("html5-qrcode").Html5QrcodeScanner | undefined;
    void import("html5-qrcode").then(({ Html5QrcodeScanner }) => {
      if (!active) return;
      reader = new Html5QrcodeScanner(readerId, { fps: 8, qrbox: { width: 180, height: 180 } }, false);
      reader.render(value => {
        if (value.startsWith("EOS-RACK:")) scan.current(value.slice("EOS-RACK:".length));
        else setError("Scan an ExtrusionOS rack label.");
      }, () => undefined);
    }).catch(() => {
      if (active) setError("Camera unavailable. Enter the rack code or use a handheld scanner.");
    });
    return () => {
      active = false;
      void reader?.clear().catch(() => undefined);
    };
  }, [readerId]);
  return <div className="max-w-xs space-y-2"><div id={readerId} />{error ? <p role="alert" className="text-sm text-rose-800">{error}</p> : null}</div>;
}

export function RackLabel({ name, code }: { name: string; code: string }) {
  return <details className="min-w-0 text-sm">
    <summary className="flex min-h-9 cursor-pointer items-center gap-2 font-semibold text-slate-700"><QrCode className="size-4" aria-hidden="true" /> Rack label</summary>
    <div className="w-fit space-y-1 rounded-xl border bg-white p-3 text-center">
      <QRCodeSVG value={`EOS-RACK:${code}`} size={100} title={`Rack ${code}`} />
      <p className="text-xs font-bold">{name}</p><p className="font-mono text-xs">{code}</p>
    </div>
  </details>;
}

export function RackMove({ batch, label, location }: { batch: string; label: string; location: string | null }) {
  const [camera, setCamera] = useState(false);
  const [rack, setRack] = useState("");
  function scanRack(value: string) {
    setRack(value.trim().replace(/^EOS-RACK:/, ""));
  }
  return <div className="mt-2 space-y-3">
    <StockForm command="move" submit="Record movement">
      <input name="batch" type="hidden" value={batch} /><input name="expected_location" type="hidden" value={location ?? ""} />
      <input name="request" type="hidden" />
      <Field label="Operation"><select name="operation" className={fieldClass}><option value="putaway">Put away</option><option value="pick">Pick to staging</option></select></Field>
      <Field label="Destination rack code"><input name="rack" className={fieldClass} value={rack} onChange={event => scanRack(event.target.value)} required maxLength={90} autoComplete="off" /></Field>
      <button type="button" className={secondaryClass} onClick={() => setCamera(open => !open)} aria-expanded={camera} aria-label={`Scan destination for ${label}`}><QrCode className="size-4" aria-hidden="true" />{camera ? "Close scanner" : "Scan rack"}</button>
    </StockForm>
    {camera ? <RackCamera onScan={value => { scanRack(value); setCamera(false); }} /> : null}
  </div>;
}

export function RackRegistration({ sites }: { sites: WarehouseResult["sites"] }) {
  return <StockForm command="rack" submit="Register rack">
    <Field label="Site"><select name="site" className={fieldClass} required defaultValue=""><option value="" disabled>Choose site</option>{sites.map(site => <option value={site.id} key={site.id}>{site.name}</option>)}</select></Field>
    <Field label="Rack code"><input name="code" className={fieldClass} required minLength={2} maxLength={30} placeholder="A-04" /></Field>
    <Field label="Rack name"><input name="name" className={fieldClass} required minLength={2} maxLength={80} placeholder="Rack A-04" /></Field>
  </StockForm>;
}

export function ScheduleRackCount({ racks, today }: { racks: WarehouseResult["racks"]; today: string }) {
  return <StockForm command="schedule" submit="Save count schedule">
    <Field label="Rack"><select name="rack" className={fieldClass} required defaultValue=""><option value="" disabled>Choose rack</option>{racks.map(rack => <option value={rack.id} key={rack.id}>{rack.name}</option>)}</select></Field>
    <Field label="Priority"><select name="priority" className={fieldClass}><option value="high_value">High value</option><option value="standard">Standard</option></select></Field>
    <Field label="Repeat every (days)"><input name="interval" type="number" className={fieldClass} required min={1} max={365} defaultValue={7} /></Field>
    <Field label="First count date"><input name="due" type="date" className={fieldClass} required defaultValue={today} /></Field>
  </StockForm>;
}

export function SignOpeningCount({ id, unit, includePieces }: { id: string; unit: string; includePieces: boolean }) {
  return <StockForm command="opening.sign" submit="Sign physical count">
    <input name="account" value={id} type="hidden" />
    <Field label={`Physically counted (${unit})`}><input name="quantity" type="number" step="0.001" min={0} className={fieldClass} required /></Field>
    {includePieces ? <Field label="Counted pieces"><input name="pieces" type="number" step="1" min={0} className={fieldClass} required /></Field> : null}
    <Field label="Count sheet or evidence"><input name="evidence" className={fieldClass} minLength={8} maxLength={240} required /></Field>
  </StockForm>;
}

export function MapBilletIdentity({ legacy }: { legacy: string }) {
  return <StockForm command="billet.map" submit="Link counted lot">
    <input name="legacy" value={legacy} type="hidden" />
    <Field label="Physical lot type"><select name="lot_kind" className={fieldClass}><option value="foundry">Cast heat</option><option value="purchased">Purchased billet</option></select></Field>
    <Field label="Physical lot number"><input name="lot_number" className={fieldClass} required maxLength={100} /></Field>
    <Field label="Reconciliation evidence"><input name="evidence" className={fieldClass} required minLength={10} maxLength={2000} /></Field>
  </StockForm>;
}

export function ConfirmTransferDocument({ id }: { id: string }) {
  return <StockForm command="transfer.document" submit="Confirm transfer document">
    <input type="hidden" name="transfer" value={id} />
    <Field label="Approved document type"><select name="type" className={fieldClass}><option value="delivery_challan">Delivery challan</option><option value="tax_invoice">Tax invoice</option></select></Field>
    <Field label="Document reference"><input name="reference" className={fieldClass} required maxLength={120} /></Field>
  </StockForm>;
}

export function ReturnCustomerProfile({ customer, jobs }: { customer: string; jobs: { id: string; label: string }[] }) {
  return <StockForm command="toll.return" submit="Record profile return">
    <input name="customer" value={customer} type="hidden" /><input name="request" type="hidden" />
    <Field label="Order job"><select name="job" className={fieldClass} required defaultValue=""><option value="" disabled>Choose job</option>{jobs.map(job => <option key={job.id} value={job.id}>{job.label}</option>)}</select></Field>
    <Field label="Weighed profile kg"><input name="quantity" className={fieldClass} type="number" min="0.001" step="0.001" required /></Field>
    <Field label="Job-work challan reference"><input name="reference" className={fieldClass} required maxLength={60} /></Field>
  </StockForm>;
}

export function ApproveConversionBilling({ dispatch }: { dispatch: string }) {
  return <StockForm command="toll.billing" submit="Approve conversion billing">
    <input name="dispatch" type="hidden" value={dispatch} />
    <Field label="Profile return challan"><input name="challan" className={fieldClass} maxLength={60} required /></Field>
    <Field label="Agreed statement number"><input name="statement" className={fieldClass} maxLength={60} required /></Field>
    <Field label="Approved service code"><input name="sac" className={fieldClass} pattern="[0-9]{6}" inputMode="numeric" required /></Field>
    <Field label="Approved GST %"><input name="gst" className={fieldClass} type="number" step="0.01" min={0} max={100} required /></Field>
    <Field label="Approval evidence"><input name="note" className={fieldClass} minLength={8} maxLength={240} required /></Field>
  </StockForm>;
}
