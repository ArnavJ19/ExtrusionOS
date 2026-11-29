"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/browser";
import { getErrorMessage } from "@/lib/utils/errors";

export function WinReason({ quoteId, initial }: { quoteId: string; initial?: { reason: string; note: string } | null }) {
  const [reason, setReason] = useState(initial?.reason ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [recorded, setRecorded] = useState(initial?.reason ?? "");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return <details className="rounded-xl border bg-white p-3">
    <summary className="cursor-pointer text-sm font-bold">Win reason{recorded ? ` · ${recorded.replaceAll("_", " ")}` : ""}</summary>
    <form className="mt-3 flex flex-wrap items-end gap-3" onSubmit={async (event) => {
      event.preventDefault();
      setBusy(true);
      try {
        const { error } = await createClient().rpc("sales_outcome_summary", { p_command: "win.record", p_payload: { quote_id: quoteId, reason, note } });
        setMessage(error ? getErrorMessage(error, "The win reason could not be saved.") : "Win reason recorded.");
        if (!error) setRecorded(reason);
      } finally { setBusy(false); }
    }}>
      <label className="grid gap-1 text-sm font-semibold">Reason<select aria-label="Win reason" className="form-input" required value={reason} onChange={(event) => setReason(event.target.value)}>
        <option value="">Choose reason</option>{["price", "lead_time", "availability", "specification", "service", "repeat_business", "other"].map((value) =>
          <option key={value} value={value}>{value.replaceAll("_", " ")}</option>)}
      </select></label>
      <label className="grid min-w-0 flex-1 gap-1 text-sm font-semibold">Customer or salesperson evidence
        <input className="form-input" required minLength={3} maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} /></label>
      <Button disabled={busy}>Save win reason</Button>
    </form>
    {message ? <p role="status" className="mt-2 text-sm">{message}</p> : null}
  </details>;
}
