begin;
set local lock_timeout='5s';

create table private.fs_metal_tolerance_revisions (
  company_id uuid not null,
  stage text not null check(stage in ('extrusion','finishing','dispatch')),
  revision integer not null check(revision>0),
  request_id uuid not null,
  fixed_kg numeric(12,3) not null check(fixed_kg between 0 and 100000),
  percent numeric(7,3) not null check(percent between 0 and 100),
  approval_reference text not null check(length(approval_reference) between 5 and 500),
  approved_by uuid not null,
  approved_at timestamptz not null default clock_timestamp(),
  primary key(company_id,stage,revision),
  unique(company_id,request_id),
  foreign key(company_id,approved_by) references public.app_users(company_id,id)
);
alter table private.fs_metal_tolerance_revisions enable row level security;
revoke all on private.fs_metal_tolerance_revisions from public,anon,authenticated,service_role;
create trigger fs_metal_tolerance_immutable before update or delete on private.fs_metal_tolerance_revisions
  for each row execute function private.fs_immutable_ledger();

create function public.approve_metal_tolerance(p_request uuid,p_stage text,p_kg numeric,p_percent numeric,p_reference text) returns integer
language plpgsql security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin']);
  v private.fs_metal_tolerance_revisions; ref text:=btrim(p_reference);
begin
  if num_nulls(p_request,p_stage,p_kg,p_percent,ref)<>0 or p_stage not in ('extrusion','finishing','dispatch')
    or not (p_kg between 0 and 100000 and p_percent between 0 and 100) or p_kg<>round(p_kg,3) or p_percent<>round(p_percent,3)
    or length(ref) not between 5 and 500 then raise exception 'Record the approved kilogram and percentage limits and their source' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(c||':metal-tolerance',0));
  select * into v from private.fs_metal_tolerance_revisions where (company_id,request_id)=(c,p_request);
  if found then
    if (v.stage,v.fixed_kg,v.percent,v.approval_reference,v.approved_by) is not distinct from (p_stage,p_kg,p_percent,ref,auth.uid()) then
      return v.revision;
    end if;
    raise exception 'Approval request was already used for a different limit' using errcode='23505';
  end if;
  insert into private.fs_metal_tolerance_revisions(company_id,stage,revision,request_id,fixed_kg,percent,approval_reference,approved_by)
    select c,p_stage,coalesce(max(revision),0)+1,p_request,p_kg,p_percent,ref,auth.uid()
    from private.fs_metal_tolerance_revisions where (company_id,stage)=(c,p_stage)
    returning revision into v.revision;
  return v.revision;
end;
$$;

create view private.fs_metal_billet_inputs as
select i.company_id,i.production_job_id,i.billet_id,b.id is not null consumed,b.measured_weight_kg,
  coalesce(b.measured_weight_kg,b.weight_kg) issued_kg,b.foundry_batch_id,b.outsourced_batch_id,
  coalesce(h.batch_number,s.supplier_heat_number) heat_label,
  (h.id is not null and exists(select 1 from public.foundry_chemistry_tests t
    where (t.company_id,t.foundry_batch_id)=(h.company_id,h.id) and t.specification_id is not null and t.result='pass' and t.approved_at is not null))
  or (s.id is not null and nullif(btrim(s.supplier_heat_number),'') is not null and exists (
    select 1 from public.incoming_stock_releases r join public.incoming_dispositions d
      on (d.company_id,d.receipt_line_id,d.id)=(r.company_id,r.receipt_line_id,r.receipt_acceptance_id)
    where (r.company_id,r.canonical_outsourced_batch_id)=(s.company_id,s.id) and d.reversed_at is null
      and d.disposition in ('accept','concession') and nullif(btrim(d.certificate_ref),'') is not null)) as heat_evidence
from public.production_billet_issues i
left join public.foundry_billets b on (b.company_id,b.id,b.production_job_id)=(i.company_id,i.billet_id,i.production_job_id)
  and b.status='consumed'
left join public.foundry_batches h on (h.company_id,h.id)=(b.company_id,b.foundry_batch_id)
left join public.outsourced_billet_batches s on (s.company_id,s.id)=(b.company_id,b.outsourced_batch_id);

