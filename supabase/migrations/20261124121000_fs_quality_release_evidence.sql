begin;
set local lock_timeout = '5s';

alter table public.qc_sample_requirements
  add column retest_of uuid references public.qc_sample_requirements(id) on delete restrict,
  add column retest_reason text check (length(retest_reason) between 8 and 300),
  add column retest_started_by uuid references public.app_users(id) on delete restrict,
  add constraint fs_sample_retest_evidence check (
    num_nonnulls(retest_of, retest_reason, retest_started_by) in (0, 3) and retest_of is distinct from id
  );
create index fs_qc_sample_retests on public.qc_sample_requirements(company_id, retest_of) where retest_of is not null;
create unique index fs_qc_sample_one_pending_retest on public.qc_sample_requirements(company_id, retest_of)
  where retest_of is not null and status in ('open', 'missed');
create index fs_lab_job_samples on public.lab_requests(company_id, production_job_id, lower(sample_ref), created_at desc, id desc)
  where production_job_id is not null;

create function private.fs_lock_job_quality(p_company uuid, p_job uuid) returns void
language plpgsql set search_path = pg_catalog as $$
begin
  if p_job is not null and not pg_try_advisory_xact_lock(hashtextextended(concat(p_company, ':job-quality:', p_job), 0)) then
    raise exception 'Quality evidence is being updated. Refresh and retry' using errcode = '55P03';
  end if;
end;
$$;
revoke all on function private.fs_lock_job_quality(uuid, uuid) from public, anon, authenticated;

create function private.fs_serialize_job_quality() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'UPDATE' and old.production_job_id is distinct from new.production_job_id then
    perform private.fs_lock_job_quality(old.company_id, old.production_job_id);
  end if;
  perform private.fs_lock_job_quality(new.company_id, new.production_job_id);
  return new;
end;
$$;
revoke all on function private.fs_serialize_job_quality() from public, anon, authenticated;
create trigger aa_fs_serialize_job_lab before insert or update on public.lab_requests
  for each row execute function private.fs_serialize_job_quality();
create trigger aa_fs_serialize_job_sampling before insert or update on public.qc_sample_requirements
  for each row execute function private.fs_serialize_job_quality();
create trigger aa_fs_serialize_job_final_qc before insert or update on public.quality_inspections
  for each row execute function private.fs_serialize_job_quality();

-- A waiver only closes an observation window. A previous failed reading
-- requires a passing linked retest of those same characteristics.
create view private.fs_sampling_evidence as
select s.company_id, s.production_job_id, s.id, s.plan_id, s.kind, s.status, s.blocks_release, s.retest_of,
  coalesce(s.recorded_at, s.waived_at, s.due_at) evidence_at,
  (select count(*) from public.qc_sample_results r where (r.company_id, r.requirement_id) = (s.company_id, s.id) and r.outcome = 'fail') failed,
  (s.status = 'recorded' and not exists (select 1 from public.inspection_sampling_triggers t
    join public.inspection_plan_items item on item.plan_id = s.plan_id and (t.item_ids is null or item.id = any(t.item_ids))
    where t.id = s.trigger_id and not exists (select 1 from public.qc_sample_results r
      where (r.company_id, r.requirement_id, r.item_id) = (s.company_id, s.id, item.id) and r.outcome = 'pass'))
    and exists (select 1 from public.qc_sample_results r where (r.company_id, r.requirement_id) = (s.company_id, s.id))) passed
from public.qc_sample_requirements s;
revoke all on private.fs_sampling_evidence from public, anon, authenticated;

create function public.start_quality_sample_retest(p_sample_id uuid, p_request_id uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  actor uuid := auth.uid();
  sample public.qc_sample_requirements;
  prior public.qc_sample_requirements;
  root_id uuid;
  reason text := btrim(p_reason);
begin
  if company is null or actor is null or private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role(), '') not in ('owner', 'admin', 'quality') then
    raise exception 'Quality permission is required to start a retest' using errcode = '42501';
  end if;
  if p_request_id is null or reason is null or length(reason) not between 8 and 300 then
    raise exception 'Enter a retest reason of 8 to 300 characters' using errcode = '22023';
  end if;
  select * into sample from public.qc_sample_requirements where company_id = company and id = p_sample_id;
  if not found then raise exception 'Sample is unavailable' using errcode = 'P0002'; end if;
  perform private.fs_lock_job_quality(company, sample.production_job_id);
  root_id := coalesce(sample.retest_of, sample.id);
  select * into prior from public.qc_sample_requirements where company_id = company and id = p_request_id;
  if found then
    if prior.retest_of = root_id and prior.retest_started_by = actor and prior.retest_reason = reason then return prior.id; end if;
    raise exception 'The retest request was already used' using errcode = '23505';
  end if;
  if not exists (select 1 from private.fs_sampling_evidence where company_id = company and id = sample.id and status = 'recorded' and failed > 0) then
    raise exception 'Only a failed result can start a retest' using errcode = '23514';
  end if;
  if exists (select 1 from private.fs_sampling_evidence where company_id = company and retest_of = root_id and passed) then
    raise exception 'This sample already has a passing retest' using errcode = '23514';
  end if;
  if exists (select 1 from public.qc_sample_requirements where company_id = company and retest_of = root_id and status in ('open', 'missed')) then
    raise exception 'Record the open retest before starting another' using errcode = '23505';
  end if;
  insert into public.qc_sample_requirements(id, company_id, production_job_id, trigger_id, plan_id, kind,
    occurrence_key, blocks_release, retest_of, retest_reason, retest_started_by)
  values (p_request_id, company, sample.production_job_id, sample.trigger_id, sample.plan_id, sample.kind,
    'retest:' || p_request_id, true, root_id, reason, actor);
  return p_request_id;
