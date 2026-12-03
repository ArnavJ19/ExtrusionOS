begin;
set local lock_timeout = '5s';

alter table public.production_job_lines add unique(company_id,allocation_id);
alter table public.finishing_jobs
  add column production_allocation_id uuid,
  add column lot_root_id uuid,
  add column issued_pieces integer,
  add column issued_length_m numeric(14,3),
  add column lot_source_reference text,
  add column allocated_by uuid,
  add constraint fs_finishing_lot_allocation_fk foreign key(company_id,production_allocation_id)
    references public.production_job_lines(company_id,allocation_id),
  add constraint fs_finishing_lot_root_fk foreign key(company_id,lot_root_id) references public.finishing_jobs(company_id,id),
  add constraint fs_finishing_lot_staff_fk foreign key(company_id,allocated_by) references public.app_users(company_id,id),
  add constraint fs_finishing_lot_measurements check (
    num_nonnulls(production_allocation_id,lot_root_id,issued_pieces,issued_length_m,lot_source_reference,allocated_by) in (0,6)
    and (production_allocation_id is null or (issued_pieces>0 and issued_length_m>0
      and issued_length_m<'Infinity'::numeric and length(lot_source_reference) between 5 and 500)));
create index fs_finishing_lot_allocation_idx on public.finishing_jobs(company_id,production_allocation_id,id)
  where production_allocation_id is not null;
create index fs_finishing_lot_root_idx on public.finishing_jobs(company_id,lot_root_id,id) where lot_root_id is not null;
create index fs_finishing_lot_staff_idx on public.finishing_jobs(company_id,allocated_by) where allocated_by is not null;
create table public.finishing_lot_receipt_measurements (
  company_id uuid not null,
  finishing_job_id uuid not null,
  pieces integer not null check(pieces>0),
  length_m numeric(14,3) not null check(length_m>0 and length_m<'Infinity'::numeric),
  source_reference text not null check(length(source_reference) between 5 and 500),
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(company_id,finishing_job_id),
  foreign key(company_id,finishing_job_id) references public.finishing_jobs(company_id,id),
  foreign key(company_id,recorded_by) references public.app_users(company_id,id)
);
create index fs_receipt_measurements_staff_idx on public.finishing_lot_receipt_measurements(company_id,recorded_by);
alter table public.finishing_lot_receipt_measurements enable row level security;
revoke all on public.finishing_lot_receipt_measurements from public,anon,authenticated,service_role;
grant select on public.finishing_lot_receipt_measurements to authenticated;
create policy fs_receipt_measurements_read on public.finishing_lot_receipt_measurements for select to authenticated using (
  company_id=(select private.get_current_user_company_id()) and (select private.get_current_user_dealer_id()) is null
  and (select private.get_current_user_role()) in ('owner','admin','factory_manager','production_manager','production','quality','viewer'));
create trigger fs_receipt_measurements_immutable before update or delete on public.finishing_lot_receipt_measurements
  for each row execute function private.fs_immutable_ledger();

-- Keep the existing planner and completion commands as the entry points for press work.
do $patch$
declare p text:=pg_get_functiondef('public.set_production_line_plan(uuid,timestamptz,jsonb,integer)'::regprocedure);
  c text:=pg_get_functiondef('public.link_billets_to_production_job()'::regprocedure);
