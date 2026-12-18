-- Phase 16 (§49–51): performance, reliability and observability.
--
-- Measured on hosted (pg_stat_statements and the catalogue, 15 Dec 2026) before this migration:
--   * 711 of 1,002 row-level policies call the session helpers (get_current_user_company_id(), get_current_user_role(),
--     get_current_user_dealer_id(), is_owner_or_admin(), current_user_has_permission('…'), auth.uid()) bare. They are
--     security-definer SQL functions, so the planner cannot inline them and evaluates them once per row checked.
--     Wrapped in a scalar sub-select they become an init plan evaluated once per statement. The answer cannot change
--     within a statement, so the rewrite is behaviour-preserving (D-42).
--   * 951 foreign keys have no index on their referencing columns; 395 of them point at business records (orders,
--     customers, production jobs, dies, profiles, invoices, dispatches …) and are used for joins and detail pages.
--     Those get an index. Foreign keys to companies (one row), app_users and auth.users (actor columns, rarely joined
--     or deleted) are left alone to keep write cost down (D-42).
--
-- Observability (§51): private.p16_health(company) derives ~20 actionable signals from the live records (scheduled
-- jobs, event and notification delivery, messaging, integrations, devices, offline conflicts, reconciliation,
-- inventory integrity, application errors, failed server transactions, database load, slow RPCs, open incidents).
-- Thresholds are in one place (private.p16_thresholds, D-43). public.operations_health_command reads them, the RPC
-- latency from pg_stat_statements when the extension is present, and keeps an operational incident register.
-- No derived projection is stored: every signal is recomputed from its source on read, so none can become a competing
-- source of truth.

begin;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Row-level policies: evaluate the session helpers once per statement.
-- ---------------------------------------------------------------------------------------------------------------
create function private.p16_initplan_pattern() returns text language sql immutable set search_path = pg_catalog as $$
  select '(?<![.\w])(?<!SELECT )((?:public\.|private\.)?(?:get_current_user_company_id|get_current_user_role|get_current_user_dealer_id|is_owner_or_admin)\(\)|(?:public\.|private\.)?current_user_has_permission\(''[^'']*''::text\)|auth\.uid\(\))'
$$;

do $$
declare r record; v_re text := private.p16_initplan_pattern(); v_qual text; v_check text; v_sql text; v_changed integer := 0;
begin
  for r in select p.schemaname, p.tablename, p.policyname, p.qual, p.with_check from pg_policies p
    where p.schemaname = 'public' and (coalesce(p.qual, '') ~ v_re or coalesce(p.with_check, '') ~ v_re)
  loop
    v_qual := case when r.qual ~ v_re then regexp_replace(r.qual, v_re, '(SELECT \1)', 'g') end;
    v_check := case when r.with_check ~ v_re then regexp_replace(r.with_check, v_re, '(SELECT \1)', 'g') end;
    v_sql := format('alter policy %I on %I.%I', r.policyname, r.schemaname, r.tablename)
      || case when v_qual is not null then format(' using (%s)', v_qual) else '' end
      || case when v_check is not null then format(' with check (%s)', v_check) else '' end;
    execute v_sql;
    v_changed := v_changed + 1;
  end loop;
  raise notice 'Phase 16: % policies now evaluate the session helpers once per statement', v_changed;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Index foreign keys that point at business records.
-- ---------------------------------------------------------------------------------------------------------------
create function private.p16_unindexed_business_fks()
returns table (table_name text, constraint_name text, columns text[], referenced text)
language sql stable set search_path = pg_catalog as $$
  select t.relname::text, c.conname::text,
    (select array_agg(a.attname::text order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord)
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum),
    c.confrelid::regclass::text
  from pg_constraint c join pg_class t on t.oid = c.conrelid
  where c.contype = 'f' and t.relnamespace = 'public'::regnamespace and t.relkind in ('r', 'p') and not t.relispartition
    and c.confrelid not in (select x from unnest(array[to_regclass('public.companies'), to_regclass('public.app_users'), to_regclass('auth.users')]) x where x is not null)
    and not exists (select 1 from pg_index i where i.indrelid = c.conrelid
      and (i.indkey::int2[])[0:cardinality(c.conkey) - 1] @> c.conkey and (i.indkey::int2[])[0:cardinality(c.conkey) - 1] <@ c.conkey)
