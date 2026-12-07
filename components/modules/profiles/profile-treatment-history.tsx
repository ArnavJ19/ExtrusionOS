import Link from "next/link";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { DetailRecordPages, detailPageRange, type DetailSearch } from "@/components/modules/shared/detail-record-pages";
import { businessWorkflowHref } from "@/lib/navigation/business-workflows";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";
import { canReadSpecialist } from "@/lib/workflow/specialist";
import type { SessionContext } from "@/types/app";

const treatmentHistory = z.object({
  count: z.number().int().nonnegative(),
  rows: z.array(z.object({
    id: z.string().guid(), batch_number: z.string(), status: z.string(), created_at: z.string(),
    recipe_id: z.string().guid(), recipe_code: z.string(), recipe_name: z.string(), revision: z.number().int(),
  })).max(10),
});

export async function ProfileTreatmentHistory({ id, context, search }: { id: string; context: SessionContext; search: DetailSearch }) {
  if (context.dealerId || !canReadSpecialist(context.role, "treatment")) return null;
  const { page } = detailPageRange(search, "treatmentPage");
  const db = await createClient();
  const result = await db.rpc("get_profile_treatment_history", { p_profile: id, p_page: page });
  const parsed = treatmentHistory.safeParse(result.data);
  const data = !result.error && parsed.success ? parsed.data : null;

  return <Card id="profile-treatment-history" className="scroll-mt-32">
    <CardHeader><h2 className="section-title">Heat-treatment recipes used</h2></CardHeader>
    <CardContent>
      {!data ? <p role="status" className="text-sm text-slate-700">Treatment history could not be loaded. Refresh to retry.</p>
        : data.rows.length ? <ul className="divide-y" aria-label="Recorded treatment batches">{data.rows.map(row => <li key={row.id} className="space-y-1 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <Link className="font-bold underline" href={businessWorkflowHref("specialist", "treatment", row.id)!}>{row.batch_number}</Link>
            <Badge value={row.status} /><span className="text-slate-700">{formatDate(row.created_at)}</span>
          </div>
          <Link className="font-semibold underline" href={businessWorkflowHref("specialist", "treatment", row.recipe_id)!}>{row.recipe_code} rev {row.revision} · {row.recipe_name}</Link>
        </li>)}</ul> : <p className="text-sm text-slate-700">No linked treatment batches on this page.</p>}
      <DetailRecordPages search={search} field="treatmentPage" path={`/profiles/${id}`} anchor="profile-treatment-history"
        count={data?.count ?? null} label="treatment batches" />
    </CardContent>
  </Card>;
}
