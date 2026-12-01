"use client";

import { useState } from "react";
import type { GstProviderInput } from "@/lib/actions/gst-provider";
import type { GstProviderMode } from "@/lib/compliance/gst-provider";
import { Message, Section, buttonClass, inputClass } from "../order-to-cash/ui";

export type GstProviderControl = {
  mode: GstProviderMode;
  runAction: (input: GstProviderInput) => Promise<{ ok: boolean; message: string }>;
};

export function GstProviderForm({ provider, records, kind, onSaved }: {
  provider: GstProviderControl;
  records: { id: string; label: string; hasReference: boolean }[];
  kind: "invoice" | "dispatch";
  onSaved: () => void;
}) {
  const [id, setId] = useState("");
  const [operation, setOperation] = useState<GstProviderInput["operation"]>(kind === "invoice" ? "generate_irn" : "generate_eway");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const changing = !["generate_irn", "generate_eway"].includes(operation);
  const eligible = records.filter(row => row.hasReference === changing);

  return <Section title={provider.mode === "sandbox" ? "GST provider sandbox" : "GST provider submission"}>
    <form className="space-y-3" onSubmit={async event => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const fields = Object.fromEntries(data.entries()) as Partial<GstProviderInput> & { remaining?: string };
      const { remaining, ...values } = fields;
      setBusy(true);
      try {
        const response = await provider.runAction({ id, operation, ...values, ...(remaining ? { remaining_km: Number(remaining) } : {}) });
        setMessage({ tone: response.ok ? "ok" : "error", text: response.message });
        if (response.ok) onSaved();
      } catch { setMessage({ tone: "error", text: "The submission result could not be confirmed." }); }
      finally { setBusy(false); }
    }}>
      {kind === "dispatch" ? <label className="block text-sm font-semibold">Operation
        <select className={inputClass} value={operation} onChange={event => {
          setOperation(event.target.value as GstProviderInput["operation"]); setId(""); setMessage(null);
        }}>
          <option value="generate_eway">Generate e-way bill</option>
          <option value="update_part_b">Update vehicle in Part B</option>
          <option value="extend_eway">Request validity extension</option>
          <option value="cancel_eway">Cancel e-way bill</option>
        </select></label> : null}
      <label className="block text-sm font-semibold">{kind === "invoice" ? "Issued invoice" : "Dispatch"}
        <select className={inputClass} value={id} onChange={event => setId(event.target.value)} required>
          <option value="">{eligible.length ? "Choose a record" : "No matching records on this page"}</option>
          {eligible.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
        </select>
      </label>
      {changing ? <label className="block text-sm font-semibold">Reason
        <input className={inputClass} name="reason" minLength={10} maxLength={300} required />
      </label> : null}
      {operation === "update_part_b" ? <label className="block text-sm font-semibold">Replacement vehicle
        <input className={inputClass} name="vehicle" maxLength={20} required />
      </label> : null}
      {operation === "extend_eway" ? <div className="grid gap-2 sm:grid-cols-3">
        <label className="text-sm font-semibold">Current place<input className={inputClass} name="place" maxLength={80} required /></label>
        <label className="text-sm font-semibold">Current PIN code<input className={inputClass} name="pincode" pattern="[1-9][0-9]{5}" inputMode="numeric" required /></label>
        <label className="text-sm font-semibold">Remaining km<input className={inputClass} name="remaining" type="number" min={0} max={4000} required /></label>
      </div> : null}
      <Message value={message} />
      <button className={buttonClass} disabled={busy || !eligible.some(row => row.id === id)}>{busy ? "Submitting..." : "Submit to GST provider"}</button>
    </form>
  </Section>;
}
