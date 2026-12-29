-- FS-45: the office computer's nightly backup, its Google Drive copy and the owner's weekly pen drive copy.
--
-- The scripts in scripts/dr/office run on an office Windows computer. After each verified copy they record the
-- receipt here over the database connection, so nobody has to type a checksum. This migration:
--   1. says where a copy is kept (medium) and whether a person or the office computer recorded it;
--   2. adds private.record_office_backup, callable only over the database connection;
--   3. sets the recovery objectives the owner approved on 28 Dec 2026: at most one day of data, back the same working day;
--   4. adds the weekly pen drive check to the continuity page;
--   5. adds a morning job that reminds the owner each week and warns owner and admin when a night was missed.
begin;
set local lock_timeout = '10s';

-- 1. Where a copy is kept and who recorded it. Existing receipts were all recorded by a person.
alter table public.continuity_backups
  add column medium text not null default 'other' check (medium in ('cloud_folder', 'removable', 'other')),
  add column recorded_via text not null default 'person' check (recorded_via in ('person', 'office_computer')),
  alter column recorded_by drop not null,
  add constraint continuity_backups_recorder_check check (recorded_via = 'office_computer' or recorded_by is not null);
create unique index continuity_backups_office_once_idx on public.continuity_backups (company_id, kind, medium, sha256)
  where recorded_via = 'office_computer';

-- 2. The office computer records its own receipt. The same copy recorded twice returns the first receipt.
create function private.record_office_backup(p jsonb) returns uuid
language plpgsql security invoker set search_path = pg_catalog as $$
declare v_company uuid; v_id uuid;
begin
  if jsonb_typeof(p) is distinct from 'object'
    or p - array['kind', 'taken_at', 'location_label', 'medium', 'sha256', 'size_bytes', 'object_count', 'tool'] <> '{}'::jsonb then
    raise exception 'Unknown backup receipt' using errcode = '22023';
  end if;
  if coalesce(p ->> 'medium', '') not in ('cloud_folder', 'removable') then raise exception 'Say where the copy is kept' using errcode = '22023'; end if;
  if (p ->> 'taken_at')::timestamptz is null or (p ->> 'taken_at')::timestamptz > now() + interval '5 minutes' then
    raise exception 'The backup time cannot be in the future' using errcode = '22023';
  end if;
  select id into strict v_company from public.companies order by created_at limit 1; -- single-company deployment (Omalco)
  insert into public.continuity_backups (company_id, kind, taken_at, location_label, off_provider, encryption, sha256, size_bytes, object_count, tool, medium, recorded_via)
    values (v_company, p ->> 'kind', (p ->> 'taken_at')::timestamptz, btrim(p ->> 'location_label'), true, 'aes-256-gcm', p ->> 'sha256',
      (p ->> 'size_bytes')::bigint, (p ->> 'object_count')::integer, p ->> 'tool', p ->> 'medium', 'office_computer')
    on conflict (company_id, kind, medium, sha256) where recorded_via = 'office_computer' do nothing
    returning id into v_id;
  if v_id is null then
    select id into strict v_id from public.continuity_backups
      where company_id = v_company and kind = p ->> 'kind' and medium = p ->> 'medium' and sha256 = p ->> 'sha256' and recorded_via = 'office_computer';
  end if;
  return v_id;
end $$;
revoke all on function private.record_office_backup(jsonb) from public, anon, authenticated, service_role;

-- 3. Objectives approved by the owner, and the limits for the two office copies.
create or replace function private.p17_objectives() returns jsonb language sql immutable set search_path = pg_catalog as $$
  select jsonb_build_object('rpo_minutes', 1440, 'rto_minutes', 480, 'status', 'approved')
$$;

create or replace function private.p17_thresholds() returns jsonb language sql immutable set search_path = pg_catalog as $$
  select jsonb_build_object(
    'database_backup_ok_hours', 26, 'database_backup_warn_hours', 72,
    'files_backup_ok_hours', 192, 'files_backup_warn_hours', 384,
    'removable_copy_ok_hours', 168, 'removable_copy_warn_hours', 336, 'missed_night_hours', 30,
    'database_drill_days', 90, 'files_drill_days', 180, 'rollback_drill_days', 180, 'manual_drill_days', 365, 'outage_drill_days', 365,
    'objectives_drill_days', 180, 'offline_conflicts_fail', 10, 'shared_session_hours', 12)
