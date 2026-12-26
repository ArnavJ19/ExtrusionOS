-- FS-116 and FS-118. One identity target for "who", supplier names tied to supplier records, and keys for
-- the remaining plain references. No row is deleted or changed to make a key fit: where older rows do not
-- match, the key still guards new rows and the data-health review lists the old ones.
begin;
set local lock_timeout = '10s';
set local search_path = pg_catalog;

-- 1. "Who" columns that pointed at the sign-in table now point at the staff table (the same id).
--    Left alone: columns a portal customer or a not-yet-created staff member can fill, and audit evidence.
do $staff$
declare r record; v_def text;
begin
  for r in
    select c.oid, c.conrelid::regclass::text rel, c.conname, pg_get_constraintdef(c.oid) def, t.relname, a.attname
    from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = 'auth.users'::regclass and cardinality(c.conkey) = 1
      and t.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
      and (t.relname, a.attname) not in (('app_users','id'),('portal_users','id'),('companies','created_by'),
        ('invitations','accepted_by'),('user_invitations','accepted_by'))
      and t.relname not in ('audit_logs','audit_logs_enterprise','login_events','sensitive_action_logs','notifications',
        'notification_read_receipts','documents','document_versions','outbound_messages')
    order by 2, 3
  loop
    v_def := replace(replace(r.def, 'REFERENCES auth.users(id)', 'REFERENCES public.app_users(id)'), ' NOT VALID', '');
    if v_def not like '%public.app_users(id)%' then raise exception 'Unexpected key definition on %: %', r.rel, r.def; end if;
    begin
      execute format('alter table %s drop constraint %I, add constraint %I %s', r.rel, r.conname, r.conname, v_def);
    exception when foreign_key_violation then
      raise notice '% keeps its sign-in key: an older row names someone without a staff record.', r.rel || '.' || r.attname;
    end;
  end loop;
end
$staff$;

