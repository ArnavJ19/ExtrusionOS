begin;
set local lock_timeout = '5s';

create table public.quality_recalls (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  source_kind text not null check (source_kind in ('heat', 'supplier_lot', 'legacy_lot', 'billet', 'stock', 'job', 'scrap', 'charge_lot')),
  source_id uuid not null,
  evidence_id uuid not null,
  reason text not null check (length(btrim(reason)) between 8 and 1000),
  owner_id uuid,
  opened_at timestamptz not null default clock_timestamp(),
  closed_at timestamptz,
  closed_by uuid,
  closure_note text,
  unique (company_id, id),
  unique (company_id, source_kind, source_id, evidence_id),
  foreign key (company_id, owner_id) references public.app_users(company_id, id),
  foreign key (company_id, closed_by) references public.app_users(company_id, id),
  check (num_nonnulls(closed_at, closed_by, closure_note) in (0, 3))
);
create unique index fs_recall_open_source on public.quality_recalls(company_id, source_kind, source_id) where closed_at is null;
create index fs_recall_company_history on public.quality_recalls(company_id, opened_at desc, id);
alter table public.quality_recalls enable row level security;
revoke all on public.quality_recalls from public, anon, authenticated, service_role;

create table private.fs_quality_recall_notices (
  company_id uuid not null,
  recall_id uuid not null,
  dispatch_id uuid not null,
  task_id uuid not null references public.tasks(id),
  primary key (company_id, recall_id, dispatch_id),
  foreign key (company_id, recall_id) references public.quality_recalls(company_id, id)
);
alter table private.fs_quality_recall_notices enable row level security;
revoke all on private.fs_quality_recall_notices from public, anon, authenticated, service_role;

create function private.fs_quality_movement_lock(p_company uuid, p_exclusive boolean) returns void
language plpgsql set search_path = pg_catalog as $$
declare k bigint := hashtextextended(p_company::text || ':quality-material', 0);
begin
  if not (case when p_exclusive then pg_try_advisory_xact_lock(k) else pg_try_advisory_xact_lock_shared(k) end) then
    raise exception 'Quality evidence or a material movement is being recorded. Refresh and retry.' using errcode = '55P03';
  end if;
end;
$$;

create function private.fs_quality_recall_hold(p_company uuid, p_kind text, p_id uuid) returns text
language sql stable set search_path = pg_catalog as $$
  select 'Material is on recall hold: ' || q.reason
  from private.fs_trace_walk(p_company, p_kind, p_id, false, true) r
  join public.quality_recalls q on (q.company_id, q.source_kind, q.source_id) = (p_company, r.kind, r.id)
  where q.closed_at is null order by q.opened_at, q.id limit 1;
$$;

create function private.fs_open_quality_recall(p_company uuid, p_kind text, p_subject uuid, p_evidence uuid, p_reason text)
returns uuid language plpgsql set search_path = pg_catalog as $$
declare recall uuid;
declare responsible uuid;
declare shipment record;
declare task uuid;
begin
  perform private.fs_quality_movement_lock(p_company, true);
  select id into recall from public.quality_recalls
  where (company_id, source_kind, source_id) = (p_company, p_kind, p_subject)
    and (closed_at is null or evidence_id = p_evidence)
  order by (closed_at is null) desc limit 1;
  if recall is not null then return recall; end if;
  select u.id into responsible from public.app_users u
  where u.company_id = p_company and u.is_active and u.dealer_id is null and u.role in ('quality','owner','admin')
  order by case u.role when 'quality' then 0 when 'owner' then 1 else 2 end, u.created_at, u.id limit 1;
  insert into public.quality_recalls (company_id, source_kind, source_id, evidence_id, reason, owner_id)
  values (p_company, p_kind, p_subject, p_evidence, p_reason, responsible) returning id into recall;
  for shipment in
    with affected as materialized (
      select r.id from private.fs_trace_walk(p_company, p_kind, p_subject, true, true) r where r.kind = 'packed'
    )
    select d.id, d.dispatch_number,
      string_agg(distinct i.invoice_number, ', ' order by i.invoice_number) invoices
    from affected a join public.packing_list_items p on (p.company_id, p.id) = (p_company, a.id)
    join public.dispatches d on (d.company_id, d.id) = (p.company_id, p.dispatch_id)
    left join public.invoice_packing_links l on (l.company_id, l.packing_item_id) = (p.company_id, p.id)
    left join public.invoices i on (i.company_id, i.id) = (l.company_id, l.invoice_id)
      and i.status not in ('draft', 'cancelled') and i.deleted_at is null
    where d.actual_dispatched_at is not null or d.delivery_status in ('dispatched', 'in_transit', 'delivered')
    group by d.id, d.dispatch_number
  loop
    insert into public.tasks (company_id, task_type, title, description, priority, status, related_entity_type,
      related_entity_id, assigned_to, due_date, created_by)
    values (p_company, 'quality_recall', 'Notify customer for ' || shipment.dispatch_number,
      'Confirm containment with the customer. Affected invoices: ' || coalesce(shipment.invoices, 'none linked'),
      'urgent', 'open', 'dispatch', shipment.id, responsible, private.business_today(), responsible)
    returning id into task;
    insert into private.fs_quality_recall_notices values (p_company, recall, shipment.id, task);
  end loop;
  return recall;
