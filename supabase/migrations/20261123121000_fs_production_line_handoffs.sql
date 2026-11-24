begin;
set local lock_timeout = '5s';

create function private.fs_is_shared_production(p_company uuid, p_job uuid) returns boolean
language sql stable set search_path = pg_catalog as $$
  select count(*) > 1 from public.production_job_lines where company_id = p_company and production_job_id = p_job;
$$;
revoke all on function private.fs_is_shared_production(uuid,uuid) from public,anon,authenticated;

-- QC and packaging release are still job-level. A partial release cannot identify
-- which of the measured line outputs is permitted to leave.
create function private.fs_shared_job_released(p_job public.production_jobs) returns boolean
language sql stable set search_path = pg_catalog as $$
  select p_job.status = 'completed' and p_job.actual_quantity_kg > 0
    and (not coalesce((select is_enabled from public.feature_flags where company_id = p_job.company_id
      and module_name = 'quality_compliance'), true)
      or exists(select 1 from public.quality_inspections where company_id = p_job.company_id
        and production_job_id = p_job.id and profile_id = p_job.profile_id and status = 'approved'
        and finishing_job_id is null and quantity_checked_kg >= p_job.actual_quantity_kg))
    and not exists(select 1 from public.production_job_holds where company_id = p_job.company_id
      and production_job_id = p_job.id and status = 'active')
    and (select coalesce(sum(pack.profile_weight_kg), 0) from public.packaging_jobs pack
      where pack.company_id = p_job.company_id and pack.order_id = p_job.order_id and pack.production_job_id = p_job.id
        and pack.status = 'completed' and exists(select 1 from public.packaging_job_materials material
          where material.company_id = p_job.company_id and material.job_id = pack.id and material.quantity_required > 0)) >= p_job.actual_quantity_kg;
$$;
revoke all on function private.fs_shared_job_released(public.production_jobs) from public,anon,authenticated;

create or replace function private.canonicalize_packing_commercial_lineage()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_company_id uuid;
  v_order_id uuid;
  v_order_item_id uuid;
  v_quote_item_id uuid;
  v_profile_id uuid;
  v_finish text;
  v_rate numeric(14,2);
  v_is_dealer_source boolean := false;
  v_batch_finish text;
  v_quote_id uuid;
  v_matches integer;
  v_finish_matches integer;
  v_production_line uuid;