end;
$$;
revoke all on function public.start_quality_sample_retest(uuid, uuid, text) from public, anon;
grant execute on function public.start_quality_sample_retest(uuid, uuid, text) to authenticated;

create function private.fs_job_quality_hold(p_company uuid, p_job uuid) returns text
language sql stable set search_path = pg_catalog as $$
  select case
    when exists (select 1 from private.fs_sampling_evidence where company_id = p_company and production_job_id = p_job
      and blocks_release and status in ('open', 'missed')) then 'sample_due'
    when exists (select 1 from private.fs_sampling_evidence sample
      where sample.company_id = p_company and sample.production_job_id = p_job and sample.status = 'recorded' and sample.failed > 0
        and not exists (select 1 from private.fs_sampling_evidence retest where retest.company_id = sample.company_id
          and retest.retest_of = coalesce(sample.retest_of, sample.id) and retest.passed)) then 'sample_failed'
    when exists (select 1 from (
      select distinct on (lower(l.sample_ref)) l.status, l.decision from public.lab_requests l
      where l.company_id = p_company and l.production_job_id = p_job
        and (l.status <> 'cancelled' or exists (select 1 from public.lab_results r where r.company_id = l.company_id and r.request_id = l.id))
      order by lower(l.sample_ref), l.created_at desc, l.id desc
    ) lab where lab.status <> 'reviewed' or lab.decision is distinct from 'release') then 'laboratory_hold'
  end;
$$;
revoke all on function private.fs_job_quality_hold(uuid, uuid) from public, anon, authenticated;

create function private.fs_latest_stock_inspection(p_company uuid, p_batch uuid) returns text
language sql stable set search_path = pg_catalog as $$
  select status from public.quality_inspections where company_id = p_company and profile_stock_batch_id = p_batch
  order by updated_at desc, id desc limit 1;
$$;
revoke all on function private.fs_latest_stock_inspection(uuid, uuid) from public, anon, authenticated;

create function private.fs_stock_quality_hold(p_batch public.profile_stock_batches) returns text
language sql stable set search_path = pg_catalog as $$
  select case
    when p_batch.id is null or p_batch.qc_status not in ('released', 'not_required')
      or coalesce(private.fs_latest_stock_inspection(p_batch.company_id, p_batch.id), 'approved') <> 'approved' then 'stock_hold'
    else private.fs_job_quality_hold(p_batch.company_id, p_batch.production_job_id)
  end;
$$;
revoke all on function private.fs_stock_quality_hold(public.profile_stock_batches) from public, anon, authenticated;

create function private.fs_guard_stock_quality_projection() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.qc_status is distinct from old.qc_status and new.qc_status in ('released', 'not_required')
    and coalesce(private.fs_latest_stock_inspection(new.company_id, new.id), 'approved') <> 'approved' then
    raise exception 'The latest inspection places this stock on hold. Record a new approved inspection first' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_guard_stock_quality_projection() from public, anon, authenticated;
create trigger fs_guard_stock_quality_projection before update of qc_status on public.profile_stock_batches
  for each row execute function private.fs_guard_stock_quality_projection();

create function private.fs_assert_quality_source(p_company uuid, p_job uuid, p_batch uuid) returns void
language plpgsql set search_path = pg_catalog as $$
declare
  batch public.profile_stock_batches;
  reason text;
begin
  if p_batch is not null then
    select * into batch from public.profile_stock_batches where company_id = p_company and id = p_batch for share nowait;
    perform private.fs_lock_job_quality(p_company, batch.production_job_id);
    reason := private.fs_stock_quality_hold(batch);
  else
    perform private.fs_lock_job_quality(p_company, p_job);
    reason := private.fs_job_quality_hold(p_company, p_job);
  end if;
  if reason is not null then
    raise exception '%', case reason
      when 'stock_hold' then 'Stock batch is on QC hold or rejected and cannot be reserved or shipped'
      when 'sample_due' then 'Required in-process samples must be recorded or reviewed before release'
      when 'sample_failed' then 'An in-process sample failed. Record a passing linked retest before release'
      else 'Laboratory evidence places this production source on hold' end using errcode = '23514';
  end if;
