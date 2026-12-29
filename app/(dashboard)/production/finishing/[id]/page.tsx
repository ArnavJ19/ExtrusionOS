import { RecordNextAction } from "@/components/modules/shared/record-next-action";
import { RecordMedia } from "@/components/modules/floor/media-capture";
import Link from 'next/link';
import {redirect} from 'next/navigation';
import {Card,CardHeader,CardContent} from '@/components/ui/card';
import {Badge} from '@/components/ui/badge';
import {ErrorState} from '@/components/ui/error-state';
import {PageHeader} from '@/components/layout/page-header';
import {FinishingWorkflowBoard} from '@/components/modules/finishing-workflow-board';
import {getSessionContext} from '@/lib/auth';
import {can} from '@/lib/auth/permissions';
import {createClient} from '@/lib/supabase/server';
import {formatDate,formatWeight} from '@/lib/utils/format';
import {getFinishingWorkloadOptions,loadFinishingWorkload,toFinishingWorkflowJob,type FinishingWorkload} from '@/lib/workflow/finishing-workload';
import {ErpControlPanel} from '@/components/modules/erp-control-panel';
import {finishingRejectControls} from '@/lib/workflow/erp-control-panels';
import {custodyReaders,qualityLink,traceHref,tracePath,traceReaders} from '@/lib/quality/workstream';
import {FinishingShadeEvidence,loadFinishingShadeEvidence} from '@/components/modules/quality/finishing-shade-evidence';
import {FinishingCustody} from '@/components/modules/production/finishing-custody';
import { canReadControl } from '@/lib/workflow/operations-control';
import {LotReleaseEvidence} from '@/components/modules/quality/lot-release-evidence';
import {FinishingReceiptMeasurements} from '@/components/modules/production/finishing-receipt-measurements';
import {RecordHistory} from '@/components/modules/shared/record-history';

