begin;
set local lock_timeout = '5s';

create or replace function private.ap9_sale_allocation_lot() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  available numeric;
  received numeric;
  next_kg numeric;
  saved_context text := current_setting('extrusionos.foundry_scrap_posting',true);
begin
  if new.foundry_scrap_id is null or (tg_op='UPDATE' and (old.released_at is not null or new.released_at is null)) then return null; end if;
  select coalesce(available_weight_kg,weight_kg),weight_kg into available,received from public.foundry_aluminium_scrap
    where (company_id,id)=(new.company_id,new.foundry_scrap_id) for update;
  if not found then raise exception 'AP: Foundry lot not found.'; end if;
  next_kg := case when tg_op='INSERT' then round(available-new.kg,3) else least(received,round(available+new.kg,3)) end;
  if next_kg<0 then raise exception 'AP: The foundry lot has only % kg left.',trim_scale(available); end if;
  perform set_config('extrusionos.foundry_scrap_posting',(case when tg_op='INSERT' then 'sale:' else 'sale_return:' end)||new.sale_id,true);
  update public.foundry_aluminium_scrap set available_weight_kg=next_kg,
    status=case when status in ('rejected','returned') then status when next_kg>=received then 'available'
      when next_kg=0 then 'used' else 'reserved' end,updated_at=now()
  where (company_id,id)=(new.company_id,new.foundry_scrap_id);
  perform set_config('extrusionos.foundry_scrap_posting',coalesce(saved_context,''),true);
  return null;
end;
$$;

alter table public.foundry_aluminium_scrap add column cutting_run_id uuid references public.cutting_actual_runs(id);
create unique index foundry_scrap_cutting_run on public.foundry_aluminium_scrap(company_id,cutting_run_id) where cutting_run_id is not null;
create function private.post_cutting_scrap_to_bin() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  weight numeric := round((new.payload->>'scrap_weight_kg')::numeric,3);
  source public.profile_stock_batches;
begin
  if coalesce(weight,0)<=0 then return new; end if;
  select * into source from public.profile_stock_batches where (company_id,id)=(new.company_id,new.source_batch_id);
  if not found then raise exception 'Cutting scrap needs its same-company source batch' using errcode = '23514'; end if;
  insert into public.foundry_aluminium_scrap(company_id,scrap_number,scrap_source,weight_kg,available_weight_kg,scrap_quality,
    status,received_date,origin_reference,created_by,alloy,scrap_category,cutting_run_id)
  values(new.company_id,private.next_business_number_locked('public.foundry_aluminium_scrap'::regclass,'scrap_number',new.company_id,'SCR',private.ist_today()),
    'in_house',weight,weight,case when private.normalize_alloy(source.alloy) is null then 'segregation_required' else 'clean' end,
    'available',private.ist_today(),'Weighed saw scrap from '||coalesce(source.bundle_number,source.id::text),
    new.recorded_by,source.alloy,'saw_cut',new.id);
  return new;
end;
$$;
revoke all on function private.post_cutting_scrap_to_bin() from public,anon,authenticated;
create trigger post_cutting_scrap_to_bin after insert on public.cutting_actual_runs
  for each row execute function private.post_cutting_scrap_to_bin();

create table public.scrap_processor_dispatches (
  id uuid primary key,
  company_id uuid not null,
  lot_id uuid not null,
  kg numeric(14,3) not null check(kg>0),
  challan text not null check(length(btrim(challan)) between 5 and 160),
  actor_id uuid not null references auth.users(id),
  posted_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,lot_id) references public.foundry_aluminium_scrap(company_id,id)
);
create index scrap_processor_dispatches_lot on public.scrap_processor_dispatches(company_id,lot_id,posted_at desc);
alter table public.scrap_processor_dispatches enable row level security;
revoke all on public.scrap_processor_dispatches from public,anon,authenticated;
grant select on public.scrap_processor_dispatches to authenticated;
create policy scrap_processor_dispatches_read on public.scrap_processor_dispatches for select to authenticated using(private.foundry_readable(company_id));
create trigger scrap_processor_dispatches_history before update or delete on public.scrap_processor_dispatches
  for each row execute function private.foundry_keep_history();

create function private.post_scrap_processor_dispatch() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare saved_context text := current_setting('extrusionos.foundry_scrap_posting',true);
begin
  perform set_config('extrusionos.foundry_scrap_posting','sent_to_processor:'||new.id,true);
  perform private.apply_foundry_source_delta('foundry_aluminium_scrap',new.company_id,null,0,new.lot_id,new.kg);
  perform set_config('extrusionos.foundry_scrap_posting',coalesce(saved_context,''),true);
  return new;
end;
$$;
revoke all on function private.post_scrap_processor_dispatch() from public,anon,authenticated;
create trigger post_scrap_processor_dispatch after insert on public.scrap_processor_dispatches
  for each row execute function private.post_scrap_processor_dispatch();

