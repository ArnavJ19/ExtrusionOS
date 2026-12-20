-- Phase 17 (§52): disaster recovery and business continuity.
--
-- What already existed and is kept (re-audited, see docs/final-development/12_DISASTER_RECOVERY_RUNBOOK.md):
--   * offline operator capture with a durable per-employee IndexedDB queue (AP-094), retry-safe by request ID
--     (public.offline_receipts records the ID with its effect in one transaction), conflicts the employee resolves;
--   * shared floor devices sign operators in by PIN or badge for 15 minutes (floor_operator_tokens);
--   * recovery reconciliation reads: offline conflicts, unrecorded events, hand-off discrepancies, inventory integrity;
--   * pre-deploy compatibility: scripts/check-migration-ledger.mjs and scripts/check-hosted-schema-contract.mjs.
--
-- What this migration adds:
--   1. public.continuity_backups: receipts of database and private-file backups (where, encrypted how, checksum, size).
--      No location credential is stored; an off-provider copy must be client-side encrypted (AES-256-GCM) and carry
--      its SHA-256.
--   2. public.continuity_drills: recovery drills with the measured data loss (RPO: failure moment minus the newest
--      record present after recovery) and downtime (RTO: recovery start to service restored), the checks run, and a
--      review by a second person. Both registers are append-only; only the one-time review can be added.
--   3. private.p17_signals: continuity signals derived from the registers and the live records, including a runtime
--      compatibility check of the functions the deployed application needs.
--   4. public.continuity_command for owner and admin.
--
-- The proposed objectives (RPO 15 minutes, RTO 2 hours) are not approved (D-45) and are reported as met only when a
-- passed database restore drill, confirmed by a second person, measured both within target.

begin;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Backup receipts.
-- ---------------------------------------------------------------------------------------------------------------
create table public.continuity_backups (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  kind text not null check (kind in ('database', 'files')),
  taken_at timestamptz not null,
  location_label text not null check (length(btrim(location_label)) between 3 and 200
    and location_label !~* '://[^/[:space:]]*@' and location_label !~* '(key|token|secret|password|sig)='),
  off_provider boolean not null,
  encryption text not null check (encryption in ('aes-256-gcm', 'provider_managed')),
  sha256 text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint check (size_bytes is null or size_bytes > 0),
  object_count integer check (object_count is null or object_count >= 0),
  tool text check (tool is null or length(tool) between 2 and 80),
  note text check (note is null or length(note) <= 1000),
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default now(),
  constraint continuity_backups_off_provider_check check (not off_provider or (encryption = 'aes-256-gcm' and sha256 is not null))
);
create index continuity_backups_company_kind_idx on public.continuity_backups (company_id, kind, taken_at desc);
create index continuity_backups_recorded_by_idx on public.continuity_backups (recorded_by);

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Recovery drills.
-- ---------------------------------------------------------------------------------------------------------------
create table public.continuity_drills (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  kind text not null check (kind in ('database_restore', 'files_restore', 'deployment_rollback', 'manual_factory', 'offline_outage')),
  backup_id uuid references public.continuity_backups(id),
  failure_at timestamptz not null,
  recovered_data_at timestamptz,
  started_at timestamptz not null,
  finished_at timestamptz not null,
  rpo_minutes numeric generated always as
    (case when recovered_data_at is null then null else round((extract(epoch from (failure_at - recovered_data_at)) / 60)::numeric, 1) end) stored,
  rto_minutes numeric generated always as (round((extract(epoch from (finished_at - started_at)) / 60)::numeric, 1)) stored,
  outcome text not null check (outcome in ('passed', 'partial', 'failed')),
  checks jsonb not null check (jsonb_typeof(checks) = 'array' and jsonb_array_length(checks) between 1 and 30),
  notes text check (notes is null or length(notes) <= 2000),
  recorded_by uuid not null references public.app_users(id),
  recorded_at timestamptz not null default now(),
  reviewed_by uuid references public.app_users(id),
  reviewed_at timestamptz,
  review_decision text check (review_decision is null or review_decision in ('confirmed', 'disputed')),
  review_note text check (review_note is null or length(btrim(review_note)) between 10 and 1000),
  constraint continuity_drills_order_check check (failure_at <= started_at and started_at <= finished_at),
  constraint continuity_drills_restore_check check (kind not in ('database_restore', 'files_restore')
    or (backup_id is not null and recovered_data_at is not null and recovered_data_at <= failure_at)),
  constraint continuity_drills_review_check check ((reviewed_at is null) = (reviewed_by is null)
    and (reviewed_at is null) = (review_decision is null) and (reviewed_at is null) = (review_note is null)),
  constraint continuity_drills_reviewer_check check (reviewed_by is null or reviewed_by <> recorded_by)
);
create index continuity_drills_company_kind_idx on public.continuity_drills (company_id, kind, finished_at desc);
create index continuity_drills_backup_idx on public.continuity_drills (backup_id);
create index continuity_drills_recorded_by_idx on public.continuity_drills (recorded_by);
create index continuity_drills_reviewed_by_idx on public.continuity_drills (reviewed_by);

