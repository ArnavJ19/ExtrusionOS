begin;
set local lock_timeout = '5s';

alter table public.production_job_lines
  add column allocation_id uuid not null default gen_random_uuid() unique,
  add column actual_quantity_kg numeric(14,3),
  add column actual_pieces integer,
  add column actual_meters numeric(14,3),
  add constraint fs_job_line_actuals_check check (
    (actual_quantity_kg is null and actual_pieces is null and actual_meters is null)
    or (actual_quantity_kg is not null and actual_pieces is not null and actual_meters is not null
      and actual_quantity_kg >= 0 and actual_quantity_kg < 'Infinity'::numeric
      and actual_pieces >= 0 and actual_meters >= 0 and actual_meters < 'Infinity'::numeric
      and (actual_quantity_kg = 0) = (actual_pieces = 0))
  );

-- Preserve the single-line historical fallback. Measured per-line output wins when it exists,
-- including an explicitly recorded zero on an unfulfilled line.
create function private.fs_order_line_output(p_company uuid, p_order uuid, p_line uuid, p_exclude_job uuid)
returns table(produced_kg numeric, planned_open_kg numeric)
language sql stable set search_path = pg_catalog as $$
  select coalesce(sum(coalesce(line.actual_quantity_kg,job.actual_quantity_kg)) filter (where job.status = 'completed'
      and (line.actual_quantity_kg is not null or job.actual_quantity_kg > 0)), 0),
    coalesce(sum(coalesce(line.planned_quantity_kg,job.planned_quantity_kg)) filter (where job.status <> 'completed'
      or (line.actual_quantity_kg is null and coalesce(job.actual_quantity_kg,0) <= 0)), 0)
  from public.production_jobs job
  left join public.production_job_lines line on line.company_id = job.company_id
    and line.production_job_id = job.id and line.order_item_id = p_line
  where job.company_id = p_company and job.order_id = p_order and job.status <> 'cancelled'
    and (line.order_item_id is not null or job.source_line_id = p_line) and job.id is distinct from p_exclude_job;
$$;
revoke all on function private.fs_order_line_output(uuid,uuid,uuid,uuid) from public,anon,authenticated;

create or replace function private.fs_order_line_commitments(p_company uuid,p_order uuid,p_line uuid,p_exclude_job uuid)
returns numeric language sql stable set search_path = pg_catalog as $$
  select produced_kg + planned_open_kg + coalesce((
    select sum(fulfilled_weight_kg) from public.order_dealer_stock_fulfillments
    where company_id = p_company and order_id = p_order and order_item_id = p_line and credited_at is null
  ), 0) from private.fs_order_line_output(p_company,p_order,p_line,p_exclude_job);
$$;

create function private.fs_factory_stock_coverage(p_company uuid, p_line uuid) returns numeric
language sql stable set search_path = pg_catalog as $$
  select coalesce(sum(allocation.covered_weight_kg),0) from public.order_stock_allocations allocation
  join public.profile_stock_reservations reservation on (reservation.company_id,reservation.id) = (allocation.company_id,allocation.reservation_id)
  where allocation.company_id=p_company and allocation.order_item_id=p_line and reservation.status in ('active','consumed');
$$;
revoke all on function private.fs_factory_stock_coverage(uuid,uuid) from public,anon,authenticated;

create function private.fs_check_shared_line_capacity(p_job public.production_jobs, p_item public.order_items, p_kg numeric)
returns void language plpgsql set search_path = pg_catalog as $$
declare
  committed numeric := private.fs_order_line_commitments(p_job.company_id,p_job.order_id,p_item.id,p_job.id);
  covered numeric := private.fs_factory_stock_coverage(p_job.company_id,p_item.id);