exception when lock_not_available then
  raise exception 'Quality or stock is being updated. Refresh and retry' using errcode = '55P03';
end;
$$;
revoke all on function private.fs_assert_quality_source(uuid, uuid, uuid) from public, anon, authenticated;

create or replace function private.guard_stock_batch_qc_release() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.profile_stock_batch_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.profile_stock_batch_id is not distinct from old.profile_stock_batch_id then
    if tg_table_name <> 'profile_stock_reservations' then return new; end if;
    if new.status <> 'active' or (old.status = 'active' and new.reserved_weight_kg <= old.reserved_weight_kg
      and new.reserved_pieces <= old.reserved_pieces and new.reserved_length_m <= old.reserved_length_m) then return new; end if;
  end if;
  perform private.fs_assert_quality_source(new.company_id, null, new.profile_stock_batch_id);
  return new;
end;
$$;

create function private.fs_guard_release_by_quality_evidence() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.status = 'approved' and (tg_op = 'INSERT' or new.status is distinct from old.status) then
    -- A stock inspection already owns the batch lock. Check the job evidence
    -- independently so its pending batch flag cannot prevent its own release.
    perform private.fs_assert_quality_source(new.company_id, coalesce(new.production_job_id, new.stock_source_job_id), null);
  end if;
  return new;
end;
$$;
revoke all on function private.fs_guard_release_by_quality_evidence() from public, anon, authenticated;
create trigger b_fs_guard_release_by_quality_evidence before insert or update of status on public.quality_inspections
  for each row execute function private.fs_guard_release_by_quality_evidence();

create function private.fs_guard_packing_quality() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  source_job uuid;
  source_batch uuid;
begin
  if tg_table_name = 'prepared_physical_bundles' then
    case new.source_kind
      when 'production' then
        select production_job_id into source_job from public.production_job_lines where company_id = new.company_id and allocation_id = new.source_line_id;
        source_job := coalesce(source_job, new.source_line_id);
      when 'reservation' then
        select profile_stock_batch_id into source_batch from public.profile_stock_reservations where company_id = new.company_id and id = new.source_line_id;
      when 'dealer_stock' then
        select profile_stock_batch_id into source_batch from public.order_dealer_stock_fulfillments where company_id = new.company_id and id = new.source_line_id;
      else null;
    end case;
  else
    source_batch := new.profile_stock_batch_id;
    if new.source_kind = 'production' then source_job := coalesce(new.production_job_id, new.source_line_id); end if;
  end if;
  perform private.fs_assert_quality_source(new.company_id, source_job, source_batch);
  return new;
end;
$$;
revoke all on function private.fs_guard_packing_quality() from public, anon, authenticated;
create trigger fs_guard_prepared_bundle_quality before insert on public.prepared_physical_bundles
  for each row execute function private.fs_guard_packing_quality();
create trigger zzz_fs_guard_packing_quality before insert or update of company_id, dispatch_id, source_line_id, source_kind,
  profile_stock_batch_id, production_job_id, gross_weight_kg, tare_weight_kg, number_of_pieces on public.packing_list_items
  for each row execute function private.fs_guard_packing_quality();

create function private.fs_guard_dispatch_activation_quality() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare source record;
begin
  for source in select distinct profile_stock_batch_id as batch_id,
      case when source_kind = 'production' then coalesce(production_job_id, source_line_id) end as job_id
    from public.packing_list_items where company_id = new.company_id and dispatch_id = new.id order by 1, 2
  loop
    perform private.fs_assert_quality_source(new.company_id, source.job_id, source.batch_id);
  end loop;
  return new;
end;
$$;
revoke all on function private.fs_guard_dispatch_activation_quality() from public, anon, authenticated;
create trigger aa_fs_guard_dispatch_activation_quality before update of delivery_status on public.dispatches for each row
  when (old.delivery_status = 'pending' and new.delivery_status = 'dispatched')
  execute function private.fs_guard_dispatch_activation_quality();

