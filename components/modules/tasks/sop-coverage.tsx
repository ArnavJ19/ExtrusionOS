"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { sopCoverageAction } from "@/lib/actions/sop-coverage";
import type { Coverage } from "@/lib/workflow/sop-coverage";

/** Tags a procedure with its §13.1 department. Only the process owner, backup or an administrator can save. */
export function AssignArea({ procedures, areas }: { procedures: { id: string; title: string }[]; areas: Coverage["areas"] }) {
  const router = useRouter(); const [busy, start] = useTransition(); const [message, setMessage] = useState("");
  if (!procedures.length) return <p className="text-sm text-slate-600">Every active procedure has a department.</p>;
  return (
    <form className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]" onSubmit={e => {
      e.preventDefault(); const d = new FormData(e.currentTarget);
      start(async () => { const r = await sopCoverageAction({ command: "area.set", procedure_id: String(d.get("procedure")), area: String(d.get("area")) }); setMessage(r.success ? "Department saved." : r.error); if (r.success) router.refresh(); });
    }}>
      <label className="text-sm">Procedure<select name="procedure" required className="form-input">{procedures.map(p => <option key={p.id} value={p.id}>{p.title}</option>)}</select></label>
      <label className="text-sm">Department<select name="area" required className="form-input">{areas.map(a => <option key={a.code} value={a.code}>{a.label}</option>)}</select></label>
      <Button disabled={busy} className="self-end">Save</Button>
      {message ? <p role="status" className="text-sm sm:col-span-3">{message}</p> : null}
    </form>
  );
}
