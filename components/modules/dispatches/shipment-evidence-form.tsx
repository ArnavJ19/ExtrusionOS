"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { shipmentKinds, type shipmentEvidenceKind } from "@/lib/dispatches/shipment-evidence";
import { buttonClass, inputClass } from "@/components/modules/order-to-cash/ui";
import type { z } from "zod";

type Kind = z.infer<typeof shipmentEvidenceKind>;

export function ShipmentEvidenceForm({ dispatchId, canAddPhoto }: { dispatchId: string; canAddPhoto: boolean }) {
  const [kind, setKind] = useState<Kind>(canAddPhoto ? "load_photo" : "lorry_receipt");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  return <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={async event => {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true); setMessage(null);
    try {
      const response = await fetch(`/api/dispatch-evidence/${dispatchId}`, { method: "POST", body: new FormData(form) });
      if (!response.ok) { setMessage({ ok: false, text: (await response.json()).error }); return; }
      form.reset();
      router.refresh();
      setMessage({ ok: true, text: "Shipment evidence attached." });
    } catch { setMessage({ ok: false, text: "The upload could not be confirmed. Refresh the file list." }); }
    finally { setBusy(false); }
  }}>
    <label className="text-sm font-semibold">Evidence type<select name="kind" value={kind} onChange={event => setKind(event.target.value as Kind)} className={inputClass}>
      {Object.entries(shipmentKinds).filter(([value]) => value !== "load_photo" || canAddPhoto).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label className="min-w-0 text-sm font-semibold">File<input name="file" key={kind} type="file" className={inputClass} required
      accept={kind === "load_photo" ? "image/jpeg,image/png" : "application/pdf"} capture={kind === "load_photo" ? "environment" : undefined} /></label>
    <button className={buttonClass} disabled={busy}>{busy ? "Attaching..." : "Attach evidence"}</button>
    {message ? <p className="w-full text-sm font-semibold" role={message.ok ? "status" : "alert"}>{message.text}</p> : null}
  </form>;
}
