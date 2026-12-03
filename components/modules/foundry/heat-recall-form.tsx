"use client";

import { useActionState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { heatRecallAction } from "@/lib/actions/heat-recall";

export function HeatRecallForm({ heat, recall, hold, command, label, children }: {
  heat: string; recall?: string; hold?: string; command: string; label: string; children: ReactNode;
}) {
  const [state, apply, pending] = useActionState(heatRecallAction, { ok: false, message: "" });
  return <form action={apply} className="space-y-3">
    <input type="hidden" name="heat" value={heat} />
    <input type="hidden" name="command" value={command} />
    {recall ? <input type="hidden" name="recall" value={recall} /> : null}
    {hold ? <input type="hidden" name="hold" value={hold} /> : null}
    <fieldset disabled={pending} className="min-w-0 space-y-3">
      {children}
      <Button type="submit" variant="secondary">{pending ? "Recording..." : label}</Button>
    </fieldset>
    {state.message ? <p role={state.ok ? "status" : "alert"} className={state.ok ? "text-sm" : "text-sm text-red-700"}>{state.message}</p> : null}
  </form>;
}