create function private.fs_trace_job_heat_state(p_company uuid,p_job uuid) returns text
language sql stable set search_path=pg_catalog as $$
  select case when count(*)=0 or not bool_and(i.consumed) or exists (
    select 1 from public.foundry_billets b where (b.company_id,b.production_job_id)=(p_company,p_job) and b.status='consumed'
      and not exists(select 1 from public.production_billet_issues x
        where (x.company_id,x.production_job_id,x.billet_id)=(b.company_id,b.production_job_id,b.id))) then 'missing_consumed_billet'
    when not bool_and(i.heat_evidence) then 'missing_heat_evidence' else 'traced' end
  from private.fs_metal_billet_inputs i where (i.company_id,i.production_job_id)=(p_company,p_job);
$$;

create function private.fs_metal_balance_evidence(p_company uuid,p_stage text,p_id uuid default null)
returns table(id uuid,label text,record_date date,basis_kg numeric,accounted_kg numeric,ready boolean,details jsonb)
language sql stable set search_path=pg_catalog as $$
  select j.id,coalesce(j.job_number,j.id::text),j.planned_date,i.issued_kg,
    coalesce(j.actual_quantity_kg,0)+s.scrap_kg,
    i.all_weighed and i.issued_kg>0 and not exists(select 1 from public.foundry_billets b
      where (b.company_id,b.production_job_id)=(j.company_id,j.id) and b.status='consumed' and not exists (
        select 1 from public.production_billet_issues x where (x.company_id,x.production_job_id,x.billet_id)=(b.company_id,j.id,b.id))),
    jsonb_build_object('profile_kg',j.actual_quantity_kg,'press_scrap_kg',s.scrap_kg,'issued_billets',i.n)
  from public.production_jobs j
  cross join lateral (select sum(x.issued_kg) issued_kg,count(*) n,coalesce(bool_and(x.consumed and coalesce(x.measured_weight_kg>0,false)),false) all_weighed
    from private.fs_metal_billet_inputs x where (x.company_id,x.production_job_id)=(j.company_id,j.id)) i
  cross join lateral (select coalesce(sum(r.weight_kg-coalesce(r0.reversed_weight_kg,0)),0) scrap_kg
    from public.scrap_records r left join public.scrap_record_reversals r0 on (r0.company_id,r0.scrap_record_id)=(r.company_id,r.id)
    where (r.company_id,r.production_job_id)=(j.company_id,j.id)) s
  where p_stage='extrusion' and j.company_id=p_company and j.status='completed' and (p_id is null or j.id=p_id)
  union all
  select f.id,coalesce(j.job_number,'Finishing receipt')||' / '||right(f.id::text,8),coalesce(f.received_date,f.sent_date,f.planned_date),
    f.input_weight_kg,coalesce(f.output_weight_kg,0)+coalesce(f.rejection_weight_kg,0)+a.explained_kg,
    f.status in ('completed','rejected') and f.received_date is not null and f.input_weight_kg>0
      and f.output_weight_kg is not null and f.rejection_weight_kg is not null,
    jsonb_build_object('accepted_kg',f.output_weight_kg,'rejected_kg',f.rejection_weight_kg,'documented_adjustment_kg',a.explained_kg,
      'loss_claim_kg',a.claimed_kg,'status',f.status,'allocation_id',f.production_allocation_id,'production_job_id',f.production_job_id,
      'vendor_custody_kg',case when ledger.opening_custody like 'vendor:%' then (private.fs_stock_custody_balance(ledger,ledger.opening_custody)).kg end)
  from public.finishing_jobs f join public.production_jobs j on (j.company_id,j.id)=(f.company_id,f.production_job_id)
  left join public.stock_ledger_accounts ledger on (ledger.company_id,ledger.finishing_job_id)=(f.company_id,f.id)
  cross join lateral (select coalesce(sum(quantity_kg) filter(where category in ('returned_unprocessed','process_loss')),0) explained_kg,
    coalesce(sum(quantity_kg) filter(where category='lost_claimed'),0) claimed_kg from public.finishing_custody_adjustments a0
    where (a0.company_id,a0.finishing_job_id)=(f.company_id,f.id) and reversed_at is null) a
  where p_stage='finishing' and f.company_id=p_company and f.status not in ('planned','not_required') and (p_id is null or f.id=p_id)
  union all
  select d.id,coalesce(d.dispatch_number,d.id::text),(d.actual_dispatched_at at time zone 'Asia/Kolkata')::date,
    (p.weights->>'expected_kg')::numeric,w.net_kg,p.weights->>'expected_kg' is not null and w.net_kg is not null,
    jsonb_build_object('packed_metal_kg',p.weights->'metal_kg','packed_tare_kg',p.weights->'packaging_kg',
      'bundle_count',p.weights->'bundles','weighing_id',w.id)
  from public.dispatches d
  cross join lateral (select private.weighing_expected(d.company_id,'dispatch',d.id,null) weights) p
  left join public.weighing_sessions w on (w.company_id,w.dispatch_id)=(d.company_id,d.id) and w.status='finalized'
  where p_stage='dispatch' and d.company_id=p_company and d.actual_dispatched_at is not null and (p_id is null or d.id=p_id);