$$;

/* 4. The status page and the register show the new facts. The two functions are patched by exact text; line endings are
   normalised first because the hosted copies may hold Windows ones. A missing anchor stops the migration. */
do $patch$
declare v_def text; r record;
begin
  v_def := replace(pg_get_functiondef('private.p17_signals(uuid,text[])'::regprocedure), chr(13), '');
  for r in select * from (values
    ('(objectives still proposed, D-45)', '(objectives approved 28 Dec 2026)'),
    ('Not demonstrated: no confirmed restore drill has measured RPO 15 min and RTO 2 h', 'Not demonstrated: no confirmed restore drill has measured at most 1 day of data lost and the system back within 8 hours'),
    ('  -- Drills, by kind: the latest one a second person reviewed.', $new$  -- The owner's weekly copy on a pen drive or external disk, counted from when the copy was made.
  select max(b.recorded_at) into v_at from continuity_backups b where b.company_id = p_company and b.kind = 'database' and b.medium = 'removable';
  signal_key := 'removable_copy'; label := 'Weekly pen drive copy'; href := '/settings/continuity/weekly';
  if v_at is null then state := 'fail'; value := null; detail := 'None recorded';
  else
    value := round((extract(epoch from (now() - v_at)) / 3600)::numeric, 1);
    state := case when value <= (t ->> 'removable_copy_ok_hours')::numeric then 'ok' when value <= (t ->> 'removable_copy_warn_hours')::numeric then 'warn' else 'fail' end;
    detail := format('Last copy %s day(s) ago', floor(value / 24));
  end if;
  return next;

  -- Drills, by kind: the latest one a second person reviewed.$new$)) v(old, new)
  loop
    if (length(v_def) - length(replace(v_def, r.old, ''))) <> length(r.old) then raise exception 'p17_signals: anchor not found once: %', left(r.old, 60); end if;
    v_def := replace(v_def, r.old, r.new);
  end loop;
  execute v_def;

  v_def := replace(pg_get_functiondef('public.continuity_command(text,jsonb)'::regprocedure), chr(13), '');
  for r in select * from (values
    ($a$'tool', x.tool, 'note', x.note,$a$, $b$'tool', x.tool, 'note', x.note, 'medium', x.medium, 'recorded_via', x.recorded_via,$b$),
    ($a$if coalesce(p ->> 'encryption', '') not in ('aes-256-gcm', 'provider_managed') then$a$,
     $b$if coalesce(p ->> 'medium', 'other') not in ('cloud_folder', 'removable', 'other') then raise exception 'Unknown place' using errcode = '22023'; end if;
    if coalesce(p ->> 'encryption', '') not in ('aes-256-gcm', 'provider_managed') then$b$),
    ($a$size_bytes, object_count, tool, note, recorded_by)$a$, $b$size_bytes, object_count, tool, note, recorded_by, medium)$b$),
    ($a$nullif(left(btrim(coalesce(p ->> 'note', '')), 1000), ''), v_actor)$a$,
     $b$nullif(left(btrim(coalesce(p ->> 'note', '')), 1000), ''), v_actor, coalesce(p ->> 'medium', 'other'))$b$)) v(old, new)
  loop
    if (length(v_def) - length(replace(v_def, r.old, ''))) <> length(r.old) then raise exception 'continuity_command: anchor not found once: %', left(r.old, 60); end if;
    v_def := replace(v_def, r.old, r.new);
  end loop;
  execute v_def;
end $patch$;

-- 5. A new copy closes the reminder it answers.
create function private.backup_copy_recorded() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.kind = 'database' and new.medium = 'removable' then perform private.fsf_resolve_notifications(new.company_id, 'backup-weekly'); end if;
  if new.kind = 'database' and new.medium = 'cloud_folder' then
    perform private.fsf_resolve_notifications(new.company_id, 'backup-missed');
    perform private.fsf_resolve_notifications(new.company_id, 'backup-setup');
  end if;
  return null;
end $$;
revoke all on function private.backup_copy_recorded() from public, anon, authenticated;
create trigger fs45_close_reminder after insert on public.continuity_backups for each row execute function private.backup_copy_recorded();