begin
  select company_id, order_id into v_company_id, v_order_id
  from public.dispatches where id = new.dispatch_id;
  if not found then raise exception 'Packing dispatch is unavailable'; end if;

  if new.source_kind = 'reservation' then
    select reservation.profile_id,
      regexp_replace(lower(btrim(coalesce(batch.finish, 'mill_finish'))), '[^a-z0-9]+', '_', 'g')
    into v_profile_id, v_batch_finish
    from public.profile_stock_reservations reservation
    join public.profile_stock_batches batch
      on batch.id = reservation.profile_stock_batch_id and batch.company_id = reservation.company_id
    where reservation.id = new.reservation_id
      and reservation.company_id = v_company_id
      and reservation.order_id = v_order_id
      and reservation.profile_stock_batch_id = new.profile_stock_batch_id;
    if not found
       or new.source_line_id is distinct from new.reservation_id
       or new.source_record_id is distinct from v_order_id
       or new.profile_id is distinct from v_profile_id then
      raise exception 'Reserved-stock packing source does not match its order, profile, reservation, and stock batch';
    end if;

    -- The reservation's own order line for this profile; the batch finish breaks ties.
    select count(*),
      count(*) filter (where regexp_replace(lower(btrim(coalesce(item.finishing_type, 'mill_finish'))), '[^a-z0-9]+', '_', 'g') = v_batch_finish)
    into v_matches, v_finish_matches
    from public.order_items item
    where item.company_id = v_company_id and item.order_id = v_order_id and item.profile_id = v_profile_id;

    if v_matches > 1 and v_finish_matches <> 1 then
      raise exception 'Reserved stock matches more than one order line for this profile and finish; record the reservation against one line'
        using errcode = '23514';
    end if;

    if v_matches >= 1 then
      select item.id, coalesce(item.quote_item_id, quote_item.id), coalesce(item.finishing_type, quote_item.finishing_type),
        coalesce(item.net_rate, quote_item.net_rate, quote_item.price_per_kg)
      into v_order_item_id, v_quote_item_id, v_finish, v_rate
      from public.order_items item
      left join public.quote_items quote_item
        on quote_item.id = item.quote_item_id and quote_item.company_id = item.company_id
      where item.company_id = v_company_id and item.order_id = v_order_id and item.profile_id = v_profile_id
        and (v_matches = 1
          or regexp_replace(lower(btrim(coalesce(item.finishing_type, 'mill_finish'))), '[^a-z0-9]+', '_', 'g') = v_batch_finish);
    else
      -- Legacy quote-backed orders without order lines.
      select quote_id into v_quote_id from public.orders where id = v_order_id and company_id = v_company_id;
      select count(*) into v_matches
      from public.quote_items quote_item
      where quote_item.company_id = v_company_id and quote_item.quote_id = v_quote_id and quote_item.profile_id = v_profile_id;
      if v_matches = 1 then
        select quote_item.id, quote_item.finishing_type, coalesce(quote_item.net_rate, quote_item.price_per_kg)
        into v_quote_item_id, v_finish, v_rate
        from public.quote_items quote_item
        where quote_item.company_id = v_company_id and quote_item.quote_id = v_quote_id and quote_item.profile_id = v_profile_id;
      else
        raise exception 'Reserved stock needs exactly one order or quote line for its profile before it can be packed'
          using errcode = '23514';
      end if;
    end if;

    if coalesce(v_rate, 0) <= 0 then
      raise exception 'The reserved stock order line has no commercial rate' using errcode = '23514';
    end if;

    new.company_id := v_company_id;
    new.order_item_id := v_order_item_id;
    new.quote_item_id := v_quote_item_id;
    new.finishing_type := coalesce(nullif(btrim(v_finish), ''), new.finishing_type);
    new.net_rate := v_rate;
    return new;
  end if;

  select
    fulfillment.order_item_id,
    fulfillment.quote_item_id,
    fulfillment.profile_id,
    fulfillment.finishing_type,
    fulfillment.unit_rate
  into v_order_item_id, v_quote_item_id, v_profile_id, v_finish, v_rate
  from public.order_dealer_stock_fulfillments fulfillment
  where fulfillment.id = new.source_line_id
    and fulfillment.company_id = v_company_id
    and fulfillment.order_id = v_order_id;
  v_is_dealer_source := found;

  if not v_is_dealer_source then
    select production.source_line_id into v_production_line from public.production_jobs production
    where production.id = new.source_line_id and production.company_id = v_company_id
      and production.order_id = v_order_id;
    if new.source_kind = 'production' and private.fs_is_shared_production(v_company_id, new.source_line_id) then
      if not exists(select 1 from public.production_job_lines line where line.company_id = v_company_id
        and line.production_job_id = new.source_line_id and line.order_item_id = new.order_item_id
        and line.actual_quantity_kg > 0) then
        raise exception 'Select the exact order line with measured output for this shared production job' using errcode = '23514';
      end if;
      v_production_line := new.order_item_id;
    end if;
    select
      order_item.id,
      coalesce(order_item.quote_item_id, quote_item.id),
      production.profile_id,
      coalesce(order_item.finishing_type, quote_item.finishing_type, production.finishing_type),
      coalesce(order_item.net_rate, quote_item.net_rate, quote_item.price_per_kg)
    into v_order_item_id, v_quote_item_id, v_profile_id, v_finish, v_rate
    from public.production_jobs production
    left join public.order_items order_item
      on order_item.id = v_production_line
     and order_item.company_id = production.company_id
     and order_item.order_id = production.order_id
    left join public.quote_items quote_item
      on quote_item.company_id = production.company_id
     and quote_item.id = coalesce(order_item.quote_item_id, v_production_line)
    where production.id = new.source_line_id
      and production.company_id = v_company_id
      and production.order_id = v_order_id;
    if not found then raise exception 'Packing source is unavailable for this order'; end if;
  end if;

  if new.source_record_id is distinct from v_order_id
     or new.profile_id is distinct from v_profile_id then
    raise exception 'Packing source does not match its order and profile';
  end if;
  if v_is_dealer_source and (
    v_order_item_id is null or v_quote_item_id is null
    or coalesce(nullif(btrim(v_finish), ''), '') = ''
    or coalesce(v_rate, 0) <= 0
  ) then
    raise exception 'Dealer-stock packing requires exact quote, order, finish, and rate lineage';
  end if;

  new.company_id := v_company_id;
  new.order_item_id := v_order_item_id;
  new.quote_item_id := v_quote_item_id;
  new.finishing_type := v_finish;
  new.net_rate := v_rate;
  return new;