$$;

create function private.fs_metal_balance_rows(p_company uuid,p_stage text,p_id uuid default null)
returns table(id uuid,label text,record_date date,basis_kg numeric,accounted_kg numeric,unexplained_kg numeric,
  tolerance_kg numeric,state text,details jsonb)
language sql stable set search_path=pg_catalog as $$
  with policy as (select * from private.fs_metal_tolerance_revisions where (company_id,stage)=(p_company,p_stage) order by revision desc limit 1)
  select e.id,e.label,e.record_date,e.basis_kg,e.accounted_kg,
    case when e.ready then round(e.basis_kg-e.accounted_kg,3) end,
    lim.kg,case when not coalesce(e.ready,false) then 'evidence_pending' when lim.kg is null then 'tolerance_pending'
      when abs(round(e.basis_kg-e.accounted_kg,3))>lim.kg then 'outside_tolerance' else 'within_tolerance' end,e.details
  from private.fs_metal_balance_evidence(p_company,p_stage,p_id) e left join policy t on true
  cross join lateral(select case when t.revision is not null and e.basis_kg is not null then greatest(t.fixed_kg,round(e.basis_kg*t.percent/100,3)) end kg) lim;
$$;

create function public.get_metal_balance(p_stage text,p_record uuid default null,p_page integer default 1,
  p_search text default '',p_from date default null,p_to date default null) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','production_manager','production','inventory_manager',
  'quality','accounts','dispatch_manager','dispatch','viewer']);
begin
  if p_stage is null or p_stage not in ('extrusion','finishing','dispatch') or p_page is null or p_page not between 1 and 100000
    or length(coalesce(p_search,''))>100 or p_from>p_to then raise exception 'Invalid reconciliation filter' using errcode='22023'; end if;
  return (with filtered as materialized (select * from private.fs_metal_balance_rows(c,p_stage,p_record) r
    where position(lower(coalesce(p_search,'')) in lower(r.label))>0
      and (p_from is null or r.record_date>=p_from) and (p_to is null or r.record_date<=p_to)),
    page as (select * from filtered order by record_date desc nulls last,id limit 10 offset (p_page-1)*10)
    select jsonb_build_object('total',(select count(*) from filtered),'rows',coalesce((select jsonb_agg(to_jsonb(r)
      order by record_date desc nulls last,id) from page r),'[]'::jsonb),
      'policy',(select jsonb_build_object('revision',t.revision,'fixed_kg',t.fixed_kg,'percent',t.percent,'approval_reference',t.approval_reference,
        'approved_by',u.full_name,'approved_at',t.approved_at) from private.fs_metal_tolerance_revisions t
        join public.app_users u on (u.company_id,u.id)=(t.company_id,t.approved_by)
        where (t.company_id,t.stage)=(c,p_stage) order by t.revision desc limit 1)));
end;
$$;

create view private.fs_metal_stock_edges as
select company_id,source_batch_id parent_id,output_batch_id child_id from public.cutting_actual_runs where output_batch_id is not null
union all select company_id,source_batch_id,remnant_batch_id from public.cutting_actual_runs where remnant_batch_id is not null
union all select l.company_id,l.from_id,l.to_id from public.material_lineage_links l
  left join public.bundle_transformations t on (t.company_id,t.id)=(l.company_id,l.transformation_id)
  where l.from_type='stock_batch' and l.to_type='stock_batch' and (l.transformation_id is null or t.status='completed');