-- 2. "Who" columns that had no key at all.
create table private.fs_reference_key_plan (
  table_name text not null, column_name text not null, target_table text not null, constraint_name text not null unique,
  primary key (table_name, column_name)
);
revoke all on private.fs_reference_key_plan from public, anon, authenticated;
comment on table private.fs_reference_key_plan is 'FS-116/118: same-company keys added on 24 Dec 2026, checked by the schema contract.';
insert into private.fs_reference_key_plan(table_name, column_name, target_table, constraint_name)
select t, c, 'app_users', left('fs118_' || t || '_' || c, 63) from (values
  ('assignment_rules','created_by'),
  ('assignment_rules','retired_by'),
  ('assurance_events','actor_id'),
  ('automation_executions','started_by'),
  ('automation_rule_versions','approved_by'),
  ('automation_rule_versions','state_changed_by'),
  ('blanket_agreements','approved_by'),
  ('blanket_agreements','closed_by'),
  ('blanket_rates','recorded_by'),
  ('blanket_releases','created_by'),
  ('blanket_releases','firmed_by'),
  ('commercial_events','actor_id'),
  ('control_events','actor_id'),
  ('delivery_appointment_revisions','recorded_by'),
  ('die_corrections','created_by'),
  ('die_preparation_events','actor_id'),
  ('die_service_thresholds','retired_by'),
  ('die_trials','trial_by'),
  ('document_communications','state_changed_by'),
  ('drawing_reviews','reviewer_id'),
  ('employee_unavailability','cancelled_by'),
  ('employee_unavailability','recorded_by'),
  ('energy_readings','recorded_by'),
  ('execution_events','actor_id'),
  ('execution_window_changes','decided_by'),
  ('execution_window_changes','requested_by'),
  ('execution_windows','created_by'),
  ('execution_windows','retired_by'),
  ('gate_pass_returns','received_by'),
  ('improvement_events','actor_id'),
  ('improvement_problem_links','linked_by'),
  ('improvement_problem_links','removed_by'),
  ('improvement_problems','closed_by'),
  ('improvement_suggestion_routes','updated_by'),
  ('lifecycle_events','actor_id'),
  ('load_item_confirmations','confirmed_by'),
  ('load_plan_reviews','reviewed_by'),
  ('load_plan_stops','set_by'),
  ('order_route_bindings','bound_by'),
  ('order_route_deviations','decided_by'),
  ('order_route_deviations','requested_by'),
  ('payment_release_requests','decided_by'),
  ('payment_release_requests','reviewed_by'),
  ('planning_scenarios','decided_by'),
  ('po_intake_lines','resolved_by'),
  ('po_intakes','closed_by'),
  ('pricing_rules','approved_by'),
  ('quote_outcomes','reopened_by'),
  ('remnant_allocations','created_by'),
  ('remnant_allocations','resolved_by'),
  ('route_families','approved_by'),
  ('route_families','created_by'),
  ('run_proposals','created_by'),
  ('run_proposals','decided_by'),
  ('shade_bindings','bound_by'),
  ('shade_decisions','decided_by'),
  ('shade_references','approved_by'),
  ('specialist_events','actor_id'),
  ('stage_wip_limits','created_by'),
  ('stage_wip_limits','retired_by'),
  ('stock_transfers','document_confirmed_by'),
  ('supplier_claim_recoveries','recorded_by'),
  ('supplier_claim_recoveries','reversed_by'),
  ('supplier_claims','created_by'),
  ('supplier_commitments','recorded_by'),
  ('task_assignment_decisions','assignee_id'),
  ('task_assignment_decisions','decided_by'),
  ('task_assignment_decisions','previous_assignee'),
  ('technical_drawings','approved_by'),
  ('technical_drawings','uploaded_by'),
  ('technical_queries','assigned_to'),
  ('technical_queries','raised_by'),
  ('toll_agreements','approved_by'),
  ('toll_movements','recorded_by'),
  ('toll_movements','reversed_by'),
  ('toll_receipts','inspected_by'),
  ('toll_receipts','received_by'),
  ('toll_statements','created_by'),
  ('toll_statements','settled_by'),
  ('tooling_agreements','approved_by'),
  ('tooling_allocations','recorded_by'),
  ('tooling_allocations','reversed_by'),
  ('transfer_batches','exported_by'),
  ('transfer_batches','prepared_by'),
  ('transfer_items','recorded_by'),
  ('transfer_mappings','approved_by'),
  ('transfer_mappings','created_by'),
  ('treatment_batches','ended_by'),
  ('treatment_batches','loaded_by'),
  ('treatment_batches','reviewed_by'),
  ('treatment_batches','started_by'),
  ('treatment_observations','recorded_by'),
  ('treatment_recipes','approved_by'),
  ('weighing_readings','recorded_by'),
  ('weighing_sessions','finalized_by'),
  ('weighing_sessions','opened_by'),
  ('weight_basis_events','actor_id'),
  ('wip_release_decisions','decided_by')
) v(t, c);

-- 3. Plain references to one known record.
insert into private.fs_reference_key_plan(table_name, column_name, target_table, constraint_name)
select t, c, target, left('fs116_' || t || '_' || c, 63) from (values
  ('customer_on_account_credits','bank_line_id','bank_statement_lines'),
  ('dies','die_vendor_id','vendors'),
  ('energy_readings','branch_id','branches'),
  ('exception_requests','consumed_dispatch_id','dispatches'),
  ('execution_windows','machine_id','machines'),
  ('invoice_supply_overrides','consumed_invoice_id','invoices'),
  ('lab_requests','retest_of','lab_requests'),
  ('payment_release_requests','used_payment_id','payments'),
  ('po_intakes','amends_intake_id','po_intakes'),
  ('procedure_rollouts','procedure_id','operating_procedures'),
  ('product_standard_mappings','profile_id','aluminium_profiles'),
  ('technical_queries','related_quote_id','quotes'),
  ('treatment_batches','retreatment_of','treatment_batches'),
  ('treatment_inputs','profile_id','aluminium_profiles'),
  ('weighing_sessions','gross_reading_id','weighing_readings'),
  ('weighing_sessions','tare_reading_id','weighing_readings'),
  ('weighing_sessions','supersedes_id','weighing_sessions'),
  ('weighing_sessions','superseded_by_id','weighing_sessions')
) v(t, c, target);

-- 4. Suppliers typed by name on die work and spares get a key; the typed name stays as the display copy.
alter table public.maintenance_spare_parts add column vendor_id uuid;
alter table public.die_corrections add column vendor_id uuid;
alter table public.die_nitriding_history add column vendor_id uuid;
insert into private.fs_reference_key_plan(table_name, column_name, target_table, constraint_name) values
  ('maintenance_spare_parts','vendor_id','vendors','fs118_maintenance_spare_parts_vendor'),
  ('die_corrections','vendor_id','vendors','fs118_die_corrections_vendor'),
  ('die_nitriding_history','vendor_id','vendors','fs118_die_nitriding_history_vendor');

