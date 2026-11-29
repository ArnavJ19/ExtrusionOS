"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { salesDemandAction } from "@/lib/actions/sales-demand";
import { salesReferenceSchema, type SalesReference } from "@/lib/sales-demand";
import { formatCurrency, formatDate } from "@/lib/utils/format";

export function MetalReferenceSettings({ initial, canEdit }: { initial: SalesReference | null; canEdit: boolean }) {
  const [reference, setReference] = useState(initial);
  const [source, setSource] = useState(initial?.source_name ?? "");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    try {
      const result = await salesDemandAction({ command: "reference.save", source_name: source });
      const parsed = result.success ? salesReferenceSchema.safeParse(result.data) : null;
      if (parsed?.success) setReference(parsed.data);
      setMessage(parsed?.success ? "Metal reference saved." : result.success ? "The saved reference could not be read." : result.error);
    } finally {
      setPending(false);
    }
  }
  return (
    <section aria-labelledby="metal-reference-title" className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4">
      <h2 id="metal-reference-title" className="font-black text-slate-950">Commercial metal reference</h2>
      <p className="text-sm text-slate-600">
        {reference?.source_name ?? "Choose the benchmark name that will print on customer quotations."}{" "}
        {reference?.rate && reference.rate_date
          ? `Approved ${formatCurrency(reference.rate)}/kg from ${formatDate(reference.rate_date)}.`
          : "An approved general billet rate in INR per kg is required to use the reference."}
      </p>
      {canEdit ? <form className="flex flex-wrap items-end gap-3" onSubmit={save}>
        <label className="grid min-w-0 flex-1 gap-1 text-sm font-semibold">Reference name
          <input className="form-input" required minLength={3} maxLength={80} value={source} onChange={(event) => setSource(event.target.value)} />
        </label>
        <Button disabled={pending}>Save reference</Button>
      </form> : null}
      {message ? <p role="status" className="text-sm font-semibold">{message}</p> : null}
    </section>
  );
}