create function private.fs_metal_stock_ancestry(p_company uuid,p_stock uuid)
returns table(job_id uuid,missing_origin boolean) language sql stable set search_path=pg_catalog as $$
  with recursive ancestors(id) as (
    select p_stock where p_stock is not null
    union select e.parent_id from ancestors a join private.fs_metal_stock_edges e on (e.company_id,e.child_id)=(p_company,a.id)
  ) select distinct coalesce(b.production_job_id,p.production_job_id),
    coalesce(b.production_job_id,p.production_job_id) is null and not exists(select 1 from private.fs_metal_stock_edges e
      where (e.company_id,e.child_id)=(p_company,a.id))
  from ancestors a left join public.profile_stock_batches b on (b.company_id,b.id)=(p_company,a.id)
  left join public.packaging_jobs p on (p.company_id,p.id)=(b.company_id,b.packaging_job_id);
$$;

create view private.fs_metal_trace_bundles as
select p.company_id,p.id,p.bundle_number,p.net_weight_kg,p.dispatch_id,p.finishing_job_id,p.order_item_id,
  p.production_job_id,p.profile_stock_batch_id,false prepared
from public.packing_list_items p
union all
select p.company_id,p.id,p.bundle_number,p.gross_weight_kg-p.tare_weight_kg,null::uuid,p.finishing_job_id,
  coalesce(l.order_item_id,f.order_item_id,j.source_line_id),coalesce(l.production_job_id,j.id),
  coalesce(r.profile_stock_batch_id,f.profile_stock_batch_id),true
from public.prepared_physical_bundles p
left join public.production_job_lines l on p.source_kind='production' and (l.company_id,l.allocation_id)=(p.company_id,p.source_line_id)
left join public.production_jobs j on p.source_kind='production' and (j.company_id,j.id)=(p.company_id,p.source_line_id)
left join public.profile_stock_reservations r on p.source_kind='reservation' and (r.company_id,r.id)=(p.company_id,p.source_line_id)
left join public.order_dealer_stock_fulfillments f on p.source_kind='dealer_stock' and (f.company_id,f.id)=(p.company_id,p.source_line_id)
where p.dispatch_id is null;

create function public.get_metal_trace(p_kind text,p_reference text,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','production_manager','production','inventory_manager',
  'quality','accounts','dispatch_manager','dispatch','viewer']);
  ref text:=btrim(p_reference); target uuid; target_label text; matches bigint;
