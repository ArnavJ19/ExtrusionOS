"use client";

import { useActionState } from "react";
import { buttonClass, inputClass, secondaryClass } from "@/components/modules/order-to-cash/ui";

type Result = { message: string; ok?: boolean; confirmed?: boolean };
type Action = (previous: Result, data: FormData) => Promise<Result>;

export function SendConfirmationForm({ action, label = "Email confirmation link" }: { action: Action; label?: string }) {
  const [result, submit, busy] = useActionState(action, { message: "" });
  return <form action={submit} className="space-y-2">
    <button className={secondaryClass} disabled={busy}>{busy ? "Working..." : label}</button>
    {result.message ? <p role={result.ok ? "status" : "alert"} className="text-sm">{result.message}</p> : null}
  </form>;
}

export function CustomerConfirmationForm({ requestAction, confirmAction, delivery }: {
  requestAction: Action;
  confirmAction: Action;
  delivery: boolean;
}) {
  const [code, send, sending] = useActionState(requestAction, { message: "" });
  const [result, confirm, confirming] = useActionState(confirmAction, { message: "" });
  if (result.confirmed) return <p role="status" className="rounded-xl bg-emerald-50 p-4 font-semibold text-emerald-900">{result.message}</p>;
  return <div className="space-y-4 rounded-2xl border bg-white p-4 sm:p-6">
    <form action={send} className="space-y-2">
      <button className={secondaryClass} disabled={sending}>{sending ? "Requesting..." : "Email me a one-time code"}</button>
      {code.message ? <p role={code.ok ? "status" : "alert"} className="text-sm">{code.message}</p> : null}
    </form>
    <form action={confirm} className="space-y-3">
      <label className="block text-sm font-bold">Your name<input className={inputClass} autoComplete="name" name="name" minLength={2} maxLength={100} required /></label>
      <label className="block text-sm font-bold">Six-digit code<input className={inputClass} autoComplete="one-time-code" inputMode="numeric" name="code" pattern="[0-9]{6}" maxLength={6} required /></label>
      <label className="flex items-start gap-2 text-sm"><input className="mt-1" name="consent" type="checkbox" required />
        {delivery ? "I confirm I received the complete load shown above." : "I accept the quotation revision and terms shown above."}</label>
      <button className={buttonClass} disabled={confirming}>{confirming ? "Confirming..." : delivery ? "Confirm delivery" : "Accept quotation"}</button>
      {result.message ? <p role="alert" className="text-sm font-semibold text-rose-800">{result.message}</p> : null}
    </form>
  </div>;
}