begin
  if p_item.quantity_kg is null or not (p_item.quantity_kg > 0 and p_item.quantity_kg < 'Infinity'::numeric)
    or committed + p_kg > p_item.quantity_kg + 0.001
    or (covered > 0 and committed + covered + p_kg > coalesce(p_item.manufacturing_weight_kg,p_item.quantity_kg) + 0.001) then
    raise exception 'Allocation or output exceeds the order line remaining kilogram balance' using errcode = '23514';
  end if;
end;
$$;
revoke all on function private.fs_check_shared_line_capacity(public.production_jobs,public.order_items,numeric) from public,anon,authenticated;

create function private.fs_lock_production_line_job(p_company uuid, p_job uuid)
returns public.production_jobs language plpgsql set search_path = pg_catalog as $$
declare job public.production_jobs;
declare source_order uuid;
begin
  select order_id into source_order from public.production_jobs where company_id = p_company and id = p_job;
  if source_order is null then raise exception 'An order-backed production job is required' using errcode = '23514'; end if;
  perform 1 from public.orders where company_id = p_company and id = source_order for update;
  select * into job from public.production_jobs where company_id = p_company and id = p_job for update;
  if not found or job.order_id is distinct from source_order then
    raise exception 'The production order changed. Refresh before continuing' using errcode = '40001';
  end if;
  return job;
end;
$$;
revoke all on function private.fs_lock_production_line_job(uuid, uuid) from public, anon, authenticated;

create function public.set_production_line_plan(p_job_id uuid, p_expected_version timestamptz, p_lines jsonb, p_planned_pieces integer default null)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  job public.production_jobs;
  primary_line public.order_items;
  item public.order_items;
  allocation record;
  total numeric := 0;
  requested jsonb;
  previous jsonb;