$$;

do $$
declare r record; v_count integer := 0;
begin
  for r in select * from private.p16_unindexed_business_fks() order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)',
      left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name,
      (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col));
    v_count := v_count + 1;
  end loop;
  raise notice 'Phase 16: % foreign-key indexes created', v_count;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Operational incident register (§51).
-- ---------------------------------------------------------------------------------------------------------------
create table public.operational_incidents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  title text not null check (length(btrim(title)) between 3 and 160),
  severity text not null check (severity in ('minor', 'major', 'critical')),
  status text not null default 'open' check (status in ('open', 'mitigated', 'resolved')),
  signal_key text check (signal_key is null or signal_key ~ '^[a-z][a-z0-9_]{1,59}$'),
  impact text check (impact is null or length(impact) <= 1000),
  opened_at timestamptz not null default now(),
  opened_by uuid not null references public.app_users(id),
  mitigated_at timestamptz,
  mitigated_by uuid references public.app_users(id),
  mitigation text check (mitigation is null or length(mitigation) <= 1000),
  resolved_at timestamptz,
  resolved_by uuid references public.app_users(id),
  resolution text check (resolution is null or length(resolution) <= 2000),
  updated_at timestamptz not null default now(),
  constraint operational_incidents_mitigated_check check (status = 'open' or (mitigated_at is not null and mitigated_by is not null) or status = 'resolved'),
  constraint operational_incidents_resolved_check check (status <> 'resolved' or (resolved_at is not null and resolved_by is not null and length(btrim(coalesce(resolution, ''))) >= 10))
);
create index operational_incidents_company_status_idx on public.operational_incidents (company_id, status, opened_at desc);
alter table public.operational_incidents enable row level security;
create policy operational_incidents_read on public.operational_incidents for select to authenticated
  using (company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_role()) in ('owner', 'admin'));
revoke all on public.operational_incidents from anon, authenticated;
grant select on public.operational_incidents to authenticated;
create trigger p16_audit_history after insert or update or delete on public.operational_incidents
  for each row execute function private.audit_row_change('operations');

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Health signals.
-- ---------------------------------------------------------------------------------------------------------------
create function private.p16_thresholds() returns jsonb language sql immutable set search_path = pg_catalog as $$
  select jsonb_build_object(
    'connections_warn_pct', 70, 'connections_fail_pct', 90,
    'long_query_warn_seconds', 60, 'long_query_fail_seconds', 300,
    'job_failures_fail', 3, 'job_stale_hours', 2, 'job_silent_hours', 26,
    'event_backlog_minutes', 10, 'event_backlog_fail', 50, 'emit_errors_fail', 10,
    'notification_backlog_minutes', 15, 'notification_backlog_fail', 50, 'notification_failed_fail', 10,
    'message_backlog_minutes', 30, 'message_backlog_fail', 50,
    'device_silent_minutes', 60, 'offline_conflicts_fail', 10,
    'app_errors_warn', 5, 'app_errors_fail', 50, 'server_errors_fail', 10,
    'rpc_slow_ms', 1000, 'rpc_min_calls', 5)
$$;

create function private.p16_level(p_value numeric, p_warn numeric, p_fail numeric) returns text
language sql immutable set search_path = pg_catalog as $$
  select case when p_value is null then 'unknown' when p_fail is not null and p_value >= p_fail then 'fail'
    when p_warn is not null and p_value >= p_warn then 'warn' else 'ok' end
$$;

