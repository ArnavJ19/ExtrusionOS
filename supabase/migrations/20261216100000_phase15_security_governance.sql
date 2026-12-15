-- Phase 15 (master directive §46–48): security verification and auditability.
--
-- §46 hardening. Every public table already has RLS and the policies return nothing to a signed-out caller, but the
-- signed-out role (anon) still held SELECT, REFERENCES and TRIGGER on most public tables and usage on every sequence,
-- and the default privileges handed the same to every new table. Signed-out pages use security-definer reads
-- (ap_order_status) or the server-only admin client, never a table, so anon loses every table and sequence privilege,
-- now and by default. Signed-in users keep the privileges their policies need, less TRIGGER and REFERENCES (and
-- MAINTAIN on PostgreSQL 17+), which no application path uses. anon keeps USAGE on schema private: PostgREST runs
-- private.require_staff_session before every request, signed-out ones included.
--
-- §46 verification. private.p15_security_checks() re-derives the database posture from the catalogue on every call
-- (RLS, grants, security-definer search paths, signed-out functions, permissive policies, views, append-only audit
-- tables), so a later migration that weakens it shows as a failed check, not a silent change.
--
-- §48 auditability. private.p15_audit_catalog() lists the consequential manufacturing, inventory, approval and
-- financial tables. Each must either be append-only by a guard trigger (corrections are new rows) or keep a
-- before/after history of every change with actor and time. Tables that had neither now get the existing generic
-- history trigger (private.audit_row_change). private.p15_audit_coverage() reports the protection of each.
--
-- No table is created and no row changes. Owner and admin only; company and role come from the session.
begin;

-- ---------------------------------------------------------------------------------------------------------------
-- §46 grants
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare r record; v_maintain boolean := current_setting('server_version_num')::integer >= 170000;
begin
  for r in select c.relname, c.relkind from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f') loop
    execute format('revoke all on table public.%I from anon', r.relname);
    if r.relkind in ('r', 'p') then
      execute format('revoke trigger, references on table public.%I from authenticated', r.relname);
      if v_maintain then execute format('revoke maintain on table public.%I from authenticated', r.relname); end if;
    end if;
  end loop;
  for r in select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'S' loop
    execute format('revoke all on sequence public.%I from anon', r.relname);
  end loop;
  execute 'alter default privileges in schema public revoke all on tables from anon';
  execute 'alter default privileges in schema public revoke all on sequences from anon';
  execute 'alter default privileges in schema public revoke trigger, references on tables from authenticated';
  if v_maintain then execute 'alter default privileges in schema public revoke maintain on tables from authenticated'; end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- §46 verification
-- ---------------------------------------------------------------------------------------------------------------
-- Public security-definer functions a signed-out caller may run, each authenticating its own credential.
create function private.p15_signed_out_functions()
returns table (function_name text, credential text) language sql immutable set search_path = pg_catalog as $$
  values ('ap_order_status', 'Order-status link token, stored as a SHA-256 digest, with expiry and revocation'),
    ('ingest_foundry_instrument_packet', 'Instrument device token, stored as a SHA-256 digest, per enabled device'),
    ('record_instrument_rejection', 'Instrument device token, stored as a SHA-256 digest, per enabled device')
$$;

-- Private session helpers a signed-out request must be able to run: PostgREST calls require_staff_session before
-- every request, and row-level policies call the identity helpers. Each returns no identity without a session.
create function private.p15_signed_out_session_helpers()
returns text[] language sql immutable set search_path = pg_catalog as $$
  select array['require_staff_session', 'get_current_user_company_id', 'get_current_user_role', 'get_current_user_dealer_id',
    'is_owner_or_admin', 'current_user_has_permission']
$$;

