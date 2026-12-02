"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { cycleCountProgrammeAction } from "@/lib/actions/cycle-count-programme";

export function CycleCountScheduleForm({ date, location = "", interval = 30, enabled = true, run = false }: {
  date: string; location?: string; interval?: number; enabled?: boolean; run?: boolean;
}) {
  const [state, apply, pending] = useActionState(cycleCountProgrammeAction, { ok: false, message: "" });
  return <form action={apply} className="space-y-3">
    <input type="hidden" name="command" value={run ? "run" : "save"} />
    {!run ? <fieldset disabled={pending} className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
      <label>Stock rack or location<input name="location" className="form-input" required maxLength={120} defaultValue={location} readOnly={Boolean(location)} /></label>
      <label>Count every (days)<input name="interval" className="form-input" required type="number" min="1" max="365" defaultValue={interval} /></label>
      <label>Next count date<input name="first" className="form-input" required type="date" defaultValue={date} /></label>
      <label>Schedule status<select name="enabled" className="form-input" defaultValue={enabled ? "yes" : "no"}>
        <option value="yes">Active</option><option value="no">Paused</option>
      </select></label>
    </fieldset> : null}
    <Button type="submit" variant="secondary" disabled={pending}>{pending ? "Recording..." : run ? "Open counts due today" : "Save rack schedule"}</Button>
    {state.message ? <p role={state.ok ? "status" : "alert"} className={state.ok ? "text-sm" : "text-sm text-red-700"}>{state.message}</p> : null}
  </form>;
}