create function private.fs_link_named_vendor() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_column text := tg_argv[0]; v_name text := nullif(btrim(to_jsonb(new) ->> tg_argv[0]), ''); v_ids uuid[]; v_vendor text;
begin
  if tg_op = 'UPDATE' and new.vendor_id is not distinct from old.vendor_id and v_name is distinct from nullif(btrim(to_jsonb(old) ->> v_column), '') then
    new.vendor_id := null; -- the name was retyped, so the earlier link no longer describes it
  end if;
  if new.vendor_id is not null then
    select vendor_name into v_vendor from public.vendors where company_id = new.company_id and id = new.vendor_id;
    if v_vendor is null then raise exception 'Choose a supplier in this company' using errcode = '23503'; end if;
    if v_name is null then new := jsonb_populate_record(new, jsonb_build_object(v_column, v_vendor)); end if;
  elsif v_name is not null then
    select array_agg(id) into v_ids from public.vendors
      where company_id = new.company_id and lower(btrim(vendor_name)) = lower(v_name);
    if cardinality(v_ids) = 1 then new.vendor_id := v_ids[1]; end if;
  end if;
  return new;
end
$$;
revoke all on function private.fs_link_named_vendor() from public, anon, authenticated;
create trigger fs118_link_vendor before insert or update on public.maintenance_spare_parts
  for each row execute function private.fs_link_named_vendor('vendor_name');
create trigger fs118_link_vendor before insert or update on public.die_corrections
  for each row execute function private.fs_link_named_vendor('correction_vendor');
create trigger fs118_link_vendor before insert or update on public.die_nitriding_history
  for each row execute function private.fs_link_named_vendor('nitriding_vendor');

do $backfill$
declare r record;
begin
  -- Only an exact, unique name in the same company is linked. History rows are otherwise unchanged.
  for r in select * from (values ('maintenance_spare_parts','vendor_name'),('die_corrections','correction_vendor'),('die_nitriding_history','nitriding_vendor')) v(t, c) loop
    execute format('alter table public.%I disable trigger user', r.t);
    execute format('update public.%1$I d set vendor_id = m.id from (
        select company_id, lower(btrim(vendor_name)) as name, (array_agg(id))[1] as id from public.vendors
        group by 1, 2 having count(*) = 1) m
      where d.vendor_id is null and m.company_id = d.company_id and m.name = lower(btrim(d.%2$I))', r.t, r.c);
    execute format('alter table public.%I enable trigger user', r.t);
  end loop;
end
$backfill$;

-- 5. Add the planned keys. Deferred to the end of the transaction so a command may write the pair in any order.
do $keys$
declare r record; v_composite boolean;
begin
  for r in select * from private.fs_reference_key_plan order by table_name, column_name loop
    v_composite := exists (select 1 from pg_index i where i.indrelid = to_regclass('public.' || r.target_table)
      and i.indisunique and i.indimmediate and i.indpred is null and i.indexprs is null and i.indnkeyatts = 2
      and (select array_agg(a.attname::text order by a.attname) from pg_attribute a where a.attrelid = i.indrelid
        and a.attnum = any(i.indkey::int2[])) = array['company_id','id']);
    execute format('alter table public.%I add constraint %I foreign key (%s) references public.%I(%s) deferrable initially deferred not valid',
      r.table_name, r.constraint_name, case when v_composite then 'company_id, ' else '' end || quote_ident(r.column_name),
      r.target_table, case when v_composite then 'company_id, id' else 'id' end);
    begin
      execute format('alter table public.%I validate constraint %I', r.table_name, r.constraint_name);
    exception when foreign_key_violation then
      raise notice 'Older rows in %.% name a missing record. New rows are checked; review the old ones.', r.table_name, r.column_name;
    end;
    if r.target_table <> 'app_users' then
      execute format('create index %I on public.%I(%s) where %I is not null', left('fs116_' || r.table_name || '_' || r.column_name || '_idx', 63),
        r.table_name, case when v_composite then 'company_id, ' else '' end || quote_ident(r.column_name), r.column_name);
    end if;
  end loop;
end
$keys$;

commit;