-- Trigger functions that make a table append-only (updates and deletes are refused; corrections are new rows).
create function private.p15_append_only_guards()
returns text[] language sql immutable set search_path = pg_catalog as $$
  select array['fs_immutable_ledger', 'fs_guard_append_only', 'olo_append_only', 'ap5_keep_events', 'foundry_keep_history',
    'keep_commercial_history', 'fs74_append_only', 'prevent_audit_log_mutation', 'ap2_push_events_append_only',
    'keep_configuration_release_history', 'keep_sop_event', 'fs4_guard_promise_history']
$$;

-- Trigger functions that write the before/after values, actor and time of a change to the audit trail.
create function private.p15_history_writers()
returns text[] language sql immutable set search_path = pg_catalog as $$
  select array['audit_row_change', 'record_enterprise_audit', 'fs_record_core_history', 'audit_existing_business_change',
    'audit_authority_approval', 'log_expense_audit', 'log_expense_payment_audit', 'log_expense_supplier_credit_audit',
    'capture_record_history', 'fs_audit_chemistry_evidence']
$$;

create function private.p15_security_checks()
returns table (check_key text, area text, label text, state text, finding_count integer, objects jsonb, detail text)
language plpgsql stable security definer set search_path = pg_catalog as $$
declare v_objects jsonb; v_n integer;
begin
  -- RLS on every public table.
  select coalesce(jsonb_agg(c.relname order by c.relname), '[]'), count(*) into v_objects, v_n
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not c.relrowsecurity;
  return query select 'rls_enabled', 'database', 'Row-level security on every public table',
    case when v_n = 0 then 'pass' else 'fail' end, v_n, v_objects, 'Tables without row-level security';

  -- No direct privilege for a signed-out caller on any public table, view or sequence.
  select coalesce(jsonb_agg(x.name order by x.name), '[]'), count(*) into v_objects, v_n from (
    select c.relname name from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
      and (has_table_privilege('anon', c.oid, 'select') or has_table_privilege('anon', c.oid, 'insert') or has_table_privilege('anon', c.oid, 'update')
        or has_table_privilege('anon', c.oid, 'delete') or has_table_privilege('anon', c.oid, 'truncate') or has_table_privilege('anon', c.oid, 'references')
        or has_table_privilege('anon', c.oid, 'trigger'))
    union all
    select c.relname from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
      and (has_sequence_privilege('anon', c.oid, 'usage') or has_sequence_privilege('anon', c.oid, 'select') or has_sequence_privilege('anon', c.oid, 'update'))) x;
  return query select 'anon_relation_privileges', 'database', 'Signed-out callers hold no table, view or sequence privilege',
    case when v_n = 0 then 'pass' else 'fail' end, v_n, v_objects, 'Relations a signed-out caller holds a privilege on';

  -- Signed-in users cannot truncate (which bypasses row-level security), create triggers or reference tables.
  select coalesce(jsonb_agg(c.relname order by c.relname), '[]'), count(*) into v_objects, v_n
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      and (has_table_privilege('authenticated', c.oid, 'truncate') or has_table_privilege('authenticated', c.oid, 'trigger')
        or has_table_privilege('authenticated', c.oid, 'references'));
  return query select 'authenticated_table_privileges', 'database', 'Signed-in users cannot truncate, add triggers or reference tables',
    case when v_n = 0 then 'pass' else 'fail' end, v_n, v_objects, 'Tables with TRUNCATE, TRIGGER or REFERENCES for signed-in users';

  -- Every security-definer function fixes its search path.
  select coalesce(jsonb_agg(n.nspname || '.' || p.proname order by n.nspname, p.proname), '[]'), count(*) into v_objects, v_n
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prosecdef and n.nspname in ('public', 'private')
      and not exists (select 1 from unnest(coalesce(p.proconfig, '{}'::text[])) cfg where cfg like 'search_path=%');
  return query select 'definer_search_path', 'database', 'Every security-definer function sets its search path',
    case when v_n = 0 then 'pass' else 'fail' end, v_n, v_objects, 'Security-definer functions without a fixed search path';

  -- Only the reviewed signed-out functions are callable without signing in.
  select coalesce(jsonb_agg(p.proname order by p.proname), '[]'), count(*) into v_objects, v_n
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')
      and p.proname not in (select s.function_name from private.p15_signed_out_functions() s);
  return query select 'signed_out_functions', 'database', 'Only reviewed security-definer functions run without signing in',
    case when v_n = 0 then 'pass' else 'fail' end, v_n,
    case when v_n = 0 then (select jsonb_agg(jsonb_build_object('function', s.function_name, 'credential', s.credential)) from private.p15_signed_out_functions() s) else v_objects end,
    case when v_n = 0 then 'Each reviewed function checks its own credential' else 'Security-definer functions a signed-out caller can run that were not reviewed' end;

  -- Private security-definer functions are not callable by a signed-out caller.
  select coalesce(jsonb_agg(p.proname order by p.proname), '[]'), count(*) into v_objects, v_n
    from pg_proc p where p.pronamespace = 'private'::regnamespace and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')
      and p.proname <> all(private.p15_signed_out_session_helpers());
  return query select 'private_definer_signed_out', 'database', 'Private security-definer functions are closed to signed-out callers',
    case when v_n = 0 then 'pass' else 'fail' end, v_n,
    case when v_n = 0 then to_jsonb(private.p15_signed_out_session_helpers()) else v_objects end,
    case when v_n = 0 then 'Only the session helpers that row-level policies and the request check need, each returning nothing without a session'
      else 'Private security-definer functions a signed-out caller can run that were not reviewed' end;

  -- No policy that admits every row.
  select coalesce(jsonb_agg(p.tablename || '.' || p.policyname order by p.tablename, p.policyname), '[]'), count(*) into v_objects, v_n
    from pg_policies p where p.schemaname = 'public' and (btrim(coalesce(p.qual, '')) = 'true' or btrim(coalesce(p.with_check, '')) = 'true');
  return query select 'permissive_policies', 'database', 'No row-level policy admits every row',
    case when v_n = 0 then 'pass' else 'fail' end, v_n, v_objects, 'Policies whose condition is true';

  -- Views readable by signed-in users run with the caller's rights or carry an explicit row filter (security barrier).
  select coalesce(jsonb_agg(c.relname order by c.relname), '[]'), count(*) into v_objects, v_n
    from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind in ('v', 'm') and has_table_privilege('authenticated', c.oid, 'select')
      and not coalesce(c.reloptions && array['security_invoker=true', 'security_invoker=on', 'security_barrier=true', 'security_barrier=on'], false);
  return query select 'view_boundaries', 'database', 'Readable views run as the caller or filter rows explicitly',
    case when v_n = 0 then 'pass' else 'review' end, v_n, v_objects, 'Views readable by signed-in users with neither security_invoker nor security_barrier';

  -- The audit trail itself cannot be edited or deleted. Only triggers that fire in normal operation count (tgenabled
  -- 'O' or 'A'): a disabled or replica-only trigger protects nothing.
  select coalesce(jsonb_agg(t.name order by t.name), '[]'), count(*) into v_objects, v_n
    from (values ('audit_logs'), ('audit_logs_enterprise'), ('record_history_events'), ('record_history_fields')) t(name)
    where not exists (select 1 from pg_trigger tg join pg_class c on c.oid = tg.tgrelid join pg_proc fp on fp.oid = tg.tgfoid
      where c.relnamespace = 'public'::regnamespace and c.relname = t.name and not tg.tgisinternal and tg.tgenabled in ('O', 'A') and (tg.tgtype & 2) = 2 and (tg.tgtype & 24) <> 0
        and fp.proname = any(private.p15_append_only_guards()));
  return query select 'audit_append_only', 'audit', 'The audit trail refuses edits and deletes',
    case when v_n = 0 then 'pass' else 'fail' end, v_n, v_objects, 'Audit tables without an append-only guard';

  -- Every consequential table is append-only or keeps a before/after history.
  select coalesce(jsonb_agg(a.table_name order by a.table_name), '[]'), count(*) into v_objects, v_n
    from private.p15_audit_coverage() a where a.protection = 'gap';
  return query select 'consequential_traceability', 'audit', 'Consequential manufacturing, inventory, approval and financial records are traceable',
    case when v_n = 0 then 'pass' else 'fail' end, v_n, v_objects, 'Consequential tables neither append-only nor history-traced';
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- §48 consequential records
-- ---------------------------------------------------------------------------------------------------------------
create function private.p15_audit_catalog()
returns table (domain text, table_name text) language sql immutable set search_path = pg_catalog as $$
  values
    ('manufacturing', 'production_jobs'), ('manufacturing', 'press_run_segments'), ('manufacturing', 'production_billet_issues'),
    ('manufacturing', 'production_scrap_lines'), ('manufacturing', 'production_scrap_derivations'), ('manufacturing', 'scrap_records'),
    ('manufacturing', 'scrap_record_reversals'), ('manufacturing', 'foundry_batches'), ('manufacturing', 'foundry_billets'),
    ('manufacturing', 'foundry_heat_costs'), ('manufacturing', 'treatment_batches'), ('manufacturing', 'finishing_custody_adjustments'),
    ('manufacturing', 'finishing_lot_receipt_measurements'), ('manufacturing', 'metal_finishing_adjustments'), ('manufacturing', 'quality_inspection_billet_sources'),
    ('manufacturing', 'wip_release_decisions'), ('manufacturing', 'remelt_approvals'), ('manufacturing', 'tooling_allocations'),
    ('manufacturing', 'outsourced_billet_batches'), ('manufacturing', 'scrap_yard_weighings'),
    ('inventory', 'inventory_items'), ('inventory', 'inventory_movements'), ('inventory', 'inventory_transactions'),
    ('inventory', 'stock_movements'), ('inventory', 'stock_quantity_events'), ('inventory', 'stock_custody_events'),
    ('inventory', 'stock_transfers'), ('inventory', 'stock_transfer_lines'), ('inventory', 'stock_adjustment_requests'),
    ('inventory', 'cycle_count_adjustments'), ('inventory', 'inventory_discrepancies'), ('inventory', 'discrepancy_recounts'),
    ('inventory', 'profile_stock_batches'), ('inventory', 'profile_stock_consumptions'), ('inventory', 'profile_stock_reservations'),
    ('inventory', 'order_stock_allocations'), ('inventory', 'billet_stock_events'), ('inventory', 'scrap_stock_movements'),
    ('inventory', 'scrap_lot_outflows'), ('inventory', 'packaging_material_movements'), ('inventory', 'maintenance_spare_stock_events'),
    ('inventory', 'fg_transfers'), ('inventory', 'purchase_receipts'), ('inventory', 'purchase_receipt_lines'),
    ('inventory', 'remnant_allocations'), ('inventory', 'toll_movements'), ('inventory', 'foundry_aluminium_scrap'),
    ('approval', 'authority_approvals'), ('approval', 'authority_rules'), ('approval', 'authority_delegations'),
    ('approval', 'approval_decisions'), ('approval', 'dispatch_weighing_approvals'), ('approval', 'weighing_manual_approvals'),
    ('approval', 'profile_spec_change_approvals'), ('approval', 'finance_purchase_match_approvals'), ('approval', 'payment_release_requests'),
    ('approval', 'die_engineering_approvals'),
    ('financial', 'quotes'), ('financial', 'orders'), ('financial', 'dispatches'), ('financial', 'invoices'), ('financial', 'invoice_items'),
    ('financial', 'credit_notes'), ('financial', 'payments'), ('financial', 'payment_reversals'), ('financial', 'financial_receipt_allocations'),
    ('financial', 'financial_receipt_events'), ('financial', 'expense_ledger'), ('financial', 'expense_payments'), ('financial', 'expense_supplier_credits'),
    ('financial', 'supplier_purchase_bills'), ('financial', 'supplier_purchase_bill_lines'), ('financial', 'purchase_orders'),
    ('financial', 'purchase_order_lines'), ('financial', 'scrap_sales'), ('financial', 'scrap_sale_receipts'), ('financial', 'scrap_sale_allocations'),
    ('financial', 'dispatch_finance_releases'), ('financial', 'invoice_supply_overrides'), ('financial', 'price_floors'), ('financial', 'rate_cards'),
    ('financial', 'costing_rates'), ('financial', 'job_cost_rates'), ('financial', 'blanket_rates'), ('financial', 'transporter_rate_cards'),
    ('financial', 'foundry_charge_material_prices')