end;
$$;

create function private.fs_quality_capture_rejection() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare payload jsonb := to_jsonb(new);
declare prior jsonb;
begin
  if tg_op = 'UPDATE' then prior := to_jsonb(old); end if;
  if tg_table_name = 'foundry_chemistry_tests' and payload->>'result' = 'fail'
    and prior->>'result' is distinct from 'fail' then
    perform private.fs_open_quality_recall(new.company_id, 'heat', (payload->>'foundry_batch_id')::uuid, new.id,
      'Foundry chemistry failed for this heat');
  elsif tg_table_name = 'foundry_billets' and payload->>'status' = 'scrap'
    and prior->>'status' is distinct from 'scrap' and payload->>'rejected_reason' is not null then
    perform private.fs_open_quality_recall(new.company_id, 'billet', new.id, new.id,
      'A physical billet was rejected');
  elsif tg_table_name = 'billet_certificates' and payload->>'spec_result' = 'out_of_spec'
    and payload->>'status' = 'confirmed' and prior->>'status' is distinct from 'confirmed'
    and payload->>'billet_batch_id' is not null then
    perform private.fs_open_quality_recall(new.company_id, 'legacy_lot', (payload->>'billet_batch_id')::uuid, new.id,
      'Confirmed supplier certificate is out of specification');
  elsif tg_table_name = 'lab_requests' and payload->>'decision' = 'nonconformance'
    and prior->>'decision' is distinct from 'nonconformance' then
    if payload->>'billet_batch_id' is not null then
      perform private.fs_open_quality_recall(new.company_id, 'legacy_lot', (payload->>'billet_batch_id')::uuid, new.id,
        'Laboratory confirmed billet lot nonconformance');
    elsif payload->>'production_job_id' is not null then
      perform private.fs_open_quality_recall(new.company_id, 'job', (payload->>'production_job_id')::uuid, new.id,
        'Laboratory confirmed production nonconformance');
    end if;
  elsif tg_table_name = 'quality_inspections' and payload->>'profile_stock_batch_id' is not null
    and payload->>'status' = 'rejected' and prior->>'status' is distinct from 'rejected' then
    perform private.fs_open_quality_recall(new.company_id, 'stock', (payload->>'profile_stock_batch_id')::uuid, new.id,
      'Quality rejected the inspected stock batch');
  end if;
  return null;
end;
$$;
create trigger zz_fs_heat_recall after insert or update of result on public.foundry_chemistry_tests
for each row execute function private.fs_quality_capture_rejection();
create trigger fs_zz_billet_recall after insert or update of status on public.foundry_billets
for each row execute function private.fs_quality_capture_rejection();
create trigger zz_fs_certificate_recall after insert or update of status on public.billet_certificates
for each row execute function private.fs_quality_capture_rejection();
create trigger zz_fs_lab_recall after insert or update of decision on public.lab_requests
for each row execute function private.fs_quality_capture_rejection();
create trigger zz_fs_stock_recall after insert or update of status on public.quality_inspections
for each row execute function private.fs_quality_capture_rejection();

