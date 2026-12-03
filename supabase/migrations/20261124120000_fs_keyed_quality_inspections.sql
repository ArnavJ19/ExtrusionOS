begin;
set local lock_timeout = '5s';

alter table public.quality_inspections
  add column profile_stock_batch_id uuid,
  add column stock_source_job_id uuid,
  add column inspection_die_id uuid references public.dies(id) on delete restrict,
  add column inspection_machine_id uuid references public.machines(id) on delete restrict,
  add column inspector_id uuid,
  add column inspection_plan_id uuid references public.inspection_plans(id) on delete restrict,
  add constraint fs_inspection_stock_fk foreign key (company_id, profile_stock_batch_id)
    references public.profile_stock_batches(company_id, id) on delete restrict,
  add constraint fs_inspection_stock_job_fk foreign key (company_id, stock_source_job_id)
    references public.production_jobs(company_id, id) on delete restrict,
  add constraint fs_inspection_actor_fk foreign key (company_id, inspector_id)
    references public.app_users(company_id, id) on delete restrict,
  add constraint fs_inspection_source_check check (
    (profile_stock_batch_id is null and stock_source_job_id is null)
    or (profile_stock_batch_id is not null and production_job_id is null and finishing_job_id is null and resolution_id is null)
  );
create index fs_inspection_stock_history on public.quality_inspections(company_id, profile_stock_batch_id, updated_at desc, id)
  where profile_stock_batch_id is not null;
create unique index fs_one_open_stock_inspection on public.quality_inspections(company_id, profile_stock_batch_id)
  where profile_stock_batch_id is not null and status = 'pending';
create index fs_inspection_stock_job on public.quality_inspections(company_id, stock_source_job_id) where stock_source_job_id is not null;
create index fs_inspection_die on public.quality_inspections(inspection_die_id) where inspection_die_id is not null;
create index fs_inspection_machine on public.quality_inspections(inspection_machine_id) where inspection_machine_id is not null;
create index fs_inspection_actor on public.quality_inspections(company_id, inspector_id) where inspector_id is not null;
create index fs_inspection_plan on public.quality_inspections(inspection_plan_id) where inspection_plan_id is not null;
create unique index fs_inspection_company_key on public.quality_inspections(company_id, id);
create unique index fs_billet_issue_company_key on public.production_billet_issues(company_id, id);

create table public.quality_inspection_billet_sources (
  company_id uuid not null,
  inspection_id uuid not null,
  billet_issue_id uuid not null,
  foundry_batch_id uuid references public.foundry_batches(id) on delete restrict,
  outsourced_batch_id uuid references public.outsourced_billet_batches(id) on delete restrict,
  primary key (company_id, inspection_id, billet_issue_id),
  foreign key (company_id, inspection_id) references public.quality_inspections(company_id, id) on delete restrict,
  foreign key (company_id, billet_issue_id) references public.production_billet_issues(company_id, id) on delete restrict,
  check (num_nonnulls(foundry_batch_id, outsourced_batch_id) <= 1)
);
create index fs_inspection_billet_issue on public.quality_inspection_billet_sources(company_id, billet_issue_id);
create index fs_inspection_cast_heat on public.quality_inspection_billet_sources(foundry_batch_id) where foundry_batch_id is not null;
create index fs_inspection_supplier_lot on public.quality_inspection_billet_sources(outsourced_batch_id) where outsourced_batch_id is not null;
alter table public.quality_inspection_billet_sources enable row level security;
revoke all on public.quality_inspection_billet_sources from public, anon, authenticated;
grant select on public.quality_inspection_billet_sources to authenticated;
create policy fs_inspection_billet_sources_read on public.quality_inspection_billet_sources for select to authenticated using (
  company_id = (select private.get_current_user_company_id())
  and (select private.get_current_user_dealer_id()) is null
  and (select private.get_current_user_role()) in ('owner', 'admin', 'factory_manager', 'production_manager', 'quality', 'viewer')
);
create trigger fs_inspection_billet_sources_immutable before update or delete on public.quality_inspection_billet_sources
  for each row execute function private.fs_immutable_ledger();

