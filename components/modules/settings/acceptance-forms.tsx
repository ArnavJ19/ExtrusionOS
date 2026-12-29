"use client";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { acceptanceAction } from "@/lib/actions/acceptance";
import type { GateKey } from "@/lib/go-live/acceptance";

const field = "min-h-11 field-full rounded-xl border px-3";
const text = (form: FormData, name: string) => String(form.get(name) ?? "").trim();

function useSubmit() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (input: Parameters<typeof acceptanceAction>[0], done?: () => void) => start(async () => {
    const result = await acceptanceAction(input);
    if (!result.success) { setError(result.error); return; }
    setError(null); done?.(); router.refresh();
  });
  return { pending, error, run };
}

// Phase 20 (§55): one result for a gate. A retry with the same details reuses the request id, so it records once.
export function RecordGateResultForm({ gateKey, previousId, today, releaseBound, naAllowed, release }: {
  gateKey: GateKey; previousId: string | null; today: string; releaseBound: boolean; naAllowed: boolean; release: string | null;
}) {
  const { pending, error, run } = useSubmit();
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  return <form aria-label="Record a result" className="grid gap-3 rounded-2xl border border-slate-200 bg-white p-4 md:grid-cols-2" onSubmit={(event) => {
    event.preventDefault();
    if (pending) return;
    const element = event.currentTarget;
    const form = new FormData(element);
    const payload = {
      previous_id: previousId, gate_key: gateKey, outcome: text(form, "outcome") as "passed" | "failed" | "not_applicable",
      checked_on: text(form, "checked_on"), reference: text(form, "reference"),
      ...(releaseBound ? { release_ref: text(form, "release_ref").toLowerCase() } : {}),
      ...(text(form, "note") ? { note: text(form, "note") } : {}),
    };
    const fingerprint = JSON.stringify(payload);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, id: crypto.randomUUID() };
    run({ command: "evidence.record", payload: { id: request.current.id, ...payload } }, () => { element.reset(); request.current = null; });
  }}>
    <h2 className="font-bold md:col-span-2">{previousId ? "Record a new result" : "Record the result"}</h2>
    <label className="text-sm font-semibold">Outcome<select name="outcome" required defaultValue="" className={field} disabled={pending}>
      <option value="" disabled>Choose an outcome</option>
      <option value="passed">Passed</option><option value="failed">Failed</option>
      {naAllowed ? <option value="not_applicable">Not applicable (give the reason)</option> : null}
    </select></label>
    <label className="text-sm font-semibold">Check date<input type="date" name="checked_on" required defaultValue={today} max={today} className={field} disabled={pending} /></label>
    <label className="text-sm font-semibold md:col-span-2">Evidence reference
      <input name="reference" required minLength={5} maxLength={500} placeholder="Document number, run ID or register page" className={field} disabled={pending} /></label>
    {releaseBound ? <label className="text-sm font-semibold md:col-span-2">Commit verified (40 characters)
      <input name="release_ref" required pattern="[0-9a-fA-F]{40}" defaultValue={release ?? ""} className={`${field} font-mono text-sm`} disabled={pending} />
      <span className="mt-1 block text-xs font-normal text-slate-600">{release ? "Filled with the commit this build reports." : "This build does not report its commit; the result will not count until a build with this commit is deployed."}</span>
    </label> : null}
    <label className="text-sm font-semibold md:col-span-2">Note (optional)<textarea name="note" maxLength={1000} rows={2} className="w-full rounded-xl border p-3" disabled={pending} /></label>
    {error ? <p role="alert" className="text-sm font-semibold text-rose-700 md:col-span-2">{error}</p> : null}
    <p className="text-xs text-slate-600 md:col-span-2">The result counts only after another owner or administrator confirms it.</p>
    <button type="submit" disabled={pending} className="min-h-11 rounded-xl bg-slate-900 px-4 font-bold text-white disabled:opacity-60 md:w-fit">{pending ? "Saving" : "Save result"}</button>
  </form>;
}

export function ReviewGateResultForm({ id }: { id: string }) {
  const { pending, error, run } = useSubmit();
  const [decision, setDecision] = useState<"confirmed" | "disputed">("confirmed");
  return <form aria-label="Review this result" className="space-y-3 rounded-2xl border border-sky-200 bg-sky-50 p-4" onSubmit={(event) => {
    event.preventDefault();
    if (pending) return;
    const form = new FormData(event.currentTarget);
    run({ command: "evidence.review", payload: { id, decision, note: text(form, "note") } });
  }}>
    <h2 className="font-bold">Second-person review</h2>
    <fieldset className="flex flex-wrap gap-4 text-sm font-semibold"><legend className="sr-only">Decision</legend>
      <label className="flex min-h-11 items-center gap-2"><input type="radio" name="decision" checked={decision === "confirmed"} onChange={() => setDecision("confirmed")} />Confirm</label>
      <label className="flex min-h-11 items-center gap-2"><input type="radio" name="decision" checked={decision === "disputed"} onChange={() => setDecision("disputed")} />Dispute</label>
    </fieldset>
    <label className="block text-sm font-semibold">What you checked<textarea name="note" required minLength={10} maxLength={1000} rows={2} className="w-full rounded-xl border bg-white p-3" disabled={pending} /></label>
    {error ? <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p> : null}
    <button type="submit" disabled={pending} className="min-h-11 rounded-xl bg-slate-900 px-4 font-bold text-white disabled:opacity-60">{pending ? "Saving" : "Save review"}</button>
  </form>;
}
