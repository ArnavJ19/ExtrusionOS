"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { workspaceAction } from "@/lib/actions/workspaces";

const field = "min-h-10 field-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950";

/** Assign or remove one workspace for one person; the reason is audited. */
export function WorkspaceAssignForm({ userId, assigned, options }: { userId: string; assigned: string[]; options: Array<{ key: string; label: string }> }) {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  const [workspace, setWorkspace] = useState(options[0]?.key ?? ""); const [reason, setReason] = useState("");
  if (!options.length) return <p className="text-xs text-slate-500">No staff workspace is open to this role.</p>;
  const has = assigned.includes(workspace);
  return <form className="grid min-w-[220px] gap-2" onSubmit={(e) => {
    e.preventDefault();
    start(async () => {
      const r = await workspaceAction({ command: has ? "unassign" : "assign", user_id: userId, workspace, reason });
      setMessage(r.success ? (has ? "Removed." : "Assigned.") : r.error);
      if (r.success) { setReason(""); router.refresh(); }
    });
  }}>
    <label className="text-xs font-semibold">Workspace
      <select className={field} value={workspace} onChange={(e) => { setWorkspace(e.target.value); setMessage(""); }}>
        {options.map((o) => <option key={o.key} value={o.key}>{o.label}{assigned.includes(o.key) ? " (assigned)" : ""}</option>)}
      </select></label>
    <label className="text-xs font-semibold">Reason<input required minLength={5} maxLength={300} className={field} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <Button type="submit" disabled={busy} variant={has ? "secondary" : undefined}>{has ? "Remove workspace" : "Assign workspace"}</Button>
    {message ? <p role="status" className="text-xs font-semibold text-slate-700">{message}</p> : null}
  </form>;
}
