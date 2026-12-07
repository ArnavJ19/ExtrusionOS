begin;
set local lock_timeout = '5s';

create unique index if not exists fs_trace_quality_key on public.quality_inspections(company_id, id);
create unique index if not exists fs_trace_stock_key on public.profile_stock_batches(company_id, id);
create unique index if not exists fs_trace_billet_key on public.foundry_billets(company_id, id);
create unique index if not exists fs_trace_press_key on public.machines(company_id, id);
create unique index if not exists fs_trace_die_key on public.dies(company_id, id);
create unique index if not exists fs_trace_plan_key on public.inspection_plans(company_id, id);
alter table public.quality_inspections
  add column if not exists profile_stock_batch_id uuid,
  add column die_id uuid,
  add column press_id uuid,
  add column inspector_user_id uuid,
  add column if not exists inspection_plan_id uuid,
  add column specification_revision_id uuid,
  add column subject_captured_at timestamptz,
  add constraint fs_quality_stock_fk foreign key (company_id, profile_stock_batch_id) references public.profile_stock_batches(company_id, id),
  add constraint fs_quality_die_fk foreign key (company_id, die_id) references public.dies(company_id, id),
  add constraint fs_quality_press_fk foreign key (company_id, press_id) references public.machines(company_id, id),
  add constraint fs_quality_inspector_fk foreign key (company_id, inspector_user_id) references public.app_users(company_id, id),
  add constraint fs_quality_plan_fk foreign key (company_id, inspection_plan_id) references public.inspection_plans(company_id, id),
  add constraint fs_quality_specification_fk foreign key (company_id, specification_revision_id) references public.drawing_revisions(company_id, id);
create index fs_quality_by_stock on public.quality_inspections(company_id, profile_stock_batch_id, updated_at desc)
where profile_stock_batch_id is not null;
create index fs_quality_by_job on public.quality_inspections(company_id, production_job_id, finishing_job_id, inspection_date desc);

create table public.quality_inspection_billets (
  company_id uuid not null,
  inspection_id uuid not null,
  billet_id uuid not null,
  primary key (company_id, inspection_id, billet_id),
  foreign key (company_id, inspection_id) references public.quality_inspections(company_id, id) on delete cascade,
  foreign key (company_id, billet_id) references public.foundry_billets(company_id, id)
);
create index fs_quality_billet_where_used on public.quality_inspection_billets(company_id, billet_id, inspection_id);
alter table public.quality_inspection_billets enable row level security;
revoke all on public.quality_inspection_billets from public, anon, authenticated, service_role;

create function private.fs_inspection_plan_for_job(p_company uuid,p_profile uuid,p_drawing uuid) returns uuid
language sql stable set search_path = pg_catalog as $$
  select private.applicable_inspection_plan(p_company,p_profile);
$$;

create function private.fs_quality_capture_subject() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare j public.production_jobs;
declare b public.profile_stock_batches;
begin
  select * into j from public.production_jobs where (company_id, id) = (new.company_id, coalesce(new.production_job_id, new.stock_source_job_id));
  if tg_op = 'UPDATE' and old.subject_captured_at is not null then
    new.subject_captured_at := old.subject_captured_at;
    new.inspection_plan_id := old.inspection_plan_id;
    new.specification_revision_id := old.specification_revision_id;
    new.die_id := old.die_id;
    new.press_id := old.press_id;
    new.inspector_user_id := old.inspector_user_id;
    if (new.company_id, new.production_job_id, new.finishing_job_id, new.profile_id, new.profile_stock_batch_id)
      is distinct from (old.company_id, old.production_job_id, old.finishing_job_id, old.profile_id, old.profile_stock_batch_id) then
      raise exception 'An inspection subject is fixed. Record a new inspection for a different subject' using errcode = '23514';
    end if;
  else
    new.subject_captured_at := clock_timestamp();
    new.inspection_plan_id := private.fs_inspection_plan_for_job(new.company_id, new.profile_id, j.approved_drawing_revision_id);
    new.specification_revision_id := j.approved_drawing_revision_id;
    new.die_id := j.die_id;
    new.press_id := j.machine_id;
    new.inspector_user_id := null;
  end if;
  if auth.uid() is not null and (tg_op = 'INSERT' or new.status in ('approved', 'rejected', 'rework') and old.status = 'pending') then
    select id, coalesce(nullif(full_name, ''), email) into new.inspector_user_id, new.inspector_name
    from public.app_users where (company_id, id) = (new.company_id, auth.uid());
  end if;
  if new.profile_stock_batch_id is not null then
    select * into b from public.profile_stock_batches where (company_id, id) = (new.company_id, new.profile_stock_batch_id);
    if b.id is null or b.profile_id is distinct from new.profile_id or (j.id is not null and not exists (
      select 1 from private.fs_trace_walk(new.company_id, 'stock', b.id, false, true) r
      where (r.kind, r.id) = ('job', j.id)
    )) or (new.finishing_job_id is not null and not exists (
      select 1 from private.fs_trace_walk(new.company_id, 'stock', b.id, false, true) r
      where (r.kind, r.id) = ('finishing', new.finishing_job_id)
    )) then
      raise exception 'The selected stock batch does not belong to this inspection source' using errcode = '23514';
    end if;
    new.batch_number := b.bundle_number;
  end if;
  return new;
