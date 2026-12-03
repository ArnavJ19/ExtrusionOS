begin;
set local lock_timeout = '5s';

create table private.fs_cycle_count_schedules (
  id uuid not null default gen_random_uuid(),
  company_id uuid not null,
  location text not null check (length(location) between 1 and 120),
  interval_days integer not null check (interval_days between 1 and 365),
  next_due date not null,
  enabled boolean not null,
  scheduled_by uuid not null,
  updated_at timestamptz not null default clock_timestamp(),
  last_health_key text,
  last_result text,
  primary key (company_id, id),
  foreign key (company_id, scheduled_by) references public.app_users(company_id, id)
);
create unique index fs_cycle_count_schedule_location on private.fs_cycle_count_schedules(company_id, lower(location));
alter table private.fs_cycle_count_schedules enable row level security;
revoke all on private.fs_cycle_count_schedules from public, anon, authenticated, service_role;

alter table public.cycle_counts
  add column schedule_id uuid,
  add column scheduled_for date,
  add column schedule_reason text check (schedule_reason in ('interval', 'data_health')),
  add constraint fs_cycle_count_schedule_fk foreign key (company_id, schedule_id) references private.fs_cycle_count_schedules(company_id, id),
  add constraint fs_cycle_count_schedule_complete check (num_nonnulls(schedule_id, scheduled_for, schedule_reason) in (0, 3));
create unique index fs_cycle_count_schedule_day on public.cycle_counts(company_id, schedule_id, scheduled_for) where schedule_id is not null;
create index fs_cycle_count_location_open on public.cycle_counts(company_id, lower(btrim(location))) where status = 'open';

create function public.save_cycle_count_schedule(p_location text, p_interval integer, p_next_due date, p_enabled boolean) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','factory_manager','inventory_manager']);
  location_label text := btrim(p_location);
  result uuid;
begin
  if num_nulls(p_interval, p_next_due, p_enabled, location_label) <> 0
    or p_interval not between 1 and 365 or length(location_label) not between 1 and 120
    or not isfinite(p_next_due) or p_next_due > private.business_today() + 365 then
    raise exception 'Enter a rack, counting interval and first count date' using errcode = '22023';
  end if;
  if p_enabled and not exists (
    select 1 from public.profile_stock_batches b where b.company_id = c and b.dealer_id is null
      and lower(btrim(b.location)) = lower(location_label) and b.status in ('available','reserved','rejected')
  ) then
    raise exception 'Choose a recorded company stock location' using errcode = '23514';
  end if;
  insert into private.fs_cycle_count_schedules(company_id, location, interval_days, next_due, enabled, scheduled_by)
    values (c, location_label, p_interval, p_next_due, p_enabled, auth.uid())
  on conflict (company_id, lower(location)) do update
    set interval_days = excluded.interval_days, next_due = excluded.next_due, enabled = excluded.enabled,
      scheduled_by = excluded.scheduled_by, updated_at = clock_timestamp()
  returning id into result;
  return result;
end;
$$;

create function private.fs_run_due_cycle_counts(p_company uuid, p_day date) returns integer
language plpgsql set search_path = pg_catalog as $$
declare s record;
  mutation jsonb;
  context jsonb;
  count_id uuid;
  stock_count integer;
  opened integer := 0;
