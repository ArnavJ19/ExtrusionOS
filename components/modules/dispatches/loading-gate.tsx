"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { Html5QrcodeScanner } from "html5-qrcode";
import { Button } from "@/components/ui/button";
import { dispatchLoadingAction } from "@/lib/actions/dispatch-loading";
import { updateDeliveryStatusAction } from "@/lib/actions/dispatches";
import type { DispatchLoadingGate } from "@/lib/dispatches/loading-gate";
import { formatWeight } from "@/lib/utils/format";

const weightStatus = {
  incomplete: "Scan the remaining bundles before releasing this dispatch.",
  manual_approval_pending: "A different manager must approve the manual weighbridge readings.",
  weighing_pending: "Finalize the linked weighbridge session.",
  weighing_vehicle_mismatch: "The finalized weighbridge session belongs to a different vehicle. Verify the registration and record the correct weighing.",
  tolerance_pending: "Record the company-approved dispatch tolerance in Metal Balance.",
  outside_tolerance: "The load differs from the weighbridge net by more than the approved tolerance. Review the readings and the loaded bundles.",
  within_tolerance: "The loaded bundles match the manifest and the weight is within tolerance.",
};

type Command = { kind: "refresh" | "approve" } | { kind: "scan"; code: string } | { kind: "unload"; scanId: string; reason: string };