$$;

create function private.p15_audit_coverage()
returns table (domain text, table_name text, protection text, guards text[], history text[], direct_update boolean, direct_delete boolean,
  actor_column text, reason_column text, event_time_column text, recorded_time_column text)
language sql stable security definer set search_path = pg_catalog as $$
  with cat as (select k.domain, k.table_name, c.oid from private.p15_audit_catalog() k
      left join pg_class c on c.relnamespace = 'public'::regnamespace and c.relname = k.table_name and c.relkind in ('r', 'p')),
  trg as (select c.oid, fp.proname, tg.tgtype from cat c join pg_trigger tg on tg.tgrelid = c.oid and not tg.tgisinternal and tg.tgenabled in ('O', 'A') join pg_proc fp on fp.oid = tg.tgfoid),
  cols as (select c.oid, a.attname::text col from cat c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped)
  select c.domain, c.table_name,
    case when c.oid is null then 'missing'
      when exists (select 1 from trg t where t.oid = c.oid and (t.tgtype & 2) = 2 and (t.tgtype & 24) <> 0 and t.proname = any(private.p15_append_only_guards())) then 'append_only'
      when exists (select 1 from trg t where t.oid = c.oid and (t.tgtype & 2) = 0 and t.proname = any(private.p15_history_writers())) then 'history'
      else 'gap' end,
    coalesce((select array_agg(distinct t.proname order by t.proname) from trg t where t.oid = c.oid and t.proname = any(private.p15_append_only_guards())), '{}'),
    coalesce((select array_agg(distinct t.proname order by t.proname) from trg t where t.oid = c.oid and t.proname = any(private.p15_history_writers())), '{}'),
    c.oid is not null and has_table_privilege('authenticated', c.oid, 'update'),
    c.oid is not null and has_table_privilege('authenticated', c.oid, 'delete'),
    (select min(x.col) from cols x where x.oid = c.oid and x.col in ('created_by', 'recorded_by', 'actor_id', 'approved_by', 'performed_by', 'decided_by', 'requested_by', 'linked_by', 'uploaded_by')),
    (select min(x.col) from cols x where x.oid = c.oid and x.col in ('reason', 'correction_reason', 'decision_note', 'review_note', 'note', 'notes', 'remarks')),
    (select min(x.col) from cols x where x.oid = c.oid and x.col in ('occurred_at', 'event_at', 'measured_at', 'approved_at', 'decided_at', 'movement_date', 'transaction_date', 'payment_date', 'invoice_date', 'dispatch_date')),
    (select min(x.col) from cols x where x.oid = c.oid and x.col in ('created_at', 'recorded_at'))
  from cat c
