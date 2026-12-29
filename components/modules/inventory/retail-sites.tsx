"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { inventoryAuthorityAction } from "@/lib/actions/inventory-authority";

const field = "min-h-10 field-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950";
const label = "block min-w-0 text-sm font-semibold";

function useCommand() {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  const run = (input: Record<string, unknown>, done: string, after?: () => void) => start(async () => {
    const r = await inventoryAuthorityAction(input);
    setMessage(r.success ? done : r.error);
    if (r.success) { after?.(); router.refresh(); }
  });
  return { busy, message, run };
}

/** Owner/admin: mark an existing site as a retail counter (for example Om Udyog). */
export function DesignateRetailSite({ candidates }: { candidates: { site_id: string; branch: string; branch_type: string }[] }) {
  const [site, setSite] = useState(""); const [name, setName] = useState(""); const [note, setNote] = useState("");
  const { busy, message, run } = useCommand();
  if (!candidates.length) return <p className="text-sm text-slate-500">Every active site is already a retail counter, or no site is set up. Add sites under Settings first.</p>;
  return <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); run({ command: "retail.designate", site_id: site, label: name, note }, "Retail counter designated.", () => { setSite(""); setName(""); setNote(""); }); }}>
    <div className="grid gap-3 sm:grid-cols-3">
      <label className={label}>Site<select required className={field} value={site} onChange={(e) => setSite(e.target.value)}>
        <option value="">Choose a site</option>
        {candidates.map((c) => <option key={c.site_id} value={c.site_id}>{c.branch} ({c.branch_type.replace(/_/g, " ")})</option>)}</select></label>
      <label className={label}>Counter name<input required minLength={2} maxLength={80} className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Om Udyog retail counter" /></label>
      <label className={label}>Note (optional)<input maxLength={300} className={field} value={note} onChange={(e) => setNote(e.target.value)} /></label>
    </div>
    <Button type="submit" disabled={busy}>Designate retail counter</Button>
    {message ? <p role="status" aria-live="polite" className="text-sm font-semibold text-slate-700">{message}</p> : null}
  </form>;
}

export function RemoveRetailSite({ siteId, label: name }: { siteId: string; label: string }) {
  const [open, setOpen] = useState(false); const [reason, setReason] = useState("");
  const { busy, message, run } = useCommand();
  if (!open) return <button type="button" className="text-sm font-semibold underline" onClick={() => setOpen(true)}>Stop treating as a retail counter</button>;
  return <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run({ command: "retail.remove", site_id: siteId, reason }, "Retail counter removed. Its stock and history are unchanged."); }}>
    <label className={label}>Why is {name} no longer a retail counter?
      <input required minLength={5} maxLength={300} className={field} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <div className="flex gap-2"><Button type="submit" variant="secondary" disabled={busy}>Remove designation</Button>
      <button type="button" className="text-sm font-semibold underline" onClick={() => setOpen(false)}>Cancel</button></div>
    {message ? <p role="status" aria-live="polite" className="text-sm font-semibold text-slate-700">{message}</p> : null}
  </form>;
}