create table private.fs_quality_inspection_requests (
  company_id uuid not null,
  request_id uuid not null,
  actor_id uuid not null,
  inspection_id uuid not null,
  payload jsonb not null,
  primary key (company_id, request_id),
  foreign key (company_id, inspection_id) references public.quality_inspections(company_id, id) on delete restrict,
  foreign key (company_id, actor_id) references public.app_users(company_id, id) on delete restrict
);
create index fs_quality_request_inspection on private.fs_quality_inspection_requests(company_id, inspection_id);
revoke all on private.fs_quality_inspection_requests from public, anon, authenticated;

-- A recheck of already-stocked material has its own scope. Counting it again
-- against the press or finishing output would duplicate production release kg.
do $migration$
declare
  definition text := pg_get_functiondef('public.validate_quality_production_link()'::regprocedure);
  anchor constant text := 'if new.production_job_id is null then';
begin
  if strpos(definition, anchor) = 0 then raise exception 'Quality production validation has changed'; end if;
  execute replace(definition, anchor, 'if new.profile_stock_batch_id is not null then return new; end if;' || chr(10) || '  ' || anchor);
end;
$migration$;

-- Keep historical paper names and lot labels. Capture exact keys for new work.
create function private.fs_capture_inspection_identity() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor uuid := auth.uid();
  job public.production_jobs;
  person public.app_users;
begin
  if tg_op = 'UPDATE' and row(new.company_id, new.production_job_id, new.finishing_job_id, new.profile_id, new.profile_stock_batch_id)
    is distinct from row(old.company_id, old.production_job_id, old.finishing_job_id, old.profile_id, old.profile_stock_batch_id) then
    if old.profile_stock_batch_id is not null or exists (select 1 from public.inspection_results r
      where r.company_id = old.company_id and r.inspection_id = old.id) then
      raise exception 'The inspected source is fixed after the stock batch or measurements have been recorded' using errcode = '23514';
    end if;
  end if;

  if tg_op = 'INSERT' or new.status is distinct from old.status then
    select * into person from public.app_users where company_id = new.company_id and id = actor and is_active and dealer_id is null;
    if found then
      new.inspector_id := person.id;
      new.inspector_name := coalesce(nullif(btrim(person.full_name), ''), 'Signed-in inspector');
    end if;
  end if;
  if tg_op = 'INSERT' or new.production_job_id is distinct from old.production_job_id then
    select * into job from public.production_jobs where company_id = new.company_id
      and id = coalesce(new.production_job_id, new.stock_source_job_id);
    new.inspection_die_id := job.die_id;
    new.inspection_machine_id := job.machine_id;
  end if;
  if tg_op = 'INSERT' or (old.status = 'pending' and (new.inspection_plan_id is null or new.profile_id is distinct from old.profile_id)) then
    new.inspection_plan_id := private.applicable_inspection_plan(new.company_id, new.profile_id);
  end if;
  return new;
end;
$$;
revoke all on function private.fs_capture_inspection_identity() from public, anon, authenticated;
create trigger aa_fs_capture_inspection_identity before insert or update on public.quality_inspections
  for each row execute function private.fs_capture_inspection_identity();

create function private.fs_capture_inspected_billet_sources() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.status = 'pending' then return new; end if;
  insert into public.quality_inspection_billet_sources(company_id, inspection_id, billet_issue_id, foundry_batch_id, outsourced_batch_id)
  select new.company_id, new.id, i.id, b.foundry_batch_id, b.outsourced_batch_id
  from public.production_billet_issues i
  join public.foundry_billets b on (b.company_id, b.id) = (i.company_id, i.billet_id)
  where i.company_id = new.company_id and i.production_job_id = coalesce(new.production_job_id, new.stock_source_job_id)
    and b.production_job_id = i.production_job_id and b.status = 'consumed'
  on conflict do nothing;
  return new;