$$;

-- Two write-once evidence records keyed without a row id (an approved count adjustment, which already stores the
-- before and after state, and a purchase-match approval per bill fingerprint) are made append-only: nothing updates
-- or deletes them, and a correction is a new record.
do $$
declare t text;
begin
  foreach t in array array['cycle_count_adjustments', 'finance_purchase_match_approvals'] loop
    execute format('revoke update, delete, truncate on public.%I from public, anon, authenticated', t);
    execute format('create trigger p15_append_only before update or delete on public.%I for each row execute function private.fs_immutable_ledger()', t);
  end loop;
end $$;

-- Tables that are neither append-only nor history-traced get the generic history trigger: every insert, change and
-- delete is written to audit_logs_enterprise with the previous and new values, actor, role and time.
do $$
declare r record;
begin
  for r in select a.domain, a.table_name from private.p15_audit_coverage() a where a.protection = 'gap' loop
    if exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = r.table_name and c.column_name = 'id' and c.data_type = 'uuid')
      and exists (select 1 from information_schema.columns c where c.table_schema = 'public' and c.table_name = r.table_name and c.column_name = 'company_id' and c.data_type = 'uuid') then
      execute format('create trigger p15_audit_history after insert or update or delete on public.%I for each row execute function private.audit_row_change(%L)', r.table_name, r.domain);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Read