begin
  if p_kind is null or p_kind not in ('heat','invoice') or ref is null or length(ref) not between 1 and 100
    or p_page is null or p_page not between 1 and 100000 then raise exception 'Choose a heat or invoice reference' using errcode='22023'; end if;
  if p_kind='heat' then
    select (array_agg(id order by id))[1],min(batch_number),count(*) into target,target_label,matches from public.foundry_batches
      where company_id=c and (id::text=lower(ref) or upper(batch_number)=upper(ref));
  else
    select (array_agg(id order by id))[1],min(invoice_number),count(*) into target,target_label,matches from public.invoices
      where company_id=c and (id::text=lower(ref) or upper(invoice_number)=upper(ref));
  end if;
  if matches<>1 then raise exception 'That reference does not identify one company record' using errcode='P0002'; end if;

  return (with recursive jobs as materialized (
    select distinct production_job_id id from private.fs_metal_billet_inputs
    where p_kind='heat' and company_id=c and foundry_batch_id=target and consumed
  ), stock(id) as (
    select b.id from public.profile_stock_batches b left join public.packaging_jobs p on (p.company_id,p.id)=(b.company_id,b.packaging_job_id)
      where b.company_id=c and coalesce(b.production_job_id,p.production_job_id) in (select id from jobs)
    union select e.child_id from stock s join private.fs_metal_stock_edges e on (e.company_id,e.parent_id)=(c,s.id)
  ), affected as materialized (
    select b.* from private.fs_metal_trace_bundles b where p_kind='heat' and b.company_id=c
      and (b.production_job_id in (select id from jobs) or b.profile_stock_batch_id in (select id from stock))
  ), targets as materialized (
    select b.id bundle_id,b.bundle_number,b.net_weight_kg,b.dispatch_id,b.finishing_job_id,b.order_item_id,b.production_job_id,
      b.profile_stock_batch_id,b.prepared,i.invoice_id,i.id invoice_line_id
    from affected b left join public.invoice_items i on not b.prepared and i.line_kind='goods'
      and (i.company_id,i.packing_dispatch_id,i.packing_list_item_id)=(b.company_id,b.dispatch_id,b.id)
    union all
    select b.id,b.bundle_number,b.net_weight_kg,b.dispatch_id,b.finishing_job_id,b.order_item_id,b.production_job_id,b.profile_stock_batch_id,
      b.prepared,i.invoice_id,i.id from public.invoice_items i left join private.fs_metal_trace_bundles b
      on not b.prepared and (b.company_id,b.dispatch_id,b.id)=(i.company_id,i.packing_dispatch_id,i.packing_list_item_id)
      where p_kind='invoice' and (i.company_id,i.invoice_id)=(c,target) and i.line_kind='goods'
    union all
    select null,null,null,null,null,null,j.id,null,false,null,null from jobs j
      where not exists(select 1 from affected b where b.production_job_id=j.id or exists (
        select 1 from private.fs_metal_stock_ancestry(c,b.profile_stock_batch_id) a where a.job_id=j.id))
  ), page as (
    select * from targets order by bundle_number nulls last,bundle_id,invoice_line_id,production_job_id limit 10 offset (p_page-1)*10
  ), rows as (
    select p.*,d.dispatch_number,i.invoice_number,o.order_id,o.section_number,origin.jobs,origin.has_origin_gap,
      array_remove(array[
        case when p.invoice_line_id is not null and p.bundle_id is null then 'missing_bundle_link' end,
        case when p.bundle_id is not null and p.order_item_id is null then 'missing_order_line' end,
        case when p.bundle_id is not null and jsonb_array_length(origin.jobs)=0 then 'missing_production_link' end,
        case when origin.has_origin_gap then 'missing_stock_origin' end,
        case when p.bundle_id is not null and p.finishing_job_id is null and j.finishing_type is distinct from 'mill_finish'
          and j.finishing_type is not null then 'missing_finishing_receipt' end
      ],null) issues
    from page p left join public.dispatches d on (d.company_id,d.id)=(c,p.dispatch_id)
    left join public.invoices i on (i.company_id,i.id)=(c,p.invoice_id)
    left join public.order_items o on (o.company_id,o.id)=(c,p.order_item_id)
    left join public.production_jobs j on (j.company_id,j.id)=(c,p.production_job_id)
    cross join lateral (
      with ancestry as materialized (select * from private.fs_metal_stock_ancestry(c,p.profile_stock_batch_id)),
      keys as (select p.production_job_id job_id where p.production_job_id is not null union select a.job_id from ancestry a where a.job_id is not null)
      select coalesce((select jsonb_agg(jsonb_build_object('id',job.id,'label',job.job_number,'status',job.status,
        'trace_state',private.fs_trace_job_heat_state(c,job.id),'sources',s.inputs) order by job.job_number,job.id)
        from keys k join public.production_jobs job on (job.company_id,job.id)=(c,k.job_id)
        cross join lateral(select coalesce(jsonb_agg(jsonb_build_object('billet_id',x.billet_id,'heat_id',x.foundry_batch_id,
          'supplier_lot_id',x.outsourced_batch_id,'heat_label',x.heat_label,'issued_kg',x.issued_kg,'consumed',x.consumed,
          'heat_evidence',x.heat_evidence) order by x.billet_id),'[]'::jsonb) inputs
          from private.fs_metal_billet_inputs x where (x.company_id,x.production_job_id)=(c,job.id)) s),'[]'::jsonb) jobs,
        exists(select 1 from ancestry where missing_origin) has_origin_gap
    ) origin
  ) select jsonb_build_object('id',target,'label',target_label,'total',(select count(*) from targets),
    'rows',coalesce((select jsonb_agg(to_jsonb(r)-'has_origin_gap' order by bundle_number nulls last,bundle_id,invoice_line_id,production_job_id)
      from rows r),'[]'::jsonb)));
end;
$$;