create function private.backup_watch(p_company uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare t jsonb := private.p17_thresholds(); v_day date := private.business_today(); v_week date; v_night timestamptz; v_pen timestamptz; v_alerts integer := 0; v_hours numeric;
begin
  v_week := v_day - (extract(isodow from v_day)::integer - 1);
  select max(b.taken_at) filter (where b.medium = 'cloud_folder'), max(b.recorded_at) filter (where b.medium = 'removable') into v_night, v_pen
    from public.continuity_backups b where b.company_id = p_company and b.kind = 'database';

  if v_night is null then
    if not exists (select 1 from public.notifications n where n.company_id = p_company and n.condition_key like 'backup-setup:' || v_week || ':%') then
      perform private.fsf_resolve_notifications(p_company, 'backup-setup');
      v_alerts := v_alerts + private.fsf_notify(p_company, array['owner'], null, 'backup_missed', 'critical', 'The nightly backup is not set up',
        'No nightly backup has been recorded. Set it up on the office computer.', '/settings/continuity/weekly', 'continuity_backup', null, 'backup-setup:' || v_week, null);
    end if;
  else
    v_hours := extract(epoch from (now() - v_night)) / 3600;
    if v_hours > (t ->> 'missed_night_hours')::numeric
      and not exists (select 1 from public.notifications n where n.company_id = p_company and n.condition_key like 'backup-missed:' || v_day || ':%') then
      perform private.fsf_resolve_notifications(p_company, 'backup-missed');
      v_alerts := v_alerts + private.fsf_notify(p_company, array['owner', 'admin'], null, 'backup_missed',
        case when v_hours > (t ->> 'database_backup_warn_hours')::numeric then 'critical' else 'warning' end, 'Last night''s backup is missing',
        format('The newest backup is from %s. Check that the office computer is on, signed in and connected.', to_char(v_night at time zone 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM')),
        '/settings/continuity/backups?kind=database', 'continuity_backup', null, 'backup-missed:' || v_day, null);
    end if;
    -- The pen drive copy is asked for once there is a backup to copy: weekly, until it is made.
    if (v_pen is null or v_pen < now() - make_interval(hours => (t ->> 'removable_copy_ok_hours')::integer - 12))
      and not exists (select 1 from public.notifications n where n.company_id = p_company and n.condition_key like 'backup-weekly:' || v_week || ':%') then
      perform private.fsf_resolve_notifications(p_company, 'backup-weekly');
      v_alerts := v_alerts + private.fsf_notify(p_company, array['owner'], null, 'backup_due', 'warning', 'Copy this week''s backup to the pen drive',
        case when v_pen is null then 'No pen drive copy has been recorded yet.' else format('The last pen drive copy was made on %s.', to_char(v_pen at time zone 'Asia/Kolkata', 'DD Mon YYYY')) end
          || ' Plug the pen drive into the office computer and open "Copy backup to pen drive".', '/settings/continuity/weekly', 'continuity_backup', null, 'backup-weekly:' || v_week, null);
    end if;
  end if;
  return jsonb_build_object('examined', 2, 'proposals', 0, 'alerts', v_alerts, 'details', jsonb_build_object('newest_backup', v_night, 'last_pen_drive_copy', v_pen));
end $$;

alter function private.ap_job_registry() rename to ap_job_registry_before_backup;
do $$
declare v_result text := (select pg_get_function_result('private.ap_job_registry_before_backup()'::regprocedure));
begin
  execute format($f$create function private.ap_job_registry() returns %s language sql immutable set search_path = pg_catalog as $b$ select * from private.ap_job_registry_before_backup()
    union all values('backup.watch','morning','Backup check and weekly reminder','Warns when last night''s backup is missing and reminds the owner each week to copy it to a pen drive.') $b$ $f$, v_result);
end $$;
alter function private.ap_job_execute(uuid, text, uuid) rename to ap_job_execute_before_backup;
create function private.ap_job_execute(p_company uuid, p_job text, p_run uuid) returns jsonb
language plpgsql security definer set search_path = public, private, pg_catalog as $$
begin
  if p_job = 'backup.watch' then return private.backup_watch(p_company); end if;
  return private.ap_job_execute_before_backup(p_company, p_job, p_run);
end $$;
revoke all on function private.backup_watch(uuid), private.ap_job_registry(), private.ap_job_execute(uuid, text, uuid) from public, anon, authenticated;

commit;