-- Append-only: a receipt or a drill is never edited or deleted; a drill gains its one review.
create function private.p17_keep_continuity_record() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if tg_op = 'DELETE' then raise exception 'Continuity records are kept; record a correction instead' using errcode = '42501'; end if;
  if tg_table_name = 'continuity_drills' and to_jsonb(old) ->> 'reviewed_at' is null and to_jsonb(new) ->> 'reviewed_at' is not null
    -- rpo_minutes and rto_minutes are generated from the compared columns (and not yet computed in a BEFORE trigger).
    and (to_jsonb(new) - array['reviewed_by', 'reviewed_at', 'review_decision', 'review_note', 'rpo_minutes', 'rto_minutes'])
      = (to_jsonb(old) - array['reviewed_by', 'reviewed_at', 'review_decision', 'review_note', 'rpo_minutes', 'rto_minutes']) then
    return new;
  end if;
  raise exception 'Continuity records are kept; record a correction instead' using errcode = '42501';
end $$;
create trigger p17_keep_record before update or delete on public.continuity_backups
  for each row execute function private.p17_keep_continuity_record();
create trigger p17_keep_record before update or delete on public.continuity_drills
  for each row execute function private.p17_keep_continuity_record();
create trigger p17_audit_history after insert or update on public.continuity_backups
  for each row execute function private.audit_row_change('continuity');
create trigger p17_audit_history after insert or update on public.continuity_drills
  for each row execute function private.audit_row_change('continuity');

alter table public.continuity_backups enable row level security;
alter table public.continuity_drills enable row level security;
create policy continuity_backups_read on public.continuity_backups for select to authenticated
  using (company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_role()) in ('owner', 'admin'));
create policy continuity_drills_read on public.continuity_drills for select to authenticated
  using (company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_role()) in ('owner', 'admin'));
revoke all on public.continuity_backups, public.continuity_drills from anon, authenticated;
grant select on public.continuity_backups, public.continuity_drills to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Objectives, thresholds and signals.
-- ---------------------------------------------------------------------------------------------------------------
create function private.p17_objectives() returns jsonb language sql immutable set search_path = pg_catalog as $$
  select jsonb_build_object('rpo_minutes', 15, 'rto_minutes', 120, 'status', 'proposed')
$$;

create function private.p17_thresholds() returns jsonb language sql immutable set search_path = pg_catalog as $$
  select jsonb_build_object(
    'database_backup_ok_hours', 26, 'database_backup_warn_hours', 72,
    'files_backup_ok_hours', 192, 'files_backup_warn_hours', 384,
    'database_drill_days', 90, 'files_drill_days', 180, 'rollback_drill_days', 180, 'manual_drill_days', 365, 'outage_drill_days', 365,
    'objectives_drill_days', 180, 'offline_conflicts_fail', 10, 'shared_session_hours', 12)
$$;

create function private.p17_meets_objectives(d public.continuity_drills) returns boolean
language sql stable set search_path = pg_catalog as $$
  select coalesce(d.kind = 'database_restore' and d.outcome = 'passed' and d.review_decision = 'confirmed' and d.rpo_minutes is not null
    and d.rpo_minutes <= (private.p17_objectives() ->> 'rpo_minutes')::numeric and d.rto_minutes <= (private.p17_objectives() ->> 'rto_minutes')::numeric, false)
$$;

