begin;
set local lock_timeout = '5s';

create unique index if not exists fs_recall_heat_key on public.foundry_batches(company_id, id);
create unique index if not exists fs_recall_chemistry_key on public.foundry_chemistry_tests(company_id, foundry_batch_id, id);
create unique index if not exists fs_recall_invoice_key on public.invoices(company_id, id);

create table private.fs_heat_recall_policies (
  company_id uuid not null,
  revision integer generated always as identity,
  release_role text not null check (release_role in ('owner', 'admin', 'quality', 'factory_manager')),
  notification_owner uuid not null,
  approval_reference text not null check (length(approval_reference) between 5 and 500),
  approved_by uuid not null,
  approved_at timestamptz not null default clock_timestamp(),
  primary key (company_id, revision),
  foreign key (company_id, notification_owner) references public.app_users(company_id, id),
  foreign key (company_id, approved_by) references public.app_users(company_id, id)
);

create table private.fs_heat_recall_ncrs (
  id uuid not null default gen_random_uuid(),
  company_id uuid not null,
  heat_id uuid not null,
  chemistry_id uuid not null,
  verified_invoice_id uuid not null,
  policy_revision integer not null,
  trace_reference text not null,
  rejection_reason text not null,
  opened_by uuid not null,
  opened_at timestamptz not null default clock_timestamp(),
  closed_by uuid,
  closed_at timestamptz,
  root_cause text,
  corrective_action text,
  effectiveness_reference text,
  primary key (company_id, id),
  unique (company_id, chemistry_id),
  foreign key (company_id, heat_id, chemistry_id) references public.foundry_chemistry_tests(company_id, foundry_batch_id, id),
  foreign key (company_id, verified_invoice_id) references public.invoices(company_id, id),
  foreign key (company_id, policy_revision) references private.fs_heat_recall_policies(company_id, revision),
  foreign key (company_id, opened_by) references public.app_users(company_id, id),
  foreign key (company_id, closed_by) references public.app_users(company_id, id),
  check (num_nonnulls(closed_by, closed_at, root_cause, corrective_action, effectiveness_reference) in (0, 5))
);
create unique index fs_one_open_heat_recall on private.fs_heat_recall_ncrs(company_id, heat_id) where closed_at is null;

create table private.fs_heat_recall_holds (
  id uuid not null default gen_random_uuid(),
  company_id uuid not null,
  recall_id uuid not null,
  production_job_id uuid,
  finishing_job_id uuid,
  stock_id uuid,
  held_weight_kg numeric not null,
  resolved_at timestamptz,
  resolved_by uuid,
  disposition text check (disposition in ('released', 'scrapped')),
  quality_result_id bigint references public.quality_result_history(id),
  scrap_lot_id uuid,
  resolution_note text,
  primary key (company_id, id),
  foreign key (company_id, recall_id) references private.fs_heat_recall_ncrs(company_id, id),
  foreign key (company_id, production_job_id) references public.production_jobs(company_id, id),
  foreign key (company_id, finishing_job_id) references public.finishing_jobs(company_id, id),
  foreign key (company_id, stock_id) references public.profile_stock_batches(company_id, id),
  foreign key (company_id, resolved_by) references public.app_users(company_id, id),
  foreign key (company_id, scrap_lot_id) references public.foundry_aluminium_scrap(company_id, id),
  check (num_nonnulls(production_job_id, finishing_job_id, stock_id) = 1),
  check (num_nonnulls(resolved_at, resolved_by, disposition, resolution_note) in (0, 4))
);
create index fs_recall_holds_case on private.fs_heat_recall_holds(company_id, recall_id, id);
create index fs_recall_hold_job on private.fs_heat_recall_holds(company_id, production_job_id) where resolved_at is null;
create index fs_recall_hold_finish on private.fs_heat_recall_holds(company_id, finishing_job_id) where resolved_at is null;
create index fs_recall_hold_stock on private.fs_heat_recall_holds(company_id, stock_id) where resolved_at is null;

create table private.fs_heat_recall_shipments (
  company_id uuid not null,
  recall_id uuid not null,
  dispatch_id uuid not null,
  task_id uuid not null references public.tasks(id),
  primary key (company_id, recall_id, dispatch_id),
  foreign key (company_id, recall_id) references private.fs_heat_recall_ncrs(company_id, id),
  foreign key (company_id, dispatch_id) references public.dispatches(company_id, id)
);

