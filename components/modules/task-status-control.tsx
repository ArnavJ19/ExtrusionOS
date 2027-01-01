"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { offerUndo } from "@/components/ui/undo-toast";
import { taskUndoTarget } from "@/lib/undo/registry";
import type { ManualTaskStatus } from "@/lib/workflow/manual-task";
import { labelize } from "@/types/app";

async function patchStatus(id: string, status: string) {
  try {
    const response = await fetch("/api/tasks", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, status }) });
    const payload = await response.json().catch(() => ({}));
    return response.ok ? { success: true } : { success: false, error: String(payload.error ?? "Could not update task") };
  } catch {
    return { success: false, error: "Could not confirm the change. Check your connection and retry." };
  }
}

/** The task's status, as a list when this person may change it. Others see that it is view only. */
export function TaskStatusControl({ id, title, status, statuses }: { id: string; title: string; status: string; statuses: readonly ManualTaskStatus[] }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  if (!statuses.length) return <span className="text-sm text-slate-500">View only</span>;

  async function update(next: string) {
    setSaving(true);
    const result = await patchStatus(id, next);
    setSaving(false);
    if (!result.success) return void toast.error(result.error);
    // AP-093: a status move can be put back for a few seconds through the same task update.
    const previous = taskUndoTarget(status, next);
    if (previous) offerUndo({ kind: "task.status", target: id, message: `Task moved to ${labelize(next)}`, undo: async () => { const back = await patchStatus(id, previous); if (back.success) router.refresh(); return back; } });
    else toast.success("Task updated");
    router.refresh();
  }

  return <select aria-label={`Status of ${title}`} className="form-input min-w-36" value={status} disabled={saving} onChange={(event) => void update(event.target.value)}>
    {statuses.map((value) => <option key={value} value={value}>{labelize(value)}</option>)}
  </select>;
}
