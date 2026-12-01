"use client";

import { useActionState } from "react";
import { buttonClass, inputClass } from "../order-to-cash/ui";

export function ScannedBilletForm({ action }: { action:(previous:string,data:FormData)=>Promise<string> }) {
  const [message, submit, pending] = useActionState(action,"");
  return <form action={submit} className="flex flex-wrap items-end gap-3 rounded-2xl border bg-white p-4">
    <label className="flex-1 text-sm font-bold">Scan or enter the allocated billet label
      <input name="label" className={inputClass} maxLength={80} required autoComplete="off" />
    </label>
    <button className={buttonClass} disabled={pending}>{pending ? "Issuing..." : "Issue scanned billet"}</button>
    {message ? <p className="w-full text-sm" role="status">{message}</p> : null}
  </form>;
}
