import type { SupabaseClient } from "@supabase/supabase-js";
import { entityLink } from "../entities/registry.ts";

type BilletSource = {
  production_job_id: string;
  foundry_batch_id: string | null;
  outsourced_batch_id: string | null;
};

type SourceLink = { label: string; href: string };

export async function loadBilletSourceEvidence(
  db: Pick<SupabaseClient, "from">,
  companyId: string,
  usedBillets: BilletSource[],
) {
  const heatIds = [...new Set(usedBillets.flatMap(billet => billet.foundry_batch_id ? [billet.foundry_batch_id] : []))];
  const lotIds = [...new Set(usedBillets.flatMap(billet => billet.outsourced_batch_id ? [billet.outsourced_batch_id] : []))];
  const [heats, lots] = await Promise.all([
    heatIds.length ? db.from("foundry_batches").select("id, heat_number, batch_number").eq("company_id", companyId).in("id", heatIds) : null,
    lotIds.length ? db.from("outsourced_billet_batches").select("id, batch_number").eq("company_id", companyId).in("id", lotIds) : null,
  ]);
  const heatLabels = new Map((heats?.data ?? []).map(heat => [heat.id, heat.heat_number || heat.batch_number]));
  const lotLabels = new Map((lots?.data ?? []).map(lot => [lot.id, lot.batch_number]));
  const byJob = new Map<string, { links: Map<string, SourceLink>; unresolved: boolean }>();
  for (const billet of usedBillets) {
    const group = byJob.get(billet.production_job_id) ?? { links: new Map<string, SourceLink>(), unresolved: false };
    const heat = billet.foundry_batch_id;
    const lot = billet.outsourced_batch_id;
    const link = heat && !lot && heatLabels.has(heat) ? entityLink("foundry_batch", heat)
      : lot && !heat && lotLabels.has(lot) ? entityLink("outsourced_billet_batch", lot) : null;
    if (link) {
      const number = heat ? heatLabels.get(heat) : lotLabels.get(lot);
      group.links.set(link.href, { href: link.href, label: number ? `${link.label} ${number}` : link.label });
    } else {
      group.unresolved = true;
    }
    byJob.set(billet.production_job_id, group);
  }
  return { byJob, unavailable: Boolean(heats?.error || lots?.error) };
}