end;
$$;
revoke all on function private.fs_capture_inspected_billet_sources() from public, anon, authenticated;
create trigger fs_capture_inspected_billet_sources after insert or update of status on public.quality_inspections
  for each row execute function private.fs_capture_inspected_billet_sources();

do $migration$
declare
  definition text := pg_get_functiondef('private.inspection_plan_evaluation(uuid)'::regprocedure);
  guard text := pg_get_functiondef('private.guard_inspection_plan_approval()'::regprocedure);
begin
  if strpos(definition, 'status, resolution_id into q') = 0
    or strpos(definition, 'v_plan := private.applicable_inspection_plan(q.company_id, q.profile_id);') = 0
    or strpos(guard, 'if private.applicable_inspection_plan(new.company_id, new.profile_id) is null then') = 0 then
    raise exception 'Inspection plan evaluation has changed';
  end if;
  execute replace(replace(definition, 'status, resolution_id into q', 'status, resolution_id, inspection_plan_id into q'),
    'v_plan := private.applicable_inspection_plan(q.company_id, q.profile_id);',
    'v_plan := coalesce(q.inspection_plan_id, private.applicable_inspection_plan(q.company_id, q.profile_id));');
  execute replace(guard, 'if private.applicable_inspection_plan(new.company_id, new.profile_id) is null then',
    'if coalesce(new.inspection_plan_id, private.applicable_inspection_plan(new.company_id, new.profile_id)) is null then');
end;
$migration$;

create function public.save_quality_inspection(p_request_id uuid, p_inspection_id uuid, p_expected_updated_at timestamptz, p_record jsonb)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  actor uuid := auth.uid();
  role_name text := private.get_current_user_role();
  result_id uuid := coalesce(p_inspection_id, p_request_id);
  request_payload jsonb := jsonb_build_object('original_id', p_inspection_id, 'version', p_expected_updated_at, 'record', p_record);
  previous private.fs_quality_inspection_requests;
  current_row public.quality_inspections;
  batch public.profile_stock_batches;
  input record;
  next_qc_status text;
  recorded_at timestamptz;