create function private.fs_quality_stock_hold(b public.profile_stock_batches) returns text
language sql stable set search_path = pg_catalog as $$
  select coalesce(private.fs_quality_recall_hold(b.company_id, 'stock', b.id),
    (select 'The latest inspection on this stock batch is ' || q.status
      from (select status from public.quality_inspections i where (i.company_id, i.profile_stock_batch_id) = (b.company_id, b.id)
        order by i.created_at desc, i.id desc limit 1) q where q.status <> 'approved'),
    (select private.fs_quality_job_hold(b.company_id, r.id)
      from private.fs_trace_walk(b.company_id, 'stock', b.id, false, true) r
      where r.kind = 'job' and private.fs_quality_job_hold(b.company_id, r.id) is not null limit 1));
$$;

create function private.fs_quality_assert_material(p_company uuid, p_kind text, p_id uuid) returns void
language plpgsql set search_path = pg_catalog as $$
declare reason text;
begin
  if p_id is null then return; end if;
  if p_kind = 'stock' then
    select private.fs_quality_stock_hold(b) into reason from public.profile_stock_batches b
    where (b.company_id, b.id) = (p_company, p_id);
  else
    reason := private.fs_quality_recall_hold(p_company, p_kind, p_id);
    if reason is null and p_kind = 'job' then reason := private.fs_quality_job_hold(p_company, p_id); end if;
  end if;
  if reason is not null then raise exception '%', reason using errcode = '23514'; end if;
end;
$$;

