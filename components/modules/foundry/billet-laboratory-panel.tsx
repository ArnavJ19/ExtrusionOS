import Link from "next/link";
import { z } from "zod";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { DetailRecordPages, detailPageRange, type DetailSearch } from "@/components/modules/shared/detail-record-pages";
import { getSessionContext } from "@/lib/auth";
import { entityLink } from "@/lib/entities/registry";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/utils/format";
import { canReadSpecialist, canUseSpecialistAction } from "@/lib/workflow/specialist";

const historySchema = z.object({
  held: z.boolean(),
  total: z.number().int().nonnegative(),
  rows: z.array(z.object({
    id: z.string().uuid(), request_number: z.string(), sample_ref: z.string(),
    status: z.string(), decision: z.string().nullable(), created_at: z.string()
  }))
});

type LotKind = "cast_billet_lot" | "purchased_billet_lot";

export async function BilletLaboratoryPanel({ kind, id, search = {} }: { kind: LotKind; id: string; search?: DetailSearch }) {
  const context = await getSessionContext();
  if (context.dealerId || !canReadSpecialist(context.role, "lab")) return null;

  const db = await createClient();
  const page = detailPageRange(search, "labPage").page;
  const { data, error } = await db.rpc("get_physical_billet_laboratory", { p_kind: kind, p_id: id, p_page: page });
  if (!data && !error) return null;

  const history = historySchema.safeParse(data);
  const foundry = kind === "cast_billet_lot";
  const key = foundry ? "canonical_foundry_batch_id" : "canonical_outsourced_batch_id";
  const path = entityLink(foundry ? "foundry_batch" : "outsourced_billet_batch", id)?.href;
  const createQuery = new URLSearchParams({ action: "lab.request", [key]: id });

  return <Card id="billet-laboratory" className="scroll-mt-20">
    <CardHeader><div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="section-title">Billet laboratory history</h2>
      {!error && history.success && canUseSpecialistAction(context.role, "lab.request") ?
        <Link className="min-h-11 inline-flex items-center font-semibold underline" href={`/tasks/specialist/new?${createQuery}`}>Request laboratory testing</Link> : null}
    </div></CardHeader>
    <CardContent className="space-y-2">
      {error || !history.success ? <p role="alert" className="text-sm">Laboratory history could not be loaded.</p> : <>
        {history.data.held ? <p className="text-sm font-semibold text-amber-800">Laboratory hold. Quality review is required before further allocation, issue or use.</p>
          : <p className="text-sm">{history.data.total ? "No open laboratory hold." : "No linked laboratory requests."}</p>}
        {history.data.rows.length ? <ul className="divide-y text-sm">{history.data.rows.map(row => <li key={row.id} className="space-y-1 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Link className="break-words font-semibold underline" href={entityLink("lab_request", row.id)?.href ?? "/tasks/specialist/database?view=lab"}>{row.request_number}</Link>
            <Badge value={row.status} />{row.decision ? <Badge value={row.decision} /> : null}
          </div>
          <p className="break-words">Sample {row.sample_ref} | {formatDate(row.created_at)}</p>
        </li>)}</ul> : history.data.total ? <p className="text-sm">No laboratory requests on this page.</p> : null}
        {path ? <DetailRecordPages search={search} field="labPage" path={path} anchor="billet-laboratory" count={history.data.total} label="laboratory requests" /> : null}
      </>}
    </CardContent>
  </Card>;
}
