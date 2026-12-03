begin;
set local lock_timeout = '5s';

-- The authoring commands remain the entry points. They now commit one shared,
-- append-only result history together with their existing screen projections.
create table public.quality_result_history (
  id bigint generated always as identity primary key,
  company_id uuid not null references public.companies(id),
  source_type text not null check(source_type in ('quality_inspection','quality_sample','lab_request')),
  source_id uuid not null,
  source_result_id uuid not null,
  result_kind text not null check(result_kind in ('final','plan_observation','press_sample','laboratory')),
  characteristic text,
  plan_id uuid,
  observed numeric,
  visual_ok boolean,
  lower_limit numeric,
  upper_limit numeric,
  outcome text not null,
  details jsonb not null default '{}',
  staff_id uuid,
  staff_name text,
  recorded_at timestamptz not null,
  foreign key(company_id,staff_id) references public.app_users(company_id,id)
);
create index fs_quality_result_source_idx on public.quality_result_history(company_id,source_type,source_id,id desc);
alter table public.quality_result_history enable row level security;
revoke all on public.quality_result_history from public,anon,authenticated,service_role;
create trigger fs_quality_result_history_immutable before update or delete on public.quality_result_history
  for each row execute function private.fs_immutable_ledger();

create view private.fs_source_quality_observations as
select r.company_id,'quality_inspection'::text source_type,r.inspection_id source_id,r.id source_result_id,
  'plan_observation'::text result_kind,i.characteristic,r.plan_id,r.observed,r.visual_ok,i.lower_limit,i.upper_limit,r.outcome,
  jsonb_build_object('item_id',r.item_id) details,r.recorded_by,r.recorded_by_name staff_name,r.recorded_at
from public.inspection_results r join public.inspection_plan_items i on i.id=r.item_id and i.plan_id=r.plan_id
join public.inspection_plans p on (p.company_id,p.id)=(r.company_id,r.plan_id)
join public.quality_inspections q on (q.company_id,q.id)=(r.company_id,r.inspection_id)
union all
select r.company_id,'quality_sample',r.requirement_id,r.id,'press_sample',i.characteristic,s.plan_id,r.observed,r.visual_ok,
  i.lower_limit,i.upper_limit,r.outcome,jsonb_build_object('item_id',r.item_id),r.recorded_by,null,r.recorded_at
from public.qc_sample_results r join public.qc_sample_requirements s on (s.company_id,s.id)=(r.company_id,r.requirement_id)
join public.inspection_plan_items i on i.id=r.item_id and i.plan_id=s.plan_id
union all
select r.company_id,'lab_request',r.request_id,r.id,'laboratory',r.test_code,null,null,null,null,null,r.lab_outcome,
  jsonb_build_object('revision',r.revision,'statement',r.statement,'report_ref',r.report_ref),r.recorded_by,null,r.recorded_at
from public.lab_results r
union all
select q.company_id,'quality_inspection',q.id,q.id,'final',null,q.inspection_plan_id,null,q.surface_finish_ok,null,null,q.status,
  jsonb_build_object('hardness_webster',q.hardness_webster,'dimensional_variance',q.dimensional_variance,
    'weight_per_meter_actual',q.weight_per_meter_actual,'checked_kg',q.quantity_checked_kg,'profile_stock_batch_id',q.profile_stock_batch_id,
    'finishing_job_id',q.finishing_job_id,'production_job_id',coalesce(q.production_job_id,q.stock_source_job_id)),
  coalesce(q.dispositioned_by,q.inspector_id),q.inspector_name,q.updated_at
from public.quality_inspections q;
revoke all on private.fs_source_quality_observations from public,anon,authenticated,service_role;

insert into public.quality_result_history(company_id,source_type,source_id,source_result_id,result_kind,characteristic,plan_id,
  observed,visual_ok,lower_limit,upper_limit,outcome,details,staff_id,staff_name,recorded_at)
select o.company_id,o.source_type,o.source_id,o.source_result_id,o.result_kind,o.characteristic,o.plan_id,o.observed,o.visual_ok,
  o.lower_limit,o.upper_limit,o.outcome,o.details,u.id,o.staff_name,o.recorded_at
from private.fs_source_quality_observations o left join public.app_users u on (u.company_id,u.id)=(o.company_id,o.recorded_by);

