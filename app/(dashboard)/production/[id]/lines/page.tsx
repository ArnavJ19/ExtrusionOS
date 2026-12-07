import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { QualityCard, QualityField } from "@/components/modules/quality/workstream-panels";
import { QualityMutationForm } from "@/components/modules/quality/workstream-form";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { productionLinePlan, qualityInput, qualityLink, sharedJobPlanners, sharedJobReaders, sharedJobWriters } from "@/lib/quality/workstream";
import { formatWeight } from "@/lib/utils/format";

export default async function ProductionLinePlanPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.string().guid().safeParse(id).success) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !sharedJobReaders.includes(context.role)) redirect("/production");
  const db = await createClient();
  const result = await db.rpc("production_job_line_command", { p_command: "read", p_job: id });
  const parsed = productionLinePlan.safeParse(result.data);
  if (!parsed.success) notFound();
  const data = parsed.data;
  const plan = ["planned", "ready"].includes(data.status) && sharedJobPlanners.includes(context.role);
  const measure = data.status === "in_progress" && data.lines.length > 1 && sharedJobWriters.includes(context.role);
  const ids = { id, expected: data.expected };
  return <div className="space-y-5">
    <PageHeader title="Production order lines" description="Plan compatible order lines and record the weighed output for each line of the job."
      actions={<Link href={`/production/${id}`} className={qualityLink}>Back to production job</Link>} />
    <QualityCard title={`Current plan · ${formatWeight(data.planned_kg)}`}>
      <ul className="divide-y divide-slate-200 text-sm">
        {data.lines.map(line => <li className="flex flex-wrap justify-between gap-2 py-3" key={line.id}>
          <span>{line.label}{line.id === data.primary ? " · Primary" : ""}</span>
          <span>{formatWeight(line.planned_kg)} planned{line.actual_kg != null ? ` · ${formatWeight(line.actual_kg)} measured` : ""}</span>
        </li>)}
        {!data.lines.length && <li>This job needs a verified order line.</li>}
      </ul>
    </QualityCard>
    {plan && data.choices.length > 1 && <QualityCard title="Distribute planned kilograms">
      <p className="mb-3 text-sm text-slate-600">Keep a quantity on the primary line. Leave an unused line blank.</p>
      <QualityMutationForm key={data.expected} operation="production.plan" label="Save line plan" ids={ids}>
        {data.choices.map(line => <QualityField label={line.label} key={line.id}>
          <input className={qualityInput} type="number" step="0.001" min="0.001" required={line.id === data.primary}
            name={`kg:${line.id}`} defaultValue={data.lines.find(row => row.id === line.id)?.planned_kg} />
        </QualityField>)}
      </QualityMutationForm>
    </QualityCard>}
    {measure && <QualityCard title="Record output by order line">
      <p className="mb-3 text-sm text-slate-600">The finished job totals must match the measured weight, pieces and metres entered here.</p>
      <QualityMutationForm key={data.expected} operation="production.measure" label="Save measured output" ids={ids}>
        {data.lines.map(line => <div key={line.id} className="space-y-2 rounded-lg border border-slate-200 p-3">
          <h3 className="text-sm font-semibold">{line.label}</h3>
          <QualityField label="Good kg"><input className={qualityInput} name={`kg:${line.id}`} type="number" step="0.001" min="0" required defaultValue={line.actual_kg ?? undefined} /></QualityField>
          <QualityField label="Pieces"><input className={qualityInput} name={`pieces:${line.id}`} type="number" step="1" min="0" required defaultValue={line.actual_pieces ?? undefined} /></QualityField>
          <QualityField label="Metres"><input className={qualityInput} name={`metres:${line.id}`} type="number" step="0.001" min="0" required defaultValue={line.actual_metres ?? undefined} /></QualityField>
        </div>)}
      </QualityMutationForm>
    </QualityCard>}
  </div>;
}