-- Count every consumed input, including incomplete rows within a mixed press run.
create or replace function private.fs_dispatch_heat_trace(p_company uuid,p_dispatch uuid)
returns table(bundle_id uuid,bundle_number text,production_job_id uuid,trace_state text)
language sql stable set search_path=pg_catalog as $$
  select p.id,p.bundle_number,coalesce(p.production_job_id,lineage.job_id),
    case when p.production_job_id is null and lineage.job_id is null then 'missing_production_link'
      when lineage.gap then 'missing_production_link'
      when 'missing_consumed_billet'=any(lineage.states) then 'missing_consumed_billet'
      when 'missing_heat_evidence'=any(lineage.states) then 'missing_heat_evidence' else 'traced' end
  from public.packing_list_items p cross join lateral (
    with ancestry as materialized (select * from private.fs_metal_stock_ancestry(p.company_id,p.profile_stock_batch_id)),
    jobs as (select p.production_job_id job_id where p.production_job_id is not null union select a.job_id from ancestry a where a.job_id is not null)
    select (array_agg(job_id order by job_id))[1] job_id,array_agg(private.fs_trace_job_heat_state(p.company_id,job_id)) states,
      exists(select 1 from ancestry where missing_origin) gap from jobs
  ) lineage where (p.company_id,p.dispatch_id)=(p_company,p_dispatch);
$$;

alter function private.fs_connection_issues(uuid) rename to fs_connection_issues_before_metal_balance;
create function private.fs_connection_issues(p_company uuid) returns table(issue text,entity_type text,entity_id uuid)
language sql stable set search_path=pg_catalog as $$
  select * from private.fs_connection_issues_before_metal_balance(p_company)
  union all
  select s.stage||case when b.state='outside_tolerance' then '_weight_outside_tolerance' else '_weight_evidence_missing' end,
    s.entity,b.id from (values('extrusion','production_job'),('finishing','finishing_job'),('dispatch','dispatch')) s(stage,entity)
  cross join lateral private.fs_metal_balance_rows(p_company,s.stage) b
  where b.state='outside_tolerance' or (b.state='evidence_pending' and
    (s.stage<>'finishing' or b.details->>'status' in ('completed','rejected')))
  union all
  select 'scrap_lot_ledger_mismatch','foundry_scrap',s.id from public.foundry_aluminium_scrap s left join public.stock_ledger_accounts a
    on (a.company_id,a.foundry_scrap_id)=(s.company_id,s.id) where s.company_id=p_company
    and (private.fs_stock_custody_balance(a)).kg is distinct from coalesce(s.available_weight_kg,s.weight_kg,0)
  union all
  select 'cutting_scrap_lot_missing','profile_stock_batch',r.source_batch_id from public.cutting_actual_runs r
    where r.company_id=p_company and (r.payload->>'scrap_weight_kg')::numeric>0 and not exists (
      select 1 from public.foundry_aluminium_scrap s where (s.company_id,s.source_cutting_run_id)=(r.company_id,r.id))
  union all
  select 'shared_finishing_receipt_missing_allocation','finishing_job',f.id from public.finishing_jobs f
    where f.company_id=p_company and f.production_allocation_id is null and private.fs_is_shared_production(p_company,f.production_job_id)
  union all
  select distinct 'dispatch_trace_'||t.trace_state,'dispatch',d.id from public.dispatches d
    cross join lateral private.fs_dispatch_heat_trace(d.company_id,d.id) t
    where d.company_id=p_company and d.actual_dispatched_at is not null and t.trace_state<>'traced';
$$;

revoke all on private.fs_metal_billet_inputs,private.fs_metal_stock_edges,private.fs_metal_trace_bundles from public,anon,authenticated,service_role;
revoke all on function private.fs_trace_job_heat_state(uuid,uuid),private.fs_metal_balance_evidence(uuid,text,uuid),
  private.fs_metal_balance_rows(uuid,text,uuid),private.fs_metal_stock_ancestry(uuid,uuid),private.fs_connection_issues(uuid),
  public.approve_metal_tolerance(uuid,text,numeric,numeric,text),public.get_metal_balance(text,uuid,integer,text,date,date),
  public.get_metal_trace(text,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.approve_metal_tolerance(uuid,text,numeric,numeric,text),public.get_metal_balance(text,uuid,integer,text,date,date),
  public.get_metal_trace(text,text,integer) to authenticated;

commit;