create function public.send_foundry_dross(p_lot uuid,p_request uuid,p_kg numeric,p_challan text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','inventory_manager']);
  prior public.scrap_processor_dispatches;
begin
  if p_request is null or p_kg is null or p_kg not between 0.001 and 1000000 or p_kg<>round(p_kg,3) then
    raise exception 'Enter a measured dross weight' using errcode = '23514';
  end if;
  perform 1 from public.foundry_aluminium_scrap where (company_id,id,scrap_category)=(company,p_lot,'dross') for update;
  if not found then raise exception 'Dross lot is unavailable for this company' using errcode = '23514'; end if;
  select * into prior from public.scrap_processor_dispatches where (company_id,id)=(company,p_request);
  if found then
    if (prior.lot_id,prior.kg,prior.challan,prior.actor_id) is distinct from (p_lot,p_kg,btrim(p_challan),auth.uid()) then
      raise exception 'Dross dispatch request was already used' using errcode = '23514';
    end if;
    return p_request;
  end if;
  insert into public.scrap_processor_dispatches(id,company_id,lot_id,kg,challan,actor_id)
    values(p_request,company,p_lot,p_kg,btrim(p_challan),auth.uid());
  return p_request;
end;
$$;
revoke all on function public.send_foundry_dross(uuid,uuid,numeric,text) from public,anon;
grant execute on function public.send_foundry_dross(uuid,uuid,numeric,text) to authenticated;

create table public.metal_cast_loss_reviews (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  heat_id uuid not null,
  documented_loss_kg numeric(14,3) not null check(documented_loss_kg between 0 and 100000000),
  reason text not null check(length(btrim(reason)) between 12 and 500),
  reviewed_by uuid not null references auth.users(id),
  reviewed_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,heat_id) references public.foundry_batches(company_id,id)
);
create index metal_cast_loss_reviews_heat on public.metal_cast_loss_reviews(company_id,heat_id,reviewed_at desc,id);
alter table public.metal_cast_loss_reviews enable row level security;
revoke all on public.metal_cast_loss_reviews from public,anon,authenticated;
grant select on public.metal_cast_loss_reviews to authenticated;
create policy metal_cast_loss_reviews_read on public.metal_cast_loss_reviews for select to authenticated using(private.foundry_readable(company_id));
create trigger metal_cast_loss_reviews_history before update or delete on public.metal_cast_loss_reviews
  for each row execute function private.foundry_keep_history();

create unique index open_metal_variance_task on public.tasks(company_id,task_type,related_entity_id)
  where task_type in ('metal_melting','metal_extrusion','metal_finishing','metal_dispatch','metal_plant') and status in ('open','in_progress');

create function private.note_metal_variance(p_company uuid,p_stage text,p_record uuid,p_diff numeric,p_allowed numeric) returns void
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if p_diff is null or p_allowed is null or abs(p_diff)<=p_allowed then return; end if;
  insert into public.tasks(company_id,task_type,title,description,priority,assigned_to,due_date,related_entity_type,related_entity_id,created_by)
  values(p_company,'metal_'||p_stage,'Investigate '||p_stage||' metal balance',
    format('Unexplained %s kg exceeds the approved %s kg tolerance. Review the measured record and document the cause.',p_diff,p_allowed),
    'high',(select id from public.app_users where company_id=p_company and role in ('production_manager','factory_manager','owner')
      and is_active order by case role when 'production_manager' then 0 when 'factory_manager' then 1 else 2 end,id limit 1),
    private.ist_today(),case p_stage when 'melting' then 'foundry_batch' when 'extrusion' then 'production_job'
      when 'finishing' then 'finishing_job' when 'dispatch' then 'dispatch' else 'metal_period' end,p_record,auth.uid())
  on conflict(company_id,task_type,related_entity_id)
    where task_type in ('metal_melting','metal_extrusion','metal_finishing','metal_dispatch','metal_plant') and status in ('open','in_progress')
    do update set description=excluded.description;
end;
$$;
revoke all on function private.note_metal_variance(uuid,text,uuid,numeric,numeric) from public,anon,authenticated;

create function private.capture_cast_variance() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform private.note_metal_variance(new.company_id,'melting',new.foundry_batch_id,new.unexplained_kg,new.tolerance_kg);
  return new;
end;
$$;
revoke all on function private.capture_cast_variance() from public,anon,authenticated;
create trigger capture_cast_variance after insert on public.foundry_cast_results for each row execute function private.capture_cast_variance();