begin
  if strpos(p,$old$coalesce(job.finishing_type, 'mill_finish') <> 'mill_finish' or coalesce(job.length_per_piece_m, 0) <= 0$old$)=0
    or strpos(p,$old$coalesce(item.finishing_type, 'mill_finish') <> 'mill_finish'$old$)=0
    or strpos(c,'      insert into public.finishing_jobs(')=0 then
    raise exception 'Shared finishing migration requires the production planner and completion handoff';
  end if;
  execute replace(replace(replace(p,
    $old$coalesce(job.finishing_type, 'mill_finish') <> 'mill_finish' or coalesce(job.length_per_piece_m, 0) <= 0$old$,
    'coalesce(job.length_per_piece_m, 0) <= 0'),
    'Shared jobs currently require mill finish and a fixed piece length','Shared jobs require a fixed piece length'),
    $old$coalesce(item.finishing_type, 'mill_finish') <> 'mill_finish'$old$,
    $new$coalesce(item.finishing_type, 'mill_finish') <> coalesce(job.finishing_type, 'mill_finish')$new$);
  execute replace(replace(c,chr(13),''),$old$    else
      insert into public.finishing_jobs($old$,$new$    elsif not private.fs_is_shared_production(new.company_id,new.id) then
      insert into public.finishing_jobs($new$);
end;
$patch$;

create function public.record_shared_finishing_lot(p_request uuid,p_allocation uuid,p_kg numeric,p_pieces integer,
  p_length_m numeric,p_reference text) returns uuid
language plpgsql security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','production_manager','production']);
  a public.production_job_lines; j public.production_jobs; existing public.finishing_jobs; used private.fs_stock_amount;
  ref text:=btrim(p_reference);
begin
  if num_nulls(p_request,p_allocation,p_kg,p_pieces,p_length_m,ref)<>0 or p_pieces<=0
    or not (p_kg>0 and p_kg<100000000 and p_length_m>0 and p_length_m<100000000)
    or p_kg<>round(p_kg,3) or p_length_m<>round(p_length_m,3) or length(ref) not between 5 and 500 then
    raise exception 'Enter a source document, measured kilograms, pieces and metres for this lot' using errcode='22023';
  end if;
  select * into a from public.production_job_lines where company_id=c and allocation_id=p_allocation;
  if not found then raise exception 'Production allocation is unavailable' using errcode='P0002'; end if;
  select * into j from public.production_jobs where (company_id,id)=(c,a.production_job_id) for update;
  select * into a from public.production_job_lines where company_id=c and allocation_id=p_allocation;
  if not found or j.status is distinct from 'completed' or coalesce(j.finishing_type,'mill_finish')='mill_finish'
    or not private.fs_is_shared_production(c,j.id) or coalesce(a.actual_quantity_kg,0)<=0 then
    raise exception 'This allocation needs completed measured output for a shared finishing run' using errcode='23514';
  end if;
  select * into existing from public.finishing_jobs where company_id=c and id=p_request;
  if found then
    if (existing.production_allocation_id,existing.input_weight_kg,existing.issued_pieces,existing.issued_length_m,
      existing.lot_source_reference,existing.allocated_by) is not distinct from (p_allocation,p_kg,p_pieces,p_length_m,ref,auth.uid())
      and existing.lot_root_id=existing.id then return p_request; end if;
    raise exception 'Lot request was already used for different measurements' using errcode='23505';
  end if;
  if exists(select 1 from public.finishing_jobs f where (f.company_id,f.production_job_id)=(c,j.id)
    and f.production_allocation_id is null and f.status<>'not_required') then
    raise exception 'Review the existing unallocated finishing record before assigning this run' using errcode='23514';
  end if;
  select coalesce(sum(input_weight_kg),0),coalesce(sum(issued_pieces),0),coalesce(sum(issued_length_m),0)
    into used from public.finishing_jobs where company_id=c and production_allocation_id=p_allocation and lot_root_id=id;
  if used.kg+p_kg>a.actual_quantity_kg or used.pieces+p_pieces>a.actual_pieces or used.metres+p_length_m>a.actual_meters then
    raise exception 'Lot exceeds the remaining measured output of this order line' using errcode='23514';
  end if;
  insert into public.finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,planned_date,status,
    input_weight_kg,output_weight_kg,rejection_weight_kg,production_allocation_id,lot_root_id,issued_pieces,issued_length_m,
    lot_source_reference,allocated_by,remarks)
  values(p_request,c,j.order_id,j.id,j.finishing_type,private.business_today(),'planned',p_kg,0,0,p_allocation,p_request,
    p_pieces,p_length_m,ref,auth.uid(),ref);
  return p_request;
end;
$$;
revoke all on function public.record_shared_finishing_lot(uuid,uuid,numeric,integer,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.record_shared_finishing_lot(uuid,uuid,numeric,integer,numeric,text) to authenticated;

create function public.record_shared_finishing_measurements(p_lot uuid,p_version timestamptz,p_pieces integer,p_length_m numeric,p_reference text)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','production_manager','production']);
  f public.finishing_jobs; prior public.finishing_lot_receipt_measurements; ref text:=btrim(p_reference);
  accepted_pieces bigint; accepted_metres numeric;
begin
  if num_nulls(p_lot,p_version,p_pieces,p_length_m,ref)<>0 or p_pieces<=0 or not (p_length_m>0 and p_length_m<100000000)
    or p_length_m<>round(p_length_m,3) or length(ref) not between 5 and 500 then
    raise exception 'Enter measured accepted pieces, metres and the receipt evidence' using errcode='22023';
  end if;
  select * into f from public.finishing_jobs where (company_id,id)=(c,p_lot) and production_allocation_id is not null for update;
  if not found then raise exception 'Shared finishing lot is unavailable' using errcode='P0002'; end if;
  perform private.fs_lock_job_quality(c,f.production_job_id);
  select * into prior from public.finishing_lot_receipt_measurements where (company_id,finishing_job_id)=(c,p_lot);
  if found then
    if (prior.pieces,prior.length_m,prior.source_reference,prior.recorded_by) is not distinct from
      (p_pieces,p_length_m,ref,auth.uid()) then return p_lot; end if;
    raise exception 'Accepted quantities are already retained for this lot' using errcode='23505';
  end if;
  if f.updated_at is distinct from p_version then raise exception 'The lot changed before confirmation. Reload the receipt.' using errcode='40001'; end if;
  select coalesce(sum(m.pieces),0),coalesce(sum(m.length_m),0) into accepted_pieces,accepted_metres
    from public.finishing_jobs related join public.finishing_lot_receipt_measurements m
      on (m.company_id,m.finishing_job_id)=(related.company_id,related.id)
    where (related.company_id,related.lot_root_id)=(c,f.lot_root_id);
  if f.status not in ('completed','rejected') or f.received_date is null or coalesce(f.output_weight_kg,0)<=0
    or p_pieces+accepted_pieces>f.issued_pieces or p_length_m+accepted_metres>f.issued_length_m then
    raise exception 'Accepted quantities require a signed receipt and must fit the issued lot' using errcode='23514';
  end if;
  insert into public.finishing_lot_receipt_measurements(company_id,finishing_job_id,pieces,length_m,source_reference,recorded_by)
    values(c,p_lot,p_pieces,p_length_m,ref,auth.uid());
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
  values(c,auth.uid(),'shared_finishing_measurements_recorded','finishing_job',p_lot,
    jsonb_build_object('pieces',p_pieces,'metres',p_length_m,'source_reference',ref));
  return p_lot;
end;
$$;
revoke all on function public.record_shared_finishing_measurements(uuid,timestamptz,integer,numeric,text) from public,anon,authenticated,service_role;
grant execute on function public.record_shared_finishing_measurements(uuid,timestamptz,integer,numeric,text) to authenticated;

create function private.fs_keep_shared_finishing_lot() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare parent public.finishing_jobs;
begin
  if tg_op='INSERT' and new.retry_of_finishing_job_id is not null then
    select * into parent from public.finishing_jobs where (company_id,id)=(new.company_id,new.retry_of_finishing_job_id);
    if parent.production_allocation_id is not null then
      new.production_allocation_id:=parent.production_allocation_id;
      new.lot_root_id:=parent.lot_root_id;
      new.issued_pieces:=parent.issued_pieces;
      new.issued_length_m:=parent.issued_length_m;
      new.lot_source_reference:=parent.lot_source_reference;
      new.allocated_by:=auth.uid();
    end if;
  elsif tg_op='UPDATE' and old.production_allocation_id is not null and
    (new.company_id,new.production_job_id,new.order_id,new.production_allocation_id,new.lot_root_id,new.input_weight_kg,
      new.issued_pieces,new.issued_length_m,new.finishing_type,new.lot_source_reference,new.allocated_by)
    is distinct from (old.company_id,old.production_job_id,old.order_id,old.production_allocation_id,old.lot_root_id,old.input_weight_kg,
      old.issued_pieces,old.issued_length_m,old.finishing_type,old.lot_source_reference,old.allocated_by) then
    raise exception 'Finishing lot identity and issued quantities are fixed once assigned' using errcode='23514';
  end if;
  if new.production_allocation_id is not null then
    perform private.fs_lock_job_quality(new.company_id,new.production_job_id);
  end if;
  return new;
end;
$$;
create trigger aa_fs_keep_shared_finishing_lot before insert or update on public.finishing_jobs
  for each row execute function private.fs_keep_shared_finishing_lot();

create function private.fs_keep_allocated_press_output() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if (new.status,new.actual_quantity_kg,new.actual_pieces,new.actual_meters)
    is distinct from (old.status,old.actual_quantity_kg,old.actual_pieces,old.actual_meters)
    and exists(select 1 from public.finishing_jobs where company_id=old.company_id and production_job_id=old.id
      and production_allocation_id is not null) then
    raise exception 'Press output has assigned finishing lots. Resolve those lots before changing it.' using errcode='23514';
  end if;
  return new;
end;
$$;
create trigger aa_fs_keep_allocated_press_output before update on public.production_jobs
  for each row execute function private.fs_keep_allocated_press_output();

create function private.fs_keep_allocated_line_output() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if (new.actual_quantity_kg,new.actual_pieces,new.actual_meters)
    is distinct from (old.actual_quantity_kg,old.actual_pieces,old.actual_meters)
    and exists(select 1 from public.finishing_jobs f where (f.company_id,f.production_allocation_id)=(old.company_id,old.allocation_id)) then
    raise exception 'This order line has assigned finishing lots. Resolve them before changing measured output.' using errcode='23514';
  end if;
  return new;
end;
$$;
create trigger fs_keep_allocated_line_output before update of actual_quantity_kg,actual_pieces,actual_meters on public.production_job_lines
  for each row execute function private.fs_keep_allocated_line_output();

alter function private.fs_finishing_pack_capacity(public.finishing_jobs) rename to fs_finishing_pack_capacity_before_shared_lots;
create function private.fs_finishing_pack_capacity(f public.finishing_jobs) returns numeric
language sql stable set search_path=pg_catalog as $$
  select case when f.production_allocation_id is null then private.fs_finishing_pack_capacity_before_shared_lots(f)
    when not exists(select 1 from public.finishing_lot_receipt_measurements m where (m.company_id,m.finishing_job_id)=(f.company_id,f.id))
    or private.fs_finishing_release_hold(f.company_id,f.id) is not null or exists (
      select 1 from public.production_job_holds h where (h.company_id,h.production_job_id)=(f.company_id,f.production_job_id) and h.status='active'
    ) or exists (select 1 from public.quality_inspections q where (q.company_id,q.production_job_id)=(f.company_id,f.production_job_id)
      and q.finishing_job_id is null and q.profile_stock_batch_id is null and q.status in ('rejected','rework')
      and not exists(select 1 from public.quality_rework_resolutions r where (r.company_id,r.source_inspection_id)=(q.company_id,q.id)))
      then 0 else least(f.output_weight_kg,
        coalesce((select sum(p.profile_weight_kg) from public.packaging_jobs p where (p.company_id,p.finishing_job_id)=(f.company_id,f.id)
          and p.status='completed' and exists(select 1 from public.packaging_job_materials m
            where (m.company_id,m.job_id)=(p.company_id,p.id) and m.quantity_required>0)),0),
        case when coalesce((select is_enabled from public.feature_flags where company_id=f.company_id and module_name='quality_compliance'),true)
          then coalesce((select case when q.status='approved' then q.quantity_checked_kg else 0 end from public.quality_inspections q
            where (q.company_id,q.finishing_job_id)=(f.company_id,f.id) order by q.updated_at desc,q.id desc limit 1),0)
          else f.output_weight_kg end) end;
$$;

alter function private.fs_shared_job_released(public.production_jobs) rename to fs_shared_job_released_before_finishing_lots;
create function private.fs_shared_job_released(p_job public.production_jobs) returns boolean
language sql stable set search_path=pg_catalog as $$
  select case when coalesce(p_job.finishing_type,'mill_finish')='mill_finish'
    then private.fs_shared_job_released_before_finishing_lots(p_job)
    else p_job.status='completed' and exists(select 1 from public.finishing_jobs f
      where (f.company_id,f.production_job_id)=(p_job.company_id,p_job.id) and f.production_allocation_id is not null
        and private.fs_finishing_pack_capacity(f)>0) end;
$$;

create function private.fs_shared_lot_remaining(f public.finishing_jobs,p_skip_packing uuid,p_skip_prepared uuid,p_include_prepared boolean)
returns private.fs_stock_amount language sql stable set search_path=pg_catalog as $$
  with used as (
    select p.finishing_job_id,p.net_weight_kg kg,p.number_of_pieces pcs,p.net_length_m metres
    from public.finishing_jobs lot join public.packing_list_items p on (p.company_id,p.finishing_job_id)=(lot.company_id,lot.id)
    where (lot.company_id,lot.lot_root_id)=(f.company_id,f.lot_root_id) and p.id is distinct from p_skip_packing
    union all
    select p.finishing_job_id,p.gross_weight_kg-p.tare_weight_kg,p.number_of_pieces,p.net_length_m
    from public.finishing_jobs lot join public.prepared_physical_bundles p on (p.company_id,p.finishing_job_id)=(lot.company_id,lot.id)
    where p_include_prepared and (lot.company_id,lot.lot_root_id)=(f.company_id,f.lot_root_id)
      and p.dispatch_id is null and p.id is distinct from p_skip_prepared
  ), totals as (
    select coalesce(sum(kg) filter(where finishing_job_id=f.id),0) kg,
      coalesce(sum(pcs) filter(where finishing_job_id=f.id),0) lot_pieces,coalesce(sum(pcs),0) root_pieces,
      coalesce(sum(metres) filter(where finishing_job_id=f.id),0) lot_metres,coalesce(sum(metres),0) root_metres
    from used
  )
  select row(private.fs_finishing_pack_capacity(f)-t.kg,
    least(coalesce(m.pieces,0)-t.lot_pieces,f.issued_pieces-t.root_pieces),
    least(coalesce(m.length_m,0)-t.lot_metres,f.issued_length_m-t.root_metres))::private.fs_stock_amount
  from totals t left join public.finishing_lot_receipt_measurements m on (m.company_id,m.finishing_job_id)=(f.company_id,f.id);
$$;

create function private.fs_check_shared_lot(p_company uuid,p_lot uuid,p_allocation uuid,p_amount private.fs_stock_amount,
  p_pack uuid,p_prepared uuid) returns boolean
language plpgsql set search_path=pg_catalog as $$
declare f public.finishing_jobs; remaining private.fs_stock_amount;
begin
  select * into f from public.finishing_jobs where (company_id,id)=(p_company,p_lot);
  if f.production_allocation_id is null then
    if p_allocation is not null then raise exception 'Select a finishing receipt assigned to this exact order line' using errcode='23514'; end if;
    return false;
  end if;
  if f.production_allocation_id is distinct from p_allocation then
    raise exception 'The finishing receipt belongs to a different order line' using errcode='23514';
  end if;
  perform private.fs_lock_job_quality(p_company,f.production_job_id);
  remaining:=private.fs_shared_lot_remaining(f,p_pack,p_prepared,true);
  if p_amount.kg>remaining.kg or p_amount.pieces>remaining.pieces or p_amount.metres>remaining.metres then
    raise exception 'Bundle exceeds the remaining released weight, pieces or metres of the finishing lot' using errcode='23514';
  end if;
  return true;
end;
$$;

create or replace function private.fs_bind_prepared_finishing() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare v_job uuid; v_allocation uuid; v_lot uuid:=(new.payload->>'finishing_job_id')::uuid;
  v_kg numeric:=new.gross_weight_kg-new.tare_weight_kg;
begin
  select production_job_id into v_job from public.production_job_lines
    where (company_id,allocation_id)=(new.company_id,new.source_line_id);
  if new.source_kind='production' and v_job is not null and exists(select 1 from public.production_jobs j
    where (j.company_id,j.id)=(new.company_id,v_job) and coalesce(j.finishing_type,'mill_finish')<>'mill_finish') then
    v_allocation:=new.source_line_id;
    if v_lot is null then raise exception 'Choose the exact finishing receipt for the measured order line' using errcode='23514'; end if;
  end if;
  new.finishing_job_id:=private.fs_resolve_packing_finishing(new.company_id,coalesce(v_job,new.source_line_id),new.source_kind,v_lot);
  if not private.fs_check_shared_lot(new.company_id,new.finishing_job_id,v_allocation,row(v_kg,new.number_of_pieces,new.net_length_m),null,null) then
    perform private.fs_assert_packing_finishing(new.company_id,new.finishing_job_id,v_kg,null);
  end if;
  return new;
end;
$$;

create or replace function private.fs_bind_packed_finishing() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare prepared public.prepared_physical_bundles; v_lot uuid; v_job uuid; v_allocation uuid;
  v_kg numeric:=new.gross_weight_kg-new.tare_weight_kg;
begin
  if new.source_kind is distinct from 'production' then
    select p.finishing_job_id into new.finishing_job_id from public.profile_stock_batches b
      join public.packaging_jobs p on (p.company_id,p.id)=(b.company_id,b.packaging_job_id)
    where (b.company_id,b.id)=(new.company_id,new.profile_stock_batch_id);
    return new;
  end if;
  if tg_op='UPDATE' then
    v_lot:=old.finishing_job_id;
    if v_lot is not null and new.finishing_job_id is distinct from v_lot then
      raise exception 'The retained finishing lot cannot be changed' using errcode='23514';
    end if;
  else
    select * into prepared from public.prepared_physical_bundles
      where company_id=new.company_id and upper(bundle_number)=upper(new.bundle_number);
    v_lot:=prepared.finishing_job_id;
  end if;
  select production_job_id into v_job from public.production_job_lines where (company_id,allocation_id)=(new.company_id,new.source_line_id);
  v_job:=coalesce(new.production_job_id,v_job,new.source_line_id);
  if private.fs_is_shared_production(new.company_id,v_job) and exists(select 1 from public.production_jobs j
    where (j.company_id,j.id)=(new.company_id,v_job) and coalesce(j.finishing_type,'mill_finish')<>'mill_finish') then
    select allocation_id into v_allocation from public.production_job_lines
      where (company_id,production_job_id,order_item_id)=(new.company_id,v_job,new.order_item_id);
    if v_lot is null or v_allocation is null then
      raise exception 'Prepare this bundle against the exact order line and finishing receipt before adding it to the manifest' using errcode='23514';
    end if;
  end if;
  v_lot:=private.fs_resolve_packing_finishing(new.company_id,v_job,new.source_kind,v_lot);
  if not private.fs_check_shared_lot(new.company_id,v_lot,v_allocation,row(v_kg,new.number_of_pieces,new.net_length_m),new.id,prepared.id) then
    perform private.fs_assert_packing_finishing(new.company_id,v_lot,v_kg,new.id);
  end if;
  new.finishing_job_id:=v_lot;
  return new;
end;
$$;

drop trigger zzzz_fs_bind_packed_finishing on public.packing_list_items;
create trigger zzzz_fs_bind_packed_finishing before insert or update of finishing_job_id,source_kind,source_line_id,production_job_id,
  profile_stock_batch_id,order_item_id,gross_weight_kg,tare_weight_kg,number_of_pieces,net_length_m on public.packing_list_items
  for each row execute function private.fs_bind_packed_finishing();

create or replace function private.fs_check_finishing_at_dispatch() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare b public.packing_list_items; v_receipt uuid; v_allocation uuid;
begin
  for b in select * from public.packing_list_items where company_id=new.company_id and dispatch_id=new.id
    and source_kind='production' order by production_job_id,id loop
    v_receipt:=private.fs_resolve_packing_finishing(new.company_id,coalesce(b.production_job_id,b.source_line_id),b.source_kind,b.finishing_job_id);
    select l.allocation_id into v_allocation from public.finishing_jobs f join public.production_job_lines l
      on (l.company_id,l.allocation_id)=(f.company_id,f.production_allocation_id)
    where (f.company_id,f.id,l.production_job_id,l.order_item_id)=(new.company_id,v_receipt,b.production_job_id,b.order_item_id);
    if not private.fs_check_shared_lot(new.company_id,v_receipt,v_allocation,row(b.net_weight_kg,b.number_of_pieces,b.net_length_m),b.id,null) then
      perform private.fs_assert_packing_finishing(new.company_id,v_receipt,b.net_weight_kg,b.id);
    end if;
  end loop;
  return new;
end;
$$;

create or replace function public.get_finishing_packing_sources(p_order uuid,p_source uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','inventory_manager','dispatch_manager','dispatch']); j uuid;
begin
  select production_job_id into j from public.production_job_lines where company_id=c and allocation_id=p_source;
  return (select coalesce(jsonb_agg(to_jsonb(r) order by r.received_date,r.id),'[]') from (
    select f.id,f.received_date,coalesce(v.vendor_name,'In-house') vendor_name,
      case when j is not null then available.kg else greatest(private.fs_finishing_pack_capacity(f)-coalesce(p.used,0),0) end available_kg,
      available.pieces available_pieces,available.metres available_length_m,f.lot_source_reference
    from public.finishing_jobs f left join public.vendors v on (v.company_id,v.id)=(f.company_id,f.vendor_id)
    left join lateral (select sum(net_weight_kg) used from public.packing_list_items where company_id=c and finishing_job_id=f.id and source_kind='production') p on j is null
    left join lateral private.fs_shared_lot_remaining(f,null,null,true) available on j is not null
    where (f.company_id,f.order_id,f.production_job_id)=(c,p_order,coalesce(j,p_source))
      and f.status in ('completed','rejected') and f.output_weight_kg>0 and f.received_date is not null
      and ((j is null and f.production_allocation_id is null) or (f.production_allocation_id=p_source
        and available.kg>0 and available.pieces>0 and available.metres>0))
  ) r);
end;
$$;

create function public.get_shared_finishing_release(p_order uuid) returns table(allocation_id uuid,released_kg numeric)
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin','factory_manager','inventory_manager','dispatch_manager','dispatch']);
begin
  return query select f.production_allocation_id,sum(greatest(remaining.kg,0))
    from public.finishing_jobs f cross join lateral private.fs_shared_lot_remaining(f,null,null,false) remaining
    where (f.company_id,f.order_id)=(c,p_order) and f.production_allocation_id is not null
      and remaining.pieces>0 and remaining.metres>0 and remaining.kg>0
    group by f.production_allocation_id;
end;
$$;
revoke all on function public.get_shared_finishing_release(uuid) from public,anon,authenticated,service_role;
grant execute on function public.get_shared_finishing_release(uuid) to authenticated;

revoke all on function private.fs_keep_shared_finishing_lot(),private.fs_keep_allocated_press_output(),private.fs_keep_allocated_line_output(),
  private.fs_finishing_pack_capacity(public.finishing_jobs),private.fs_shared_job_released(public.production_jobs),
  private.fs_shared_lot_remaining(public.finishing_jobs,uuid,uuid,boolean),
  private.fs_check_shared_lot(uuid,uuid,uuid,private.fs_stock_amount,uuid,uuid)
  from public,anon,authenticated,service_role;

commit;