-- ---------------------------------------------------------------------------------------------------------------
create function public.governance_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; p jsonb := coalesce(p_payload, '{}'::jsonb); v_rows jsonb; v_total integer; v_counts jsonb;
  v_page integer := greatest(1, least(1000, coalesce(nullif(p ->> 'page', '')::integer, 1)));
  v_search text := nullif(btrim(coalesce(p ->> 'search', '')), ''); v_domain text := nullif(p ->> 'domain', ''); v_state text := nullif(p ->> 'protection', '');
begin
  a := private.olo_actor(array['owner', 'admin']);
  if p_command = 'security_checks' then
    return jsonb_build_object('checks', coalesce((select jsonb_agg(jsonb_build_object('key', s.check_key, 'area', s.area, 'label', s.label, 'state', s.state,
        'count', s.finding_count, 'objects', (select coalesce(jsonb_agg(o), '[]') from (select o from jsonb_array_elements(s.objects) o limit 25) z), 'detail', s.detail))
      from private.p15_security_checks() s), '[]'::jsonb), 'read_at', now());
  elsif p_command = 'audit_coverage' then
    if v_domain is not null and v_domain not in ('manufacturing', 'inventory', 'approval', 'financial') then raise exception 'Unknown domain %', v_domain using errcode = '22023'; end if;
    if v_state is not null and v_state not in ('append_only', 'history', 'gap', 'missing') then raise exception 'Unknown protection %', v_state using errcode = '22023'; end if;
    with cov as materialized (select * from private.p15_audit_coverage()),
    shown as (select * from cov c where (v_domain is null or c.domain = v_domain) and (v_state is null or c.protection = v_state)
      and (v_search is null or c.table_name ilike '%' || v_search || '%'))
    select coalesce((select jsonb_object_agg(k.protection, k.n) from (select c.protection, count(*) n from cov c group by 1) k), '{}'::jsonb),
      (select count(*) from shown),
      coalesce((select jsonb_agg(jsonb_build_object('domain', s.domain, 'table', s.table_name, 'protection', s.protection, 'guards', to_jsonb(s.guards),
          'history', to_jsonb(s.history), 'direct_update', s.direct_update, 'direct_delete', s.direct_delete, 'actor', s.actor_column, 'reason', s.reason_column,
          'event_time', s.event_time_column, 'recorded_time', s.recorded_time_column) order by s.domain, s.table_name)
        from (select * from shown order by domain, table_name limit 10 offset (v_page - 1) * 10) s), '[]'::jsonb)
      into v_counts, v_total, v_rows;
    return jsonb_build_object('protections', v_counts, 'total', v_total, 'page', v_page, 'rows', v_rows, 'read_at', now());
  end if;
  raise exception 'Unknown governance command %', p_command using errcode = '22023';
end $$;

revoke all on function private.p15_signed_out_functions(), private.p15_signed_out_session_helpers(), private.p15_append_only_guards(), private.p15_history_writers(),
  private.p15_security_checks(), private.p15_audit_catalog(), private.p15_audit_coverage() from public, anon, authenticated;
revoke all on function public.governance_command(text, jsonb) from public, anon;
grant execute on function public.governance_command(text, jsonb) to authenticated;

commit;
