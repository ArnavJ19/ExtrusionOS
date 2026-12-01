import Link from "next/link";
import { z } from "zod";
import { QualityCard, QualityField } from "@/components/modules/quality/workstream-panels";
import { QualityMutationForm } from "@/components/modules/quality/workstream-form";
import { qualityDeciders, qualityInput, qualityLink } from "@/lib/quality/workstream";
import type { createClient } from "@/lib/supabase/server";

const shape = z.object({
  panels: z.object({ id: z.string(), code: z.string(), name: z.string(), specification: z.string(),
    sample_location: z.string(), assessment_conditions: z.string(), has_photo: z.boolean() }).array(),
  photos: z.object({ id: z.string(), file_name: z.string() }).array(),
});

export async function loadFinishingShadeEvidence(db: Awaited<ReturnType<typeof createClient>>, job: string) {
  const result = await db.rpc("get_finishing_shade_evidence", { p_job: job });
  const parsed = shape.safeParse(result.data);
  return !result.error && parsed.success && parsed.data.panels.length ? parsed.data : null;
}

export function FinishingShadeEvidence({ job, role, evidence }: { job: string; role: string; evidence: z.infer<typeof shape> }) {
  return <QualityCard title="Approved shade panels">
    <ul className="divide-y divide-slate-200">
      {evidence.panels.map(panel => <li className="space-y-2 py-3 text-sm" key={panel.id}>
        <h3 className="font-semibold">{panel.code} · {panel.name}</h3>
        <p>{panel.specification} · {panel.assessment_conditions}</p>
        <p className="text-slate-600">Sample location {panel.sample_location}</p>
        {panel.has_photo && <Link className={qualityLink} href={`/api/quality/shade-photo/${panel.id}`}>Open approved shade photo</Link>}
        {qualityDeciders.includes(role) && evidence.photos.length > 0 && (
          <QualityMutationForm operation="shade.photo" label="Attach approved photo" ids={{ id: panel.id, finishing: job }}>
            <QualityField label="Approved document photo"><select name="photo" className={qualityInput} required>
              <option value="">Select a photo</option>
              {evidence.photos.map(photo => <option key={photo.id} value={photo.id}>{photo.file_name}</option>)}
            </select></QualityField>
          </QualityMutationForm>
        )}
        {!panel.has_photo && !evidence.photos.length && <p className="text-slate-600">Photo evidence is pending.</p>}
      </li>)}
    </ul>
  </QualityCard>;
}