create function private.fs_capture_quality_result() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_kind text := tg_argv[0]; v_count integer;
begin
  if tg_op='UPDATE' and (to_jsonb(new)-'updated_at'-'recorded_at') is not distinct from (to_jsonb(old)-'updated_at'-'recorded_at') then
    return new;
  end if;
  insert into public.quality_result_history(company_id,source_type,source_id,source_result_id,result_kind,characteristic,plan_id,
    observed,visual_ok,lower_limit,upper_limit,outcome,details,staff_id,staff_name,recorded_at)
  select o.company_id,o.source_type,o.source_id,o.source_result_id,o.result_kind,o.characteristic,o.plan_id,o.observed,o.visual_ok,
    o.lower_limit,o.upper_limit,o.outcome,o.details,u.id,case when v_kind='final' then coalesce(u.full_name,o.staff_name)
      else coalesce(o.staff_name,u.full_name) end,o.recorded_at
  from private.fs_source_quality_observations o
  left join public.app_users u on (u.company_id,u.id)=(o.company_id,o.recorded_by)
  where o.company_id=new.company_id and o.source_result_id=new.id and o.result_kind=v_kind;
  get diagnostics v_count = row_count;
  if v_count <> 1 then raise exception 'Quality result requires its company-scoped source and original plan item' using errcode='23514'; end if;
  return new;
end;
$$;
revoke all on function private.fs_capture_quality_result() from public,anon,authenticated,service_role;
create trigger zz_fs_record_quality_result after insert or update on public.quality_inspections for each row execute function private.fs_capture_quality_result('final');
create trigger zz_fs_record_quality_result after insert or update on public.inspection_results for each row execute function private.fs_capture_quality_result('plan_observation');
create trigger zz_fs_record_quality_result after insert on public.qc_sample_results for each row execute function private.fs_capture_quality_result('press_sample');
create trigger zz_fs_record_quality_result after insert on public.lab_results for each row execute function private.fs_capture_quality_result('laboratory');

alter table public.inspection_results add constraint fs_plan_result_staff_fk foreign key(company_id,recorded_by) references public.app_users(company_id,id) not valid;
alter table public.qc_sample_results add constraint fs_sample_result_staff_fk foreign key(company_id,recorded_by) references public.app_users(company_id,id) not valid;
alter table public.lab_results add constraint fs_lab_result_staff_fk foreign key(company_id,recorded_by) references public.app_users(company_id,id) not valid;
alter table public.lab_requests add constraint fs_lab_decision_staff_fk foreign key(company_id,decided_by) references public.app_users(company_id,id) not valid;
alter table public.qc_sample_requirements add constraint fs_sample_retest_staff_fk foreign key(company_id,retest_started_by) references public.app_users(company_id,id) not valid;
revoke insert,update,delete,truncate on public.inspection_results, public.qc_sample_results, public.lab_results from public,anon,authenticated;

create function private.fs_finishing_release_hold(p_company uuid, p_finishing uuid) returns text
language sql stable set search_path = pg_catalog as $$
  select case
    when f.status not in ('completed','rejected') or coalesce(f.output_weight_kg,0) <= 0 or f.received_date is null then 'finishing_receipt_open'
    when a.id is not null and (private.fs_stock_custody_balance(a,'finishing_accepted')).kg is distinct from f.output_weight_kg then 'finishing_custody_mismatch'
    when q.status is not null and q.status <> 'approved' then 'finishing_inspection_hold'
    else private.fs_job_quality_hold(f.company_id,f.production_job_id) end
  from public.finishing_jobs f
  left join public.stock_ledger_accounts a on (a.company_id,a.finishing_job_id)=(f.company_id,f.id)
  left join lateral (select status from public.quality_inspections where (company_id,finishing_job_id)=(f.company_id,f.id)
    order by updated_at desc,id desc limit 1) q on true
  where (f.company_id,f.id)=(p_company,p_finishing);
$$;
revoke all on function private.fs_finishing_release_hold(uuid,uuid) from public,anon,authenticated,service_role;

create or replace function private.fs_stock_quality_hold(p_batch public.profile_stock_batches) returns text
language sql stable set search_path = pg_catalog as $$
  select case
    when p_batch.id is null or p_batch.qc_status not in ('released','not_required')
      or coalesce(private.fs_latest_stock_inspection(p_batch.company_id,p_batch.id),'approved') <> 'approved' then 'stock_hold'
    else coalesce(private.fs_job_quality_hold(p_batch.company_id,p_batch.production_job_id),
      (select private.fs_finishing_release_hold(p.company_id,p.finishing_job_id) from public.packaging_jobs p
        where (p.company_id,p.id)=(p_batch.company_id,p_batch.packaging_job_id) and p.finishing_job_id is not null))
  end;