end;
$$;

create or replace function private.fs_attribute_direct_packing() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  dispatch_order uuid;
  job public.production_jobs;
  line public.production_job_lines;
  single_line uuid;
  used_kg numeric;
  used_pieces bigint;
  used_metres numeric;
begin
  if new.source_kind is distinct from 'production' then new.production_job_id := null; return new; end if;
  select order_id into dispatch_order from public.dispatches where company_id = new.company_id and id = new.dispatch_id;
  if private.fs_is_shared_production(new.company_id, new.source_line_id) then
    select * into job from public.production_jobs where company_id = new.company_id and id = new.source_line_id
      and order_id = dispatch_order and profile_id = new.profile_id for update nowait;
    if not found or not coalesce(private.fs_shared_job_released(job), false) then
      raise exception 'Shared production needs QC release and completed packaging for the whole job before dispatch' using errcode = '23514';
    end if;
    select * into line from public.production_job_lines where company_id = new.company_id and production_job_id = job.id
      and order_item_id = new.order_item_id;
    if not found or coalesce(line.actual_quantity_kg, 0) <= 0 then
      raise exception 'Bundle must retain the exact measured production order line' using errcode = '23514';
    end if;
    select coalesce(sum(net_weight_kg),0), coalesce(sum(number_of_pieces),0), coalesce(sum(net_length_m),0)
      into used_kg, used_pieces, used_metres from public.packing_list_items
      where company_id = new.company_id and production_job_id = job.id and order_item_id = line.order_item_id
        and id is distinct from new.id;
    if used_kg + round(new.gross_weight_kg - new.tare_weight_kg, 3) > line.actual_quantity_kg
      or used_pieces + new.number_of_pieces > line.actual_pieces or used_metres + new.net_length_m > line.actual_meters then
      raise exception 'Bundle exceeds the remaining measured output of this production order line' using errcode = '23514';
    end if;
    new.production_job_id := job.id;
    return new;
  end if;
  if tg_op = 'UPDATE' and row(new.company_id,new.dispatch_id,new.profile_id,new.source_kind,new.source_line_id,new.order_item_id,new.production_job_id)
    is not distinct from row(old.company_id,old.dispatch_id,old.profile_id,old.source_kind,old.source_line_id,old.order_item_id,old.production_job_id) then
    return new;
  end if;
  new.production_job_id := null;
  if dispatch_order is null then return new; end if;
  single_line := private.fs_exact_production_order_line(new.company_id,new.source_line_id,new.profile_id,dispatch_order);
  if single_line is null then return new; end if;
  if new.order_item_id is distinct from single_line then
    raise exception 'The bundle belongs to a different production order line' using errcode = '23514';
  end if;
  new.production_job_id := new.source_line_id;
  return new;
end;
$$;
drop trigger zz_fs_attribute_direct_packing on public.packing_list_items;
create trigger zz_fs_attribute_direct_packing before insert or update of company_id,dispatch_id,profile_id,source_kind,source_line_id,
  order_item_id,production_job_id,gross_weight_kg,tare_weight_kg,number_of_pieces,net_length_m on public.packing_list_items
  for each row execute function private.fs_attribute_direct_packing();