create function public.review_foundry_cast_loss(p_heat uuid,p_loss numeric,p_reason text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','quality']);
  result public.foundry_cast_results;
  variance numeric;
  review_id uuid;
begin
  perform 1 from public.foundry_batches where (company_id,id)=(company,p_heat) and status in ('cast','homogenizing') for update;
  if not found then raise exception 'Cast loss review requires an unreleased heat' using errcode = '23514'; end if;
  select * into result from public.foundry_cast_results where (company_id,foundry_batch_id)=(company,p_heat);
  if not found or result.tolerance_kg is null or result.measured_reject_kg is null or result.recorded_by=auth.uid() then
    raise exception 'An independent reviewer and fully weighed cast result are required' using errcode = '23514';
  end if;
  variance := round(result.charged_kg-result.measured_good_weight_kg-result.measured_reject_kg-result.dross_kg-p_loss,3);
  if variance is null or abs(variance)>result.tolerance_kg then
    raise exception 'The verified loss must account for the variance within the casting tolerance' using errcode = '23514';
  end if;
  insert into public.metal_cast_loss_reviews(company_id,heat_id,documented_loss_kg,reason,reviewed_by)
  values(company,p_heat,p_loss,btrim(p_reason),auth.uid()) returning id into review_id;
  update public.tasks set status='completed',completed_at=clock_timestamp()
  where (company_id,task_type,related_entity_id)=(company,'metal_melting',p_heat) and status in ('open','in_progress');
  return review_id;
end;
$$;
revoke all on function public.review_foundry_cast_loss(uuid,numeric,text) from public,anon;
grant execute on function public.review_foundry_cast_loss(uuid,numeric,text) to authenticated;

create or replace function private.guard_foundry_batch_release() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  result public.foundry_cast_results;
  adjusted_loss numeric;
  residual numeric;
begin
  if new.status in ('ready','issued') and old.status not in ('ready','issued') then
    select * into result from public.foundry_cast_results where (company_id,foundry_batch_id)=(new.company_id,new.id);
    if not found or result.good_billet_count=0 then raise exception 'Record a cast with good billets before release' using errcode = '23514'; end if;
    if not private.foundry_chemistry_releasable(new.company_id,new.id) then
      raise exception 'The latest cast assay requires independent approval against the current alloy revision' using errcode = '23514';
    end if;
    if new.charge_basis='weighed' then
      select documented_loss_kg into adjusted_loss from public.metal_cast_loss_reviews where (company_id,heat_id)=(new.company_id,new.id)
        order by reviewed_at desc,id desc limit 1;
      residual := result.unexplained_kg+result.melt_loss_kg-coalesce(adjusted_loss,result.melt_loss_kg);
      if result.tolerance_kg is null or residual is null or abs(residual)>result.tolerance_kg or not exists(
        select 1 from public.foundry_homogenising_runs where (company_id,heat_id,status)=(new.company_id,new.id,'released')
      ) then raise exception 'Release requires a balanced cast and a released homogenising run' using errcode = '23514'; end if;
    end if;
  end if;
  return new;
end;
$$;

create table public.metal_finishing_adjustments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  finishing_id uuid not null,
  coating_gain_kg numeric(14,3) not null check(coating_gain_kg between -100000 and 100000),
  reason text not null check(length(btrim(reason)) between 5 and 500),
  recorded_by uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,finishing_id) references public.finishing_jobs(company_id,id)
);
create index metal_finishing_adjustments_job on public.metal_finishing_adjustments(company_id,finishing_id,recorded_at desc);
alter table public.metal_finishing_adjustments enable row level security;
revoke all on public.metal_finishing_adjustments from public,anon,authenticated;
grant select on public.metal_finishing_adjustments to authenticated;
create policy metal_finishing_adjustments_read on public.metal_finishing_adjustments for select to authenticated using(private.foundry_readable(company_id));
create trigger metal_finishing_adjustments_history before update or delete on public.metal_finishing_adjustments
  for each row execute function private.foundry_keep_history();