begin
  if auth.uid() is null or company is null or coalesce(private.get_current_user_role(), '')
      not in ('owner', 'admin', 'factory_manager', 'production_manager') then
    raise exception 'Production planning permission is required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 20 then
    raise exception 'Allocate planned kilograms to between 1 and 20 distinct order lines' using errcode = '22023';
  end if;
  job := private.fs_lock_production_line_job(company, p_job_id);
  if job.status <> 'planned' then raise exception 'Change line allocations before releasing the job to a press'; end if;
  if coalesce(job.finishing_type, 'mill_finish') <> 'mill_finish' or coalesce(job.length_per_piece_m, 0) <= 0 then
    raise exception 'Shared jobs currently require mill finish and a fixed piece length' using errcode = '23514';
  end if;
  if exists (select 1 from public.orders where company_id = company and id = job.order_id
       and current_stage in ('closed', 'cancelled', 'delivered', 'payment_pending')) then
    raise exception 'Order is not available for production commitment' using errcode = '23514';
  end if;
  select * into primary_line from public.order_items where company_id = company and order_id = job.order_id
    and id = job.source_line_id and profile_id = job.profile_id;
  if not found then raise exception 'Resolve the primary order line before adding allocations' using errcode = '23514'; end if;
  if (select count(distinct order_item_id) from jsonb_to_recordset(p_lines) as x(order_item_id uuid)) <> jsonb_array_length(p_lines)
    or not exists(select 1 from jsonb_to_recordset(p_lines) as x(order_item_id uuid) where x.order_item_id = primary_line.id) then
    raise exception 'Use distinct order lines and include the primary line' using errcode = '22023';
  end if;

  for allocation in select * from jsonb_to_recordset(p_lines) as x(order_item_id uuid, planned_quantity_kg numeric) order by order_item_id loop
    select * into item from public.order_items where company_id = company and order_id = job.order_id
      and id = allocation.order_item_id and profile_id = job.profile_id for update;
    if not found or coalesce(item.finishing_type, 'mill_finish') <> 'mill_finish'
      or item.length_per_piece_m is distinct from job.length_per_piece_m
      or (item.die_id is not null and item.die_id is distinct from job.die_id)
      or row(item.drawing_document_id, item.drawing_revision, item.alloy_id, item.temper_id)
         is distinct from row(primary_line.drawing_document_id, primary_line.drawing_revision, primary_line.alloy_id, primary_line.temper_id) then
      raise exception 'All lines must match the job order, profile, die, piece length, finish and technical revision' using errcode = '23514';
    end if;
    if allocation.planned_quantity_kg is null or not (allocation.planned_quantity_kg > 0 and allocation.planned_quantity_kg < 'Infinity'::numeric)
      or allocation.planned_quantity_kg <> round(allocation.planned_quantity_kg, 3) then
      raise exception 'Enter positive planned kilograms to three decimal places for each line' using errcode = '22023';
    end if;
    perform private.fs_check_shared_line_capacity(job, item, allocation.planned_quantity_kg);
    total := total + allocation.planned_quantity_kg;
  end loop;
  if p_planned_pieces < 0 or total > 99999999999.999 then raise exception 'The job plan exceeds the supported quantity range' using errcode = '22023'; end if;

  select jsonb_agg(jsonb_build_object('order_item_id', order_item_id, 'planned_quantity_kg', planned_quantity_kg) order by order_item_id)
    into requested from jsonb_to_recordset(p_lines) as x(order_item_id uuid, planned_quantity_kg numeric);
  select jsonb_agg(jsonb_build_object('order_item_id', order_item_id, 'planned_quantity_kg', planned_quantity_kg) order by order_item_id)
    into previous from public.production_job_lines where company_id = company and production_job_id = job.id;
  if requested = previous and coalesce(p_planned_pieces, job.pieces) is not distinct from job.pieces then return job.id; end if;
  if p_expected_version is distinct from job.updated_at then
    raise exception 'The job plan changed. Refresh before saving allocations' using errcode = '40001';
  end if;
  delete from public.production_job_lines line where line.company_id = company and line.production_job_id = job.id
    and not exists(select 1 from jsonb_to_recordset(requested) as x(order_item_id uuid) where x.order_item_id = line.order_item_id);
  insert into public.production_job_lines(company_id, production_job_id, order_item_id, planned_quantity_kg, linked_by)
    select company, job.id, order_item_id, planned_quantity_kg, auth.uid()
    from jsonb_to_recordset(requested) as x(order_item_id uuid, planned_quantity_kg numeric)
    on conflict (company_id, production_job_id, order_item_id) do update set planned_quantity_kg = excluded.planned_quantity_kg;
  update public.production_jobs set planned_quantity_kg = total,
    pieces = coalesce(p_planned_pieces, job.pieces),
    planned_meters = case when p_planned_pieces is null then job.planned_meters else round(p_planned_pieces * job.length_per_piece_m, 3) end,
    updated_at = clock_timestamp() where company_id = company and id = job.id;
  insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values(company, auth.uid(), 'production_line_plan_saved', 'production_job', job.id,
      jsonb_build_object('previous_lines', previous, 'lines', requested, 'previous_pieces', job.pieces, 'planned_pieces', coalesce(p_planned_pieces, job.pieces)));
  return job.id;
end;
$$;
revoke all on function public.set_production_line_plan(uuid, timestamptz, jsonb, integer) from public, anon;
grant execute on function public.set_production_line_plan(uuid, timestamptz, jsonb, integer) to authenticated;

create or replace function private.fs_sync_job_line() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'UPDATE' and (select count(*) from public.production_job_lines where company_id = old.company_id and production_job_id = old.id) > 1 then return new; end if;
  if tg_op = 'UPDATE' and new.source_line_id is not distinct from old.source_line_id
    and new.planned_quantity_kg is not distinct from old.planned_quantity_kg then return new; end if;
  delete from public.production_job_lines where company_id = new.company_id and production_job_id = new.id and order_item_id is distinct from new.source_line_id;
  if new.source_line_id is not null then
    insert into public.production_job_lines(company_id,production_job_id,order_item_id,planned_quantity_kg,linked_by)
    values(new.company_id,new.id,new.source_line_id,greatest(coalesce(new.planned_quantity_kg,0),0),auth.uid())
    on conflict(company_id,production_job_id,order_item_id) do update set planned_quantity_kg=excluded.planned_quantity_kg;
  end if;
  if auth.uid() is not null then
    insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(new.company_id,auth.uid(),'production_line_linked','production_job',new.id,
      jsonb_build_object('order_item_id',new.source_line_id,'planned_quantity_kg',new.planned_quantity_kg,
        'prior_order_item_id',case when tg_op='UPDATE' then old.source_line_id end,
        'prior_planned_quantity_kg',case when tg_op='UPDATE' then old.planned_quantity_kg end));
  end if;
  return new;