export default async function FinishingReceiptPage({params}:{params:Promise<{id:string}>}){
  const context=await getSessionContext();if(!can(context.role,'read','production'))redirect('/dashboard');
  const {id}=await params;let data:FinishingWorkload|null=null;
  const canReadCustody=!context.dealerId&&custodyReaders.includes(context.role);
  let shadeEvidence:Awaited<ReturnType<typeof loadFinishingShadeEvidence>>=null;
  const db=await createClient();
  try{
    data=await loadFinishingWorkload(db,context.companyId,getFinishingWorkloadOptions({},id));
    if(data?.rows.length&&canReadCustody)shadeEvidence=await loadFinishingShadeEvidence(db,id);
  }catch{/* Show movement only for a verified receipt. Optional shade evidence may be unavailable. */}
  const row=data?.rows[0];
  const [custody,release,lotResult]=await Promise.all([
    row&&!context.dealerId?db.rpc('get_finishing_custody',{p_job:id}):null,
    row&&!context.dealerId&&context.role!=='viewer'?db.rpc('get_lot_release_evidence',{p_profile_stock_batch:null,p_finishing_job:id}):null,
    row&&!context.dealerId?db.from('finishing_jobs').select('production_allocation_id,issued_pieces,issued_length_m,lot_source_reference,finishing_lot_receipt_measurements(pieces,length_m,source_reference)')
      .eq('company_id',context.companyId).eq('id',id).maybeSingle():null
  ]);
  const lot=lotResult?.data;
  const measurements=lot?.finishing_lot_receipt_measurements;
  const accepted=Array.isArray(measurements)?measurements[0]:measurements;
  const allocation=lot?.production_allocation_id ? await db.from('production_job_lines').select('order_item_id,order_items(section_number,item_description)')
    .eq('company_id',context.companyId).eq('allocation_id',lot.production_allocation_id).maybeSingle() : null;
  const item=allocation?.data?.order_items;
  const line=Array.isArray(item)?item[0]:item;
  const rejectControls=row?finishingRejectControls(context,{id,rejection_weight_kg:row.rejection_weight_kg}):[];
  return <div className="space-y-6"><Link href="/production/finishing/database" className="text-sm font-semibold text-slate-500 hover:text-orange">Back to Finishing Database</Link>
    {!data||!row?<><ErrorState title="Finishing receipt is unavailable" description="Its source, quantities and retry identity could not be verified."/><Link href={`/production/finishing/${encodeURIComponent(id)}`} className="text-sm font-semibold text-orange">Retry loading receipt</Link></>:<>
      <PageHeader title={`${row.order_number??'Order'} / ${row.job_number??'Production'}`} description={row.retry_of_finishing_job_id?'Corrective finishing receipt. The original source remains retained.':'Original finishing receipt. Corrective processing retains a separate receipt.'}/>
      {canReadCustody && <div className="flex flex-wrap gap-4 text-sm">
        <Link href={`${tracePath}?view=custody`} className={qualityLink}>Vendor custody register</Link>
        {traceReaders.includes(context.role) && <Link href={traceHref(id, 'finishing')} className={qualityLink}>Trace finishing material</Link>}
      </div>}
      <RecordNextAction context={context} record={{ kind: "finishing", id, status: row.status }} />
      <Card><CardHeader><h2 className="section-title">Recorded Receipt</h2><Badge value={row.status}/></CardHeader><CardContent className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
        {[['Input',formatWeight(row.input_weight_kg)],['Accepted',row.output_weight_kg===null?'Not recorded':formatWeight(row.output_weight_kg)],['Recorded rejected',row.rejection_weight_kg===null?'Not recorded':formatWeight(row.rejection_weight_kg)],['Remaining rejected',formatWeight(row.remaining_rejected_kg)],['Vendor',row.vendor_name??'In-house / not assigned'],['Sent',formatDate(row.sent_date)],['Received',formatDate(row.received_date)],['Remarks',row.remarks??'No remarks']].map(([label,value])=><div key={label} className="min-w-0"><p className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p><p className="mt-1 break-words text-sm font-semibold text-slate-950">{value}</p></div>)}
      </CardContent></Card>
      {!context.dealerId ? <RecordMedia parentKind="finishing_job" parentId={id} /> : null}
      {!context.dealerId ? <RecordHistory type="finishing_jobs" id={id} /> : null}
      {custody?<FinishingCustody result={custody} mayReview={canReadControl(context.role, "custody")}/>:null}
      {lot?.production_allocation_id ? <section className="space-y-2 rounded-xl border bg-white p-4 text-sm">
        <h2 className="font-bold">Measured order line allocation</h2>
        {row.order_id ? <Link className="underline" href={`/orders/${row.order_id}`}>{line?.section_number || line?.item_description || 'Open order line'}</Link> : null}
        <p>{lot.issued_pieces} issued pieces / {lot.issued_length_m} m</p>
        <p className="break-words">{lot.lot_source_reference}</p>
        {accepted ? <p>{accepted.pieces} accepted pieces / {accepted.length_m} m. {accepted.source_reference}</p>
          : ['completed','rejected'].includes(row.status) && Number(row.output_weight_kg) > 0 && can(context.role,'update','production') ?
            <FinishingReceiptMeasurements lot={id} version={row.updated_at} issuedPieces={Number(lot.issued_pieces)} issuedMetres={Number(lot.issued_length_m)} /> : null}
      </section> : null}
      {release?<LotReleaseEvidence result={release} mayOpenQuality={can(context.role,'read','quality')}/>:null}
      {['received','completed','rejected'].includes(row.status) && !context.dealerId ? <Link className="inline-block text-sm font-semibold underline"
        href={`/production/metal-balance?stage=finishing&id=${id}`}>Review finishing weight balance</Link> : null}
      <div className="flex flex-wrap gap-3">{row.retry_of_finishing_job_id?<Link href={`/production/finishing/${row.retry_of_finishing_job_id}`} className="text-sm font-semibold text-orange">Open rejected source</Link>:null}{row.corrective_retry?<Link href={`/production/finishing/${row.corrective_retry.id}`} className="text-sm font-semibold text-orange">Open corrective retry</Link>:null}<Link href={`/production/finishing?production_job_id=${row.production_job_id}`} className="text-sm font-semibold text-orange">View production finishing balance</Link></div>
      {['completed','not_required'].includes(row.status)?<p className="rounded-2xl border border-slate-200 bg-white p-4 text-sm font-semibold text-slate-600">This terminal receipt is retained as evidence. Accepted finishing output still requires separate QC and packaging release.</p>:<Card><CardHeader><h2 className="section-title">Finishing Movement</h2></CardHeader><CardContent><FinishingWorkflowBoard key={`${row.id}:${row.updated_at}:${row.corrective_retry?.id??''}`} jobs={[toFinishingWorkflowJob(row)]} vendors={data.vendors} canUpdate={can(context.role,'update','production')}/></CardContent></Card>}
      <ErpControlPanel title='Finishing rejects' actions={rejectControls}/>
      {shadeEvidence && <FinishingShadeEvidence job={id} role={context.role} evidence={shadeEvidence} />}
    </>}
  </div>;
}