end;
$$;
create trigger a_fs_capture_quality_subject before insert or update on public.quality_inspections
for each row execute function private.fs_quality_capture_subject();

-- The earlier identity trigger still records its actor and exact source. Do not
-- let it overwrite the inspection plan already captured by the new trigger.
do $merge_identity$
declare definition text:=pg_get_functiondef('private.fs_capture_inspection_identity()'::regprocedure);
  anchor text:='if tg_op = ''INSERT'' or (old.status = ''pending'' and (new.inspection_plan_id is null or new.profile_id is distinct from old.profile_id)) then';
begin
  if strpos(definition,anchor)=0 then raise exception 'Review the existing inspection identity trigger'; end if;
  execute replace(definition,anchor,'if new.subject_captured_at is null and (tg_op = ''INSERT'' or (old.status = ''pending'' and (new.inspection_plan_id is null or new.profile_id is distinct from old.profile_id))) then');
end
$merge_identity$;

create function private.fs_quality_capture_billets() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.status in ('approved','rejected','rework') and (tg_op = 'INSERT' or old.status = 'pending') then
    insert into public.quality_inspection_billets
    select new.company_id, new.id, r.id from private.fs_trace_walk(new.company_id, 'job', coalesce(new.production_job_id, new.stock_source_job_id), false, true) r
    where r.kind = 'billet' on conflict do nothing;
  end if;
  return null;
end;
$$;
create trigger fs_quality_capture_billets after insert or update of status on public.quality_inspections
for each row execute function private.fs_quality_capture_billets();