create function private.p17_signals(p_company uuid, p_required text[] default null)
returns table (signal_key text, label text, state text, value numeric, detail text, href text)
language plpgsql stable security definer set search_path = public, private, pg_catalog as $$
declare t jsonb := private.p17_thresholds(); v numeric; v_n integer; v_at timestamptz; d public.continuity_drills%rowtype; v_kind text; v_days integer;
  v_missing text[];
begin
  -- Objectives: demonstrated only by a confirmed, passed database restore within target and recent enough.
  select * into d from continuity_drills x where x.company_id = p_company and private.p17_meets_objectives(x)
    and x.finished_at >= now() - make_interval(days => (t ->> 'objectives_drill_days')::integer) order by x.finished_at desc limit 1;
  signal_key := 'objectives'; label := 'Recovery objectives demonstrated'; href := '/settings/continuity/drills?kind=database_restore';
  if found then state := 'ok'; value := d.rto_minutes; detail := format('Restore drill on %s: data loss %s min, back in %s min (objectives still proposed, D-45)',
      to_char(d.finished_at at time zone 'Asia/Kolkata', 'DD Mon YYYY'), d.rpo_minutes, d.rto_minutes);
  else state := 'fail'; value := null; detail := 'Not demonstrated: no confirmed restore drill has measured RPO 15 min and RTO 2 h'; end if;
  return next;

  -- Off-provider backups, by kind.
  foreach v_kind in array array['database', 'files'] loop
    select max(b.taken_at) into v_at from continuity_backups b where b.company_id = p_company and b.kind = v_kind and b.off_provider;
    signal_key := v_kind || '_backup'; href := '/settings/continuity/backups?kind=' || v_kind;
    label := case v_kind when 'database' then 'Encrypted off-provider database backup' else 'Encrypted off-provider private-file backup' end;
    if v_at is null then state := 'fail'; value := null; detail := 'None recorded';
    else
      value := round((extract(epoch from (now() - v_at)) / 3600)::numeric, 1);
      state := case when value <= (t ->> (v_kind || '_backup_ok_hours'))::numeric then 'ok'
        when value <= (t ->> (v_kind || '_backup_warn_hours'))::numeric then 'warn' else 'fail' end;
      detail := format('Last copy %s hours ago', value);
    end if;
    return next;
  end loop;

  -- Drills, by kind: the latest one a second person reviewed.
  foreach v_kind in array array['database_restore', 'files_restore', 'deployment_rollback', 'manual_factory', 'offline_outage'] loop
    v_days := (t ->> case v_kind when 'database_restore' then 'database_drill_days' when 'files_restore' then 'files_drill_days'
      when 'deployment_rollback' then 'rollback_drill_days' when 'manual_factory' then 'manual_drill_days' else 'outage_drill_days' end)::integer;
    select * into d from continuity_drills x where x.company_id = p_company and x.kind = v_kind and x.reviewed_at is not null
      order by x.finished_at desc limit 1;
    signal_key := case v_kind when 'database_restore' then 'database_restore_drill' when 'files_restore' then 'files_restore_drill'
      when 'deployment_rollback' then 'rollback_drill' when 'manual_factory' then 'manual_factory_drill' else 'offline_outage_drill' end;
    label := case v_kind when 'database_restore' then 'Database restore drill' when 'files_restore' then 'Private-file restore drill'
      when 'deployment_rollback' then 'Deployment rollback drill' when 'manual_factory' then 'Manual factory recovery drill' else 'Floor network outage drill' end;
    href := '/settings/continuity/drills?kind=' || v_kind;
    if not found then state := 'fail'; value := null; detail := 'Never run and reviewed';
    else
      value := floor(extract(epoch from (now() - d.finished_at)) / 86400);
      state := case when d.outcome <> 'passed' or d.review_decision <> 'confirmed' then 'fail' when value > v_days then 'warn' else 'ok' end;
      detail := format('Last %s, %s, %s days ago', d.outcome, case d.review_decision when 'confirmed' then 'confirmed' else 'disputed' end, value);
    end if;
    return next;
  end loop;

  select count(*) into v_n from continuity_drills x where x.company_id = p_company and x.reviewed_at is null;
  signal_key := 'drills_unreviewed'; label := 'Drills waiting for a second person'; value := v_n; href := '/settings/continuity/drills';
  state := case when v_n > 0 then 'warn' else 'ok' end; detail := format('%s drill(s) not yet confirmed or disputed', v_n); return next;

  -- Recovery reconciliation after an outage: offline entries the server refused.
  select count(*) into v_n from offline_receipts r where r.company_id = p_company and r.state = 'conflict' and r.resolved_at is null;
  signal_key := 'offline_conflicts'; label := 'Offline entries waiting for a decision'; value := v_n; href := '/settings/system-health';
  state := case when v_n >= (t ->> 'offline_conflicts_fail')::integer then 'fail' when v_n > 0 then 'warn' else 'ok' end;
  detail := format('%s entries queued during an outage were refused and need the employee''s decision', v_n); return next;

  -- Shared devices: an operator sign-in is renewed by use for 15 minutes; one kept alive for a whole day suggests
  -- an unattended station that another person could use.
  select count(*) into v_n from floor_operator_tokens f where f.company_id = p_company and f.ended_at is null and f.expires_at > now()
    and f.issued_at < now() - make_interval(hours => (t ->> 'shared_session_hours')::integer);
  signal_key := 'shared_device_sessions'; label := 'Floor sign-ins open for over 12 hours'; value := v_n; href := null;
  state := case when v_n > 0 then 'warn' else 'ok' end; detail := format('%s operator sign-in(s) on shared stations kept alive for over 12 hours', v_n); return next;

  -- Compatibility: functions the deployed application calls that this database does not have.
  signal_key := 'schema_compatibility'; label := 'Database has every function the application calls'; href := '/settings/continuity';
  if p_required is null or cardinality(p_required) = 0 then state := 'unknown'; value := null; detail := 'Not checked';
  else
    select coalesce(array_agg(r order by r), '{}') into v_missing from unnest(p_required) r
      where not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = r);
    value := cardinality(v_missing); state := case when value = 0 then 'ok' else 'fail' end;
    detail := case when value = 0 then format('All %s checked functions exist', cardinality(p_required))
      else format('Missing: %s', array_to_string(v_missing[1:10], ', ')) end;
  end if;
  return next;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Command.