create table private.fs_heat_recall_rework_orders (
  company_id uuid not null,
  hold_id uuid not null,
  process text not null check (process in ('re_age', 're_cut', 're_finish', 'other')),
  instructions text not null,
  input_kg numeric not null,
  opened_by uuid not null,
  opened_at timestamptz not null default clock_timestamp(),
  completed_by uuid,
  completed_at timestamptz,
  good_kg numeric,
  rejected_kg numeric,
  loss_kg numeric,
  cost_inr numeric,
  work_reference text,
  scrap_lot_id uuid,
  primary key (company_id, hold_id),
  foreign key (company_id, hold_id) references private.fs_heat_recall_holds(company_id, id),
  foreign key (company_id, opened_by) references public.app_users(company_id, id),
  foreign key (company_id, completed_by) references public.app_users(company_id, id),
  foreign key (company_id, scrap_lot_id) references public.foundry_aluminium_scrap(company_id, id),
  check (num_nonnulls(completed_by, completed_at, good_kg, rejected_kg, loss_kg, cost_inr, work_reference) in (0, 7)),
  check (good_kg + rejected_kg + loss_kg = input_kg)
);

alter table private.fs_heat_recall_policies enable row level security;
alter table private.fs_heat_recall_ncrs enable row level security;
alter table private.fs_heat_recall_holds enable row level security;
alter table private.fs_heat_recall_shipments enable row level security;
alter table private.fs_heat_recall_rework_orders enable row level security;
revoke all on private.fs_heat_recall_policies, private.fs_heat_recall_ncrs, private.fs_heat_recall_holds,
  private.fs_heat_recall_shipments, private.fs_heat_recall_rework_orders from public, anon, authenticated, service_role;
create trigger fs_heat_recall_policy_immutable before update or delete on private.fs_heat_recall_policies
  for each row execute function private.fs_immutable_ledger();

alter table public.foundry_aluminium_scrap
  add column source_recalled_stock_id uuid,
  add constraint fs_scrap_recalled_stock_fk foreign key (company_id, source_recalled_stock_id) references public.profile_stock_batches(company_id, id),
  drop constraint fs_scrap_one_origin,
  add constraint fs_scrap_one_origin check (num_nonnulls(source_cutting_run_id, source_finishing_job_id, source_scrap_record_id, source_recalled_stock_id) <= 1);

create function private.fs_recall_lock(p_company uuid, p_exclusive boolean) returns void
language plpgsql set search_path = pg_catalog as $$
declare key bigint := hashtextextended(p_company || ':heat-recall', 0);
begin
  if not (case when p_exclusive then pg_try_advisory_xact_lock(key) else pg_try_advisory_xact_lock_shared(key) end) then
    raise exception 'Heat containment or stock release is being recorded. Refresh and retry' using errcode = '55P03';
  end if;
end;
$$;

create function public.approve_heat_recall_policy(p_role text, p_notification_owner uuid, p_reference text) returns integer
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner', 'admin']);
  revision_id integer;
begin
  if p_role is null or p_role not in ('owner','admin','quality','factory_manager')
    or length(btrim(coalesce(p_reference, ''))) not between 5 and 500 then
    raise exception 'Provide the approved hold and release policy and its release role' using errcode = '22023';
  end if;
  perform private.fs_recall_lock(c, true);
  perform 1 from public.app_users where (company_id, id) = (c, p_notification_owner) and is_active and dealer_id is null for share;
  if not found then raise exception 'Choose an active company employee for shipment follow-up' using errcode = '23514'; end if;
  insert into private.fs_heat_recall_policies(company_id, release_role, notification_owner, approval_reference, approved_by)
    values (c, p_role, p_notification_owner, btrim(p_reference), auth.uid()) returning revision into revision_id;
  return revision_id;
end;
$$;

-- Follow the same consumed billets and stock edges as the metal trace.
create function private.fs_heat_recall_jobs(p_company uuid, p_heat uuid) returns table(id uuid)
language sql stable set search_path = pg_catalog as $$
  select production_job_id from private.fs_metal_billet_inputs
    where (company_id, foundry_batch_id) = (p_company, p_heat) and consumed
  union select production_job_id from public.foundry_billets
    where (company_id, foundry_batch_id) = (p_company, p_heat) and status in ('allocated', 'issued') and production_job_id is not null;
$$;

create function private.fs_heat_affected_stock(p_company uuid, p_heat uuid) returns table(id uuid)
language sql stable set search_path = pg_catalog as $$
  with recursive stock(id) as (
    select b.id from public.profile_stock_batches b left join public.packaging_jobs p
      on (p.company_id, p.id) = (b.company_id, b.packaging_job_id)
    where b.company_id = p_company and coalesce(b.production_job_id, p.production_job_id) in
      (select j.id from private.fs_heat_recall_jobs(p_company, p_heat) j)
    union select e.child_id from stock s join private.fs_metal_stock_edges e on (e.company_id, e.parent_id) = (p_company, s.id)
  )
  select stock.id from stock;