create function private.fs_quality_gate_movement() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare row_data jsonb := to_jsonb(new);
declare previous jsonb;
declare source uuid;
declare event_status text := coalesce(row_data->>'status', row_data->>'delivery_status');
declare line record;
begin
  if tg_op = 'UPDATE' then previous := to_jsonb(old); end if;
  case tg_table_name
    when 'packing_list_items', 'prepared_physical_bundles' then
      perform private.fs_quality_movement_lock(new.company_id, false);
      source := (coalesce(row_data->>'profile_stock_batch_id', row_data#>>'{payload,profile_stock_batch_id}'))::uuid;
      perform private.fs_quality_assert_material(new.company_id, 'stock', source);
      if row_data->>'source_kind' = 'production' then
        perform private.fs_quality_assert_material(new.company_id, 'job', (row_data->>'source_line_id')::uuid);
      end if;
    when 'profile_stock_reservations', 'order_dealer_stock_fulfillments' then
      if tg_table_name = 'order_dealer_stock_fulfillments' or event_status in ('active', 'consumed') then
        perform private.fs_quality_movement_lock(new.company_id, false);
        perform private.fs_quality_assert_material(new.company_id, 'stock', (row_data->>'profile_stock_batch_id')::uuid);
      end if;
    when 'profile_stock_batches' then
      if (event_status in ('reserved', 'dispatched', 'transformed', 'in_transit') and event_status is distinct from previous->>'status')
        or (row_data->>'qc_status' = 'released' and previous->>'qc_status' is distinct from 'released') then
        perform private.fs_quality_movement_lock(new.company_id, false);
        perform private.fs_quality_assert_material(new.company_id, 'stock', new.id);
        perform private.fs_quality_assert_material(new.company_id, 'job', (row_data->>'production_job_id')::uuid);
        perform private.fs_quality_assert_material(new.company_id, 'packaging', (row_data->>'packaging_job_id')::uuid);
      end if;
    when 'packaging_jobs', 'finishing_jobs' then
      if event_status in ('completed','in_progress','sent_to_vendor','in_process') and event_status is distinct from previous->>'status' then
        perform private.fs_quality_movement_lock(new.company_id, false);
        perform private.fs_quality_assert_material(new.company_id, 'job', (row_data->>'production_job_id')::uuid);
        perform private.fs_quality_assert_material(new.company_id, 'finishing', (row_data->>'finishing_job_id')::uuid);
        if tg_table_name = 'finishing_jobs' then
          perform private.fs_quality_assert_material(new.company_id, 'finishing', new.id);
        end if;
      end if;
    when 'production_billet_issues' then
      perform private.fs_quality_movement_lock(new.company_id, false);
      perform private.fs_quality_assert_material(new.company_id, 'billet', (row_data->>'billet_id')::uuid);
    when 'foundry_billets' then
      if event_status in ('allocated','issued','consumed') and
        (event_status, row_data->>'production_job_id') is distinct from (previous->>'status', previous->>'production_job_id') then
        perform private.fs_quality_movement_lock(new.company_id, false);
        perform private.fs_quality_assert_material(new.company_id, 'billet', new.id);
        perform private.fs_quality_assert_material(new.company_id, 'heat', (row_data->>'foundry_batch_id')::uuid);
        perform private.fs_quality_assert_material(new.company_id, 'supplier_lot', (row_data->>'outsourced_batch_id')::uuid);
      end if;
    when 'dispatches' then
      if event_status in ('dispatched', 'in_transit', 'delivered') and previous->>'actual_dispatched_at' is null
        and event_status is distinct from previous->>'delivery_status' then
        perform private.fs_quality_movement_lock(new.company_id, false);
        for line in
          select p.id, p.profile_stock_batch_id, p.source_kind, p.source_line_id
          from public.packing_list_items p where (p.company_id, p.dispatch_id) = (new.company_id, new.id)
        loop
          perform private.fs_quality_assert_material(new.company_id, 'packed', line.id);
          perform private.fs_quality_assert_material(new.company_id, 'stock', line.profile_stock_batch_id);
          if line.source_kind = 'production' then
            perform private.fs_quality_assert_material(new.company_id, 'job', line.source_line_id);
          end if;
        end loop;
      end if;
  end case;
  return new;
end;
$$;
create trigger zzy_fs_quality_pack before insert or update on public.packing_list_items
for each row execute function private.fs_quality_gate_movement();
create trigger zzy_fs_quality_prepare before insert on public.prepared_physical_bundles
for each row execute function private.fs_quality_gate_movement();
create trigger zzy_fs_quality_reserve before insert or update on public.profile_stock_reservations
for each row execute function private.fs_quality_gate_movement();
create trigger zzy_fs_quality_dealer before insert on public.order_dealer_stock_fulfillments
for each row execute function private.fs_quality_gate_movement();
create trigger zzy_fs_quality_stock before insert or update of status, qc_status on public.profile_stock_batches
for each row execute function private.fs_quality_gate_movement();
create trigger zzy_fs_quality_packaging before insert or update of status on public.packaging_jobs
for each row execute function private.fs_quality_gate_movement();
create trigger zzy_fs_quality_finishing before insert or update of status on public.finishing_jobs
for each row execute function private.fs_quality_gate_movement();
create trigger zzy_fs_quality_issue before insert on public.production_billet_issues
for each row execute function private.fs_quality_gate_movement();
create trigger zzy_fs_quality_billet before insert or update of status, production_job_id on public.foundry_billets
for each row execute function private.fs_quality_gate_movement();
create trigger zzy_fs_quality_dispatch before update of delivery_status on public.dispatches
for each row execute function private.fs_quality_gate_movement();

create function private.fs_quality_serialize_result() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform private.fs_quality_movement_lock(new.company_id, true);
  return new;
end;
$$;
create trigger aa_fs_quality_result_lock before insert or update on public.lab_results
for each row execute function private.fs_quality_serialize_result();
create trigger aa_fs_quality_result_lock before insert or update on public.qc_sample_results
for each row execute function private.fs_quality_serialize_result();

create function public.close_quality_recall(p_id uuid, p_note text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality']);
declare recall public.quality_recalls;
begin
  perform private.fs_quality_movement_lock(c, true);
  select * into recall from public.quality_recalls where (company_id, id) = (c, p_id) for update;
  if recall.id is null then raise exception 'Recall is unavailable' using errcode = 'P0002'; end if;
  if recall.closed_at is not null then return recall.id; end if;
  if length(btrim(coalesce(p_note, ''))) not between 10 and 2000 then
    raise exception 'Record the release evidence and closure decision' using errcode = '22023';
  end if;
  if exists (select 1 from private.fs_quality_recall_notices n join public.tasks t on (t.company_id,t.id) = (n.company_id,n.task_id)
    where (n.company_id,n.recall_id) = (c,p_id) and t.status <> 'completed') then
    raise exception 'Complete the customer notification tasks before closing the recall' using errcode = '23514';
  end if;
  if recall.source_kind = 'heat' and not exists (
    select 1 from public.foundry_chemistry_tests t where (t.company_id,t.foundry_batch_id) = (c,recall.source_id)
    and t.result = 'pass' and t.approved_at is not null and t.tested_at > recall.opened_at
    and not exists (select 1 from public.foundry_chemistry_tests newer
      where (newer.company_id,newer.foundry_batch_id) = (c,recall.source_id) and newer.result = 'fail' and newer.tested_at >= t.tested_at)
  ) then
    raise exception 'Record an approved passing heat retest after the failure' using errcode = '23514';
  elsif recall.source_kind = 'job' and private.fs_quality_job_hold(c, recall.source_id) is not null then
    raise exception 'Clear the laboratory or press sample before closing the recall' using errcode = '23514';
  elsif recall.source_kind = 'legacy_lot' and not (
    exists (select 1 from public.lab_requests where (company_id,billet_batch_id,decision) = (c,recall.source_id,'release') and decided_at > recall.opened_at)
    or exists (select 1 from public.billet_certificates where (company_id,billet_batch_id,status,spec_result) =
      (c,recall.source_id,'confirmed','in_spec') and confirmed_at > recall.opened_at)
  ) then
    raise exception 'Record a passing supplier certificate or laboratory decision after the failure' using errcode = '23514';
  elsif recall.source_kind in ('scrap','charge_lot') and not exists (
    select 1 from public.metal_source_dispositions d
    where (d.company_id,d.source_id,d.disposition)=(c,recall.source_id,'release')
      and d.source_table = case when recall.source_kind='scrap' then 'foundry_aluminium_scrap' else 'foundry_external_aluminium_sources' end
      and d.recorded_at>recall.opened_at
  ) then
    raise exception 'Record a verified release decision against the original metal lot before closing' using errcode = '23514';
  elsif recall.source_kind in ('stock','billet') and exists (
    select 1 from private.fs_trace_walk(c,recall.source_kind,recall.source_id,true,true) r
    join public.profile_stock_batches b on (b.company_id,b.id) = (c,r.id) and r.kind = 'stock'
    where b.status in ('available','reserved','in_transit') and not exists (
      select 1 from public.quality_inspections q where (q.company_id,q.profile_stock_batch_id,q.status) = (c,b.id,'approved')
        and q.dispositioned_at > recall.opened_at)
  ) then
    raise exception 'Re-inspect or dispose of all available affected bundles before closing' using errcode = '23514';
  end if;
  update public.quality_recalls set closed_at = clock_timestamp(), closed_by = auth.uid(), closure_note = btrim(p_note)
  where id = p_id;
  return p_id;
end;
$$;

revoke all on function private.fs_quality_movement_lock(uuid, boolean), private.fs_quality_recall_hold(uuid, text, uuid),
  private.fs_open_quality_recall(uuid, text, uuid, uuid, text), private.fs_quality_capture_rejection(),
  private.fs_quality_stock_hold(public.profile_stock_batches), private.fs_quality_assert_material(uuid, text, uuid),
  private.fs_quality_gate_movement(), private.fs_quality_serialize_result(), public.close_quality_recall(uuid, text)
from public, anon, authenticated, service_role;
grant execute on function public.close_quality_recall(uuid, text) to authenticated;
commit;