create function private.p16_rpc_latency()
returns table (rpc text, calls bigint, mean_ms numeric, max_ms numeric, stddev_ms numeric, total_ms numeric)
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if to_regclass('extensions.pg_stat_statements') is null then return; end if;
  return query execute $q$
    select substring(s.query from '"public"\."([a-z0-9_]+)"\(')::text,
      sum(s.calls)::bigint, round((sum(s.total_exec_time) / nullif(sum(s.calls), 0))::numeric, 1),
      round(max(s.max_exec_time)::numeric, 1), round(max(s.stddev_exec_time)::numeric, 1), round(sum(s.total_exec_time)::numeric)
    from extensions.pg_stat_statements s
    where s.query like 'WITH pgrst_source AS (SELECT pgrst_call%' and substring(s.query from '"public"\."([a-z0-9_]+)"\(') is not null
    group by 1 $q$;
end $$;

create function private.p16_health(p_company uuid)
returns table (signal_key text, area text, label text, state text, value numeric, detail text, href text)
language plpgsql stable security definer set search_path = public, private, pg_catalog as $$
#variable_conflict use_column
declare t jsonb := private.p16_thresholds(); v numeric; v2 numeric; v_max numeric; v_last timestamptz; v_has_pss boolean := to_regclass('extensions.pg_stat_statements') is not null;
begin
  -- Database
  select count(*) into v from pg_stat_activity where datname = current_database();
  v_max := current_setting('max_connections')::numeric;
  signal_key := 'db_connections'; area := 'database'; label := 'Database connections in use'; value := round(100 * v / v_max);
  state := private.p16_level(value, (t ->> 'connections_warn_pct')::numeric, (t ->> 'connections_fail_pct')::numeric);
  detail := format('%s of %s connections (%s%%)', v, v_max, value); href := null; return next;

  select count(*) filter (where now() - query_start > make_interval(secs => (t ->> 'long_query_warn_seconds')::int)),
         count(*) filter (where now() - query_start > make_interval(secs => (t ->> 'long_query_fail_seconds')::int))
    into v, v2 from pg_stat_activity where datname = current_database() and state = 'active' and pid <> pg_backend_pid() and backend_type = 'client backend';
  signal_key := 'db_long_queries'; area := 'database'; label := 'Long-running queries'; value := v;
  state := case when v2 > 0 then 'fail' when v > 0 then 'warn' else 'ok' end;
  detail := format('%s running over %s s, %s over %s s', v, t ->> 'long_query_warn_seconds', v2, t ->> 'long_query_fail_seconds'); return next;

  signal_key := 'db_size'; area := 'database'; label := 'Database size'; value := pg_database_size(current_database());
  state := 'ok'; detail := pg_size_pretty(value::bigint); return next;

  -- Scheduled jobs
  select count(*) into v from system_job_runs where company_id = p_company and status = 'failed' and started_at > now() - interval '24 hours';
  signal_key := 'jobs_failed'; area := 'jobs'; label := 'Scheduled jobs failed (24 h)'; value := v;
  state := private.p16_level(v, 1, (t ->> 'job_failures_fail')::numeric); detail := format('%s failed runs', v); href := '/settings/system-health#activity'; return next;

  select count(*) into v from system_job_runs where company_id = p_company and status = 'running' and started_at < now() - make_interval(hours => (t ->> 'job_stale_hours')::int);
  signal_key := 'jobs_stale'; label := 'Scheduled jobs stuck running'; value := v; state := private.p16_level(v, null, 1);
  detail := format('%s runs started over %s h ago and not finished', v, t ->> 'job_stale_hours'); return next;

  -- Only cron runs prove the scheduler is alive; a manual troubleshooting run must not mask an outage.
  select max(started_at) into v_last from system_job_runs where company_id = p_company and trigger_source = 'cron';
  signal_key := 'jobs_silent'; label := 'Scheduler last ran'; value := case when v_last is null then null else round(extract(epoch from now() - v_last) / 3600, 1) end;
  state := case when v_last is null then 'unknown' when v_last < now() - make_interval(hours => (t ->> 'job_silent_hours')::int) then 'fail' else 'ok' end;
  detail := case when v_last is null then 'No scheduled run recorded' else format('%s h ago', value) end; return next;

  -- Events and delivery
  select count(*) into v from domain_event_deliveries where company_id = p_company and state = 'pending' and next_attempt_at < now() - make_interval(mins => (t ->> 'event_backlog_minutes')::int);
  signal_key := 'event_backlog'; area := 'events'; label := 'Event deliveries overdue'; value := v;
  state := private.p16_level(v, 1, (t ->> 'event_backlog_fail')::numeric); detail := format('%s pending over %s min', v, t ->> 'event_backlog_minutes'); href := '/events'; return next;

  select count(*) into v from domain_event_deliveries where company_id = p_company and state = 'failed' and created_at > now() - interval '7 days';
  signal_key := 'event_failed'; label := 'Event deliveries failed (7 days)'; value := v; state := private.p16_level(v, 1, null); detail := format('%s failed', v); return next;

  select count(*) into v from domain_event_emit_errors where (company_id = p_company or company_id is null) and reconciled_at is null;
  signal_key := 'event_emit_errors'; label := 'Events not recorded (unreconciled)'; value := v;
  state := private.p16_level(v, 1, (t ->> 'emit_errors_fail')::numeric); detail := format('%s source changes whose event could not be written', v); return next;

  select count(*) into v from notification_deliveries where company_id = p_company and state in ('queued', 'sending') and next_attempt_at < now() - make_interval(mins => (t ->> 'notification_backlog_minutes')::int);
  signal_key := 'notification_backlog'; area := 'delivery'; label := 'Notifications waiting to send'; value := v;
  state := private.p16_level(v, 1, (t ->> 'notification_backlog_fail')::numeric); detail := format('%s due over %s min ago', v, t ->> 'notification_backlog_minutes'); href := '/notifications/deliveries'; return next;

  select count(*) into v from notification_deliveries where company_id = p_company and state = 'failed' and created_at > now() - interval '24 hours';
  signal_key := 'notification_failed'; label := 'Notifications failed (24 h)'; value := v;
  state := private.p16_level(v, 1, (t ->> 'notification_failed_fail')::numeric); detail := format('%s failed', v); return next;

  select count(*) filter (where status in ('queued', 'sending') and coalesce(next_attempt_at, created_at) < now() - make_interval(mins => (t ->> 'message_backlog_minutes')::int)),
         count(*) filter (where status = 'failed' and created_at > now() - interval '24 hours')
    into v, v2 from outbound_messages where company_id = p_company;
  signal_key := 'message_backlog'; label := 'Customer messages waiting to send'; value := v;
  -- A message that failed for good leaves the backlog, so failures raise the state on their own.
  state := case when 'fail' in (private.p16_level(v, 1, (t ->> 'message_backlog_fail')::numeric), private.p16_level(v2, null, 1)) then 'fail'
    when 'warn' in (private.p16_level(v, 1, (t ->> 'message_backlog_fail')::numeric), private.p16_level(v2, null, 1)) then 'warn' else 'ok' end;
  detail := format('%s overdue, %s failed in 24 h', v, v2); href := '/communications/business/outbox'; return next;

  -- Integrations and devices
  select count(*) into v from sync_logs where company_id = p_company and status = 'failed' and started_at > now() - interval '24 hours';
  signal_key := 'integration_failures'; area := 'integrations'; label := 'Integration syncs failed (24 h)'; value := v;
  state := private.p16_level(v, 1, null); detail := format('%s failed syncs', v); href := '/settings/integrations'; return next;

  select count(*) filter (where last_packet_at < now() - make_interval(mins => (t ->> 'device_silent_minutes')::int)),
         count(*) filter (where last_rejected_at > now() - interval '24 hours')
    into v, v2 from edge_device_health where company_id = p_company;
  signal_key := 'devices_silent'; label := 'Instruments silent'; value := v; state := private.p16_level(v, 1, null);
  detail := format('%s silent over %s min; %s rejected a packet in 24 h', v, t ->> 'device_silent_minutes', v2); href := null; return next;

  -- Reliability and reconciliation
  select count(*) into v from offline_receipts where company_id = p_company and state = 'conflict' and resolved_at is null;
  signal_key := 'offline_conflicts'; area := 'reconciliation'; label := 'Offline entries in conflict'; value := v;
  state := private.p16_level(v, 1, (t ->> 'offline_conflicts_fail')::numeric); detail := format('%s offline submissions need a decision', v); return next;

  select count(*) into v from handoff_source_reconciliations where company_id = p_company and status = 'open';
  signal_key := 'handoff_reconciliation'; label := 'Hand-off quantity discrepancies open'; value := v;
  state := private.p16_level(v, 1, null); detail := format('%s open', v); href := '/tasks/handoffs'; return next;

  if to_regprocedure('private.p10_integrity(uuid)') is not null then
    execute 'select count(*) filter (where severity = ''critical''), count(*) from private.p10_integrity($1)' into v, v2 using p_company;
    signal_key := 'inventory_integrity'; label := 'Inventory integrity findings'; value := v2;
    state := case when v > 0 then 'fail' when v2 > 0 then 'warn' else 'ok' end; detail := format('%s critical of %s', v, v2); href := '/inventory/authority/integrity'; return next;
  end if;

  -- Errors
  select count(*) filter (where source = 'browser'), count(*) filter (where source = 'server')
    into v, v2 from app_error_events where company_id = p_company and occurred_at > now() - interval '24 hours';
  signal_key := 'app_errors'; area := 'errors'; label := 'Screen errors (24 h)'; value := v;
  state := private.p16_level(v, (t ->> 'app_errors_warn')::numeric, (t ->> 'app_errors_fail')::numeric); detail := format('%s errors reported by browsers', v); href := '/settings/system-health#activity'; return next;
  signal_key := 'failed_transactions'; label := 'Failed server transactions (24 h)'; value := v2;
  state := private.p16_level(v2, 1, (t ->> 'server_errors_fail')::numeric); detail := format('%s server-side failures recorded', v2); return next;

  -- Performance
  signal_key := 'rpc_slow'; area := 'performance'; label := 'Slow database calls'; href := '/settings/system-health/latency';
  if v_has_pss then
    select count(*) into v from private.p16_rpc_latency() l where l.calls >= (t ->> 'rpc_min_calls')::int and l.mean_ms >= (t ->> 'rpc_slow_ms')::numeric;
    value := v; state := private.p16_level(v, 1, null); detail := format('%s calls average over %s ms', v, t ->> 'rpc_slow_ms');
  else
    value := null; state := 'unknown'; detail := 'Statement statistics are not enabled on this database';
  end if;
  return next;

  -- Incidents
  select count(*), count(*) filter (where severity = 'critical') into v, v2 from operational_incidents where company_id = p_company and status <> 'resolved';
  signal_key := 'incidents_open'; area := 'incidents'; label := 'Open incidents'; value := v;
  state := case when v2 > 0 then 'fail' when v > 0 then 'warn' else 'ok' end; detail := format('%s open, %s critical', v, v2); href := '/settings/system-health/incidents'; return next;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. Performance checks (read by the contract and the health page).