-- ---------------------------------------------------------------------------------------------------------------
create function private.p17_drill_json(d public.continuity_drills) returns jsonb
language sql stable security definer set search_path = public, private, pg_catalog as $$
  select jsonb_build_object('id', d.id, 'kind', d.kind, 'backup_id', d.backup_id, 'failure_at', d.failure_at, 'recovered_data_at', d.recovered_data_at,
    'started_at', d.started_at, 'finished_at', d.finished_at, 'rpo_minutes', d.rpo_minutes, 'rto_minutes', d.rto_minutes, 'outcome', d.outcome,
    'checks', d.checks, 'notes', d.notes, 'recorded_at', d.recorded_at, 'recorded_by_id', d.recorded_by,
    'recorded_by', (select u.full_name from app_users u where u.id = d.recorded_by),
    'reviewed_at', d.reviewed_at, 'reviewed_by', (select u.full_name from app_users u where u.id = d.reviewed_by),
    'review_decision', d.review_decision, 'review_note', d.review_note, 'meets_objectives', private.p17_meets_objectives(d))
$$;

create function public.continuity_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare a jsonb; p jsonb := coalesce(p_payload, '{}'::jsonb); v_company uuid; v_actor uuid;
  v_page integer := greatest(1, least(1000, coalesce(nullif(p ->> 'page', '')::integer, 1))); v_kind text := nullif(p ->> 'kind', '');
  -- Lists: search, order and a larger page only for choosing a backup in a drill (at most 50).
  v_limit integer := greatest(1, least(50, coalesce(nullif(p ->> 'limit', '')::integer, 10)));
  v_sort text := coalesce(nullif(p ->> 'sort', ''), 'newest');
  v_search text := nullif(left(btrim(coalesce(p ->> 'search', '')), 80), '');
  v_like text := '%' || replace(replace(replace(coalesce(nullif(left(btrim(coalesce(p ->> 'search', '')), 80), ''), ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_rows jsonb; v_total integer; v_required text[]; b public.continuity_backups%rowtype; d public.continuity_drills%rowtype;
  v_checks jsonb; v_check jsonb; v_demo uuid;
begin
  a := private.olo_actor(array['owner', 'admin']);
  v_company := (a ->> 'company')::uuid; v_actor := (a ->> 'actor')::uuid;

  if p_command = 'status' then
    if p ? 'required_functions' then
      if jsonb_typeof(p -> 'required_functions') <> 'array' or jsonb_array_length(p -> 'required_functions') > 300 then
        raise exception 'required_functions must be a list of at most 300 names' using errcode = '22023';
      end if;
      select coalesce(array_agg(x), '{}') into v_required from jsonb_array_elements_text(p -> 'required_functions') x;
      if exists (select 1 from unnest(v_required) r where r !~ '^[a-z_][a-z0-9_]{0,62}$') then
        raise exception 'Invalid function name' using errcode = '22023';
      end if;
    end if;
    select x.id into v_demo from continuity_drills x where x.company_id = v_company and private.p17_meets_objectives(x)
      and x.finished_at >= now() - make_interval(days => (private.p17_thresholds() ->> 'objectives_drill_days')::integer) order by x.finished_at desc limit 1;
    return jsonb_build_object(
      'objectives', private.p17_objectives() || jsonb_build_object('demonstrated', v_demo is not null, 'demonstrated_by', v_demo),
      'signals', coalesce((select jsonb_agg(jsonb_build_object('key', s.signal_key, 'label', s.label, 'state', s.state, 'value', s.value,
        'detail', s.detail, 'href', s.href)) from private.p17_signals(v_company, v_required) s), '[]'::jsonb),
      'compatibility', jsonb_build_object('checked', coalesce(cardinality(v_required), 0),
        'missing', coalesce((select jsonb_agg(r order by r) from unnest(v_required) r
          where not exists (select 1 from pg_proc x where x.pronamespace = 'public'::regnamespace and x.proname = r)), '[]'::jsonb)),
      'read_at', now());

  elsif p_command = 'backups' then
    if v_kind is not null and v_kind not in ('database', 'files') then raise exception 'Unknown backup kind %', v_kind using errcode = '22023'; end if;
    if v_sort not in ('newest', 'oldest', 'largest') then raise exception 'Unknown sort %', v_sort using errcode = '22023'; end if;
    select count(*) into v_total from continuity_backups x where x.company_id = v_company and (v_kind is null or x.kind = v_kind)
      and (v_search is null or x.location_label ilike v_like or x.tool ilike v_like or x.note ilike v_like or x.sha256 ilike v_like);
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'kind', x.kind, 'taken_at', x.taken_at, 'location_label', x.location_label,
        'off_provider', x.off_provider, 'encryption', x.encryption, 'sha256', x.sha256, 'size_bytes', x.size_bytes, 'object_count', x.object_count,
        'tool', x.tool, 'note', x.note, 'recorded_at', x.recorded_at, 'recorded_by', (select u.full_name from app_users u where u.id = x.recorded_by))
        order by x.rank), '[]'::jsonb) into v_rows
      from (select x.*, row_number() over (order by case when v_sort = 'largest' then x.size_bytes end desc nulls last,
          case when v_sort = 'oldest' then x.taken_at end asc, x.taken_at desc, x.id) rank
        from continuity_backups x where x.company_id = v_company and (v_kind is null or x.kind = v_kind)
        and (v_search is null or x.location_label ilike v_like or x.tool ilike v_like or x.note ilike v_like or x.sha256 ilike v_like)
        order by rank limit v_limit offset (v_page - 1) * v_limit) x;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'read_at', now());

  elsif p_command = 'drills' then
    if v_kind is not null and v_kind not in ('database_restore', 'files_restore', 'deployment_rollback', 'manual_factory', 'offline_outage') then
      raise exception 'Unknown drill kind %', v_kind using errcode = '22023';
    end if;
    if v_sort not in ('newest', 'oldest', 'slowest') then raise exception 'Unknown sort %', v_sort using errcode = '22023'; end if;
    select count(*) into v_total from continuity_drills x where x.company_id = v_company and (v_kind is null or x.kind = v_kind)
      and (v_search is null or x.notes ilike v_like or x.review_note ilike v_like or x.checks::text ilike v_like);
    select coalesce(jsonb_agg(private.p17_drill_json(y.d) order by y.rank), '[]'::jsonb) into v_rows
      from (select x d, row_number() over (order by case when v_sort = 'slowest' then x.rto_minutes end desc nulls last,
          case when v_sort = 'oldest' then x.finished_at end asc, x.finished_at desc, x.id) rank
        from continuity_drills x where x.company_id = v_company and (v_kind is null or x.kind = v_kind)
        and (v_search is null or x.notes ilike v_like or x.review_note ilike v_like or x.checks::text ilike v_like)
        order by rank limit 10 offset (v_page - 1) * 10) y;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'read_at', now());

  elsif p_command = 'backup.record' then
    if coalesce(p ->> 'kind', '') not in ('database', 'files') then raise exception 'Choose database or files' using errcode = '22023'; end if;
    if nullif(p ->> 'taken_at', '') is null or (p ->> 'taken_at')::timestamptz > now() + interval '5 minutes' then
      raise exception 'The backup time cannot be in the future' using errcode = '22023';
    end if;
    if length(btrim(coalesce(p ->> 'location_label', ''))) < 3 or (p ->> 'location_label') ~* '://[^/[:space:]]*@|(key|token|secret|password|sig)=' then
      raise exception 'Name where the copy is kept, without credentials or a signed link' using errcode = '22023';
    end if;
    if coalesce(p ->> 'encryption', '') not in ('aes-256-gcm', 'provider_managed') then raise exception 'Unknown encryption' using errcode = '22023'; end if;
    if coalesce((p ->> 'off_provider')::boolean, false) and (p ->> 'encryption' <> 'aes-256-gcm' or coalesce(p ->> 'sha256', '') !~ '^[0-9a-f]{64}$') then
      raise exception 'An off-provider copy must be encrypted by the backup script and carry its SHA-256' using errcode = '22023';
    end if;
    insert into continuity_backups (company_id, kind, taken_at, location_label, off_provider, encryption, sha256, size_bytes, object_count, tool, note, recorded_by)
      values (v_company, p ->> 'kind', (p ->> 'taken_at')::timestamptz, btrim(p ->> 'location_label'), coalesce((p ->> 'off_provider')::boolean, false),
        p ->> 'encryption', nullif(p ->> 'sha256', ''), nullif(p ->> 'size_bytes', '')::bigint, nullif(p ->> 'object_count', '')::integer,
        nullif(btrim(coalesce(p ->> 'tool', '')), ''), nullif(left(btrim(coalesce(p ->> 'note', '')), 1000), ''), v_actor)
      returning * into b;
    return jsonb_build_object('id', b.id);

  elsif p_command = 'drill.record' then
    v_kind := coalesce(p ->> 'kind', '');
    if v_kind not in ('database_restore', 'files_restore', 'deployment_rollback', 'manual_factory', 'offline_outage') then
      raise exception 'Unknown drill kind' using errcode = '22023';
    end if;
    if nullif(p ->> 'finished_at', '') is null or (p ->> 'finished_at')::timestamptz > now() + interval '5 minutes' then
      raise exception 'Record a drill after it has finished' using errcode = '22023';
    end if;
    if (p ->> 'failure_at')::timestamptz > (p ->> 'started_at')::timestamptz or (p ->> 'started_at')::timestamptz > (p ->> 'finished_at')::timestamptz then
      raise exception 'The failure comes before recovery starts, and recovery starts before it finishes' using errcode = '22023';
    end if;
    if v_kind in ('database_restore', 'files_restore') then
      select * into b from continuity_backups x where x.id = nullif(p ->> 'backup_id', '')::uuid and x.company_id = v_company;
      if not found then raise exception 'Choose the backup that was restored' using errcode = '22023'; end if;
      if b.kind <> (case v_kind when 'database_restore' then 'database' else 'files' end) then
        raise exception 'A % drill restores a % backup', replace(v_kind, '_', ' '), (case v_kind when 'database_restore' then 'database' else 'files' end) using errcode = '22023';
      end if;
      if nullif(p ->> 'recovered_data_at', '') is null then raise exception 'Record the time of the newest record present after the restore' using errcode = '22023'; end if;
      if (p ->> 'recovered_data_at')::timestamptz > (p ->> 'failure_at')::timestamptz then
        raise exception 'The restored data cannot be newer than the failure' using errcode = '22023';
      end if;
    elsif nullif(p ->> 'backup_id', '') is not null then
      raise exception 'Only a restore drill names a backup' using errcode = '22023';
    end if;
    v_checks := p -> 'checks';
    if v_checks is null or jsonb_typeof(v_checks) <> 'array' or jsonb_array_length(v_checks) not between 1 and 30 then
      raise exception 'Record between 1 and 30 checks' using errcode = '22023';
    end if;
    for v_check in select * from jsonb_array_elements(v_checks) loop
      if jsonb_typeof(v_check) <> 'object' or (v_check - array['name', 'passed']) <> '{}'::jsonb or jsonb_typeof(v_check -> 'passed') <> 'boolean'
        or length(btrim(coalesce(v_check ->> 'name', ''))) not between 3 and 120 then
        raise exception 'Each check needs a name and whether it passed' using errcode = '22023';
      end if;
    end loop;
    if coalesce(p ->> 'outcome', '') not in ('passed', 'partial', 'failed') then raise exception 'Unknown outcome' using errcode = '22023'; end if;
    if p ->> 'outcome' = 'passed' and exists (select 1 from jsonb_array_elements(v_checks) c where not (c ->> 'passed')::boolean) then
      raise exception 'A drill with a failed check cannot be recorded as passed' using errcode = '22023';
    end if;
    insert into continuity_drills (company_id, kind, backup_id, failure_at, recovered_data_at, started_at, finished_at, outcome, checks, notes, recorded_by)
      values (v_company, v_kind, case when v_kind in ('database_restore', 'files_restore') then b.id end, (p ->> 'failure_at')::timestamptz,
        case when v_kind in ('database_restore', 'files_restore') then (p ->> 'recovered_data_at')::timestamptz end,
        (p ->> 'started_at')::timestamptz, (p ->> 'finished_at')::timestamptz, p ->> 'outcome',
        (select jsonb_agg(jsonb_build_object('name', btrim(c ->> 'name'), 'passed', (c ->> 'passed')::boolean)) from jsonb_array_elements(v_checks) c),
        nullif(left(btrim(coalesce(p ->> 'notes', '')), 2000), ''), v_actor)
      returning * into d;
    return private.p17_drill_json(d);

  elsif p_command = 'drill.review' then
    select * into d from continuity_drills x where x.id = nullif(p ->> 'id', '')::uuid and x.company_id = v_company for update;
    if not found then raise exception 'This drill is not available' using errcode = '22023'; end if;
    if d.reviewed_at is not null then raise exception 'This drill has already been reviewed' using errcode = '22023'; end if;
    if d.recorded_by = v_actor then raise exception 'A second person reviews the drill, not the one who recorded it' using errcode = '22023'; end if;
    if coalesce(p ->> 'decision', '') not in ('confirmed', 'disputed') then raise exception 'Confirm or dispute the drill' using errcode = '22023'; end if;
    if length(btrim(coalesce(p ->> 'note', ''))) < 10 then raise exception 'Say what you checked (at least 10 characters)' using errcode = '22023'; end if;
    update continuity_drills set reviewed_by = v_actor, reviewed_at = now(), review_decision = p ->> 'decision', review_note = left(btrim(p ->> 'note'), 1000)
      where id = d.id returning * into d;
    return private.p17_drill_json(d);
  end if;
  raise exception 'Unknown continuity command' using errcode = '22023';
end $$;

revoke all on function private.p17_keep_continuity_record() from public, anon, authenticated;
revoke all on function private.p17_objectives() from public, anon, authenticated;
revoke all on function private.p17_thresholds() from public, anon, authenticated;
revoke all on function private.p17_meets_objectives(public.continuity_drills) from public, anon, authenticated;
revoke all on function private.p17_signals(uuid, text[]) from public, anon, authenticated;
revoke all on function private.p17_drill_json(public.continuity_drills) from public, anon, authenticated;
revoke all on function public.continuity_command(text, jsonb) from public, anon;
grant execute on function public.continuity_command(text, jsonb) to authenticated;

commit;
