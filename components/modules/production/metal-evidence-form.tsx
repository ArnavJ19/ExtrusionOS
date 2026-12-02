"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { recordMetalEvidenceAction } from "@/lib/actions/metal-materials";
import type { MetalStage } from "@/lib/workflow/metal-materials";

type Evidence = { kind: "tolerance"; stage: MetalStage; fixedKg?: number; percent?: number } | { kind: "withdrawal"; lot: string; remaining: number };

export function MetalEvidenceForm(props: Evidence) {
  const router = useRouter();
  const inFlight = useRef(false);
  const request = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [state, setState] = useState({ message: "", error: false });
  const tolerance = props.kind === "tolerance";

  async function submit(data: FormData) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setState({ message: "", error: false });
    request.current ??= crypto.randomUUID();
    const common = { request: request.current, kg: data.get("kg"), reference: data.get("reference") };
    try {
      const result = await recordMetalEvidenceAction(props.kind === "tolerance"
        ? { ...common, kind: props.kind, stage: props.stage, percent: data.get("percent") }
        : { ...common, kind: props.kind, lot: props.lot, disposition: data.get("disposition") });
      if (result.success) {
        request.current = null;
        setState({ message: tolerance ? "Approval recorded." : "Scrap withdrawal posted.", error: false });
        router.refresh();
      } else setState({ message: result.error, error: true });
    } catch {
      setState({ message: "Confirmation is unavailable. Retry with the same evidence.", error: true });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return <details className="rounded-xl border bg-white p-4 text-sm">
    <summary className="cursor-pointer font-semibold">{tolerance ? "Record an approved tolerance" : "Record a sale or rework withdrawal"}</summary>
    <form action={submit} className="mt-3 space-y-3">
      <fieldset disabled={saving} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label>{tolerance ? "Fixed kg limit" : "Weighed kg"}
            <input required className="form-input" name="kg" type="number" min={tolerance ? 0 : 0.001} step="0.001"
              max={tolerance ? 100000 : props.remaining} defaultValue={tolerance ? props.fixedKg : undefined} /></label>
          {tolerance ? <label>Percentage limit<input required className="form-input" name="percent" type="number" min="0" max="100" step="0.001"
            defaultValue={props.percent} /></label> : <label>Disposition<select className="form-input" name="disposition" required defaultValue="">
            <option value="">Choose a disposition</option><option value="sale">Sale</option><option value="rework">Rework</option>
          </select></label>}
        </div>
        <label className="block">{tolerance ? "Approval document" : "Sale or rework document"}
          <input required className="form-input" name="reference" minLength={5} maxLength={500} /></label>
        <Button type="submit">{saving ? "Recording..." : tolerance ? "Record approval" : "Post withdrawal"}</Button>
      </fieldset>
      {state.message ? <p role={state.error ? "alert" : "status"}>{state.message}</p> : null}
    </form>
  </details>;
}
