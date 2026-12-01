import { notFound, redirect } from "next/navigation";
import { getSessionContext } from "@/lib/auth";
import { SampleClient } from "@/components/modules/press/sampling-client";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { QualityCard, QualityField } from "@/components/modules/quality/workstream-panels";
import { QualityMutationForm } from "@/components/modules/quality/workstream-form";
import { qualityDeciders, qualityInput } from "@/lib/quality/workstream";

export default async function QualitySamplePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const context = await getSessionContext();
  if (context.dealerId || !["owner", "admin", "quality", "factory_manager", "production_manager", "production"].includes(context.role)) redirect("/dashboard");
  const canRetest = qualityDeciders.includes(context.role);
  const db = await createClient();
  const failedResult = canRetest ? await db.rpc("get_failed_sample_readings", { p_id: id }) : null;
  const failed = z.object({ id: z.string(), characteristic: z.string(), unit: z.string(),
    min: z.number().nullable(), max: z.number().nullable() }).array().safeParse(failedResult?.data);
  return <div className="mx-auto max-w-3xl space-y-4">
    <SampleClient id={id} companyId={context.companyId} userId={context.userId} />
    {failed.success && failed.data.length > 0 && <QualityCard title="Re-inspect failed sample characteristics">
      <QualityMutationForm operation="sample.retest" label="Record passing retest" ids={{ id }}>
        {failed.data.map(item => <QualityField key={item.id} label={item.characteristic}>
          {item.unit === "visual" ? <select name={`item:${item.id}`} className={qualityInput} required>
            <option value="">Select result</option><option value="true">Pass</option><option value="false">Fail</option>
          </select> : <input name={`item:${item.id}`} className={qualityInput} placeholder={item.unit}
            type="number" step="any" min={item.min ?? undefined} max={item.max ?? undefined} required />}
        </QualityField>)}
        <QualityField label="Retest report reference"><input name="evidence" className={qualityInput} required minLength={8} /></QualityField>
      </QualityMutationForm>
    </QualityCard>}
  </div>;
}