$$;

create function private.fs_heat_recall_shipping(p_company uuid, p_heat uuid)
returns table(dispatch_id uuid, invoice_id uuid, packing_id uuid)
language sql stable set search_path = pg_catalog as $$
  with jobs as materialized (
    select distinct production_job_id id from private.fs_metal_billet_inputs
    where (company_id, foundry_batch_id) = (p_company, p_heat) and consumed
  ), stock as materialized (select id from private.fs_heat_affected_stock(p_company, p_heat))
  select b.dispatch_id, i.id, b.id
  from public.packing_list_items b join public.dispatches d on (d.company_id, d.id) = (b.company_id, b.dispatch_id)
  left join public.invoice_items l on (l.company_id, l.packing_dispatch_id, l.packing_list_item_id) = (b.company_id, b.dispatch_id, b.id)
    and l.line_kind = 'goods'
  left join public.invoices i on (i.company_id, i.id) = (l.company_id, l.invoice_id) and i.status not in ('draft', 'cancelled')
  where b.company_id = p_company and d.actual_dispatched_at is not null and
    (b.production_job_id in (select id from jobs) or b.profile_stock_batch_id in (select id from stock));
$$;

create function public.confirm_heat_rejection_and_contain(p_heat uuid, p_chemistry uuid, p_invoice text, p_trace_reference text, p_reason text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager']);
  policy private.fs_heat_recall_policies;
  test public.foundry_chemistry_tests;
  prior private.fs_heat_recall_ncrs;
  result uuid;
  v_invoice uuid;
  shipment record;
  task uuid;
begin
  if length(btrim(coalesce(p_trace_reference, ''))) not between 5 and 500 or length(btrim(coalesce(p_reason, ''))) not between 10 and 1000
    or length(btrim(coalesce(p_invoice, ''))) not between 1 and 100 then
    raise exception 'Record the verified trace reference and rejection reason' using errcode = '22023';
  end if;
  perform private.fs_recall_lock(c, true);
  perform 1 from public.foundry_batches where (company_id, id) = (c, p_heat) for update;
  if not found then raise exception 'Heat is unavailable' using errcode = 'P0002'; end if;
  select i.id into v_invoice from public.invoices i where i.company_id = c and
    (i.id::text = lower(btrim(p_invoice)) or upper(i.invoice_number) = upper(btrim(p_invoice))) for share;
  select * into prior from private.fs_heat_recall_ncrs where (company_id, chemistry_id) = (c, p_chemistry);
  if found then
    if (prior.heat_id, prior.verified_invoice_id, prior.trace_reference, prior.rejection_reason, prior.opened_by)
      is not distinct from (p_heat, v_invoice, btrim(p_trace_reference), btrim(p_reason), auth.uid()) then return prior.id; end if;
    raise exception 'A recall already retained this rejection evidence' using errcode = '23505';
  end if;
  select * into policy from private.fs_heat_recall_policies where company_id = c order by revision desc limit 1;
  if not found then raise exception 'Record the approved heat recall policy before confirming containment' using errcode = '23514'; end if;
  perform 1 from public.app_users where (company_id, id) = (c, policy.notification_owner) and is_active and dealer_id is null for share;
  if not found then raise exception 'The shipment follow-up owner in the current policy is unavailable' using errcode = '23514'; end if;
  select * into test from public.foundry_chemistry_tests where (company_id, foundry_batch_id) = (c, p_heat)
    order by tested_at desc, id desc limit 1 for share;
  if not found or test.id is distinct from p_chemistry or test.result <> 'fail' or test.specification_id is null then
    raise exception 'Choose the current failed chemistry result against an approved specification' using errcode = '23514';
  end if;
  if test.tested_by is null or test.tested_by = auth.uid() then
    raise exception 'A different authorized employee must confirm the tested rejection' using errcode = '42501';
  end if;
  if not exists (
    select 1 from private.fs_heat_recall_shipping(c, p_heat) s join lateral private.fs_dispatch_heat_trace(c, s.dispatch_id) t on t.bundle_id = s.packing_id
    where s.invoice_id = v_invoice and t.trace_state = 'traced'
  ) then
    raise exception 'The verified invoice must trace by exact bundle and consumed billet keys to this heat' using errcode = '23514';
  end if;
  insert into private.fs_heat_recall_ncrs(company_id, heat_id, chemistry_id, verified_invoice_id, policy_revision, trace_reference, rejection_reason, opened_by)
    values (c, p_heat, p_chemistry, v_invoice, policy.revision, btrim(p_trace_reference), btrim(p_reason), auth.uid()) returning id into result;

  insert into private.fs_heat_recall_holds(company_id, recall_id, production_job_id, held_weight_kg)
    select c, result, j.id, coalesce(j.actual_quantity_kg, 0) from public.production_jobs j
    where j.company_id = c and j.id in (select id from private.fs_heat_recall_jobs(c, p_heat)) and j.status <> 'cancelled';
  insert into private.fs_heat_recall_holds(company_id, recall_id, finishing_job_id, held_weight_kg)
    select c, result, f.id, coalesce(f.output_weight_kg, f.input_weight_kg, 0) from public.finishing_jobs f
    join private.fs_heat_recall_holds h on (h.company_id, h.production_job_id, h.recall_id) = (f.company_id, f.production_job_id, result)
    where f.company_id = c and f.status not in ('cancelled','not_required');
  insert into private.fs_heat_recall_holds(company_id, recall_id, stock_id, held_weight_kg)
    select c, result, b.id, b.total_weight_kg from public.profile_stock_batches b
    join private.fs_heat_affected_stock(c, p_heat) s on s.id = b.id
    where b.company_id = c and b.status not in ('scrap', 'transformed', 'consumed') and b.total_weight_kg > 0;
  update public.profile_stock_batches b set qc_status = 'on_hold'
    from private.fs_heat_recall_holds h where (h.company_id, h.stock_id, h.recall_id) = (b.company_id, b.id, result)
      and b.qc_status in ('released', 'not_required');

  for shipment in
    select s.dispatch_id, d.dispatch_number, string_agg(distinct i.invoice_number, ', ' order by i.invoice_number) invoices
    from private.fs_heat_recall_shipping(c, p_heat) s join public.dispatches d on (d.company_id, d.id) = (c, s.dispatch_id)
    left join public.invoices i on (i.company_id, i.id) = (c, s.invoice_id) group by s.dispatch_id, d.dispatch_number order by s.dispatch_id
  loop
    insert into public.tasks(company_id, title, description, priority, status, related_entity_type, related_entity_id, assigned_to, created_by, assigned_by_user_id)
      values (c, left('Heat recall: contact customer for ' || coalesce(shipment.dispatch_number, shipment.dispatch_id::text), 120),
        'Recall ' || result || '. Record the customer contact and containment disposition. Affected invoices: ' ||
          coalesce(shipment.invoices, 'No issued invoice is linked yet.'), 'urgent', 'open', 'dispatch', shipment.dispatch_id,
        policy.notification_owner, auth.uid(), auth.uid()) returning id into task;
    insert into private.fs_heat_recall_shipments values (c, result, shipment.dispatch_id, task);
  end loop;
  return result;
end;
$$;

create function private.fs_heat_recall_hold_exists(p_company uuid, p_job uuid, p_finish uuid, p_stock uuid) returns boolean
language sql stable set search_path = pg_catalog as $$
  with recursive stock(id) as (
    select p_stock where p_stock is not null
    union
    select e.parent_id from stock s join private.fs_metal_stock_edges e on (e.company_id, e.child_id) = (p_company, s.id)
  )
  select exists (
    select 1 from private.fs_heat_recall_holds h where h.company_id = p_company and h.resolved_at is null
      and (h.production_job_id = p_job or h.finishing_job_id = p_finish or h.stock_id in (select s.id from stock s)
        or (p_stock is not null and h.production_job_id in (
          select a.job_id from private.fs_metal_stock_ancestry(p_company, p_stock) a)))
  );
$$;

create function private.fs_assert_recall_release(p_company uuid, p_job uuid, p_finish uuid, p_stock uuid) returns void
language plpgsql set search_path = pg_catalog as $$
begin
  perform private.fs_recall_lock(p_company, false);
  if private.fs_heat_recall_hold_exists(p_company, p_job, p_finish, p_stock) then
    raise exception 'Heat recall holds this material. Resolve its NCR before packing or dispatch' using errcode = '23514';
  end if;
end;
$$;

alter function private.fs_assert_quality_source(uuid, uuid, uuid) rename to fs_assert_quality_source_before_recall;
create function private.fs_assert_quality_source(p_company uuid, p_job uuid, p_batch uuid) returns void
language plpgsql set search_path = pg_catalog as $$
begin
  if p_batch is not null then perform private.fs_assert_recall_release(p_company, null, null, p_batch); end if;
  perform private.fs_assert_quality_source_before_recall(p_company, p_job, p_batch);
end;
$$;

create function private.fs_guard_recall_movement() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare j uuid;
  s uuid;
  f uuid;
  b public.packing_list_items;
begin
  if tg_table_name = 'packaging_jobs' then
    if new.status <> 'completed' then return new; end if;
    j := new.production_job_id;
    f := new.finishing_job_id;
  elsif tg_table_name = 'prepared_physical_bundles' then
    f := new.finishing_job_id;
    if new.source_kind = 'production' then
      select production_job_id into j from public.production_job_lines where (company_id, allocation_id) = (new.company_id, new.source_line_id);
      j := coalesce(j, new.source_line_id);
    end if;
  else
    if tg_table_name = 'fs_dispatch_load_scans' then
      select * into b from public.packing_list_items where (company_id, dispatch_id, id) = (new.company_id, new.dispatch_id, new.packing_id);
    else
      b := new;
    end if;
    j := b.production_job_id;
    s := b.profile_stock_batch_id;
    f := b.finishing_job_id;
  end if;
  perform private.fs_assert_recall_release(new.company_id, j, f, s);
  return new;
end;
$$;
create trigger zzzz_fs_recall_packaging before insert or update of status on public.packaging_jobs
  for each row execute function private.fs_guard_recall_movement();
create trigger zzzz_fs_recall_prepared_bundle before insert on public.prepared_physical_bundles
  for each row execute function private.fs_guard_recall_movement();
create trigger zzzzz_fs_recall_manifest before insert or update on public.packing_list_items
  for each row execute function private.fs_guard_recall_movement();
create trigger fs_recall_loaded_bundle before insert on private.fs_dispatch_load_scans
  for each row execute function private.fs_guard_recall_movement();

create function private.fs_guard_recall_dispatch() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare b public.packing_list_items;
begin
  for b in select * from public.packing_list_items where (company_id, dispatch_id) = (new.company_id, new.id) loop
    perform private.fs_assert_recall_release(new.company_id, b.production_job_id, b.finishing_job_id, b.profile_stock_batch_id);
  end loop;
  return new;
end;
$$;
create trigger ab_fs_recall_dispatch before update of delivery_status on public.dispatches
  for each row when (old.delivery_status = 'pending' and new.delivery_status = 'dispatched')
  execute function private.fs_guard_recall_dispatch();

create function private.fs_retain_recalled_stock_hold() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.qc_status in ('released','not_required') and exists (
    select 1 from private.fs_heat_recall_holds h where (h.company_id, h.stock_id) = (new.company_id, new.id) and h.resolved_at is null
  ) then
    new.qc_status := 'on_hold';
  end if;
  return new;
end;
$$;
create trigger zz_fs_retain_recalled_stock_hold before update of qc_status on public.profile_stock_batches
  for each row execute function private.fs_retain_recalled_stock_hold();

create function private.fs_receive_recalled_scrap(p_company uuid, p_recall uuid, p_stock uuid, p_kg numeric, p_reference text)
returns uuid language plpgsql set search_path = pg_catalog as $$
declare lot_id uuid;
begin
  insert into public.foundry_aluminium_scrap(company_id, scrap_number, scrap_source, weight_kg, available_weight_kg,
    scrap_quality, status, received_date, origin_reference, created_by, alloy, scrap_category, source_recalled_stock_id)
  values (p_company, private.next_business_number_locked('public.foundry_aluminium_scrap'::regclass, 'scrap_number', p_company, 'SCR', private.business_today()),
    'in_house', p_kg, p_kg, 'segregation_required', 'available', private.business_today(),
    'Heat recall ' || p_recall || ' / ' || p_reference, auth.uid(), null, 'qc_reject', p_stock)
  returning id into lot_id;
  return lot_id;
end;
$$;

create function public.heat_recall_disposition(p_recall uuid, p_hold uuid, p_command text, p_payload jsonb) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager','production_manager']);
  n private.fs_heat_recall_ncrs;
  h private.fs_heat_recall_holds;
  r private.fs_heat_recall_rework_orders;
  release_role text;
  q public.quality_inspections;
  evidence public.quality_result_history;
  stock public.profile_stock_batches;
  current_kg numeric;
  scrap uuid;
  reason text := btrim(p_payload->>'reason');
  good numeric := (p_payload->>'good_kg')::numeric;
  rejected numeric := (p_payload->>'rejected_kg')::numeric;
  loss numeric := (p_payload->>'loss_kg')::numeric;
  cost numeric := (p_payload->>'cost_inr')::numeric;
  good_pieces integer := (p_payload->>'good_pieces')::integer;
  good_metres numeric := (p_payload->>'good_metres')::numeric;
  prior_context text := coalesce(current_setting('extrusionos.stock_posting', true), '');
begin
  if p_command is null or p_command not in ('start_rework','complete_rework','release','scrap','close')
    or jsonb_typeof(p_payload) is distinct from 'object' or length(coalesce(reason, '')) not between 8 and 1000 then
    raise exception 'Choose a recall action and record its evidence reference or reason' using errcode = '22023';
  end if;
  perform private.fs_recall_lock(c, true);
  select * into n from private.fs_heat_recall_ncrs where (company_id, id) = (c, p_recall) and closed_at is null for update;
  if not found then raise exception 'Open heat NCR is unavailable' using errcode = 'P0002'; end if;
  select p.release_role into release_role from private.fs_heat_recall_policies p where (p.company_id, p.revision) = (c, n.policy_revision);
  if p_command in ('release','scrap','close') and (private.get_current_user_role() is distinct from release_role or n.opened_by = auth.uid()) then
    raise exception 'This action requires the independent release role recorded in the recall policy' using errcode = '42501';
  end if;
  if p_command = 'close' then
    if length(btrim(coalesce(p_payload->>'root_cause', ''))) not between 8 and 1000
      or length(btrim(coalesce(p_payload->>'corrective_action', ''))) not between 8 and 1000
      or exists (select 1 from private.fs_heat_recall_holds where (company_id, recall_id) = (c, p_recall) and resolved_at is null)
      or exists (select 1 from private.fs_heat_recall_shipments s join public.tasks t on (t.company_id, t.id) = (s.company_id, s.task_id)
        where (s.company_id, s.recall_id) = (c, p_recall) and (t.status <> 'completed' or t.completed_at is null)) then
      raise exception 'Resolve all holds and shipment tasks and record root cause, corrective action and effectiveness evidence' using errcode = '23514';
    end if;
    update private.fs_heat_recall_ncrs set closed_at = clock_timestamp(), closed_by = auth.uid(),
      root_cause = btrim(p_payload->>'root_cause'), corrective_action = btrim(p_payload->>'corrective_action'), effectiveness_reference = reason
      where (company_id, id) = (c, p_recall);
    return p_recall;
  end if;

  select * into h from private.fs_heat_recall_holds where (company_id, recall_id, id) = (c, p_recall, p_hold) and resolved_at is null for update;
  if not found then raise exception 'Open recall hold is unavailable' using errcode = 'P0002'; end if;
  select * into r from private.fs_heat_recall_rework_orders where (company_id, hold_id) = (c, p_hold) for update;
  if h.stock_id is not null then
    select * into stock from public.profile_stock_batches where (company_id, id) = (c, h.stock_id) for update;
    current_kg := (private.fs_finished_amount(stock)).kg;
  elsif h.finishing_job_id is not null then
    select output_weight_kg into current_kg from public.finishing_jobs where (company_id, id) = (c, h.finishing_job_id) for share;
  else
    select actual_quantity_kg into current_kg from public.production_jobs where (company_id, id) = (c, h.production_job_id) for share;
  end if;

  if p_command = 'start_rework' then
    if r.hold_id is not null or coalesce(current_kg, 0) <= 0 or coalesce(p_payload->>'process', '') not in ('re_age','re_cut','re_finish','other') then
      raise exception 'Choose a rework process for an open held lot with measured weight' using errcode = '23514';
    end if;
    insert into private.fs_heat_recall_rework_orders(company_id, hold_id, process, instructions, input_kg, opened_by)
      values (c, p_hold, p_payload->>'process', reason, current_kg, auth.uid());
  elsif p_command = 'complete_rework' then
    if r.hold_id is null or r.completed_at is not null or num_nulls(good, rejected, loss, cost) <> 0
      or not (least(good, rejected, loss, cost) >= 0 and greatest(good, rejected, loss, cost) < 1000000000)
      or good <> round(good, 3) or rejected <> round(rejected, 3) or loss <> round(loss, 3) or cost <> round(cost, 2)
      or good + rejected + loss <> r.input_kg then
      raise exception 'Rework output, rejects and loss must add up to the held input kilograms' using errcode = '23514';
    end if;
    if stock.id is not null and (good <> current_kg or good_pieces is not null or good_metres is not null) then
      if current_kg is distinct from r.input_kg or stock.dealer_id is not null or stock.status not in ('available','reserved','rejected')
        or exists (select 1 from public.profile_stock_reservations where (company_id, profile_stock_batch_id) = (c, stock.id) and status = 'active') then
        raise exception 'Reconcile the unchanged rework input and release its stock reservations before posting output' using errcode = '23514';
      end if;
      if good > 0 and (coalesce(good_pieces, 0) not between 1 and 1000000
        or not (coalesce(good_metres, 0) > 0 and good_metres < 1000000) or good_metres <> round(good_metres, 3)
        or good_metres <> round(good_metres / nullif(good_pieces, 0), 3) * good_pieces) then
        raise exception 'Record the measured output pieces and metres for the reworked bundle' using errcode = '23514';
      end if;
      perform private.fs_stock_posting('recall_rework', 'profile_stock_batch', stock.id);
      if good = 0 then
        update public.profile_stock_batches set status = 'scrap', qc_status = 'rejected' where (company_id, id) = (c, stock.id);
      else
        update public.profile_stock_batches set status = 'available', qc_status = 'on_hold', quantity_pieces = good_pieces,
          length_m = good_metres, piece_length_m = round(good_metres / good_pieces, 3), total_weight_kg = good
          where (company_id, id) = (c, stock.id);
      end if;
      perform set_config('extrusionos.stock_posting', prior_context, true);
      if rejected > 0 then scrap := private.fs_receive_recalled_scrap(c, p_recall, stock.id, rejected, reason); end if;
    end if;
    update private.fs_heat_recall_rework_orders set completed_at = clock_timestamp(), completed_by = auth.uid(),
      good_kg = good, rejected_kg = rejected, loss_kg = loss, cost_inr = cost, work_reference = reason, scrap_lot_id = scrap
      where (company_id, hold_id) = (c, p_hold);
  elsif p_command = 'release' then
    if coalesce(current_kg, 0) <= 0 or (r.hold_id is not null and (r.completed_at is null or r.good_kg <> current_kg
      or (r.rejected_kg > 0 and r.scrap_lot_id is null))) then
      raise exception 'Reconcile the rework output and record any scrapped material before release' using errcode = '23514';
    end if;
    select * into q from public.quality_inspections where company_id = c and
      ((h.stock_id is not null and profile_stock_batch_id = h.stock_id)
        or (h.finishing_job_id is not null and finishing_job_id = h.finishing_job_id and profile_stock_batch_id is null)
        or (h.production_job_id is not null and production_job_id = h.production_job_id and finishing_job_id is null and profile_stock_batch_id is null))
      order by updated_at desc, id desc limit 1;
    select * into evidence from public.quality_result_history where company_id = c and result_kind = 'final' and source_id = q.id
      order by id desc limit 1;
    if q.status is distinct from 'approved' or q.inspection_plan_id is null or q.quantity_checked_kg < current_kg
      or evidence.outcome is distinct from 'approved' or evidence.recorded_at <= coalesce(r.completed_at, n.opened_at)
      or evidence.staff_id is null or evidence.staff_id = auth.uid() or evidence.staff_id = r.completed_by then
      raise exception 'Release requires a new independent FS-110 passing reinspection of the held material' using errcode = '23514';
    end if;
  elsif stock.id is not null and r.completed_at is not null and r.good_kg = 0 and current_kg = 0 then
    scrap := r.scrap_lot_id;
  else
    if stock.id is null or stock.dealer_id is not null or stock.status not in ('available','reserved','rejected')
      or coalesce(current_kg, 0) <= 0 or (p_payload->>'weighed_kg')::numeric is distinct from current_kg
      or exists (select 1 from public.profile_stock_reservations where (company_id, profile_stock_batch_id) = (c, stock.id) and status = 'active') then
      raise exception 'Scrap requires a weighed on-site bundle and released stock reservations' using errcode = '23514';
    end if;
    if r.hold_id is not null and r.completed_at is null then
      raise exception 'Record the rework results before scrapping the bundle' using errcode = '23514';
    end if;
    perform private.fs_stock_posting('recall_scrap', 'profile_stock_batch', stock.id);
    update public.profile_stock_batches set status = 'scrap', qc_status = 'rejected' where (company_id, id) = (c, stock.id);
    perform set_config('extrusionos.stock_posting', prior_context, true);
    scrap := private.fs_receive_recalled_scrap(c, p_recall, stock.id, current_kg, reason);
  end if;
  if p_command in ('release','scrap') then
    update private.fs_heat_recall_holds set resolved_at = clock_timestamp(), resolved_by = auth.uid(),
      disposition = case when p_command = 'release' then 'released' else 'scrapped' end,
      quality_result_id = evidence.id, scrap_lot_id = coalesce(scrap, r.scrap_lot_id), resolution_note = reason
      where (company_id, id) = (c, p_hold);
    if p_command = 'release' and h.stock_id is not null then
      update public.profile_stock_batches set qc_status = 'released' where (company_id, id) = (c, h.stock_id);
    end if;
  end if;
  return p_hold;
end;
$$;

create function public.get_heat_recall(p_heat uuid, p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager','production_manager']);
  n private.fs_heat_recall_ncrs;
begin
  if p_page is null or p_page not between 1 and 100000 then raise exception 'Invalid hold page' using errcode = '22023'; end if;
  if not exists (select 1 from public.foundry_batches where (company_id, id) = (c, p_heat)) then
    raise exception 'Heat is unavailable' using errcode = 'P0002';
  end if;
  select * into n from private.fs_heat_recall_ncrs where (company_id, heat_id) = (c, p_heat) order by opened_at desc, id desc limit 1;
  return jsonb_build_object(
    'policy', (select p.approval_reference from private.fs_heat_recall_policies p where p.company_id = c order by p.revision desc limit 1),
    'latest_test', (select jsonb_build_object('id', t.id, 'result', t.result, 'reference', t.spectrometer_reference)
      from public.foundry_chemistry_tests t where (t.company_id, t.foundry_batch_id) = (c, p_heat) order by t.tested_at desc, t.id desc limit 1),
    'recall', case when n.id is not null then to_jsonb(n) - 'company_id' end,
    'can_release', coalesce(n.opened_by <> auth.uid() and private.get_current_user_role() =
      (select p.release_role from private.fs_heat_recall_policies p where (p.company_id, p.revision) = (c, n.policy_revision)), false),
    'hold_count', (select count(*) from private.fs_heat_recall_holds h where (h.company_id, h.recall_id) = (c, n.id)),
    'holds', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]'::jsonb) from (
      select h.id, h.production_job_id, h.finishing_job_id, h.stock_id, h.held_weight_kg, h.disposition, coalesce(h.scrap_lot_id, r.scrap_lot_id) scrap_lot_id,
        r.process rework_process, r.completed_at rework_completed_at, r.input_kg rework_input_kg,
        r.good_kg rework_good_kg, r.rejected_kg rework_rejected_kg, r.loss_kg rework_loss_kg, r.cost_inr rework_cost_inr,
        coalesce(b.bundle_number, f.lot_source_reference, j.job_number, h.finishing_job_id::text) label
      from private.fs_heat_recall_holds h left join private.fs_heat_recall_rework_orders r on (r.company_id, r.hold_id) = (h.company_id, h.id)
      left join public.profile_stock_batches b on (b.company_id, b.id) = (h.company_id, h.stock_id)
      left join public.finishing_jobs f on (f.company_id, f.id) = (h.company_id, h.finishing_job_id)
      left join public.production_jobs j on (j.company_id, j.id) = (h.company_id, h.production_job_id)
      where (h.company_id, h.recall_id) = (c, n.id) order by h.id limit 10 offset (p_page - 1) * 10
    ) x),
    'shipment_count', (select count(*) from private.fs_heat_recall_shipments s where (s.company_id, s.recall_id) = (c, n.id)),
    'shipments', (select coalesce(jsonb_agg(to_jsonb(x) order by x.dispatch_id), '[]'::jsonb) from (
      select s.dispatch_id, d.dispatch_number, s.task_id, t.status,
        array(select distinct r.invoice_id from private.fs_heat_recall_shipping(c, p_heat) r where r.dispatch_id = d.id and r.invoice_id is not null order by r.invoice_id) invoice_ids
      from private.fs_heat_recall_shipments s join public.dispatches d on (d.company_id, d.id) = (s.company_id, s.dispatch_id)
      join public.tasks t on (t.company_id, t.id) = (s.company_id, s.task_id)
      where (s.company_id, s.recall_id) = (c, n.id) order by s.dispatch_id limit 10 offset (p_page - 1) * 10
    ) x));
end;
$$;

revoke all on function private.fs_recall_lock(uuid, boolean), private.fs_heat_recall_jobs(uuid, uuid), private.fs_heat_affected_stock(uuid, uuid),
  private.fs_heat_recall_shipping(uuid, uuid), private.fs_heat_recall_hold_exists(uuid, uuid, uuid, uuid),
  private.fs_assert_recall_release(uuid, uuid, uuid, uuid), private.fs_assert_quality_source(uuid, uuid, uuid),
  private.fs_guard_recall_movement(), private.fs_guard_recall_dispatch(), private.fs_retain_recalled_stock_hold(),
  private.fs_receive_recalled_scrap(uuid, uuid, uuid, numeric, text)
  from public, anon, authenticated, service_role;
revoke all on function public.approve_heat_recall_policy(text, uuid, text), public.confirm_heat_rejection_and_contain(uuid, uuid, text, text, text),
  public.heat_recall_disposition(uuid, uuid, text, jsonb), public.get_heat_recall(uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.approve_heat_recall_policy(text, uuid, text), public.confirm_heat_rejection_and_contain(uuid, uuid, text, text, text),
  public.heat_recall_disposition(uuid, uuid, text, jsonb), public.get_heat_recall(uuid, integer) to authenticated;

commit;