create function private.fs_guard_shared_job_stock() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.production_job_id is not null and private.fs_is_shared_production(new.company_id, new.production_job_id) then
    raise exception 'Move shared production through line-specific packing. Surplus stock requires a verified lot allocation.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_guard_shared_job_stock() from public,anon,authenticated;
create trigger fs_guard_shared_job_stock before insert or update of production_job_id,company_id on public.profile_stock_batches
  for each row execute function private.fs_guard_shared_job_stock();

create or replace function public.physical_bundle_command(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=public,private as $$
declare v_company uuid;v_order uuid:=(p_payload->>'order_id')::uuid;v_id uuid;v_existing public.prepared_physical_bundles%rowtype;
  v_source jsonb;v_rows jsonb;v_page integer:=coalesce((p_payload->>'page')::integer,1);v_gross numeric;v_tare numeric;v_length numeric;v_pieces numeric;
begin
  v_company:=private.commercial_actor(array['owner','admin','factory_manager','dispatch_manager','dispatch','inventory_manager']);
  if p_command is null or p_payload is null or jsonb_typeof(p_payload)<>'object' then raise exception 'Invalid bundle request'; end if;
  perform 1 from public.orders where id=v_order and company_id=v_company and deleted_at is null and current_stage<>'cancelled' for share;
  if not found then raise exception 'Order is unavailable'; end if;
  if p_command='bundles.list' then
    if p_payload-array['order_id','page','search']<>'{}' or v_page<1 or v_page>10000 or length(coalesce(p_payload->>'search',''))>80 then raise exception 'Invalid bundle search'; end if;
    select coalesce(jsonb_agg(to_jsonb(r)),'[]') into v_rows from (
      select id,bundle_number,source_line_id,number_of_pieces,net_length_m,gross_weight_kg,tare_weight_kg,
        gross_weight_kg-tare_weight_kg as net_weight_kg from public.prepared_physical_bundles
      where company_id=v_company and order_id=v_order and dispatch_id is null
        and position(lower(coalesce(p_payload->>'search','')) in lower(bundle_number))>0
      order by recorded_at,id limit 10 offset (v_page-1)*10
    )r;
    return jsonb_build_object('page',v_page,'items',v_rows);
  end if;
  if p_command<>'bundle.record' or p_payload-array['id','order_id','source_line_id','source_kind','bundle_number','number_of_pieces','net_length_m','gross_weight_kg','tare_weight_kg']<>'{}' then raise exception 'Invalid bundle request'; end if;
  v_id:=(p_payload->>'id')::uuid;
  perform pg_advisory_xact_lock(hashtextextended(v_company::text||v_id::text,0));
  select * into v_existing from public.prepared_physical_bundles where id=v_id;
  if found then
    if v_existing.company_id<>v_company or v_existing.payload<>p_payload then raise exception 'Bundle identity was used for different observations'; end if;
    return jsonb_build_object('id',v_id,'replayed',true);
  end if;
  v_gross:=(p_payload->>'gross_weight_kg')::numeric;v_tare:=(p_payload->>'tare_weight_kg')::numeric;
  v_length:=(p_payload->>'net_length_m')::numeric;v_pieces:=(p_payload->>'number_of_pieces')::numeric;
  if v_gross is null or v_tare is null or v_length is null or v_pieces is null
    or v_gross::text in ('NaN','Infinity','-Infinity') or v_tare::text in ('NaN','Infinity','-Infinity')
    or v_length::text in ('NaN','Infinity','-Infinity') or v_pieces::text in ('NaN','Infinity','-Infinity')
    or v_gross<=v_tare or v_tare<0 or v_gross>1000000 or v_length<=0 or v_length>1000000
    or v_pieces<=0 or v_pieces>1000000 or v_pieces<>trunc(v_pieces)
    or length(trim(coalesce(p_payload->>'bundle_number','')))=0 or length(p_payload->>'bundle_number')>80
    or v_gross<>round(v_gross,3) or v_tare<>round(v_tare,3) or v_length<>round(v_length,3) then raise exception 'Enter valid physical bundle observations'; end if;
  if p_payload->>'source_kind'='production' then
    select jsonb_build_object('profile_id', j.profile_id) into v_source
    from public.production_job_lines line
    join public.production_jobs j on (j.company_id,j.id)=(line.company_id,line.production_job_id)
    where line.company_id = v_company and line.allocation_id = (p_payload->>'source_line_id')::uuid
      and j.order_id = v_order and j.status = 'completed'
      and private.fs_is_shared_production(j.company_id, j.id) and private.fs_shared_job_released(j)
      and line.actual_quantity_kg >= v_gross-v_tare and line.actual_pieces >= v_pieces and line.actual_meters >= v_length
    for share of j;
    if not found then
      select jsonb_build_object('profile_id', j.profile_id) into v_source from public.production_jobs j
      where j.id = (p_payload->>'source_line_id')::uuid and j.company_id = v_company
        and j.order_id = v_order and j.status = 'completed' and not private.fs_is_shared_production(j.company_id,j.id) for share;
    end if;
  elsif p_payload->>'source_kind'='reservation' then
    select to_jsonb(r) into v_source from public.profile_stock_reservations r where id=(p_payload->>'source_line_id')::uuid and company_id=v_company and order_id=v_order and status='active' for share;
  elsif p_payload->>'source_kind'='dealer_stock' then
    select to_jsonb(f) into v_source from public.order_dealer_stock_fulfillments f where id=(p_payload->>'source_line_id')::uuid and company_id=v_company and order_id=v_order and credited_at is null for share;
  end if;
  if v_source is null or nullif(v_source->>'profile_id','') is null then raise exception 'Bundle source is unavailable'; end if;
  if exists(select 1 from public.packing_list_items where company_id=v_company and upper(bundle_number)=upper(trim(p_payload->>'bundle_number'))) then raise exception 'Bundle tag already appears in dispatch history'; end if;
  insert into public.prepared_physical_bundles(id,company_id,order_id,source_line_id,source_kind,profile_id,bundle_number,number_of_pieces,net_length_m,gross_weight_kg,tare_weight_kg,recorded_by,payload)
    values(v_id,v_company,v_order,(p_payload->>'source_line_id')::uuid,p_payload->>'source_kind',(v_source->>'profile_id')::uuid,trim(p_payload->>'bundle_number'),v_pieces::integer,v_length,v_gross,v_tare,auth.uid(),p_payload);
  return jsonb_build_object('id',v_id,'replayed',false);
end;
$$;

create or replace function private.consume_prepared_physical_bundle() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare v_bundle public.prepared_physical_bundles%rowtype;v_order uuid; v_source uuid;
begin
  select * into v_bundle from public.prepared_physical_bundles where company_id=new.company_id and upper(bundle_number)=upper(new.bundle_number) for update;
  if not found then return new; end if;
  select order_id into v_order from public.dispatches where id=new.dispatch_id and company_id=new.company_id;
  v_source := new.source_line_id;
  if new.production_job_id is not null and private.fs_is_shared_production(new.company_id, new.production_job_id) then
    select allocation_id into v_source from public.production_job_lines where company_id = new.company_id
      and production_job_id = new.production_job_id and order_item_id = new.order_item_id;
  end if;
  if v_bundle.dispatch_id is not null or v_order is distinct from v_bundle.order_id
    or v_source is distinct from v_bundle.source_line_id or new.profile_id is distinct from v_bundle.profile_id
    or new.source_kind is distinct from v_bundle.source_kind or new.number_of_pieces is distinct from v_bundle.number_of_pieces
    or new.net_length_m is distinct from v_bundle.net_length_m or new.gross_weight_kg is distinct from v_bundle.gross_weight_kg
    or new.tare_weight_kg is distinct from v_bundle.tare_weight_kg then raise exception 'Prepared bundle was already dispatched or its observations changed'; end if;
  update public.prepared_physical_bundles set dispatch_id=new.dispatch_id where id=v_bundle.id;
  return new;
end;
$$;

create or replace function private.stock_line_quantities(p_company uuid,p_line uuid) returns jsonb
language sql stable security definer set search_path=public,private as $$
  select jsonb_build_object('demand_kg',coalesce(i.manufacturing_weight_kg,i.quantity_kg),
    'stock_covered_kg',coalesce((select sum(a.covered_weight_kg) from public.order_stock_allocations a join public.profile_stock_reservations r on r.id=a.reservation_id and r.company_id=a.company_id where a.company_id=p_company and a.order_item_id=i.id and r.status in ('active','consumed')),0),
    'stock_physical_kg',coalesce((select sum(a.physical_weight_kg) from public.order_stock_allocations a join public.profile_stock_reservations r on r.id=a.reservation_id and r.company_id=a.company_id where a.company_id=p_company and a.order_item_id=i.id and r.status in ('active','consumed')),0),
    'stock_pieces',coalesce((select sum(a.pieces) from public.order_stock_allocations a join public.profile_stock_reservations r on r.id=a.reservation_id and r.company_id=a.company_id where a.company_id=p_company and a.order_item_id=i.id and r.status in ('active','consumed')),0),
    'production_committed_kg',(select produced_kg + planned_open_kg from private.fs_order_line_output(p_company,i.order_id,i.id,null))
      + coalesce((select sum(case when j.status='completed' and j.actual_quantity_kg>0 then j.actual_quantity_kg else j.planned_quantity_kg end)
        from public.production_jobs j where j.company_id=p_company and j.order_id=i.order_id
          and j.status<>'cancelled' and j.source_line_id is null and j.profile_id=i.profile_id),0))
  from public.order_items i where i.company_id=p_company and i.id=p_line;
$$;

create or replace function private.guard_stock_production_capacity() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare v_line public.order_items%rowtype;v_covered numeric;v_jobs numeric;v_demand numeric;
begin
  if new.order_id is null or new.status='cancelled' then return new; end if;
  if tg_op='UPDATE' and private.fs_is_shared_production(old.company_id,old.id) then return new; end if;
  perform 1 from public.orders where id=new.order_id and company_id=new.company_id for update;
  if new.source_line_id is null then
    if exists(select 1 from public.order_stock_allocations a join public.order_items i on i.id=a.order_item_id where a.company_id=new.company_id and i.order_id=new.order_id and i.profile_id=new.profile_id) then raise exception 'Select the exact order line after stock allocation'; end if;
    return new;
  end if;
  select * into v_line from public.order_items where company_id=new.company_id and id=new.source_line_id and order_id=new.order_id for update;
  if not found then return new; end if;
  select coalesce(sum(a.covered_weight_kg),0) into v_covered from public.order_stock_allocations a join public.profile_stock_reservations r on r.id=a.reservation_id and r.company_id=a.company_id
    where a.company_id=new.company_id and a.order_item_id=v_line.id and r.status in ('active','consumed');
  if v_covered=0 then return new; end if;
  select coalesce(sum(case when status='completed' and actual_quantity_kg>0 then actual_quantity_kg else planned_quantity_kg end),0) into v_jobs from public.production_jobs
    where company_id=new.company_id and order_id=new.order_id and id<>new.id and status<>'cancelled' and source_line_id is null and profile_id=v_line.profile_id;
  select v_jobs + produced_kg + planned_open_kg into v_jobs
    from private.fs_order_line_output(new.company_id,new.order_id,v_line.id,new.id);
  v_demand:=coalesce(v_line.manufacturing_weight_kg,v_line.quantity_kg);
  if v_demand is null or v_covered+v_jobs+coalesce(case when new.status='completed' and new.actual_quantity_kg>0 then new.actual_quantity_kg else new.planned_quantity_kg end,0)>v_demand+0.001 then raise exception 'Stock allocation and production exceed the remaining order-line requirement'; end if;
  return new;
end;
$$;

create or replace function private.order_line_requirements(p_company uuid,p_order uuid)
returns table(order_item_id uuid,order_id uuid,order_number text,customer_name text,order_stage text,line_label text,profile_code text,
  ordered_kg numeric,from_stock_kg numeric,produced_kg numeric,planned_open_kg numeric,packed_kg numeric,dispatched_kg numeric,
  line_required_date date,line_priority text,effective_date date,effective_priority text,date_source text,priority_source text,
  version integer,updated_by_name text,updated_at timestamptz,order_closed boolean)
language sql stable security definer set search_path=public,private as $$
  select q.order_item_id,q.order_id,q.order_number,q.customer_name,q.order_stage,q.line_label,q.profile_code,
    q.ordered_kg,q.from_stock_kg+coalesce(s.covered_kg,0),jobs.produced_kg,jobs.planned_open_kg,coalesce(p.packed_kg,0),coalesce(p.dispatched_kg,0),
    q.line_required_date,q.line_priority,q.effective_date,q.effective_priority,q.date_source,q.priority_source,q.version,q.updated_by_name,q.updated_at,q.order_closed
  from private.order_line_requirements_before_factory_stock(p_company,p_order) q
  cross join lateral private.fs_order_line_output(p_company,q.order_id,q.order_item_id,null) jobs
  left join lateral(select sum(a.covered_weight_kg) covered_kg from public.order_stock_allocations a join public.profile_stock_reservations r on r.id=a.reservation_id and r.company_id=a.company_id where a.company_id=p_company and a.order_item_id=q.order_item_id and r.status in ('active','consumed'))s on true
  left join lateral(select sum(pl.net_weight_kg) packed_kg,sum(pl.net_weight_kg) filter(where d.actual_dispatched_at is not null) dispatched_kg
    from public.packing_list_items pl join public.dispatches d on d.id=pl.dispatch_id and d.company_id=pl.company_id where pl.company_id=p_company and pl.order_item_id=q.order_item_id)p on true;
$$;

create or replace function public.get_production_line_link_health(p_page integer default 1, p_search text default '', p_direction text default 'asc')
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog
as $$
declare
  v_company uuid := private.get_current_user_company_id();
  v_total bigint;
  v_rows jsonb;
begin
  if v_company is null or coalesce(private.get_current_user_role(), '') not in ('owner','admin','production_manager','factory_manager') then
    raise exception 'Production source review is restricted to management' using errcode = '42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 or p_search is null or length(p_search) > 100
    or p_direction is null or p_direction not in ('asc','desc') then
    raise exception 'Invalid source review page' using errcode = '22023';
  end if;
  with checked as (
    select j.id, j.job_number, j.order_id, j.source_line_id, j.status,
      case
        when j.source_line_id is null then 'missing_source_line'
        when j.source_record_id is not null and j.source_record_id is distinct from j.order_id then 'source_order_mismatch'
        when i.id is null then 'invalid_order_line'
        when not l.has_primary then 'missing_projection'
        when l.planned_quantity_kg <> greatest(coalesce(j.planned_quantity_kg, 0), 0) then 'quantity_mismatch'
      end as issue
    from public.production_jobs j
    left join public.order_items i on (i.company_id, i.order_id, i.profile_id, i.id) = (j.company_id, j.order_id, j.profile_id, j.source_line_id)
    cross join lateral (
      select coalesce(bool_or(line.order_item_id = j.source_line_id), false) has_primary, sum(line.planned_quantity_kg) planned_quantity_kg
      from public.production_job_lines line where line.company_id = j.company_id and line.production_job_id = j.id
    ) l
    where j.company_id = v_company and (j.order_id is not null or j.source_line_id is not null)
      and j.job_number ilike '%' || p_search || '%'
  ), flagged as (
    select * from checked where issue is not null
  )
  select (select count(*) from flagged),
    (select coalesce(jsonb_agg(to_jsonb(page) order by
        case when p_direction = 'asc' then page.job_number end asc,
        case when p_direction = 'desc' then page.job_number end desc, page.id), '[]'::jsonb)
      from (select * from flagged order by case when p_direction = 'asc' then job_number end asc,
        case when p_direction = 'desc' then job_number end desc, id limit 10 offset (p_page - 1) * 10) page)
    into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', p_page, 'page_size', 10);
end;
$$;

commit;