create function public.record_metal_finishing_change(p_finishing uuid,p_gain numeric,p_reason text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','quality']);
  entry uuid;
begin
  perform 1 from public.finishing_jobs where (company_id,id)=(company,p_finishing) and status not in ('planned','not_required') for update;
  if not found then raise exception 'Select a same-company finishing job with metal sent' using errcode = '23514'; end if;
  insert into public.metal_finishing_adjustments(company_id,finishing_id,coating_gain_kg,reason,recorded_by)
  values(company,p_finishing,p_gain,btrim(p_reason),auth.uid()) returning id into entry;
  return entry;
end;
$$;
revoke all on function public.record_metal_finishing_change(uuid,numeric,text) from public,anon;
grant execute on function public.record_metal_finishing_change(uuid,numeric,text) to authenticated;

create function private.metal_stage_evidence(p_company uuid,p_stage text,p_id uuid default null)
returns table(id uuid,label text,record_date date,basis_kg numeric,accounted_kg numeric,difference_kg numeric,tolerance_kg numeric,details jsonb)
language sql stable set search_path = pg_catalog as $$
  select r.foundry_batch_id,b.batch_number,(r.recorded_at at time zone 'Asia/Kolkata')::date,r.charged_kg,
    r.measured_good_weight_kg+r.measured_reject_kg+r.dross_kg+coalesce(a.documented_loss_kg,r.melt_loss_kg),
    r.unexplained_kg+r.melt_loss_kg-coalesce(a.documented_loss_kg,r.melt_loss_kg),r.tolerance_kg,
    jsonb_build_object('good_kg',r.measured_good_weight_kg,'reject_kg',r.measured_reject_kg,'dross_kg',r.dross_kg,
      'loss_kg',coalesce(a.documented_loss_kg,r.melt_loss_kg),'weighing',r.weighing_reference)
  from public.foundry_cast_results r join public.foundry_batches b on (b.company_id,b.id)=(r.company_id,r.foundry_batch_id)
  left join lateral (select documented_loss_kg from public.metal_cast_loss_reviews where (company_id,heat_id)=(r.company_id,r.foundry_batch_id)
    order by reviewed_at desc,id desc limit 1) a on true
  where p_stage='melting' and r.company_id=p_company and (p_id is null or r.foundry_batch_id=p_id)
  union all
  select j.id,j.job_number,(j.updated_at at time zone 'Asia/Kolkata')::date,m.issued_kg,
    j.actual_quantity_kg+s.scrap_kg+m.returned_kg,
    case when m.all_measured and m.issued_kg>0 then round(m.issued_kg-j.actual_quantity_kg-s.scrap_kg-m.returned_kg,3) end,
    private.metal_balance_limit(p_company,'extrusion',m.issued_kg),
    jsonb_build_object('profile_kg',j.actual_quantity_kg,'scrap_kg',s.scrap_kg,'returned_kg',m.returned_kg,'all_billets_weighed',m.all_measured)
  from public.production_jobs j
  cross join lateral (
    select sum(coalesce(b.measured_weight_kg,b.weight_kg)) issued_kg,
      coalesce(sum(coalesce(b.measured_weight_kg,b.weight_kg)) filter (where b.production_job_id is distinct from j.id
        and b.status in ('cast','available','allocated')),0) returned_kg,
      coalesce(bool_and(b.measured_weight_kg>0 and b.measured_weight_kg is not null),false) all_measured
    from public.production_billet_issues x join public.foundry_billets b on (x.company_id,x.billet_id)=(b.company_id,b.id)
    where (x.company_id,x.production_job_id)=(j.company_id,j.id)
  ) m
  cross join lateral (
    select coalesce(sum(r.weight_kg),0) scrap_kg from public.scrap_records r
    where (r.company_id,r.production_job_id)=(j.company_id,j.id)
      and not exists(select 1 from public.scrap_record_reversals v where v.scrap_record_id=r.id)
  ) s
  where p_stage='extrusion' and j.company_id=p_company and j.status='completed' and (p_id is null or j.id=p_id)
  union all
  select f.id,coalesce(j.job_number,'Finishing receipt')||' / '||right(f.id::text,8),f.received_date,f.input_weight_kg,
    f.output_weight_kg+f.rejection_weight_kg-coalesce(a.coating_gain_kg,0),
    f.input_weight_kg-f.output_weight_kg-f.rejection_weight_kg+coalesce(a.coating_gain_kg,0),
    private.metal_balance_limit(p_company,'finishing',f.input_weight_kg),
    jsonb_build_object('output_kg',f.output_weight_kg,'reject_kg',f.rejection_weight_kg,'coating_gain_kg',coalesce(a.coating_gain_kg,0))
  from public.finishing_jobs f left join public.production_jobs j on (j.company_id,j.id)=(f.company_id,f.production_job_id)
  left join lateral (select coating_gain_kg from public.metal_finishing_adjustments where (company_id,finishing_id)=(f.company_id,f.id)
    order by recorded_at desc,id desc limit 1) a on true
  where p_stage='finishing' and f.company_id=p_company and f.status in ('completed','rejected') and (p_id is null or f.id=p_id)
  union all
  select d.id,d.dispatch_number,(d.actual_dispatched_at at time zone 'Asia/Kolkata')::date,(e.data->>'expected_kg')::numeric,w.net_kg,
    (e.data->>'expected_kg')::numeric-w.net_kg,private.metal_balance_limit(p_company,'dispatch',(e.data->>'expected_kg')::numeric),
    jsonb_build_object('packed_metal_kg',e.data->'metal_kg','packaging_kg',e.data->'packaging_kg','weighing_id',w.id,'net_kg',w.net_kg)
  from public.dispatches d cross join lateral (select private.weighing_expected(p_company,'dispatch',d.id,null) data) e
  left join public.weighing_sessions w on (w.company_id,w.dispatch_id,w.status)=(d.company_id,d.id,'finalized')
  where p_stage='dispatch' and d.company_id=p_company and d.actual_dispatched_at is not null and (p_id is null or d.id=p_id)
$$;
revoke all on function private.metal_stage_evidence(uuid,text,uuid) from public,anon,authenticated;

create function private.capture_metal_stage_variance() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  stage text := tg_argv[0];
  evidence record;
begin
  if tg_op='UPDATE' and stage='extrusion' then
    if old.status='completed' then return new; end if;
  end if;
  select * into evidence from private.metal_stage_evidence(new.company_id,stage,new.id);
  if not found or evidence.tolerance_kg is null then return new; end if;
  if evidence.difference_kg is null then
    raise exception 'Record the measured % inputs and outputs before posting under the approved metal tolerance',stage using errcode = '23514';
  end if;
  if evidence.difference_kg < -evidence.tolerance_kg and stage in ('extrusion','finishing') then
    raise exception 'Measured % output exceeds its input beyond the approved tolerance',stage using errcode = '23514';
  end if;
  if stage='dispatch' and abs(evidence.difference_kg)>evidence.tolerance_kg and not exists(
    select 1 from public.weighing_sessions w where (w.company_id,w.dispatch_id,w.status)=(new.company_id,new.id,'finalized')
      and w.accepted_difference
  ) then raise exception 'Packed gross and weighbridge net differ beyond the approved dispatch tolerance' using errcode = '23514'; end if;
  perform private.note_metal_variance(new.company_id,stage,new.id,evidence.difference_kg,evidence.tolerance_kg);
  return new;
end;
$$;
revoke all on function private.capture_metal_stage_variance() from public,anon,authenticated;
create constraint trigger check_extrusion_metal_balance after insert or update on public.production_jobs deferrable initially deferred
  for each row when (new.status='completed') execute function private.capture_metal_stage_variance('extrusion');
create constraint trigger check_finishing_metal_balance after insert or update on public.finishing_jobs deferrable initially deferred
  for each row when (new.status in ('completed','rejected')) execute function private.capture_metal_stage_variance('finishing');
create constraint trigger check_dispatch_metal_balance after insert or update on public.dispatches deferrable initially deferred
  for each row when (new.actual_dispatched_at is not null) execute function private.capture_metal_stage_variance('dispatch');

create function private.capture_weighbridge_variance() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  packed_kg numeric;
begin
  if new.dispatch_id is null or new.status<>'finalized' or old.status='finalized' then return new; end if;
  packed_kg := (private.weighing_expected(new.company_id,'dispatch',new.dispatch_id,null)->>'expected_kg')::numeric;
  perform private.note_metal_variance(new.company_id,'dispatch',new.dispatch_id,packed_kg-new.net_kg,
    private.metal_balance_limit(new.company_id,'dispatch',packed_kg));
  return new;
end;
$$;
revoke all on function private.capture_weighbridge_variance() from public,anon,authenticated;
create trigger capture_weighbridge_variance after update of status on public.weighing_sessions
  for each row execute function private.capture_weighbridge_variance();

create function public.get_foundry_stage_balance(p_stage text,p_from date,p_to date,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','production','quality','inventory_manager','accounts','dispatch_manager','dispatch','viewer']);
begin
  if p_stage is null or p_stage not in ('melting','extrusion','finishing','dispatch') or p_from is null or p_to is null
    or p_to-p_from not between 0 and 366 or p_page is null or p_page not between 1 and 10000 then raise exception 'Invalid metal balance filter'; end if;
  return (with filtered as materialized (
    select e.*,case when e.difference_kg is null then 'Evidence pending' when e.tolerance_kg is null then 'Tolerance pending'
      when abs(e.difference_kg)>e.tolerance_kg then 'Outside tolerance' else 'Within tolerance' end state
    from private.metal_stage_evidence(company,p_stage,null) e where e.record_date between p_from and p_to
  ), page as (select * from filtered order by record_date desc,id limit 10 offset 10*(p_page-1))
  select jsonb_build_object('total',(select count(*) from filtered),'rows',coalesce(jsonb_agg(to_jsonb(p) order by record_date desc,id),'[]'))
  from page p);
end;
$$;
revoke all on function public.get_foundry_stage_balance(text,date,date,integer) from public,anon;
grant execute on function public.get_foundry_stage_balance(text,date,date,integer) to authenticated;

create table public.metal_count_sheets (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  close_date date not null,
  raw_kg numeric(16,3) not null check(raw_kg between 0 and 1000000000),
  billets_kg numeric(16,3) not null check(billets_kg between 0 and 1000000000),
  wip_kg numeric(16,3) not null check(wip_kg between 0 and 1000000000),
  vendor_kg numeric(16,3) not null check(vendor_kg between 0 and 1000000000),
  finished_kg numeric(16,3) not null check(finished_kg between 0 and 1000000000),
  scrap_kg numeric(16,3) not null check(scrap_kg between 0 and 1000000000),
  dross_kg numeric(16,3) not null check(dross_kg between 0 and 1000000000),
  reference text not null check(length(btrim(reference)) between 5 and 160),
  counted_by uuid not null references auth.users(id),
  counted_at timestamptz not null default clock_timestamp(),
  approved_by uuid references auth.users(id),
  approved_at timestamptz,
  check (approved_by is null or approved_by<>counted_by)
);
create index metal_count_sheets_day on public.metal_count_sheets(company_id,close_date,approved_at desc,id);
alter table public.metal_count_sheets enable row level security;
revoke all on public.metal_count_sheets from public,anon,authenticated;
grant select on public.metal_count_sheets to authenticated;
create policy metal_count_sheets_read on public.metal_count_sheets for select to authenticated using(private.foundry_readable(company_id));

create function public.record_metal_count_sheet(p_day date,p_kg numeric[],p_reference text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','inventory_manager']);
  sheet uuid;
begin
  if p_day is null or p_day>private.ist_today() or cardinality(p_kg) is distinct from 7 then
    raise exception 'Count all seven metal forms for a valid closing date' using errcode = '23514';
  end if;
  insert into public.metal_count_sheets(company_id,close_date,raw_kg,billets_kg,wip_kg,vendor_kg,finished_kg,scrap_kg,dross_kg,reference,counted_by)
  values(company,p_day,p_kg[1],p_kg[2],p_kg[3],p_kg[4],p_kg[5],p_kg[6],p_kg[7],btrim(p_reference),auth.uid()) returning id into sheet;
  return sheet;
end;
$$;
revoke all on function public.record_metal_count_sheet(date,numeric[],text) from public,anon;
grant execute on function public.record_metal_count_sheet(date,numeric[],text) to authenticated;

create function public.approve_metal_count_sheet(p_sheet uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','accounts']);
begin
  update public.metal_count_sheets set approved_by=auth.uid(),approved_at=clock_timestamp()
  where (company_id,id)=(company,p_sheet) and counted_by<>auth.uid() and approved_at is null;
  if not found then raise exception 'A different authorised user must approve the open count sheet' using errcode = '42501'; end if;
  return p_sheet;
end;
$$;
revoke all on function public.approve_metal_count_sheet(uuid) from public,anon;
grant execute on function public.approve_metal_count_sheet(uuid) to authenticated;

create function private.metal_reference_rate(p_company uuid,p_date date) returns numeric
language sql stable set search_path = pg_catalog as $$
  select rate from public.costing_rates where (company_id,rate_type,status,basis)=(p_company,'billet','approved','per_kg')
    and customer_id is null and alloy is null and finishing_type is null
    and effective_from<=p_date and (effective_to is null or effective_to>=p_date)
  order by effective_from desc,approved_at desc,id limit 1
$$;
revoke all on function private.metal_reference_rate(uuid,date) from public,anon,authenticated;

create function public.get_foundry_metal_statement(p_from date,p_to date) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','inventory_manager','accounts','quality','viewer']);
  opening public.metal_count_sheets;
  closing public.metal_count_sheets;
  opening_kg numeric;
  closing_kg numeric;
  purchase_kg numeric;
  dispatch_kg numeric;
  scrap_sold numeric;
  losses numeric;
  residual numeric;
  rate numeric;
  tolerance numeric;
begin
  if p_from is null or p_to is null or p_to-p_from not between 0 and 30 or p_to>private.ist_today() then
    raise exception 'Choose a closed day or a month-to-date statement';
  end if;
  select * into opening from public.metal_count_sheets where (company_id,close_date)=(company,p_from-1) and approved_at is not null
    order by approved_at desc,id desc limit 1;
  select * into closing from public.metal_count_sheets where (company_id,close_date)=(company,p_to) and approved_at is not null
    order by approved_at desc,id desc limit 1;
  opening_kg := opening.raw_kg+opening.billets_kg+opening.wip_kg+opening.vendor_kg+opening.finished_kg+opening.scrap_kg+opening.dross_kg;
  closing_kg := closing.raw_kg+closing.billets_kg+closing.wip_kg+closing.vendor_kg+closing.finished_kg+closing.scrap_kg+closing.dross_kg;
  select coalesce(sum(kg),0) into purchase_kg from (
    select s.weight_kg kg from public.foundry_external_aluminium_sources s
    where s.company_id=company and s.received_date between p_from and p_to and s.status not in ('rejected','returned')
    union all
    select s.weight_kg from public.foundry_aluminium_scrap s where s.company_id=company and s.scrap_source='incoming'
      and s.received_date between p_from and p_to and s.status not in ('rejected','returned')
    union all
    select b.weight_kg from public.outsourced_billet_batches b where b.company_id=company
      and b.received_date between p_from and p_to and b.status not in ('cancelled','rejected','returned')
  ) purchased;
  select coalesce(sum((private.weighing_expected(company,'dispatch',d.id,null)->>'metal_kg')::numeric),0) into dispatch_kg
  from public.dispatches d where d.company_id=company and (d.actual_dispatched_at at time zone 'Asia/Kolkata')::date between p_from and p_to;
  select coalesce(sum(kg),0) into scrap_sold from (
    select net_kg kg from public.scrap_sales where company_id=company
      and (weighed_at at time zone 'Asia/Kolkata')::date between p_from and p_to
    union all
    select -net_kg from public.scrap_sales where company_id=company
      and (cancelled_at at time zone 'Asia/Kolkata')::date between p_from and p_to
  ) physical_sales;
  select coalesce(sum((m.details->>'loss_kg')::numeric),0) into losses from private.metal_stage_evidence(company,'melting',null) m
    where m.record_date between p_from and p_to;
  losses := losses + coalesce((select sum(kg) from public.scrap_processor_dispatches
    where company_id=company and (posted_at at time zone 'Asia/Kolkata')::date between p_from and p_to),0);
  residual := opening_kg+purchase_kg-dispatch_kg-scrap_sold-losses-closing_kg;
  tolerance := private.metal_balance_limit(company,'plant',opening_kg+purchase_kg);
  if private.get_current_user_role() in ('owner','admin','accounts','factory_manager') then rate := private.metal_reference_rate(company,p_to); end if;
  return jsonb_build_object('opening_kg',opening_kg,'closing_kg',closing_kg,'purchase_kg',purchase_kg,'dispatch_kg',dispatch_kg,
    'scrap_sales_kg',scrap_sold,'documented_loss_kg',losses,'unexplained_kg',residual,'rate_per_kg',rate,'unexplained_inr',round(residual*rate,2),
    'tolerance_kg',tolerance,'opening_reference',opening.reference,'closing_reference',closing.reference);
end;
$$;
revoke all on function public.get_foundry_metal_statement(date,date) from public,anon;
grant execute on function public.get_foundry_metal_statement(date,date) to authenticated;

create function public.review_metal_statement(p_from date,p_to date) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','accounts']);
  statement jsonb := public.get_foundry_metal_statement(p_from,p_to);
  period_id uuid := md5(company::text||':metal_period:'||p_from::text||':'||p_to::text)::uuid;
begin
  perform private.note_metal_variance(company,'plant',period_id,(statement->>'unexplained_kg')::numeric,(statement->>'tolerance_kg')::numeric);
  return statement;
end;
$$;
revoke all on function public.review_metal_statement(date,date) from public,anon;
grant execute on function public.review_metal_statement(date,date) to authenticated;

create function public.get_foundry_scrap_bridge(p_month date,p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','production','quality','inventory_manager','accounts','viewer']);
  first_day date := date_trunc('month',p_month)::date;
  stop_day date := least((first_day+interval '1 month')::date,private.ist_today()+1);
  first_ts timestamptz := first_day::timestamp at time zone 'Asia/Kolkata';
  stop_ts timestamptz := stop_day::timestamp at time zone 'Asia/Kolkata';
  rate numeric;
begin
  if p_month is null or first_day>private.ist_today() or p_page is null or p_page not between 1 and 10000 then raise exception 'Invalid scrap month or page'; end if;
  if private.get_current_user_role() in ('owner','admin','accounts','factory_manager') then rate := private.metal_reference_rate(company,stop_day-1); end if;
  return (with groups as (
    select coalesce(f.alloy,'Unsegregated') alloy,coalesce(f.scrap_category,'unclassified') category,
      coalesce(sum(m.quantity_kg) filter(where m.posted_at<first_ts or m.movement='observed_opening'),0) opening_kg,
      coalesce(sum(m.quantity_kg) filter(where m.posted_at>=first_ts and m.movement='generated'),0) generated_kg,
      coalesce(sum(m.quantity_kg) filter(where m.posted_at>=first_ts and m.movement='received'),0) received_kg,
      -coalesce(sum(m.quantity_kg) filter(where m.posted_at>=first_ts and m.movement in ('remelt','remelt_return')),0) remelted_kg,
      -coalesce(sum(m.quantity_kg) filter(where m.posted_at>=first_ts and m.movement in ('sale','sale_return')),0) sold_kg,
      -coalesce(sum(m.quantity_kg) filter(where m.posted_at>=first_ts and m.movement='sent_to_processor'),0) processor_kg,
      coalesce(sum(m.quantity_kg) filter(where m.posted_at>=first_ts and m.movement in ('adjustment','returned_to_supplier')),0) adjustment_kg,
      sum(m.quantity_kg) closing_kg
    from public.scrap_stock_movements m join public.foundry_aluminium_scrap f on (f.company_id,f.id)=(m.company_id,m.lot_id)
    where m.company_id=company and m.posted_at<stop_ts group by 1,2
  ), page as (select *,round((closing_kg-opening_kg)*rate,2) stock_change_inr from groups order by alloy,category limit 10 offset 10*(p_page-1))
  select jsonb_build_object('total',(select count(*) from groups),'rate_per_kg',rate,
    'projected_kg',(select coalesce(sum(closing_kg),0) from groups),
    'unlinked_sale_kg',(select coalesce(sum(a.kg),0) from public.scrap_sale_allocations a
      where a.company_id=company and a.foundry_scrap_id is null and a.created_at>=first_ts and a.created_at<stop_ts and a.released_at is null),
    'rows',coalesce(jsonb_agg(to_jsonb(p) order by alloy,category),'[]'))
  from page p);
end;
$$;
revoke all on function public.get_foundry_scrap_bridge(date,integer) from public,anon;
grant execute on function public.get_foundry_scrap_bridge(date,integer) to authenticated;

alter table public.scrap_offers add column metal_rate_evidence jsonb;
alter table public.scrap_sales add column metal_rate_evidence jsonb,
  add column tcs_amount numeric(14,2) not null default 0 check(tcs_amount between 0 and 100000000),
  add column tcs_reference text,
  add column tcs_recorded_by uuid references auth.users(id),
  add constraint scrap_sale_tcs_evidence check(tcs_amount=0 or (length(btrim(tcs_reference))>=5 and tcs_recorded_by is not null));

create function public.record_indexed_scrap_offer(p_grade uuid,p_buyer uuid,p_kg numeric,p_valid date,p_adjustment numeric,p_note text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','accounts','factory_manager','inventory_manager']);
  benchmark jsonb := private.sales_metal_reference(company,private.ist_today());
  price numeric;
  offer jsonb;
begin
  if benchmark->>'rate' is null or p_adjustment is null or p_adjustment not between -10000 and 10000 then
    raise exception 'Configure and approve the metal benchmark, then enter the signed rate adjustment' using errcode = '23514';
  end if;
  price := round((benchmark->>'rate')::numeric+p_adjustment,2);
  offer := public.ap_scrap_sale('offer',jsonb_strip_nulls(jsonb_build_object('grade_id',p_grade,'buyer_id',p_buyer,
    'quantity_kg',p_kg,'valid_until',p_valid,'rate_per_kg',price,'note',nullif(btrim(p_note),''))));
  update public.scrap_offers set metal_rate_evidence=benchmark||jsonb_build_object('adjustment',p_adjustment)
    where (company_id,id)=(company,(offer->>'id')::uuid);
  return offer || jsonb_build_object('metal_rate_evidence',benchmark||jsonb_build_object('adjustment',p_adjustment));
end;
$$;
revoke all on function public.record_indexed_scrap_offer(uuid,uuid,numeric,date,numeric,text) from public,anon;
grant execute on function public.record_indexed_scrap_offer(uuid,uuid,numeric,date,numeric,text) to authenticated;

create function private.freeze_scrap_sale_invoice_basis() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op='INSERT' then
    select o.metal_rate_evidence into new.metal_rate_evidence from public.scrap_offers o where (o.company_id,o.id)=(new.company_id,new.offer_id);
  elsif old.invoice_number is null and new.invoice_number is not null then
    new.invoice_total := new.invoice_total+new.tcs_amount;
  end if;
  return new;
end;
$$;
revoke all on function private.freeze_scrap_sale_invoice_basis() from public,anon,authenticated;
create trigger freeze_scrap_sale_invoice_basis before insert or update on public.scrap_sales
  for each row execute function private.freeze_scrap_sale_invoice_basis();

create function public.record_scrap_sale_tcs(p_sale uuid,p_amount numeric,p_reference text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare company uuid := private.foundry_actor(array['owner','admin','accounts']);
begin
  if p_amount is null or p_amount not between 0 and 100000000 or p_amount<>round(p_amount,2)
      or coalesce(length(btrim(p_reference)),0) not between 5 and 160 then
    raise exception 'Enter the accounts-approved TCS amount and decision reference' using errcode = '23514';
  end if;
  update public.scrap_sales set tcs_amount=p_amount,tcs_reference=btrim(p_reference),tcs_recorded_by=auth.uid()
    where (company_id,id,status)=(company,p_sale,'weighed');
  if not found then raise exception 'TCS evidence requires a weighed sale before invoicing' using errcode = '23514'; end if;
  return p_sale;
end;
$$;
revoke all on function public.record_scrap_sale_tcs(uuid,numeric,text) from public,anon;
grant execute on function public.record_scrap_sale_tcs(uuid,numeric,text) to authenticated;

create function public.weigh_scrap_sale_from_lot(p_sale uuid,p_lot uuid,p_gross numeric,p_tare numeric,p_slip text,p_vehicle text)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','accounts','factory_manager','inventory_manager']);
  sale public.scrap_sales;
  lot public.foundry_aluminium_scrap;
  net numeric;
begin
  if p_gross is null or p_gross not between 0.001 and 100000 or p_tare is null or p_tare not between 0 and 100000
      or p_gross<=p_tare or p_gross<>round(p_gross,3) or p_tare<>round(p_tare,3) or coalesce(length(btrim(p_slip)),0) not between 1 and 80 then
    raise exception 'Enter gross, tare and the actual weighbridge slip' using errcode = '23514';
  end if;
  net := p_gross-p_tare;
  select * into sale from public.scrap_sales where (company_id,id)=(company,p_sale) for update;
  if not found or sale.status<>'ordered' then raise exception 'The sale is no longer open for weighing' using errcode = '23514'; end if;
  select * into lot from public.foundry_aluminium_scrap where (company_id,id)=(company,p_lot) for update;
  if not found or lot.status not in ('available','reserved') or coalesce(lot.available_weight_kg,lot.weight_kg)<net
     or private.ap9_scrap_grade(company,lot.scrap_category,null) is distinct from sale.grade_id
     or (lot.scrap_category='dross' and not exists(select 1 from public.scrap_grades
       where (company_id,id)=(company,sale.grade_id) and 'dross'=any(foundry_categories))) then
    raise exception 'Select a usable scrap lot of the sale grade with enough stock' using errcode = '23514';
  end if;
  insert into public.scrap_sale_allocations(company_id,sale_id,grade_id,foundry_scrap_id,kg)
    values(company,sale.id,sale.grade_id,lot.id,net);
  update public.scrap_sales set status='weighed',gross_kg=p_gross,tare_kg=p_tare,net_kg=net,weighbridge_ref=btrim(p_slip),
    vehicle_registration=nullif(regexp_replace(upper(coalesce(p_vehicle,'')),'[^A-Z0-9]','','g'),''),
    weighed_by=auth.uid(),weighed_at=clock_timestamp() where (company_id,id)=(company,sale.id);
  return sale.id;
end;
$$;
revoke all on function public.weigh_scrap_sale_from_lot(uuid,uuid,numeric,numeric,text,text) from public,anon;
grant execute on function public.weigh_scrap_sale_from_lot(uuid,uuid,numeric,numeric,text,text) to authenticated;

commit;