-- A released plan is retained with its inspection even after it is superseded.
create or replace function private.inspection_plan_evaluation(p_inspection uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare q public.quality_inspections;
declare plan public.inspection_plans;
declare items jsonb;
declare missing integer;
declare failed integer;
declare total integer;
begin
  select * into q from public.quality_inspections where id = p_inspection;
  if not found then return null; end if;
  select * into plan from public.inspection_plans where company_id = q.company_id and id = case
    when q.subject_captured_at is not null then q.inspection_plan_id
    else coalesce((select r.plan_id from public.inspection_results r where (r.company_id, r.inspection_id) = (q.company_id, q.id)
      order by r.recorded_at desc, r.id desc limit 1), private.applicable_inspection_plan(q.company_id, q.profile_id)) end;
  if plan.id is null then return jsonb_build_object('plan_id', null, 'state', 'no_plan'); end if;
  select count(*), count(*) filter (where r.id is null), count(*) filter (where r.outcome = 'fail'),
    coalesce(jsonb_agg(jsonb_build_object('item_id', i.id, 'seq', i.seq, 'characteristic', i.characteristic,
      'unit', i.unit, 'method', i.method, 'nominal', i.nominal, 'lower_limit', i.lower_limit, 'upper_limit', i.upper_limit,
      'critical', i.critical, 'observed', r.observed, 'visual_ok', r.visual_ok,
      'outcome', coalesce(r.outcome, 'missing'), 'recorded_by_name', r.recorded_by_name, 'recorded_at', r.recorded_at) order by i.seq), '[]')
  into total, missing, failed, items
  from public.inspection_plan_items i left join public.inspection_results r
    on (r.company_id, r.item_id, r.inspection_id, r.plan_id) = (i.company_id, i.id, q.id, plan.id)
  where (i.company_id, i.plan_id) = (q.company_id, plan.id);
  return jsonb_build_object('plan_id', plan.id, 'plan_version', plan.version,
    'plan_scope', case when plan.profile_id is null then 'default' else 'profile' end,
    'sampling_instruction', plan.sampling_instruction,
    'state', case when failed > 0 then 'fail' when missing > 0 then 'incomplete' else 'pass' end,
    'total', total, 'missing', missing, 'failed', failed, 'items', items);
end;
$$;

create or replace function private.guard_inspection_plan_approval() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare evaluation jsonb;
begin
  if new.status <> 'approved' or (tg_op = 'UPDATE' and old.status = 'approved') or new.resolution_id is not null then return new; end if;
  if tg_op = 'INSERT' then
    if new.inspection_plan_id is not null then
      raise exception 'Record the inspection plan results before approving this inspection' using errcode = '23514';
    end if;
    return new;
  end if;
  evaluation := private.inspection_plan_evaluation(new.id);
  if evaluation->>'state' in ('incomplete','fail') then
    raise exception 'Inspection cannot be approved: % missing and % out-of-limit results',
      evaluation->>'missing', evaluation->>'failed' using errcode = '23514';
  end if;
  return new;
end;
$$;

create view private.fs_quality_records as
select q.company_id, 'final'::text kind, q.id, coalesce(q.production_job_id, q.stock_source_job_id) job_id, q.finishing_job_id,
  q.profile_stock_batch_id stock_id, null::uuid legacy_lot_id, q.inspection_plan_id plan_id,
  q.specification_revision_id revision_id, coalesce(q.inspector_user_id, q.dispositioned_by) inspector_id,
  q.inspection_date::timestamptz inspected_at,
  case q.status when 'approved' then 'pass' when 'rejected' then 'fail' when 'rework' then 'fail' else 'pending' end outcome,
  q.quantity_checked_kg quantity_kg,
  jsonb_build_object('hardness_webster', q.hardness_webster, 'weight_kg_per_m', q.weight_per_meter_actual,
    'surface_ok', q.surface_finish_ok) readings
from public.quality_inspections q
where not exists (select 1 from public.quality_rework_resolutions r where (r.company_id, r.source_inspection_id) = (q.company_id, q.id))
union all select q.company_id, 'plan', q.id, i.production_job_id, i.finishing_job_id, i.profile_stock_batch_id,
  null, q.plan_id, i.specification_revision_id, q.recorded_by, q.recorded_at, q.outcome, null,
  jsonb_build_object('characteristic', p.characteristic, 'unit', p.unit, 'minimum', p.lower_limit,
    'maximum', p.upper_limit, 'observed', q.observed, 'visual_ok', q.visual_ok)
from public.inspection_results q
join public.quality_inspections i on (i.company_id, i.id) = (q.company_id, q.inspection_id)
join public.inspection_plan_items p on (p.company_id, p.id) = (q.company_id, q.item_id)
union all select s.company_id, 'sample', s.id, s.production_job_id, null, null, null, s.plan_id,
  j.approved_drawing_revision_id, s.recorded_by, coalesce(s.recorded_at, s.due_at),
  case when r.failed then 'fail' when s.status = 'recorded' then 'pass' when s.status = 'waived' then 'waived' else 'pending' end,
  null, r.readings
from public.qc_sample_requirements s
join public.production_jobs j on (j.company_id, j.id) = (s.company_id, s.production_job_id)
cross join lateral (
  select coalesce(bool_or(q.outcome = 'fail'), false) failed,
    coalesce(jsonb_agg(jsonb_build_object('characteristic', p.characteristic, 'unit', p.unit,
      'minimum', p.lower_limit, 'maximum', p.upper_limit, 'observed', q.observed, 'outcome', q.outcome)
      order by p.seq, q.id), '[]') readings
  from public.qc_sample_results q left join public.inspection_plan_items p on (p.company_id, p.id) = (q.company_id, q.item_id)
  where (q.company_id, q.requirement_id) = (s.company_id, s.id)
) r
union all select l.company_id, 'laboratory', l.id, l.production_job_id, null, null, l.billet_batch_id, null,
  j.approved_drawing_revision_id, l.decided_by, coalesce(l.decided_at, l.created_at),
  case when l.decision = 'release' then 'pass' when l.decision in ('nonconformance', 'retest') or r.failed then 'fail' else 'pending' end,
  null, r.readings
from public.lab_requests l
left join public.production_jobs j on (j.company_id, j.id) = (l.company_id, l.production_job_id)
cross join lateral (
  select coalesce(bool_or(q.lab_outcome = 'fail'), false) failed,
    coalesce(jsonb_agg(jsonb_build_object('characteristic', q.test_code, 'observed', q.statement, 'outcome', q.lab_outcome)
      order by q.test_code), '[]') readings
  from (select distinct on (z.test_code) z.* from public.lab_results z where (z.company_id, z.request_id) = (l.company_id, l.id)
    order by z.test_code, z.revision desc) q
) r;

create function private.fs_quality_job_hold(p_company uuid, p_job uuid) returns text
language sql stable set search_path = pg_catalog as $$
  select case
    when exists (
      select 1 from private.fs_quality_records q join public.lab_requests l on (l.company_id, l.id) = (q.company_id, q.id)
      where (q.company_id, q.job_id, q.kind, q.outcome) = (p_company, p_job, 'laboratory', 'fail')
      and not exists (select 1 from public.lab_requests retest where retest.company_id = p_company
        and retest.production_job_id = p_job and retest.retest_of = l.id and retest.decision = 'release')
    ) then 'Laboratory nonconformance or retest remains unresolved'
    when exists (
      select 1 from private.fs_quality_records q
      where (q.company_id, q.job_id, q.kind, q.outcome) = (p_company, p_job, 'sample', 'fail')
    ) then 'An in-process measurement failed its inspection plan'
  end
$$;

create function private.fs_quality_guard_job() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare reason text;
begin
  if new.status = 'approved' and (tg_op = 'INSERT' or old.status is distinct from 'approved') then
    reason := private.fs_quality_job_hold(new.company_id, new.production_job_id);
    if reason is not null then raise exception '%', reason using errcode = '23514'; end if;
  end if;
  return new;
end;
$$;
create trigger b_fs_quality_job_gate before insert or update of status on public.quality_inspections
for each row execute function private.fs_quality_guard_job();

revoke all on private.fs_quality_records from public, anon, authenticated, service_role;
revoke all on function private.fs_inspection_plan_for_job(uuid,uuid,uuid), private.fs_quality_capture_subject(), private.fs_quality_capture_billets(),
  private.fs_quality_job_hold(uuid, uuid), private.fs_quality_guard_job()
from public, anon, authenticated, service_role;
commit;