begin
  if company is null or actor is null or private.get_current_user_dealer_id() is not null
    or coalesce(role_name, '') not in ('owner', 'admin', 'factory_manager', 'production_manager', 'quality') then
    raise exception 'Quality inspection write permission is required' using errcode = '42501';
  end if;
  if p_request_id is null or jsonb_typeof(p_record) is distinct from 'object' or octet_length(p_record::text) > 12000
    or p_record - array['production_job_id', 'finishing_job_id', 'profile_id', 'profile_stock_batch_id', 'inspection_date',
      'batch_number', 'quantity_checked_kg', 'dimensional_variance', 'hardness_webster', 'surface_finish_ok',
      'weight_per_meter_actual', 'status', 'notes'] <> '{}'::jsonb then
    raise exception 'Enter valid inspection observations' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(company::text || ':inspection:' || p_request_id::text, 0));
  select * into previous from private.fs_quality_inspection_requests where company_id = company and request_id = p_request_id;
  if found then
    if previous.actor_id <> actor or previous.payload <> request_payload then
      raise exception 'The inspection request was already used for different observations' using errcode = '23505';
    end if;
    return previous.inspection_id;
  end if;

  select * into input from jsonb_to_record(p_record) as x(
    production_job_id uuid, finishing_job_id uuid, profile_id uuid, profile_stock_batch_id uuid,
    inspection_date timestamptz, batch_number text, quantity_checked_kg numeric, dimensional_variance text,
    hardness_webster numeric, surface_finish_ok boolean, weight_per_meter_actual numeric, status text, notes text
  );
  if input.inspection_date is null or not isfinite(input.inspection_date)
    or (input.status is null or input.status not in ('pending', 'approved', 'rejected', 'rework'))
    or input.quantity_checked_kg is null or input.quantity_checked_kg < 0 or input.quantity_checked_kg >= 100000000
    or input.quantity_checked_kg <> round(input.quantity_checked_kg, 3)
    or (input.hardness_webster is not null and (input.hardness_webster <= 0 or input.hardness_webster > 30))
    or (input.weight_per_meter_actual is not null and (input.weight_per_meter_actual <= 0 or input.weight_per_meter_actual >= 100000))
    or length(input.batch_number) > 120 or length(input.dimensional_variance) > 1000 or length(input.notes) > 4000 then
    raise exception 'Enter a valid date, result and measured quantities (kilograms to three decimals)' using errcode = '23514';
  end if;
  if input.status = 'approved' and (input.quantity_checked_kg <= 0 or input.surface_finish_ok is distinct from true) then
    raise exception 'Approval requires a positive checked weight and a passing surface inspection' using errcode = '23514';
  end if;

  if input.profile_stock_batch_id is not null then
    if role_name = 'production_manager' then raise exception 'Stock disposition requires Quality or factory management' using errcode = '42501'; end if;
    if input.production_job_id is not null or input.finishing_job_id is not null then
      raise exception 'Choose one inspection source' using errcode = '23514';
    end if;
    select * into batch from public.profile_stock_batches where company_id = company and id = input.profile_stock_batch_id
      and dealer_id is null and status in ('available', 'reserved', 'rejected') and qc_status <> 'not_required' for update nowait;
    if not found or batch.total_weight_kg <= 0 then raise exception 'Stock batch is unavailable for inspection' using errcode = 'P0002'; end if;
    if batch.total_weight_kg is distinct from input.quantity_checked_kg then
      raise exception 'Review the current on-hand weight before inspecting this whole batch' using errcode = '23514';
    end if;
    if input.status in ('rejected', 'rework') and length(btrim(coalesce(input.notes, ''))) < 8 then
      raise exception 'Explain the rejection or rework in the inspection notes' using errcode = '23514';
    end if;
    if input.status = 'rejected' and exists (select 1 from public.profile_stock_reservations r
      where r.company_id = company and r.profile_stock_batch_id = batch.id and r.status = 'active') then
      raise exception 'Put the batch on rework hold and release its open reservations before rejecting it' using errcode = '23514';
    end if;
    input.profile_id := batch.profile_id;
    input.batch_number := batch.bundle_number;
  elsif role_name = 'factory_manager' then
    raise exception 'Factory management can record finished-stock inspections. A production inspection requires Quality permission' using errcode = '42501';
  elsif input.production_job_id is null or input.profile_id is null then
    raise exception 'Select a completed production job or an exact finished-stock batch' using errcode = '23514';
  end if;

  if p_inspection_id is not null then
    select * into current_row from public.quality_inspections where company_id = company and id = p_inspection_id for update nowait;
    if not found then raise exception 'Inspection is unavailable' using errcode = 'P0002'; end if;
    if current_row.status <> 'pending' or current_row.updated_at is distinct from p_expected_updated_at then
      raise exception 'This inspection changed. Reopen the current record before saving' using errcode = '40001';
    end if;
    if current_row.profile_stock_batch_id is distinct from input.profile_stock_batch_id then
      raise exception 'An inspection cannot be moved into or out of a stock batch' using errcode = '23514';
    end if;
  elsif p_expected_updated_at is not null then
    raise exception 'A new inspection does not have a reviewed version' using errcode = '22023';
  end if;
  if batch.id is not null and exists (select 1 from public.quality_inspections q where q.company_id = company
    and q.profile_stock_batch_id = batch.id and q.status = 'pending' and q.id is distinct from p_inspection_id) then
    raise exception 'Finish the pending inspection for this stock batch before starting another' using errcode = '23505';
  end if;

  recorded_at := clock_timestamp();
  if p_inspection_id is null then
    insert into public.quality_inspections(id, company_id, production_job_id, finishing_job_id, profile_id,
      profile_stock_batch_id, stock_source_job_id, inspection_date, batch_number, quantity_checked_kg, dimensional_variance,
      hardness_webster, surface_finish_ok, weight_per_meter_actual, status, notes, created_at, updated_at)
    values (result_id, company, input.production_job_id, input.finishing_job_id, input.profile_id,
      batch.id, batch.production_job_id, input.inspection_date, input.batch_number, input.quantity_checked_kg, input.dimensional_variance,
      input.hardness_webster, input.surface_finish_ok, input.weight_per_meter_actual, input.status, input.notes, recorded_at, recorded_at);
  else
    update public.quality_inspections set production_job_id = input.production_job_id, finishing_job_id = input.finishing_job_id,
      profile_id = input.profile_id, inspection_date = input.inspection_date, batch_number = input.batch_number,
      quantity_checked_kg = input.quantity_checked_kg, dimensional_variance = input.dimensional_variance,
      hardness_webster = input.hardness_webster, surface_finish_ok = input.surface_finish_ok,
      weight_per_meter_actual = input.weight_per_meter_actual, status = input.status, notes = input.notes, updated_at = recorded_at
    where company_id = company and id = result_id;
  end if;

  if batch.id is not null then
    next_qc_status := case input.status when 'approved' then 'released' when 'rejected' then 'rejected' else 'on_hold' end;
    update public.profile_stock_batches set qc_status = next_qc_status,
      qc_released_by = case when input.status = 'approved' then actor end,
      qc_released_at = case when input.status = 'approved' then recorded_at end,
      status = case when next_qc_status = 'rejected' then 'rejected'
        when status = 'rejected' and next_qc_status = 'released' then 'available' else status end
    where company_id = company and id = batch.id;
  end if;
  insert into private.fs_quality_inspection_requests(company_id, request_id, actor_id, inspection_id, payload)
    values (company, p_request_id, actor, result_id, request_payload);
  return result_id;