create function public.get_dispatch_quality_holds(p_order_id uuid)
returns table(source_kind text, source_id uuid, reason text)
language plpgsql stable security definer set search_path = pg_catalog as $$
declare company uuid := private.commercial_actor(array['owner','admin','factory_manager','inventory_manager','dispatch_manager','dispatch']);
begin
  if not exists (select 1 from public.orders where company_id = company and id = p_order_id and deleted_at is null) then
    raise exception 'Order is unavailable' using errcode = 'P0002';
  end if;
  return query
    with sources as (
      select 'production'::text kind, j.id, private.fs_job_quality_hold(company, j.id) hold
        from public.production_jobs j where j.company_id = company and j.order_id = p_order_id and j.status = 'completed'
      union all
      select 'reservation', r.id, private.fs_stock_quality_hold(b) from public.profile_stock_reservations r
        left join public.profile_stock_batches b on (b.company_id, b.id) = (r.company_id, r.profile_stock_batch_id)
        where r.company_id = company and r.order_id = p_order_id and r.status = 'active'
      union all
      select 'dealer_stock', f.id, private.fs_stock_quality_hold(b) from public.order_dealer_stock_fulfillments f
        left join public.profile_stock_batches b on (b.company_id, b.id) = (f.company_id, f.profile_stock_batch_id)
        where f.company_id = company and f.order_id = p_order_id and f.credited_at is null and f.profile_stock_batch_id is not null
    ) select kind, id, hold from sources where hold is not null order by kind, id;
end;
$$;
revoke all on function public.get_dispatch_quality_holds(uuid) from public, anon;
grant execute on function public.get_dispatch_quality_holds(uuid) to authenticated;

-- Each historical model retains its original report and result lines. This
-- projection puts the evidence on the same keyed job and decision timeline.
create view private.fs_job_quality_evidence as
select q.company_id, coalesce(q.production_job_id, q.stock_source_job_id) production_job_id,
  'quality_inspection'::text source_type, q.id, coalesce(q.dispositioned_at, q.inspection_date) observed_at,
  case when q.profile_stock_batch_id is null then 'Final inspection' else 'Finished-stock inspection' end label,
  q.status outcome, q.inspection_plan_id plan_id,
  (select count(*) from public.inspection_results r where (r.company_id, r.inspection_id) = (q.company_id, q.id) and r.outcome = 'fail') failed
from public.quality_inspections q where coalesce(q.production_job_id, q.stock_source_job_id) is not null
union all
select s.company_id, s.production_job_id, 'quality_sample', s.id, s.evidence_at,
  case when s.retest_of is not null then 'Linked in-process retest' else 'In-process sample' end,
  case when s.failed > 0 then 'failed' when s.passed then 'passed' else s.status end, s.plan_id, s.failed
from private.fs_sampling_evidence s
union all
select l.company_id, l.production_job_id, 'lab_request', l.id, coalesce(l.decided_at, l.updated_at),
  'Laboratory ' || l.request_number, coalesce(l.decision, l.status), null::uuid,
  (select count(*) from (select distinct on (r.test_code) r.lab_outcome from public.lab_results r
    where (r.company_id, r.request_id) = (l.company_id, l.id) order by r.test_code, r.revision desc) latest where latest.lab_outcome <> 'pass')
from public.lab_requests l where l.production_job_id is not null;
revoke all on private.fs_job_quality_evidence from public, anon, authenticated;

create function public.get_job_quality_evidence(p_job_id uuid, p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  results jsonb;
  total bigint;
begin
  if company is null or private.get_current_user_dealer_id() is not null or coalesce(private.get_current_user_role(), '')
    not in ('owner', 'admin', 'factory_manager', 'production_manager', 'production', 'quality', 'viewer') then
    raise exception 'Quality evidence is restricted to authorized staff' using errcode = '42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 then raise exception 'Invalid evidence page' using errcode = '22023'; end if;
  if not exists (select 1 from public.production_jobs where company_id = company and id = p_job_id) then
    raise exception 'Production job is unavailable' using errcode = 'P0002';
  end if;
  select count(*) into total from private.fs_job_quality_evidence where company_id = company and production_job_id = p_job_id;
  select coalesce(jsonb_agg(to_jsonb(x) order by observed_at desc, source_type, id), '[]'::jsonb) into results from (
    select source_type, id, observed_at, label, outcome, plan_id, failed from private.fs_job_quality_evidence
    where company_id = company and production_job_id = p_job_id order by observed_at desc, source_type, id
    limit 10 offset (p_page - 1) * 10
  ) x;
  return jsonb_build_object('hold', private.fs_job_quality_hold(company, p_job_id), 'total', total, 'rows', results);
end;
$$;
revoke all on function public.get_job_quality_evidence(uuid, integer) from public, anon;
grant execute on function public.get_job_quality_evidence(uuid, integer) to authenticated;

insert into public.entity_types(type_key, table_name, display_label, page_url_pattern) values
  ('quality_sample', 'qc_sample_requirements', 'In-process sample', '/quality/samples/{id}'),
  ('profile_stock_batch', 'profile_stock_batches', 'Finished-stock batch', '/inventory/stock-balances/{id}'),
  ('lab_request', 'lab_requests', 'Laboratory request', '/tasks/specialist/lab/{id}')
on conflict (type_key) do nothing;

commit;
