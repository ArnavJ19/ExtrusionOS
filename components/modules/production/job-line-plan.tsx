"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConsequenceReview } from "@/components/ui/consequence-review";
import { saveProductionLinePlanAction } from "@/lib/actions/production-line-plan";
import { formatWeight } from "@/lib/utils/format";
import { productionLineLimit, productionLinePlanSchema, sumLineKilograms, type ProductionLineAllocation } from "@/lib/workflow/production-line-output";

export function JobLinePlan({ jobId, primaryLine, version, plannedKg, plannedPieces, allocations, options }: {
  jobId: string;
  primaryLine: string;
  version: string;
  plannedKg: number;
  plannedPieces: number | null;
  allocations: ProductionLineAllocation[];
  options: { id: string; label: string }[];
}) {
  const router = useRouter();
  const [weights, setWeights] = useState<Record<string, string>>(() =>
    Object.fromEntries(allocations.map(line => [line.order_item_id, String(line.planned_quantity_kg)])));
  const [nextLine, setNextLine] = useState("");
  const [review, setReview] = useState(false);
  const [jobPieces, setJobPieces] = useState(String(plannedPieces ?? ""));
  const labels = new Map([...allocations.map(line => [line.order_item_id, line.label] as const), ...options.map(line => [line.id, line.label] as const)]);
  const available = options.filter(line => !Object.hasOwn(weights, line.id));
  const total = sumLineKilograms(Object.values(weights).map(value => Number(value || 0)));
  const plan = productionLinePlanSchema.safeParse({ job_id: jobId, expected_version: version,
    planned_pieces: jobPieces === "" ? undefined : jobPieces,
    lines: Object.entries(weights).map(([order_item_id, planned_quantity_kg]) => ({ order_item_id, planned_quantity_kg })) });

  return <div className="space-y-3 border-t pt-4">
    <h3 className="font-bold">Allocate this press run</h3>
    <p className="text-sm text-slate-600">Group matching mill-finish lines before releasing the job to a press. The operator will record output separately for each line.</p>
    <ul className="space-y-2">
      {Object.entries(weights).map(([id, weight]) => <li key={id} className="flex flex-wrap items-end gap-2">
        <label className="block min-w-40 flex-1"><span className="form-label">{labels.get(id) ?? "Order line"} planned kg</span>
          <input className="form-input" type="number" min="0.001" step="0.001" value={weight}
            onChange={event => setWeights({ ...weights, [id]: event.target.value })} />
        </label>
        {id !== primaryLine ? <Button type="button" variant="secondary" aria-label={`Remove ${labels.get(id) ?? "order line"}`}
          onClick={() => setWeights(Object.fromEntries(Object.entries(weights).filter(([line]) => line !== id)))}>Remove</Button> : null}
      </li>)}
    </ul>
    {available.length > 0 && Object.keys(weights).length < productionLineLimit ? <div className="flex flex-wrap items-end gap-2">
      <label className="block min-w-40 flex-1"><span className="form-label">Add a matching order line</span>
        <select className="form-input" value={nextLine} onChange={event => setNextLine(event.target.value)}>
          <option value="">Choose order line</option>
          {available.map(line => <option key={line.id} value={line.id}>{line.label}</option>)}
        </select>
      </label>
      <Button type="button" variant="secondary" disabled={!nextLine} onClick={() => {
        setWeights({ ...weights, [nextLine]: "" });
        setNextLine("");
      }}>Add line</Button>
    </div> : null}
    <label className="block max-w-xs"><span className="form-label">Total planned pieces</span>
      <input className="form-input" type="number" min="0" step="1" value={jobPieces}
        onChange={event => setJobPieces(event.target.value)} />
    </label>
    <p role="status" className="text-sm">Current job plan {formatWeight(plannedKg)}. Revised total {formatWeight(total)}.</p>
    <Button type="button" disabled={!plan.success} onClick={() => setReview(true)}>Review line plan</Button>
    {review && plan.success ? <ConsequenceReview title="Review order-line allocation" confirmLabel="Save line plan" onClose={() => setReview(false)} onConfirm={async () => {
      const result = await saveProductionLinePlanAction(plan.data);
      if (result.success) { toast.success("Order-line plan saved"); router.refresh(); }
      return result;
    }}>
      <ul className="space-y-1">{plan.data.lines.map(line => <li key={line.order_item_id}>{labels.get(line.order_item_id)} - {formatWeight(line.planned_quantity_kg)}</li>)}</ul>
      <p>The job plan will be {formatWeight(total)}{plan.data.planned_pieces == null ? "" : ` across ${plan.data.planned_pieces} pieces`}. Review the billet requirement before press release.</p>
    </ConsequenceReview> : null}
  </div>;
}
