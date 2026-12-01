"use client";

import { useActionState, useState } from "react";
import { buttonClass, inputClass, secondaryClass } from "../order-to-cash/ui";

type Action = (previous: string, data: FormData) => Promise<string>;

export function GateVisitForm({ action, dispatchNumber, plate }: { action: Action; dispatchNumber?: string; plate?: string }) {
  const [kind, setKind] = useState("vehicle");
  const [message, submit, busy] = useActionState(action, "");
  return <form action={submit} className="grid gap-3 sm:grid-cols-2">
    {dispatchNumber ? <><input type="hidden" name="kind" value="vehicle" /><p className="text-sm font-bold sm:col-span-2">Dispatch {dispatchNumber}</p></>
      : <label className="text-sm font-semibold">Arrival type<select name="kind" className={inputClass} value={kind} onChange={event => setKind(event.target.value)}>
        <option value="vehicle">Vehicle</option><option value="visitor">Visitor</option></select></label>}
    <label className="text-sm font-semibold">{kind === "vehicle" ? "Driver name" : "Visitor name"}
      <input className={inputClass} name="name" minLength={2} maxLength={100} required /></label>
    <label className="text-sm font-semibold">Purpose<input className={inputClass} name="purpose" minLength={5} maxLength={200} required /></label>
    {kind === "vehicle" ? <>
      <label className="text-sm font-semibold">Vehicle number plate<input name="vehicle" className={inputClass} defaultValue={plate} maxLength={20} required /></label>
      {!dispatchNumber ? <>
        <label className="text-sm font-semibold">Purchase order number<input name="po_number" className={inputClass} maxLength={80} /></label>
        <label className="text-sm font-semibold">Or returnable gate pass number<input name="pass_number" className={inputClass} maxLength={80} /></label>
      </> : null}
    </> : null}
    <div className="sm:col-span-2">
      <button className={buttonClass} disabled={busy}>{busy ? "Recording..." : "Record arrival"}</button>
      {message ? <p role="status" className="mt-2 text-sm font-semibold">{message}</p> : null}
    </div>
  </form>;
}

export function EndGateVisitForm({ action, id }: { action: Action; id: string }) {
  const [message, submit, busy] = useActionState(action, "");
  return <form action={submit}>
    <input type="hidden" name="visit_id" value={id} />
    <button className={secondaryClass} disabled={busy}>{busy ? "Recording..." : "Record departure"}</button>
    {message ? <p role="status" className="mt-2 text-sm">{message}</p> : null}
  </form>;
}