$$;

do $patch$
declare item record; definition text;
begin
  for item in select * from (values
    ('private.guard_packaging_finishing_source()'::regprocedure,
      $old$  select coalesce(sum(profile_weight_kg),0) into v_other from public.packaging_jobs$old$,
      $new$  if new.status='completed' then
    perform private.fs_lock_job_quality(new.company_id,new.production_job_id);
    if private.fs_finishing_release_hold(new.company_id,new.finishing_job_id) is not null then
      raise exception 'The current finishing receipt evidence places this lot on hold' using errcode='23514';
    end if;
  end if;
  select coalesce(sum(profile_weight_kg),0) into v_other from public.packaging_jobs$new$),
    ('private.finishing_dispatch_ready_kg(uuid,uuid,uuid,boolean)'::regprocedure,
      $old$  loop
    select coalesce(sum(quantity_checked_kg),0) into v_approved$old$,
      $new$  loop
    continue when private.fs_finishing_release_hold(p_company_id,v_finishing.id) is not null;
    select coalesce(sum(quantity_checked_kg),0) into v_approved$new$),
    ('private.fs_assert_quality_source(uuid,uuid,uuid)'::regprocedure,
      $old$      else 'Laboratory evidence places this production source on hold' end$old$,
      $new$      when 'laboratory_hold' then 'Laboratory evidence places this production source on hold'
      else 'The current finishing receipt evidence places this lot on hold' end$new$)
  ) as changes(target,old_text,new_text) loop
    definition:=replace(pg_get_functiondef(item.target),chr(13),'');
    if strpos(definition,replace(item.old_text,chr(13),''))=0 then raise exception 'Missing lot release anchor: %',item.target; end if;
    execute replace(definition,replace(item.old_text,chr(13),''),replace(item.new_text,chr(13),''));
  end loop;
end;
$patch$;

create function public.get_lot_release_evidence(p_profile_stock_batch uuid, p_finishing_job uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.get_current_user_company_id(); b public.profile_stock_batches; f public.finishing_jobs;
  q public.quality_inspections; v_reason text;
begin
  if c is null or auth.uid() is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(),'') not in ('owner','admin','quality','factory_manager','production_manager','production','inventory_manager','dispatch_manager','dispatch') then
    raise exception 'Lot release evidence is restricted to operations and quality' using errcode='42501';
  end if;
  if num_nonnulls(p_profile_stock_batch,p_finishing_job)<>1 then raise exception 'Choose one physical lot or finishing receipt' using errcode='22023'; end if;
  if p_profile_stock_batch is not null then
    select * into b from public.profile_stock_batches where company_id=c and id=p_profile_stock_batch;
    if not found then raise exception 'Stock lot is unavailable' using errcode='P0002'; end if;
    select f0.* into f from public.packaging_jobs p join public.finishing_jobs f0 on (f0.company_id,f0.id)=(p.company_id,p.finishing_job_id)
      where (p.company_id,p.id)=(c,b.packaging_job_id);
    v_reason:=private.fs_stock_quality_hold(b);
  else
    select * into f from public.finishing_jobs where company_id=c and id=p_finishing_job;
    if not found then raise exception 'Finishing receipt is unavailable' using errcode='P0002'; end if;
    v_reason:=private.fs_finishing_release_hold(c,f.id);
  end if;
  select * into q from public.quality_inspections where company_id=c
    and case when b.id is not null then profile_stock_batch_id=b.id else finishing_job_id=f.id end
    order by updated_at desc,id desc limit 1;
  return jsonb_build_object('stock_batch_id',b.id,'finishing_job_id',f.id,'production_job_id',coalesce(b.production_job_id,f.production_job_id),
    'current_inspection_id',q.id,'inspection_status',q.status,'checked_kg',q.quantity_checked_kg,'hold_reason',v_reason,
    'observation_count',(select count(distinct h.source_result_id) from public.quality_result_history h
      where h.company_id=c and h.source_type='quality_inspection' and h.source_id=q.id and h.result_kind='plan_observation'));
end;
$$;
revoke all on function public.get_lot_release_evidence(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_lot_release_evidence(uuid,uuid) to authenticated;

commit;