exception when lock_not_available then
  raise exception 'The source is being updated. Reopen the current inspection or stock balance and retry' using errcode = '55P03';
end;
$$;
revoke all on function public.save_quality_inspection(uuid, uuid, timestamptz, jsonb) from public, anon;
grant execute on function public.save_quality_inspection(uuid, uuid, timestamptz, jsonb) to authenticated;
revoke insert, update, delete on public.quality_inspections from public, anon, authenticated;
drop policy "quality_inspections tenant read" on public.quality_inspections;
create policy "quality_inspections staff read" on public.quality_inspections for select to authenticated using (
  company_id = (select private.get_current_user_company_id())
  and (select private.get_current_user_dealer_id()) is null
  and (select private.get_current_user_role()) not in ('dealer_admin', 'dealer_staff')
);

-- Keep the earlier callable contract for simple release/reject decisions. A
-- batch with an approved plan or missing measurements must use the QC form.
create or replace function private.release_stock_batch_qc(p_batch_id uuid, p_decision text, p_note text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  batch public.profile_stock_batches;
begin
  if company is null or auth.uid() is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(), '') not in ('owner', 'admin', 'quality', 'factory_manager') then
    raise exception 'Only quality or factory management can release stock' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('released', 'rejected') then
    raise exception 'Decision must be released or rejected' using errcode = '23514';
  end if;
  select * into batch from public.profile_stock_batches where company_id = company and id = p_batch_id;
  if not found then raise exception 'Stock batch is unavailable for inspection' using errcode = 'P0002'; end if;
  perform public.save_quality_inspection(gen_random_uuid(), null, null, jsonb_build_object(
    'profile_stock_batch_id', batch.id, 'quantity_checked_kg', batch.total_weight_kg,
    'inspection_date', clock_timestamp(), 'status', case when p_decision = 'released' then 'approved' else 'rejected' end,
    'surface_finish_ok', p_decision = 'released', 'notes', p_note));
  return p_batch_id;
end;
$$;

commit;
