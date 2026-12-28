import Link from "next/link";
import { LotResolutions, ResolveLot } from "@/components/modules/fs-pending/stock-closing";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getSessionContext } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/layout/page-header";
import { BilletIdentityMap } from "@/components/modules/inventory/billet-identity-map";
import { entityLink } from "@/lib/entities/registry";
import { ReconciliationSignoff } from "@/components/modules/inventory/reconciliation-signoff";
import { OpeningCountReview, openingCountReviews } from "@/components/modules/inventory/opening-count-review";
import { formatDate } from "@/lib/utils/format";

const quantity=z.union([z.number().finite(),z.string().regex(/^-?\d+(\.\d+)?$/)]);
const qualityState={
  unmapped:"Identity pending",
  incoming_hold:"Incoming lot hold",
  laboratory_hold:"Laboratory hold",
  linked_checks_clear:"Linked checks clear"
} as const;
const schema=z.object({total:z.number(),scope:z.string(),rows:z.array(z.object({id:z.string(),batch_number:z.string(),alloy:z.string(),temper:z.string(),total_weight_kg:quantity,historical_available_kg:quantity,
  physical_available_kg:quantity.nullable(),physical_unallocated_kg:quantity.nullable(),
  linked_quality_state:z.enum(["unmapped","incoming_hold","laboratory_hold","linked_checks_clear"]),latest_lab_request_id:z.string().guid().nullable(),
  foundry_batch_id:z.string().nullable(),outsourced_batch_id:z.string().nullable(),laboratory_requests:z.number(),incoming_releases:z.number()}))});
export default async function BilletIdentityPage({searchParams}:{searchParams:Promise<{page?:string;q?:string}>}) {
  const context=await getSessionContext();if(!["owner","admin","inventory_manager","production_manager","factory_manager","quality"].includes(context.role))redirect("/inventory");
  const p=await searchParams;const page=Math.min(100000,Math.max(1,Number.parseInt(p.page??"1",10)||1));const q=(p.q??"").slice(0,100);
  const db=await createClient();const result=await db.rpc("get_billet_identity_reconciliation",{p_page:page,p_search:q});const parsed=schema.safeParse(result.data);
  const lotIds = parsed.success ? parsed.data.rows.map(row => row.id) : [];
  const [verificationResult, reviewResult] = lotIds.length ? await Promise.all([
    db.rpc("get_billet_history_verifications", { p_lots: lotIds }), db.rpc("get_opening_count_reviews", { p_kind: "billet", p_ids: lotIds })
  ]) : [null, null];
  const verification=z.array(z.object({legacy_lot_id:z.string().guid(),verified_at:z.string()})).safeParse(verificationResult?.data??[]);
  const reviews = openingCountReviews.safeParse(reviewResult?.data ?? []);
  const reviewed = new Map(reviews.success ? reviews.data.map(row => [row.record_id, row]) : []);
  const confirmed=new Map(verification.success?verification.data.map(row=>[row.legacy_lot_id,row.verified_at]):[]);
  const verificationAvailable=!verificationResult?.error&&verification.success;
  const href=(n:number)=>`?${new URLSearchParams({page:String(n),q})}`;const canMap=["owner","admin","inventory_manager"].includes(context.role);
  if(parsed.success&&page>Math.max(1,Math.ceil(parsed.data.total/10)))redirect(href(Math.max(1,Math.ceil(parsed.data.total/10))));
  return <div className="space-y-5"><PageHeader title="Billet identity reconciliation" description="Resolve legacy aggregate lots against existing counted physical billets without creating duplicate metal."/>
    <form className="flex gap-3"><label><span className="form-label">Legacy batch number</span><input className="form-input" name="q" defaultValue={q} maxLength={100}/></label><button className="rounded-xl border px-4 font-bold">Search</button></form>
    {result.error||!parsed.success?<p role="alert">Billet identity evidence is unavailable. No stock has been inferred.</p>:<>
      <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">{parsed.data.scope}</p>
      <div className="overflow-x-auto rounded-2xl border bg-white"><table className="industrial-table"><thead><tr><th>Legacy lot</th><th>Recorded kg</th><th>Physical stores kg</th><th>Linked quality checks</th><th>Identity</th></tr></thead><tbody>{parsed.data.rows.map(row=>{
        const lot=entityLink("foundry_batch",row.foundry_batch_id)??entityLink("outsourced_billet_batch",row.outsourced_batch_id);
        const lab=entityLink("lab_request",row.latest_lab_request_id);
        const review=reviewed.get(row.id);
        return <tr key={row.id}>
          <td>{row.batch_number}<p className="text-xs">{row.alloy} {row.temper}</p></td>
          <td>{row.total_weight_kg} total, {row.historical_available_kg} historical available</td>
          <td>{row.physical_available_kg??"Unmapped"}{row.physical_unallocated_kg!==null?<p className="text-xs">{row.physical_unallocated_kg} unallocated</p>:null}</td>
          <td><p className="font-semibold">{qualityState[row.linked_quality_state]}</p><p className="text-xs">{row.laboratory_requests} lab requests, {row.incoming_releases} incoming releases</p>
            {lab?<Link className="underline" href={lab.href}>Latest lab request</Link>:null}</td>
          <td>{lot?<><Link className="underline" href={lot.href}>{lot.label}</Link>
            {review ? <OpeningCountReview review={review} /> : !verificationAvailable ? <p className="text-xs text-amber-800">Verification status unavailable</p>
              : confirmed.has(row.id) ? <p className="text-xs text-green-800">Verified {formatDate(confirmed.get(row.id))}</p> : <p className="text-xs">Physical count verification pending</p>}
            {canMap ? <ReconciliationSignoff kind="billet" id={row.id} /> : null}</>:
            canMap?<><BilletIdentityMap legacyId={row.id}/>{Number(row.historical_available_kg)>0?<ResolveLot lotId={row.id} lots={parsed.data.rows.map(lot=>({id:lot.id,label:lot.batch_number}))}/>:null}</>:"Stores reconciliation required"}</td>
        </tr>;
      })}{!parsed.data.rows.length?<tr><td colSpan={5}>No legacy billet lots match.</td></tr>:null}</tbody></table></div>
      <LotResolutions />
      <nav className="flex gap-4" aria-label="Billet reconciliation pages"><span>Page {page}</span>{page>1?<Link href={href(page-1)}>Previous</Link>:null}{page*10<parsed.data.total?<Link href={href(page+1)}>Next</Link>:null}</nav>
    </>}
  </div>;
}