end;
$$;

create function private.fs_guard_shared_production_job() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  line_count integer;
  actual_count integer;
  planned_kilos numeric;
  kilos numeric;
  pieces bigint;
  metres numeric;
begin
  select count(*), count(actual_quantity_kg), sum(planned_quantity_kg), sum(actual_quantity_kg), sum(actual_pieces), sum(actual_meters)
    into line_count, actual_count, planned_kilos, kilos, pieces, metres from public.production_job_lines
    where company_id = old.company_id and production_job_id = old.id;
  if line_count < 2 then return new; end if;
  if row(new.company_id, new.order_id, new.profile_id, new.die_id, new.source_line_id, new.source_record_id,
         new.finishing_type, new.length_per_piece_m)
    is distinct from row(old.company_id, old.order_id, old.profile_id, old.die_id, old.source_line_id, old.source_record_id,
         old.finishing_type, old.length_per_piece_m) then
    raise exception 'Consolidate the allocations before changing the shared job physical specification' using errcode = '23514';
  end if;
  if new.planned_quantity_kg is distinct from planned_kilos or
    (row(new.planned_quantity_kg, new.planned_meters, new.pieces) is distinct from row(old.planned_quantity_kg, old.planned_meters, old.pieces)
      and (old.status <> 'planned' or new.status <> 'planned' or new.pieces < 0)) then
    raise exception 'Use the shared allocation review to change this job plan before press release' using errcode = '23514';
  end if;
  if new.status = 'completed' and (actual_count <> line_count
    or row(new.actual_quantity_kg, new.actual_pieces, new.actual_meters) is distinct from row(kilos, pieces, metres)) then
    raise exception 'Record matching measured output for every allocated order line' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_guard_shared_production_job() from public, anon, authenticated;
create trigger aa_fs_guard_shared_production_job before update on public.production_jobs
  for each row execute function private.fs_guard_shared_production_job();

create or replace function private.guard_production_order_balance() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  source_order public.orders;
  source_line public.order_items;
  target numeric;
  committed numeric;
  line_count integer;
  exclude_job_id uuid;
