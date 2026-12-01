"use client";

import { useActionState } from "react";
import { buttonClass, inputClass } from "../order-to-cash/ui";

export function ScrapWeighingForm({ action, lots, session }: {
  action: (previous:string,data:FormData)=>Promise<string>;
  lots: { id:string; scrap_number:string }[];
  session: boolean;
}) {
  const [message, submit, busy] = useActionState(action,"");
  return <form action={submit} className="flex flex-wrap items-end gap-3 rounded-2xl border bg-white p-4">
    {session ? <label className="text-sm font-semibold">Scrap lot<select name="lot_id" className={inputClass} required>
      <option value="">Select the lot</option>{lots.map(lot=><option key={lot.id} value={lot.id}>{lot.scrap_number}</option>)}
    </select></label> : <>
      <label className="text-sm font-semibold">Vehicle<input name="vehicle" required className={inputClass} maxLength={20} /></label>
      <label className="text-sm font-semibold">Weighbridge code<input name="instrument" required className={inputClass} maxLength={60} /></label>
      <label className="text-sm font-semibold">Calibration valid until<input name="calibration" type="date" required className={inputClass} /></label>
    </>}
    <button className={buttonClass} disabled={busy}>{busy ? "Saving..." : session ? "Post paired weight to the scrap sale" : "Open scrap weighing session"}</button>
    {message ? <p role="status" className="w-full text-sm">{message}</p> : null}
  </form>;
}