export function DispatchLoadingPanel({ dispatchId, initialGate }: { dispatchId: string; initialGate: DispatchLoadingGate }) {
  const router = useRouter();
  const [gate, setGate] = useState(initialGate);
  const [page, setPage] = useState(1);
  const [code, setCode] = useState("");
  const [camera, setCamera] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string }>();
  const [unloading, setUnloading] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const submitting = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const lastScan = useRef<{ code: string; at: number } | null>(null);
  const open = gate.status === "pending";

  async function run(command: Command, nextPage = page) {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setMessage(undefined);
    try {
      const result = await dispatchLoadingAction({ dispatchId, page: nextPage, command });
      if (!result.success) {
        setMessage({ error: true, text: result.error });
        return;
      }
      setGate(result.gate);
      setPage(nextPage);
      setUnloading(null);
      setReason("");
      if (command.kind === "scan") {
        setCode("");
        setMessage({ error: false, text: "Bundle loaded." });
      }
      if (command.kind === "unload") setMessage({ error: false, text: "Bundle marked unloaded." });
    } catch {
      setMessage({ error: true, text: "Refresh the manifest to confirm whether the action was recorded." });
    } finally {
      submitting.current = false;
      setPending(false);
      if (command.kind === "scan") requestAnimationFrame(() => input.current?.focus());
    }
  }

  const onDecoded = useEffectEvent((decoded: string) => {
    if (submitting.current) return;
    const now = Date.now();
    if (lastScan.current?.code === decoded && now - lastScan.current.at < 4000) return;
    lastScan.current = { code: decoded, at: now };
    void run({ kind: "scan", code: decoded });
  });

  useEffect(() => {
    if (!camera || !open) return;
    let active = true;
    let scanner: Html5QrcodeScanner | null = null;
    void import("html5-qrcode").then(({ Html5QrcodeScanner: Scanner }) => {
      if (!active) return;
      scanner = new Scanner("dispatch-load-reader", { fps: 8, qrbox: { width: 220, height: 220 } }, false);
      scanner.render(decoded => onDecoded(decoded), () => undefined);
    }).catch(() => {
      if (!active) return;
      setCamera(false);
      setMessage({ error: true, text: "The camera could not start. Enter the bundle code below." });
    });
    return () => { active = false; void scanner?.clear().catch(() => undefined); };
  }, [camera, open]);

  async function release() {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    setMessage(undefined);
    setCamera(false);
    try {
      const result = await updateDeliveryStatusAction(dispatchId, "dispatched");
      if (result.success) {
        router.replace("/dispatches/" + dispatchId);
        router.refresh();
      } else setMessage({ error: true, text: result.error });
    } catch {
      setMessage({ error: true, text: "Check the dispatch status before retrying release." });
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  const { weight } = gate;
  return <section className="space-y-5 rounded-2xl border bg-white p-4 sm:p-5" aria-label="Dispatch loading gate">
    {gate.approved_at ? <>
      <dl className="grid grid-cols-3 gap-2" aria-label="Bundle totals">
        {([["Expected", weight.expected], ["Loaded", weight.loaded], ["Missing", weight.missing]] as const).map(([label, value]) =>
          <div className="rounded-xl bg-slate-100 p-2 sm:p-3" key={label}><dt className="text-xs font-semibold">{label}</dt><dd className="text-xl font-bold">{value}</dd></div>
        )}
      </dl>
      {open ? <>
        <form className="space-y-2" onSubmit={event => { event.preventDefault(); void run({ kind: "scan", code }); }}>
          <label className="block text-sm font-semibold" htmlFor="load-bundle-label">Bundle QR or printed tag</label>
          <input ref={input} id="load-bundle-label" value={code} onChange={event => setCode(event.target.value)}
            className="form-input min-h-12" autoComplete="off" maxLength={200} disabled={pending} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={pending || !code.trim()}>Record load scan</Button>
            <Button type="button" variant="secondary" onClick={() => setCamera(active => !active)}>{camera ? "Stop camera" : "Scan with camera"}</Button>
          </div>
        </form>
        {camera ? <div className="min-w-0 overflow-hidden" id="dispatch-load-reader" /> : null}
      </> : null}
      {message ? <p role={message.error ? "alert" : "status"} className={message.error ? "text-sm font-medium text-red-700" : "text-sm text-slate-700"}>{message.text}</p> : null}
      <ul className="divide-y" aria-label="Expected bundles">
        {gate.rows.map(row => <li key={row.id} className="space-y-1 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="break-all font-semibold">{row.bundle_number}</span>
            <span className={"text-sm font-semibold " + (row.scan_id ? "text-emerald-700" : "text-amber-800")}>{row.scan_id ? "Loaded" : "Missing"}</span>
          </div>
          <p className="text-sm text-slate-600">{formatWeight(row.gross_weight_kg)} gross{row.loaded_at ? " · " + (row.loaded_by ?? "Staff") + " · " +
            new Date(row.loaded_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "short" }) : ""}</p>
          {open && row.scan_id ? unloading === row.scan_id ?
            <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); if (row.scan_id) void run({ kind: "unload", scanId: row.scan_id, reason }); }}>
              <label className="min-w-0 flex-1 text-sm">Unload reason<input value={reason} onChange={event => setReason(event.target.value)} className="form-input" maxLength={300} /></label>
              <Button type="submit" variant="secondary" disabled={pending || reason.trim().length < 5}>Confirm unload</Button>
              <Button type="button" variant="ghost" onClick={() => setUnloading(null)}>Cancel</Button>
            </form> : <Button type="button" variant="ghost" disabled={pending} onClick={() => { setUnloading(row.scan_id); setReason(""); }}>Record unload</Button> : null}
        </li>)}
      </ul>
      <nav className="flex flex-wrap items-center gap-2" aria-label="Manifest pages">
        {weight.expected > 10 ? <>
          <Button type="button" variant="secondary" disabled={pending || page === 1} onClick={() => void run({ kind: "refresh" }, page - 1)}>Previous</Button>
          <span className="text-sm">Page {page}</span>
          <Button type="button" variant="secondary" disabled={pending || page * 10 >= weight.expected} onClick={() => void run({ kind: "refresh" }, page + 1)}>Next</Button>
        </> : null}
        <Button type="button" variant="secondary" disabled={pending} onClick={() => void run({ kind: "refresh" })}>Refresh load</Button>
      </nav>
      <div className="space-y-3 rounded-xl bg-slate-50 p-3">
        <h2 className="font-bold">Load weight</h2>
        <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          {([["Scanned gross, with packaging", weight.packed_gross_kg], ["Weighbridge net", weight.weighbridge_net_kg],
            ["Difference", weight.difference_kg], ["Approved tolerance", weight.tolerance_kg]] as const).map(([label, value]) =>
            <div key={label}><dt className="text-slate-600">{label}</dt><dd className="font-semibold">{value === null ? "Pending" : formatWeight(value)}</dd></div>
          )}
        </dl>
        <p className="text-sm" role="status">{weightStatus[weight.state]}</p>
        {weight.state === "tolerance_pending" ? <Link className="text-sm font-semibold underline" href={"/production/metal-balance?stage=dispatch&id=" + dispatchId}>Open dispatch tolerance</Link> : null}
      </div>
      {open ? <Button type="button" disabled={pending || weight.state !== "within_tolerance"} onClick={() => void release()}>Release dispatch and post stock</Button> : null}
    </> : <>
      <p className="text-sm text-slate-600">{open ? "Approve this pending dispatch’s bundle manifest before scanning." : "This dispatch has no recorded loading gate."}</p>
      {message ? <p role="alert" className="text-sm text-red-700">{message.text}</p> : null}
      {open ? <Button type="button" disabled={pending} onClick={() => void run({ kind: "approve" })}>Approve existing manifest</Button> : null}
    </>}
  </section>;
}