begin
  if tg_op = 'UPDATE' then
    exclude_job_id := old.id;
    if row(old.order_id, old.source_line_id, old.planned_quantity_kg, old.actual_quantity_kg, old.status)
      is not distinct from row(new.order_id, new.source_line_id, new.planned_quantity_kg, new.actual_quantity_kg, new.status) then return new; end if;
  end if;
  if new.order_id is null or new.status = 'cancelled' then return new; end if;
  select * into source_order from public.orders where id = new.order_id and company_id = new.company_id for update nowait;
  if not found or source_order.current_stage in ('closed','cancelled','delivered','payment_pending') then
    raise exception 'Order is not available for production commitment' using errcode = '23514';
  end if;
  -- The shared-plan command locks and checks all of its order lines. The shared-job
  -- trigger freezes the plan and checks that recorded line actuals match the job.
  if tg_op = 'UPDATE' and (select count(*) from public.production_job_lines
      where company_id = old.company_id and production_job_id = old.id) > 1 then return new; end if;

  select count(*) into line_count from public.order_items where company_id = new.company_id and order_id = new.order_id;
  if line_count > 0 then
    if new.source_line_id is null then raise exception 'Select the exact order line before committing production quantity'; end if;
    select * into source_line from public.order_items where id = new.source_line_id and company_id = new.company_id
      and order_id = new.order_id for update nowait;
    if not found then raise exception 'Production order line does not belong to the selected order'; end if;
    target := source_line.quantity_kg;
    if target is null and line_count = 1 then target := coalesce(source_order.production_quantity_kg, source_order.manufacturing_weight_kg); end if;
    if target is null or target <= 0 then raise exception 'Order line lacks an authoritative kilogram quantity for safe production planning'; end if;
    committed := private.fs_order_line_commitments(new.company_id, new.order_id, new.source_line_id, exclude_job_id);
  else
    target := coalesce(source_order.production_quantity_kg, source_order.manufacturing_weight_kg, 0);
    select coalesce(sum(case when job.status = 'completed' and coalesce(job.actual_quantity_kg, 0) > 0
        then job.actual_quantity_kg else job.planned_quantity_kg end), 0) into committed
      from public.production_jobs job where job.company_id = new.company_id and job.order_id = new.order_id
        and job.status <> 'cancelled' and job.id is distinct from exclude_job_id;
    committed := committed + coalesce((select sum(fulfilled_weight_kg) from public.order_dealer_stock_fulfillments
      where company_id = new.company_id and order_id = new.order_id and credited_at is null), 0);
  end if;
  if target <= 0 or committed + (case when new.status = 'completed' then coalesce(new.actual_quantity_kg, 0)
      else coalesce(new.planned_quantity_kg, 0) end) > target + 0.001 then
    raise exception 'Production commitment exceeds the order line remaining kilogram balance';
  end if;
  return new;
exception when lock_not_available then
  raise exception 'Order or line balance is being changed; retry production planning after refresh' using errcode = '55P03';
end;
$$;

create function private.fs_guard_shared_order_line() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if row(new.company_id, new.order_id, new.profile_id, new.die_id, new.finishing_type, new.length_per_piece_m,
         new.drawing_document_id, new.drawing_revision, new.alloy_id, new.temper_id)
    is distinct from row(old.company_id, old.order_id, old.profile_id, old.die_id, old.finishing_type, old.length_per_piece_m,
         old.drawing_document_id, old.drawing_revision, old.alloy_id, old.temper_id)
    and exists (select 1 from public.production_job_lines line join public.production_job_lines other
      on (other.company_id, other.production_job_id) = (line.company_id, line.production_job_id)
      and other.order_item_id <> line.order_item_id
      join public.production_jobs job on (job.company_id, job.id) = (line.company_id, line.production_job_id)
      where line.company_id = old.company_id and line.order_item_id = old.id and job.status <> 'cancelled') then
    raise exception 'This technical order line belongs to a shared production job. Review the allocations before changing its specification' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_guard_shared_order_line() from public, anon, authenticated;
create trigger zzzzz_fs_guard_shared_order_line before update on public.order_items
  for each row execute function private.fs_guard_shared_order_line();

create function public.record_production_line_output(p_job_id uuid, p_lines jsonb, p_scrap_lines jsonb, p_remarks text, p_correction boolean, p_expected_version timestamptz)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  actor_role text := coalesce(private.get_current_user_role(), '');
  job public.production_jobs;
  entry record;
  item public.order_items;
  line_count integer;
  kilos numeric := 0;
  pieces bigint := 0;
  metres numeric := 0;
  line_metres numeric;
  previous jsonb;
  measured jsonb := '[]'::jsonb;