begin
  -- Use the same company lock as manual assurance mutations and the same opening command.
  perform pg_advisory_xact_lock(hashtextextended(p_company || ':assurance', 0));
  for s in with signals as materialized (
    select lower(btrim(b.location)) location,
      md5(string_agg(distinct i.issue || ':' || b.id, ',' order by i.issue || ':' || b.id)) health_key
    from private.fs_connection_issues_before_loading_gate(p_company) i join public.profile_stock_batches b
      on (b.company_id, b.id) = (p_company, i.entity_id)
    where i.entity_type = 'profile_stock_batch'
      and i.issue in ('signed_opening_count_discrepancy', 'finished_stock_ledger_mismatch')
      and b.dealer_id is null and b.status in ('available','reserved')
    group by lower(btrim(b.location))
  )
  select sc.*, sig.health_key from private.fs_cycle_count_schedules sc left join signals sig on sig.location = lower(sc.location)
    where sc.company_id = p_company and sc.enabled
      and (sc.next_due <= p_day or sig.health_key is distinct from sc.last_health_key)
    order by (sig.health_key is not null and sig.health_key is distinct from sc.last_health_key) desc, sc.next_due, sc.id
    for update of sc
  loop
    if s.health_key is null and s.next_due > p_day then
      update private.fs_cycle_count_schedules set last_health_key = null where (company_id, id) = (p_company, s.id);
      continue;
    end if;
    if exists (select 1 from public.cycle_counts where company_id = p_company and
      ((status = 'open' and lower(btrim(location)) = lower(s.location)) or (schedule_id = s.id and scheduled_for = p_day))) then
      continue;
    end if;
    if not exists (select 1 from public.app_users where (company_id, id) = (p_company, s.scheduled_by)
      and is_active and dealer_id is null and private.assurance_action_allowed(role, 'count.open')) then
      update private.fs_cycle_count_schedules set last_result = 'staff_unavailable' where (company_id, id) = (p_company, s.id);
      continue;
    end if;
    select count(*) into stock_count from public.profile_stock_batches
      where company_id = p_company and dealer_id is null and status in ('available','reserved') and lower(btrim(location)) = lower(s.location);
    if stock_count = 0 or stock_count > 200 then
      update private.fs_cycle_count_schedules set last_result = case when stock_count = 0 then 'empty_location' else 'split_location' end
        where (company_id, id) = (p_company, s.id);
      continue;
    end if;
    count_id := gen_random_uuid();
    mutation := jsonb_build_object('action', 'count.open', 'location', s.location, 'blind', true,
      'note', case when s.health_key is not null and s.health_key is distinct from s.last_health_key
        then 'Scheduled blind count after a Data Health discrepancy' else 'Scheduled blind rack count' end);
    context := private.assurance_context(p_company, s.scheduled_by, mutation, true);
    perform private.assurance_apply(p_company, s.scheduled_by, count_id, mutation, context);
    update public.cycle_counts set schedule_id = s.id, scheduled_for = p_day,
      schedule_reason = case when s.health_key is not null and s.health_key is distinct from s.last_health_key then 'data_health' else 'interval' end
      where (company_id, id) = (p_company, count_id);
    update private.fs_cycle_count_schedules set next_due = p_day + s.interval_days, last_health_key = s.health_key, last_result = 'opened'
      where (company_id, id) = (p_company, s.id);
    opened := opened + 1;
  end loop;
  return opened;
end;
$$;

create function public.open_due_cycle_counts() returns integer
language sql security definer set search_path = pg_catalog as $$
  select private.fs_run_due_cycle_counts(private.commercial_actor(array['owner','admin','factory_manager','inventory_manager']),
    private.business_today());
$$;

alter function private.assurance_context(uuid, uuid, jsonb, boolean) rename to assurance_context_before_scheduled_counts;
create function private.assurance_context(p_company uuid, p_actor uuid, p_mutation jsonb, p_lock boolean default false)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare context jsonb;
  line public.cycle_count_lines;
  round_one public.cycle_count_observations;
  recount public.cycle_count_observations;
  actor_role text;
begin
  context := private.assurance_context_before_scheduled_counts(p_company, p_actor, p_mutation, p_lock);
  if p_mutation->>'action' not in ('count.record','count.review') then return context; end if;
  select l.* into line from public.cycle_count_lines l join public.cycle_counts c on (c.company_id, c.id) = (l.company_id, l.count_id)
    where (l.company_id, l.id) = (p_company, (p_mutation->>'line_id')::uuid) and c.schedule_id is not null;
  if not found then return context; end if;
  if p_mutation->>'action' = 'count.record' then
    if p_mutation->>'counted_kg' is null then raise exception 'Weigh the bundle for this scheduled count' using errcode = '23514'; end if;
    select role into actor_role from public.app_users where (company_id, id) = (p_company, p_actor);
    if line.status = 'recount' and actor_role not in ('owner','admin','factory_manager') then
      raise exception 'An independent supervisor must record the scheduled recount' using errcode = '42501';
    end if;
  elsif p_mutation->>'decision' = 'adjust' then
    select * into recount from public.cycle_count_observations where (company_id, line_id) = (p_company, line.id) order by round desc limit 1;
    select * into round_one from public.cycle_count_observations where (company_id, line_id, round) = (p_company, line.id, recount.round - 1);
    if recount.counted_kg is null or round_one.counted_kg is null
      or abs(recount.counted_kg - round_one.counted_kg) > greatest(round_one.counted_kg * 0.005, 0.5) then
      raise exception 'The scheduled count and independent recount weights must agree before adjustment' using errcode = '23514';
    end if;
  end if;
  return context;
end;
$$;

create function private.fs_open_blind_cycle_line(p_company uuid, p_count uuid) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select p_company = private.get_current_user_company_id() and exists (select 1 from public.cycle_counts c where (c.company_id, c.id) = (p_company, p_count)
    and c.blind and c.status = 'open');
