"use client";

import { useActionState, useId } from "react";
import { requestMasterChange, reviewMasterChange } from "@/lib/actions/master-governance";
import { masterFieldLabels, type GovernedMasterField } from "@/lib/database/master-contracts";

const initialState = { ok: false, message: "" };
const primary = "min-h-10 rounded-lg bg-slate-900 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50";
const fieldStyle = "mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm";

export function MasterChangeForm({ id, fields }: { id: string; fields: GovernedMasterField[] }) {
  const [state, action, pending] = useActionState(requestMasterChange, initialState);
  const controlId = useId();
  return (
    <details>
      <summary className="cursor-pointer text-sm font-semibold text-slate-800">Request critical change</summary>
      <form action={action} className="mt-3 grid gap-3">
        <input type="hidden" name="master_id" value={id} />
        <label className="text-sm font-medium">Field
          <select name="field" className={fieldStyle}>
            {fields.map(field => <option key={field} value={field}>{masterFieldLabels[field]}</option>)}
          </select>
        </label>
        <label className="text-sm font-medium">Proposed value
          <input name="value" maxLength={650} className={fieldStyle} aria-describedby={controlId} />
          <span id={controlId} className="text-xs font-normal text-slate-600">
            {fields[0] === "gst_number" ? "Leave empty to clear the GSTIN." : "Enter kg/m or comma-separated alloy codes."}
          </span>
        </label>
        <label className="text-sm font-medium">Reason
          <textarea name="reason" required minLength={10} maxLength={500} rows={2} className={fieldStyle} />
        </label>
        <button disabled={pending} className={primary}>{pending ? "Submitting..." : "Request review"}</button>
        {state.message ? <p role={state.ok ? "status" : "alert"} className={state.ok ? "text-sm text-emerald-800" : "text-sm text-red-800"}>{state.message}</p> : null}
      </form>
    </details>
  );
}

export function MasterReviewForm({ id }: { id: string }) {
  const [state, action, pending] = useActionState(reviewMasterChange, initialState);
  return (
    <form action={action} className="mt-3 space-y-2">
      <input type="hidden" name="id" value={id} />
      <div className="flex flex-wrap gap-2">
        <button type="submit" name="command" value="approve" className={primary} disabled={pending}>Approve and apply</button>
        <button type="submit" name="command" value="reject" disabled={pending} className="min-h-10 rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold">Reject</button>
      </div>
      {pending ? <p role="status" className="text-sm">Recording decision...</p> : null}
      {state.message ? <p role={state.ok ? "status" : "alert"} className={state.ok ? "text-sm text-emerald-800" : "text-sm text-red-800"}>{state.message}</p> : null}
    </form>
  );
}