begin
  if auth.uid() is null or company is null or actor_role not in ('owner', 'admin', 'factory_manager', 'production_manager', 'production')
    or (p_correction is true and actor_role not in ('owner', 'admin', 'production_manager')) then
    raise exception 'Production output permission is required' using errcode = '42501';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 2 and 20
    or p_correction is null then raise exception 'Record measured output for every allocated order line' using errcode = '22023'; end if;
  job := private.fs_lock_production_line_job(company, p_job_id);
  if (p_correction and job.status <> 'completed') or (not p_correction and job.status <> 'in_progress') then
    raise exception 'The job status changed. Refresh to review the saved production output' using errcode = '23514';
  end if;
  if p_expected_version is distinct from job.updated_at then
    raise exception 'The job changed. Refresh before recording measured output' using errcode = '40001';
  end if;
  select count(*), jsonb_agg(jsonb_build_object('order_item_id', order_item_id, 'actual_quantity_kg', actual_quantity_kg,
    'actual_pieces', actual_pieces, 'actual_meters', actual_meters) order by order_item_id) into line_count, previous
    from public.production_job_lines where company_id = company and production_job_id = job.id;
  if line_count <> jsonb_array_length(p_lines) or (select count(distinct order_item_id)
      from jsonb_to_recordset(p_lines) as x(order_item_id uuid)) <> line_count then
    raise exception 'Record each allocated order line once, including any line with zero output' using errcode = '22023';
  end if;

  for entry in select * from jsonb_to_recordset(p_lines) as x(order_item_id uuid, actual_quantity_kg numeric, actual_pieces integer) order by order_item_id loop
    if entry.actual_quantity_kg is null or not (entry.actual_quantity_kg >= 0 and entry.actual_quantity_kg < 'Infinity'::numeric)
      or entry.actual_quantity_kg <> round(entry.actual_quantity_kg, 3) or entry.actual_pieces is null or entry.actual_pieces < 0
      or (entry.actual_quantity_kg = 0) <> (entry.actual_pieces = 0) then
      raise exception 'Record measured kilograms to three decimal places and whole pieces for each line. Enter both as zero for an unfulfilled line' using errcode = '22023';
    end if;
    select * into item from public.order_items where company_id = company and order_id = job.order_id
      and id = entry.order_item_id and profile_id = job.profile_id for update;
    if not found then raise exception 'The order line is unavailable for this job' using errcode = '23514'; end if;
    perform private.fs_check_shared_line_capacity(job, item, entry.actual_quantity_kg);
    line_metres := round(job.length_per_piece_m * entry.actual_pieces, 3);
    update public.production_job_lines set actual_quantity_kg = entry.actual_quantity_kg,
      actual_pieces = entry.actual_pieces, actual_meters = line_metres
      where company_id = company and production_job_id = job.id and order_item_id = entry.order_item_id;
    if not found then raise exception 'Output contains an unallocated order line' using errcode = '23514'; end if;
    kilos := kilos + entry.actual_quantity_kg;
    pieces := pieces + entry.actual_pieces;
    metres := metres + line_metres;
    measured := measured || jsonb_build_object('order_item_id', entry.order_item_id, 'actual_quantity_kg', entry.actual_quantity_kg,
      'actual_pieces', entry.actual_pieces, 'actual_meters', line_metres);
  end loop;
  if p_correction and measured = previous then return job.id; end if;
  if p_correction then
    perform public.correct_completed_production_output_atomic(job.id, kilos, pieces::integer, metres, p_remarks);
  else
    perform public.complete_production_job_with_scrap_atomic(job.id, kilos, pieces::integer, metres, p_scrap_lines, p_remarks);
  end if;
  insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values(company, auth.uid(), case when p_correction then 'production_line_output_corrected' else 'production_line_output_recorded' end,
      'production_job', job.id, jsonb_build_object('previous_lines', previous, 'lines', measured, 'reason', case when p_correction then btrim(p_remarks) end));
  return job.id;
end;
$$;
revoke all on function public.record_production_line_output(uuid, jsonb, jsonb, text, boolean, timestamptz) from public, anon;
grant execute on function public.record_production_line_output(uuid, jsonb, jsonb, text, boolean, timestamptz) to authenticated;

commit;