$$;
revoke all on function private.fs_open_blind_cycle_line(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.fs_open_blind_cycle_line(uuid, uuid) to authenticated;
alter policy assurance_tenant_read on public.cycle_count_lines using (
  company_id = private.get_current_user_company_id() and private.get_current_user_dealer_id() is null
  and private.assurance_read_allowed(private.get_current_user_role(), 'counts')
  and (private.get_current_user_role() in ('owner','admin','factory_manager','accounts')
    or not private.fs_open_blind_cycle_line(company_id, count_id))
);

create function public.get_cycle_count_programme(p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','factory_manager','inventory_manager']);
begin
  if p_page is null or p_page not between 1 and 100000 then raise exception 'Invalid schedule page' using errcode = '22023'; end if;
  return jsonb_build_object(
    'total', (select count(*) from private.fs_cycle_count_schedules where company_id = c),
    'schedules', (select coalesce(jsonb_agg(to_jsonb(x) order by x.next_due, x.location, x.id), '[]'::jsonb) from (
      select s.id, s.location, s.interval_days, s.next_due, s.enabled, s.last_result, r.id count_id, r.status count_status, r.schedule_reason
      from private.fs_cycle_count_schedules s left join lateral (
        select id, status, schedule_reason from public.cycle_counts where (company_id, schedule_id) = (s.company_id, s.id)
        order by scheduled_for desc, id desc limit 1
      ) r on true where s.company_id = c order by s.next_due, s.location, s.id limit 10 offset (p_page - 1) * 10
    ) x),
    'accuracy', (select coalesce(jsonb_agg(to_jsonb(a) order by a.month desc), '[]'::jsonb) from (
      select date_trunc('month', cc.scheduled_for::timestamp)::date as month, count(*) observed,
        count(*) filter (where o.counted_pieces = l.expected_pieces and abs(o.counted_kg - l.expected_kg) <= greatest(l.expected_kg * 0.005, 0.5)) matched
      from public.cycle_counts cc join public.cycle_count_lines l on (l.company_id, l.count_id) = (cc.company_id, cc.id)
      join public.cycle_count_observations o on (o.company_id, o.line_id, o.round) = (l.company_id, l.id, 1)
      where cc.company_id = c and cc.schedule_id is not null and cc.status = 'closed'
        and l.profile_stock_batch_id is not null and l.status not in ('accepted','not_counted','moved') and o.counted_kg is not null
      group by 1 order by 1 desc limit 12
    ) a)
  );
end;
$$;

alter function private.ap_job_execute(uuid, text, uuid) rename to ap_job_execute_before_cycle_counts;
create function private.ap_job_execute(p_company uuid, p_job text, p_run uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare opened integer := 0;
begin
  if p_job = 'connections.health' then opened := private.fs_run_due_cycle_counts(p_company, private.business_today()); end if;
  return private.ap_job_execute_before_cycle_counts(p_company, p_job, p_run) ||
    case when p_job = 'connections.health' then jsonb_build_object('cycle_counts_opened', opened) else '{}'::jsonb end;
end;
$$;

alter function private.fs_connection_issues(uuid) rename to fs_connection_issues_before_cycle_counts;
create function private.fs_connection_issues(p_company uuid) returns table(issue text, entity_type text, entity_id uuid)
language sql stable set search_path = pg_catalog as $$
  select * from private.fs_connection_issues_before_cycle_counts(p_company)
  union all
  select 'cycle_count_reconciliation_pending', 'cycle_count', c.id from public.cycle_counts c
  where c.company_id = p_company and c.schedule_id is not null and c.status = 'open'
    and exists (select 1 from public.cycle_count_lines l where (l.company_id, l.count_id) = (c.company_id, c.id)
      and l.status in ('difference','recount','moved','unlisted'));
$$;

revoke all on function private.fs_run_due_cycle_counts(uuid, date), private.assurance_context(uuid, uuid, jsonb, boolean),
  private.ap_job_execute(uuid, text, uuid), private.fs_connection_issues(uuid) from public, anon, authenticated, service_role;
revoke all on function public.save_cycle_count_schedule(text, integer, date, boolean), public.open_due_cycle_counts(),
  public.get_cycle_count_programme(integer) from public, anon, authenticated, service_role;
grant execute on function public.save_cycle_count_schedule(text, integer, date, boolean), public.open_due_cycle_counts(),
  public.get_cycle_count_programme(integer) to authenticated;

commit;