-- ---------------------------------------------------------------------------------------------------------------
create function private.p16_performance_checks()
returns table (check_key text, state text, finding_count integer, objects jsonb, detail text)
language sql stable security definer set search_path = pg_catalog as $$
  select 'policy_initplan', case when count(*) = 0 then 'pass' else 'fail' end, count(*)::integer,
    coalesce(jsonb_agg(p.tablename || '.' || p.policyname) filter (where true), '[]'::jsonb),
    'Row-level policies that call a session helper once per row instead of once per statement'
  from pg_policies p where p.schemaname = 'public' and (coalesce(p.qual, '') ~ private.p16_initplan_pattern() or coalesce(p.with_check, '') ~ private.p16_initplan_pattern())
  union all
  select 'business_fk_indexes', case when count(*) = 0 then 'pass' else 'fail' end, count(*)::integer,
    coalesce(jsonb_agg(f.table_name || '(' || array_to_string(f.columns, ',') || ') -> ' || f.referenced), '[]'::jsonb),
    'Foreign keys to business records without an index on the referencing columns'
  from private.p16_unindexed_business_fks() f
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 6. Command.
-- ---------------------------------------------------------------------------------------------------------------
create function public.operations_health_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, private, pg_catalog as $$
declare a jsonb; p jsonb := coalesce(p_payload, '{}'::jsonb); v_company uuid; v_actor uuid; i public.operational_incidents%rowtype;
  v_page integer := greatest(1, least(1000, coalesce(nullif(p ->> 'page', '')::integer, 1))); v_status text := nullif(p ->> 'status', '');
  v_rows jsonb; v_total integer; v_reset timestamptz; v_title text; v_note text;
  v_search text := nullif(left(btrim(coalesce(p ->> 'search', '')), 80), ''); v_sort text := coalesce(nullif(p ->> 'sort', ''), 'newest');
  v_like text := '%' || replace(replace(replace(coalesce(nullif(left(btrim(coalesce(p ->> 'search', '')), 80), ''), ''), '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  a := private.olo_actor(array['owner', 'admin']);
  v_company := (a ->> 'company')::uuid; v_actor := (a ->> 'actor')::uuid;

  if p_command = 'health' then
    return jsonb_build_object('signals', coalesce((select jsonb_agg(jsonb_build_object('key', h.signal_key, 'area', h.area, 'label', h.label, 'state', h.state,
        'value', h.value, 'detail', h.detail, 'href', h.href)) from private.p16_health(v_company) h), '[]'::jsonb),
      'checks', coalesce((select jsonb_agg(jsonb_build_object('key', c.check_key, 'state', c.state, 'count', c.finding_count, 'detail', c.detail,
        'objects', (select coalesce(jsonb_agg(o), '[]') from (select o from jsonb_array_elements(c.objects) o limit 25) z))) from private.p16_performance_checks() c), '[]'::jsonb),
      'thresholds', private.p16_thresholds(), 'read_at', now());

  elsif p_command = 'rpc_latency' then
    if to_regclass('extensions.pg_stat_statements') is null then
      return jsonb_build_object('available', false, 'rows', '[]'::jsonb, 'total', 0, 'page', v_page, 'read_at', now());
    end if;
    if to_regclass('extensions.pg_stat_statements_info') is not null then execute 'select stats_reset from extensions.pg_stat_statements_info' into v_reset; end if;
    select count(*), coalesce(jsonb_agg(to_jsonb(x) order by x.mean_ms desc, x.rpc), '[]'::jsonb) into v_total, v_rows
      from (select l.* from private.p16_rpc_latency() l where l.calls >= 1 order by l.mean_ms desc, l.rpc limit 10 offset (v_page - 1) * 10) x;
    select count(*) into v_total from private.p16_rpc_latency();
    return jsonb_build_object('available', true, 'rows', v_rows, 'total', v_total, 'page', v_page, 'stats_reset', v_reset,
      'slow_ms', private.p16_thresholds() -> 'rpc_slow_ms', 'read_at', now());

  elsif p_command = 'incidents' then
    if v_status is not null and v_status not in ('open', 'mitigated', 'resolved', 'active') then raise exception 'Unknown status %', v_status using errcode = '22023'; end if;
    if v_sort not in ('newest', 'oldest', 'severity') then raise exception 'Unknown sort %', v_sort using errcode = '22023'; end if;
    select count(*) into v_total from operational_incidents o where o.company_id = v_company
      and (v_status is null or (v_status = 'active' and o.status <> 'resolved') or o.status = v_status)
      and (v_search is null or o.title ilike v_like or o.impact ilike v_like or o.resolution ilike v_like);
    select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'title', o.title, 'severity', o.severity, 'status', o.status, 'signal_key', o.signal_key,
        'impact', o.impact, 'opened_at', o.opened_at, 'opened_by', (select u.full_name from app_users u where u.id = o.opened_by),
        'mitigated_at', o.mitigated_at, 'mitigation', o.mitigation, 'resolved_at', o.resolved_at, 'resolution', o.resolution,
        'resolved_by', (select u.full_name from app_users u where u.id = o.resolved_by)) order by o.rank), '[]'::jsonb) into v_rows
      from (select o.*, row_number() over (order by
          case when v_sort = 'severity' then case o.severity when 'critical' then 0 when 'major' then 1 else 2 end end,
          case when v_sort = 'oldest' then o.opened_at end asc, o.opened_at desc, o.id) rank
        from operational_incidents o where o.company_id = v_company
        and (v_status is null or (v_status = 'active' and o.status <> 'resolved') or o.status = v_status)
        and (v_search is null or o.title ilike v_like or o.impact ilike v_like or o.resolution ilike v_like)
        order by rank limit 10 offset (v_page - 1) * 10) o;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'read_at', now());

  elsif p_command = 'incident.open' then
    v_title := btrim(coalesce(p ->> 'title', ''));
    if length(v_title) < 3 or length(v_title) > 160 then raise exception 'Give the incident a title of 3 to 160 characters' using errcode = '22023'; end if;
    if coalesce(p ->> 'severity', '') not in ('minor', 'major', 'critical') then raise exception 'Severity must be minor, major or critical' using errcode = '22023'; end if;
    if nullif(p ->> 'signal_key', '') is not null and not exists (select 1 from private.p16_health(v_company) h where h.signal_key = p ->> 'signal_key') then
      raise exception 'Unknown health signal' using errcode = '22023';
    end if;
    insert into operational_incidents (company_id, title, severity, signal_key, impact, opened_by)
      values (v_company, v_title, p ->> 'severity', nullif(p ->> 'signal_key', ''), nullif(left(btrim(coalesce(p ->> 'impact', '')), 1000), ''), v_actor)
      returning * into i;
    return jsonb_build_object('id', i.id, 'status', i.status);

  elsif p_command in ('incident.mitigate', 'incident.resolve') then
    select * into i from operational_incidents where id = nullif(p ->> 'id', '')::uuid and company_id = v_company for update;
    if not found then raise exception 'This incident is not available' using errcode = '22023'; end if;
    if i.status = 'resolved' then raise exception 'This incident is already resolved' using errcode = '22023'; end if;
    v_note := btrim(coalesce(p ->> 'note', ''));
    if p_command = 'incident.mitigate' then
      if i.status <> 'open' then raise exception 'Only an open incident can be marked mitigated' using errcode = '22023'; end if;
      if length(v_note) < 5 then raise exception 'Say what was done to contain it (at least 5 characters)' using errcode = '22023'; end if;
      update operational_incidents set status = 'mitigated', mitigated_at = now(), mitigated_by = v_actor, mitigation = left(v_note, 1000), updated_at = now()
        where id = i.id returning * into i;
    else
      if length(v_note) < 10 then raise exception 'Record the cause and fix (at least 10 characters)' using errcode = '22023'; end if;
      update operational_incidents set status = 'resolved', resolved_at = now(), resolved_by = v_actor, resolution = left(v_note, 2000), updated_at = now()
        where id = i.id returning * into i;
    end if;
    return jsonb_build_object('id', i.id, 'status', i.status);
  end if;
  raise exception 'Unknown operations health command' using errcode = '22023';
end $$;

revoke all on function private.p16_initplan_pattern() from public, anon, authenticated;
revoke all on function private.p16_unindexed_business_fks() from public, anon, authenticated;
revoke all on function private.p16_thresholds() from public, anon, authenticated;
revoke all on function private.p16_level(numeric, numeric, numeric) from public, anon, authenticated;
revoke all on function private.p16_rpc_latency() from public, anon, authenticated;
revoke all on function private.p16_health(uuid) from public, anon, authenticated;
revoke all on function private.p16_performance_checks() from public, anon, authenticated;
revoke all on function public.operations_health_command(text, jsonb) from public, anon;
grant execute on function public.operations_health_command(text, jsonb) to authenticated;

commit;
