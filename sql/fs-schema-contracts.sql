-- Executable schema/security assertions shared by CI and the local SQL suite.
do $$ declare n integer; begin
  if exists(select 1 from pg_class c join pg_namespace s on s.oid=c.relnamespace
    where s.nspname='public' and c.relname in ('audit_logs','audit_logs_enterprise','receipt_allocation_audits','compliance_audit_records','automation_rules','automation_runs')
    and (has_table_privilege('authenticated',c.oid,'insert') or has_table_privilege('authenticated',c.oid,'update') or has_table_privilege('authenticated',c.oid,'delete')
      or has_table_privilege('anon',c.oid,'insert') or has_table_privilege('anon',c.oid,'update') or has_table_privilege('anon',c.oid,'delete'))) then
    raise exception 'FS contract: a client can mutate trusted history or inert automation'; end if;
  if exists(select p.proname from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f'
    and (has_function_privilege('authenticated',p.oid,'execute') or has_function_privilege('anon',p.oid,'execute')) group by p.proname having count(*)>1) then
    raise exception 'FS contract: overloaded public RPCs are callable by authenticated'; end if;
  if exists(select 1 from pg_proc p where p.pronamespace='public'::regnamespace and p.proname like '%\_legacy' escape '\'
    and (has_function_privilege('authenticated',p.oid,'execute') or has_function_privilege('anon',p.oid,'execute'))) then
    raise exception 'FS contract: a legacy function is callable'; end if;
  if exists(select 1 from pg_proc p where p.pronamespace='public'::regnamespace
    and (p.proname='submit_dealer_receipt_atomic_legacy'
      or (p.proname='create_order_from_quote_with_dealer_workflow_atomic' and p.pronargs in (7,9)))) then
    raise exception 'FS contract: an obsolete public RPC variant still exists'; end if;
  if has_function_privilege('authenticated','private.post_dealer_receipt(uuid,uuid,uuid,text,jsonb,text,text,text)','execute')
    or has_function_privilege('anon','private.post_dealer_receipt(uuid,uuid,uuid,text,jsonb,text,text,text)','execute') then
    raise exception 'FS contract: a client can execute private receipt posting'; end if;
  select count(*) into n from private.fs_reference_targets t join pg_constraint c on c.conname=t.constraint_name
    and c.conrelid=('public.'||t.child_table)::regclass where c.contype='f' and c.confdeltype='r' and cardinality(c.conkey)=2;
  if n<>19 or n<>(select count(*) from private.fs_reference_targets) then
    raise exception 'FS contract: expected 19 company-scoped RESTRICT foreign keys, found %',n; end if;
  if exists(select 1 from pg_class where oid in ('public.alloy_specifications'::regclass,'public.software_releases'::regclass) and not relrowsecurity) then
    raise exception 'FS contract: a new business table has no RLS'; end if;
end $$;

do $$ begin
  if exists(select 1 from pg_class where oid in ('public.maintenance_spare_stock_events'::regclass,
    'public.maintenance_spare_counts'::regclass,'public.maintenance_spare_count_decisions'::regclass) and not relrowsecurity)
    or has_table_privilege('authenticated','public.maintenance_spare_stock_events','insert,truncate')
    or has_table_privilege('authenticated','public.maintenance_schedules','truncate')
    or has_table_privilege('authenticated','public.breakdown_logs','truncate')
    or has_table_privilege('authenticated','public.breakdown_spare_part_usage','truncate')
    or has_table_privilege('authenticated','public.stock_movements','truncate')
    or has_function_privilege('anon','public.save_maintenance_record(uuid,text,jsonb)','execute')
    or has_function_privilege('anon','public.resolve_maintenance_breakdown(uuid)','execute')
    or has_function_privilege('anon','public.reverse_maintenance_spare_usage(uuid,text)','execute')
    or has_function_privilege('anon','public.submit_maintenance_spare_count(uuid,uuid,numeric,text)','execute')
    or has_function_privilege('anon','public.decide_maintenance_spare_count(uuid,text,text)','execute') then
    raise exception 'FS batch 5: maintenance ledger and gateway privilege contract failed';
  end if;
end $$;

do $$ begin
  if not (select relrowsecurity from pg_class where oid='public.technical_documents'::regclass)
    or has_table_privilege('authenticated','public.technical_documents','insert,update,delete,truncate')
    or has_table_privilege('anon','public.technical_documents','insert,update,delete,truncate')
    or has_function_privilege('anon','public.technical_document_attachment(text,uuid,text,uuid,text,text,text)','execute')
    or not has_function_privilege('authenticated','public.technical_document_attachment(text,uuid,text,uuid,text,text,text)','execute') then
    raise exception 'FS batch 5: technical attachment gateway privilege contract failed';
  end if;
end $$;

do $$ begin
  if exists (
    select 1 from pg_class c
    where c.oid in ('public.energy_readings'::regclass,'public.energy_sources'::regclass)
      and (not c.relrowsecurity or has_table_privilege('authenticated',c.oid,'insert,update,delete,truncate')
        or has_table_privilege('anon',c.oid,'insert,update,delete,truncate'))
  ) or has_function_privilege('anon','public.apply_energy_command(uuid,text,jsonb)','execute')
    or not has_function_privilege('authenticated','public.apply_energy_command(uuid,text,jsonb)','execute') then
    raise exception 'FS batch 5: energy gateway privilege contract failed';
  end if;
end $$;

do $$ begin
  if not (select relrowsecurity from pg_class where oid='public.profitability_alerts'::regclass)
    or has_table_privilege('authenticated','public.profitability_alerts','insert,update,delete,truncate')
    or has_table_privilege('anon','public.profitability_alerts','insert,update,delete,truncate')
    or has_function_privilege('anon','public.acknowledge_profitability_alert(uuid)','execute')
    or not has_function_privilege('authenticated','public.acknowledge_profitability_alert(uuid)','execute') then
    raise exception 'FS batch 5: profitability acknowledgement privilege contract failed';
  end if;
end $$;

do $$ begin
  if exists (
    select 1 from pg_class c
    where c.oid in ('public.ai_interactions'::regclass,'public.quote_suggestions'::regclass,'public.whatsapp_templates'::regclass,
      'public.message_campaigns'::regclass,'public.outbound_messages'::regclass,'public.saved_reports'::regclass)
      and (not c.relrowsecurity or has_table_privilege('authenticated',c.oid,'insert,update,delete,truncate')
        or has_table_privilege('anon',c.oid,'insert,update,delete,truncate'))
  ) or exists (
    select 1 from unnest(array['public.record_quotation_assistant_analysis(uuid,text,text,jsonb)',
      'public.mark_quotation_suggestion(uuid,text,text)','public.save_whatsapp_record(uuid,text,jsonb)',
      'public.save_report_configuration(uuid,jsonb)']) as commands(signature)
    where has_function_privilege('anon',signature,'execute') or not has_function_privilege('authenticated',signature,'execute')
  ) or has_table_privilege('authenticated','private.fs_commercial_requests','select,insert,update,delete,truncate') then
    raise exception 'FS batch 5: quotation, WhatsApp and report command privilege contract failed';
  end if;
end $$;

do $$ begin
  if exists (
    select 1 from pg_class c
    where c.oid in ('public.aluminium_profiles'::regclass,'public.branches'::regclass,'public.technical_drawings'::regclass)
      and (not c.relrowsecurity or has_table_privilege('authenticated',c.oid,'insert,update,delete,truncate')
        or has_table_privilege('anon',c.oid,'insert,update,delete,truncate'))
  ) or exists (
    select 1 from unnest(array['public.create_catalog_records(uuid,text,jsonb,uuid)',
      'public.technical_drawing_registration(text,uuid,jsonb)']) as commands(signature)
    where has_function_privilege('anon',signature,'execute') or not has_function_privilege('authenticated',signature,'execute')
  ) then
    raise exception 'FS batch 5: catalog and drawing command privilege contract failed';
  end if;
end $$;

do $$ begin
  if exists (
    select 1 from pg_class c
    where c.oid in ('public.tasks'::regclass,'public.notifications'::regclass)
      and (not c.relrowsecurity or has_table_privilege('authenticated',c.oid,'insert,update,delete,truncate')
        or has_table_privilege('anon',c.oid,'insert,update,delete,truncate'))
  ) or not has_table_privilege('service_role','public.notifications','insert') then
    raise exception 'FS batch 6: manual work privilege contract failed';
  end if;
end $$;

do $$ begin
  if exists(select 1 from pg_constraint where contype='f' and confdeltype='c'
    and confrelid in ('public.quotes'::regclass,'public.orders'::regclass,'public.production_jobs'::regclass,
      'public.foundry_batches'::regclass,'public.dispatches'::regclass,'public.invoices'::regclass,'public.payments'::regclass)) then
    raise exception 'FS-42: a business history relationship still cascades'; end if;
  if exists(select 1 from pg_class where oid in ('public.payment_reversals'::regclass,'public.production_job_lines'::regclass,
    'public.stock_ledger_accounts'::regclass,'public.stock_movements'::regclass,'public.staff_access_reviews'::regclass,
    'public.billet_lot_identity_links'::regclass,'public.weighing_manual_approvals'::regclass) and not relrowsecurity) then
    raise exception 'FS batch 2: a new business table has no RLS'; end if;
  if exists(select 1 from pg_attribute where attrelid='public.invoice_items'::regclass and attname in ('packing_list_item_id','packing_dispatch_id') and attgenerated<>'s') then
    raise exception 'FS-114: packed keys must derive from the canonical source fields'; end if;
end $$;

-- Phase 2 consolidation contracts.
do $$ declare missing text; orphan text; begin
  -- Every scheduled Autopilot job must reach a handler through the ap_job_execute wrapper chain, and no dispatcher
  -- may be left outside it (each batch wrapped the previous one; a broken rename would silently drop jobs).
  with recursive chain(fn) as (
    select 'ap_job_execute'::text collate "C"
    union
    select m[1] from chain c join pg_proc p on p.pronamespace='private'::regnamespace and p.proname::text=c.fn
    cross join lateral regexp_matches(p.prosrc,'private\.([a-z0-9_]*job_execute[a-z0-9_]*)\(','g') m),
  reach as (select string_agg(p.prosrc,E'\n') src from pg_proc p where p.pronamespace='private'::regnamespace and p.proname::text in (select fn from chain))
  select string_agg(r.job_key,', ') into missing from private.ap_job_registry() r, reach where position(''''||r.job_key||'''' in reach.src)=0;
  if missing is not null then raise exception 'Phase 2: scheduled jobs without a reachable handler: %',missing; end if;
  with recursive chain(fn) as (
    select 'ap_job_execute'::text collate "C"
    union
    select m[1] from chain c join pg_proc p on p.pronamespace='private'::regnamespace and p.proname::text=c.fn
    cross join lateral regexp_matches(p.prosrc,'private\.([a-z0-9_]*job_execute[a-z0-9_]*)\(','g') m)
  select string_agg(p.proname,', ') into orphan from pg_proc p
  where p.pronamespace='private'::regnamespace and p.proname ~ 'job_execute' and p.proname::text not in (select fn from chain);
  if orphan is not null then raise exception 'Phase 2: dispatcher functions outside the ap_job_execute chain: %',orphan; end if;
  if not exists(select 1 from pg_trigger where tgrelid='public.inventory_items'::regclass and tgname='fs_inventory_ledger_balance'
    and tgdeferrable and tginitdeferred and tgenabled<>'D') then
    raise exception 'Phase 2: inventory balances must be checked against the stock ledger at commit'; end if;
  if not exists(select 1 from pg_class where oid='public.audit_trail'::regclass and 'security_invoker=true'=any(reloptions))
    or has_table_privilege('anon','public.audit_trail','select') then
    raise exception 'Phase 2: audit_trail must apply the readers'' RLS and stay closed to anon'; end if;
end $$;

-- Phase 3 orchestration contracts (20261213500000..700000).
do $$
begin
  if (select count(*) from information_schema.columns where table_schema = 'public' and table_name = 'domain_events'
      and column_name in ('event_version', 'correlation_id', 'causation_id')) <> 3 then
    raise exception 'Phase 3 contract: domain_events must carry event_version, correlation_id and causation_id';
  end if;
  if position('fs_events_reconcile' in (select prosrc from pg_proc where oid = 'private.fs_events_scan(uuid)'::regprocedure)) = 0 then
    raise exception 'Phase 3 contract: the scheduled event scan must reconcile failed emits';
  end if;
  if position('preparation_alerts' in (select prosrc from pg_proc where oid = 'private.olo_run_all(uuid,text)'::regprocedure)) = 0 then
    raise exception 'Phase 3 contract: the orchestration run must evaluate preparation deadlines';
  end if;
  if (select count(*) from pg_trigger where tgname = 'zzzz_phase3_handoff_alerts' and not tgisinternal and tgenabled <> 'D') <> 4 then
    raise exception 'Phase 3 contract: the four department handoff triggers must exist and be enabled';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.preparation_lead_times'::regclass)
     or has_function_privilege('anon', 'public.preparation_planning(text,jsonb)', 'execute') then
    raise exception 'Phase 3 contract: preparation lead times must keep RLS and refuse anon';
  end if;
end $$;

-- Phase 4 SOP engine contracts (20261213800000).
do $$
-- FS-102 moved each command into its own private function, so the rule is read across all of them.
declare v text := (select string_agg(prosrc, E'\n') from pg_proc where proname = 'guided_sop_command' or proname like 'guided\_sop\_command\_\_%');
begin
  if (select count(*) from private.sop_areas()) <> 36 then
    raise exception 'Phase 4 contract: the department coverage register must list the 36 §13.1 areas';
  end if;
  if position('sop_require_qualification' in v) = 0 or position('sop_step_evidence' in v) = 0 or position('allowed_steps' in v) = 0 then
    raise exception 'Phase 4 contract: guided SOP commands must check qualification, verify step evidence and enforce allowed steps';
  end if;
  if position('competency_standing' in (select prosrc from pg_proc where oid = 'private.sop_require_qualification(public.sop_execution_plans,uuid)'::regprocedure)) = 0 then
    raise exception 'Phase 4 contract: SOP qualification must use the shared competency standing rule';
  end if;
  if has_function_privilege('anon', 'public.sop_coverage_command(text,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'private.sop_step_evidence(uuid,uuid,text,jsonb,jsonb,numeric)', 'execute') then
    raise exception 'Phase 4 contract: SOP coverage must refuse anon and evidence checks must stay private';
  end if;
end $$;

-- Phase 5 planning contracts (20261213900000).
do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid = 'public.production_plan_slots'::regclass and tgname = 'aa_phase5_frozen_schedule' and tgenabled <> 'D') then
    raise exception 'Phase 5 contract: the frozen schedule guard must exist and be enabled on production_plan_slots';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.planning_policies'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.schedule_change_requests'::regclass)
     or has_function_privilege('anon', 'public.aps_command(text,jsonb)', 'execute')
     or has_table_privilege('authenticated', 'public.schedule_change_requests', 'insert') then
    raise exception 'Phase 5 contract: planning policy and reschedule requests keep RLS, refuse anon and are written only through aps_command';
  end if;
  if position('die_failure' in (select prosrc from pg_proc where oid = 'private.scenario_validate_changes(jsonb,jsonb)'::regprocedure)) = 0 then
    raise exception 'Phase 5 contract: scenarios must support die failure, billet shortage and delivery-date changes';
  end if;
end $$;

-- Phase 6 foundry intelligence contracts (20261213950000).
do $$
declare t text;
begin
  foreach t in array array['foundry_charge_materials','foundry_charge_material_prices','foundry_element_recoveries','foundry_cost_standards','foundry_heat_costs','foundry_metal_values'] loop
    if not (select relrowsecurity from pg_class where oid = format('public.%I', t)::regclass)
       or has_table_privilege('anon', format('public.%I', t), 'select')
       or has_table_privilege('authenticated', format('public.%I', t), 'insert')
       or has_table_privilege('authenticated', format('public.%I', t), 'update') then
      raise exception 'Phase 6 contract: % keeps RLS, refuses anon and is written only through foundry_intel_command', t;
    end if;
  end loop;
  if exists (select 1 from pg_policies where schemaname = 'public'
       and tablename in ('foundry_charge_material_prices','foundry_cost_standards','foundry_heat_costs','foundry_metal_values')
       and position('p6_cost_readable' in coalesce(qual, '')) = 0) then
    raise exception 'Phase 6 contract: price-bearing foundry tables are readable only by owner, admin and accounts';
  end if;
  if has_function_privilege('anon', 'public.foundry_intel_command(text,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'private.p6_heat_cost(uuid,uuid,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'private.p6_lot_value(uuid,text,uuid)', 'execute') then
    raise exception 'Phase 6 contract: heat costing is reachable only through foundry_intel_command';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'foundry_metal_values' and indexdef ~ 'UNIQUE.*scrap_lot_id') then
    raise exception 'Phase 6 contract: a scrap lot carries one metal value, so a credit is never counted twice';
  end if;
end $$;

-- Phase 7 MES and device contracts (20261214100000).
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.edge_device_health'::regclass)
     or has_table_privilege('anon', 'public.edge_device_health', 'select')
     or has_table_privilege('authenticated', 'public.edge_device_health', 'insert')
     or has_table_privilege('authenticated', 'public.edge_device_health', 'update') then
    raise exception 'Phase 7 contract: device health keeps RLS, refuses anon and is written only by instrument functions';
  end if;
  if has_function_privilege('anon', 'public.mes_command(text,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'private.p7_job_record(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'private.p7_device_health(uuid,uuid,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.record_instrument_rejection(uuid,text,text,text)', 'execute') then
    raise exception 'Phase 7 contract: MES reads go through mes_command; rejection logging is for device credentials only';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.press_recipe_revisions'::regclass and tgname = 'p7_recipe_scope_fixed') then
    raise exception 'Phase 7 contract: an approved recipe keeps its scope and limits';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'press_recipe_limits_need_source') then
    raise exception 'Phase 7 contract: recipe limits carry their engineering source';
  end if;
  if position('simulated' in pg_get_functiondef('public.ingest_foundry_instrument_packet(uuid,text,text,timestamptz,text,uuid,jsonb)'::regprocedure)) = 0 then
    raise exception 'Phase 7 contract: simulated device packets never post weighing or process evidence';
  end if;
end $$;
-- Phase 8 quality release, genealogy and QMS contracts (20261215100000).
do $$
declare t text;
begin
  foreach t in array array['public.quality_material_restrictions','public.quality_concessions','public.quality_engineering_documents'] loop
    if not (select relrowsecurity from pg_class where oid = t::regclass)
       or has_table_privilege('anon', t, 'select') or has_table_privilege('authenticated', t, 'select')
       or has_table_privilege('authenticated', t, 'insert') or has_table_privilege('authenticated', t, 'update') then
      raise exception 'Phase 8 contract: % keeps RLS and is read and written only through quality_release_command', t;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.quality_release_command(text,jsonb)', 'execute')
     or has_function_privilege('authenticated', 'private.p8_release_decision(uuid,text,uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'private.p8_assert_unrestricted(uuid,text,uuid,uuid,text)', 'execute') then
    raise exception 'Phase 8 contract: the release decision is read through quality_release_command only';
  end if;
  if (select count(*) from pg_trigger where tgname like 'a0_p8_guard_%' and not tgisinternal) <> 7 then
    raise exception 'Phase 8 contract: restrictions are enforced at allocation, issue, production start, packing, transfers and dispatch';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.quality_concessions'::regclass
      and pg_get_constraintdef(oid) like '%approved_by <> requested_by%') then
    raise exception 'Phase 8 contract: a concession is approved by a second person';
  end if;
  if position('Only a customer or drawing-revision restriction can be waived' in pg_get_functiondef('public.quality_release_command(text,jsonb)'::regprocedure)) = 0 then
    raise exception 'Phase 8 contract: concessions never waive recall, laboratory, inspection or containment holds';
  end if;
  if position('capability_note' in pg_get_functiondef('private.ap8_spc_chart(uuid,uuid,text)'::regprocedure)) = 0 then
    raise exception 'Phase 8 contract: SPC capability is gated on sample size and stability';
  end if;
end $$;

-- P6-F1 metal lot purchase prices (20261215200000).
do $$
declare t text; c text;
begin
  foreach t in array array['public.foundry_aluminium_scrap', 'public.foundry_external_aluminium_sources'] loop
    if has_table_privilege('anon', t, 'select') or has_table_privilege('authenticated', t, 'select')
       or to_regclass(t || '_authorized') is null or has_table_privilege('anon', t || '_authorized', 'select') then
      raise exception 'P6-F1 contract: % is read through its column grant or %_authorized only', t, t;
    end if;
    foreach c in array array['rate','base_amount','tax_amount','freight_amount','discount_amount','total_amount'] loop
      if has_column_privilege('authenticated', t, c, 'select')
         or pg_get_viewdef((t || '_authorized')::regclass) !~* ('then (s\.)?' || c || '\M') then
        raise exception 'P6-F1 contract: %.% is shown only to owner, admin and accounts', t, c;
      end if;
    end loop;
  end loop;
end $$;

-- Phase 9 die engineering and maintenance work orders (20261215300000).
do $$
declare t text;
begin
  foreach t in array array['die_engineering_approvals','die_dimensional_observations','die_failures','maintenance_cost_settings',
      'maintenance_condition_rules','maintenance_work_orders','maintenance_work_order_parts'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass)
       or has_table_privilege('anon', 'public.' || t, 'select') or has_table_privilege('authenticated', 'public.' || t, 'select')
       or has_table_privilege('authenticated', 'public.' || t, 'insert') then
      raise exception 'Phase 9 contract: public.% is reached only through die_engineering_command', t;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.die_engineering_command(text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.die_engineering_command(text,jsonb)', 'execute')
     or not (select prosecdef from pg_proc where oid = 'public.die_engineering_command(text,jsonb)'::regprocedure) then
    raise exception 'Phase 9 contract: die_engineering_command is a security-definer command for signed-in staff only';
  end if;
  if position('A different person must approve a condition rule' in pg_get_functiondef('public.die_engineering_command(text,jsonb)'::regprocedure)) = 0
     or position('Only the assigned technician or maintenance management' in pg_get_functiondef('public.die_engineering_command(text,jsonb)'::regprocedure)) = 0 then
    raise exception 'Phase 9 contract: condition rules need a second person and work orders move only by their technician or managers';
  end if;
  if position('''enforced'', false' in pg_get_functiondef('private.p9_die_fitness(uuid,uuid,uuid,text,numeric)'::regprocedure)) = 0 then
    raise exception 'Phase 9 contract: die fitness is advisory until owner decision D-21';
  end if;
end $$;

-- Phase 10 canonical inventory, integrity and retail counters (20261215400000).
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.inventory_retail_sites'::regclass)
     or has_table_privilege('anon', 'public.inventory_retail_sites', 'select') or has_table_privilege('authenticated', 'public.inventory_retail_sites', 'select')
     or has_table_privilege('authenticated', 'public.inventory_retail_sites', 'insert') then
    raise exception 'Phase 10 contract: public.inventory_retail_sites is reached only through inventory_authority_command';
  end if;
  if has_function_privilege('anon', 'public.inventory_authority_command(text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.inventory_authority_command(text,jsonb)', 'execute')
     or not (select prosecdef from pg_proc where oid = 'public.inventory_authority_command(text,jsonb)'::regprocedure) then
    raise exception 'Phase 10 contract: inventory_authority_command is a security-definer command for signed-in staff only';
  end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.stock_movements'::regclass and tgname = 'zz_p10_ledger_nonnegative'
      and tgdeferrable and tginitdeferred and not tgisinternal) then
    raise exception 'Phase 10 contract: the stock ledger must refuse, at commit, an outflow that leaves an account negative';
  end if;
  if position('p6_cost_roles' in pg_get_functiondef('public.inventory_authority_command(text,jsonb)'::regprocedure)) = 0 then
    raise exception 'Phase 10 contract: invoice amounts on the retail trace are limited to the cost roles';
  end if;
end $$;

-- Phase 11 authority completion, payment releases, metal register and profit by dimension (20261215500000).
do $$
declare t text;
begin
  foreach t in array array['payment_release_requests','commercial_control_settings'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || t)::regclass)
       or has_table_privilege('anon', 'public.' || t, 'select') or has_table_privilege('authenticated', 'public.' || t, 'select')
       or has_table_privilege('authenticated', 'public.' || t, 'insert') then
      raise exception 'Phase 11 contract: public.% is reached only through commercial_control_command', t;
    end if;
  end loop;
  if has_function_privilege('anon', 'public.commercial_control_command(text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.commercial_control_command(text,jsonb)', 'execute')
     or not (select prosecdef from pg_proc where oid = 'public.commercial_control_command(text,jsonb)'::regprocedure) then
    raise exception 'Phase 11 contract: commercial_control_command is a security-definer command for signed-in staff only';
  end if;
  if (select count(*) from pg_trigger where not tgisinternal and tgname in ('zz_p11_payment_release','zz_p11_authority_discount','zz_p11_authority_price_override',
      'zz_p11_authority_concession') and tgenabled <> 'D') <> 4 then
    raise exception 'Phase 11 contract: discount, payment, price override and concession are enforced by their guards';
  end if;
  if position('''discount'',''payment'',''concession'',''price_override''' in pg_get_functiondef('public.fs_authority(text,jsonb)'::regprocedure)) = 0 then
    raise exception 'Phase 11 contract: rules may be published for every authority type';
  end if;
end $$;

-- Phase 12 operational intelligence framework, recommendations and AI governance (20261215600000).
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.intelligence_settings'::regclass)
     or has_table_privilege('anon', 'public.intelligence_settings', 'select') or has_table_privilege('authenticated', 'public.intelligence_settings', 'select')
     or has_table_privilege('authenticated', 'public.intelligence_settings', 'insert') then
    raise exception 'Phase 12 contract: public.intelligence_settings is reached only through intelligence_command';
  end if;
  if has_function_privilege('anon', 'public.intelligence_command(text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.intelligence_command(text,jsonb)', 'execute')
     or not (select prosecdef from pg_proc where oid = 'public.intelligence_command(text,jsonb)'::regprocedure) then
    raise exception 'Phase 12 contract: intelligence_command is a security-definer command for signed-in staff only';
  end if;
  if has_function_privilege('authenticated', 'private.p12_signals(uuid)', 'execute') or has_function_privilege('authenticated', 'private.p12_governance(uuid)', 'execute') then
    raise exception 'Phase 12 contract: detectors and governance are read only through intelligence_command';
  end if;
  if (select count(*) from private.p12_catalog()) <> 18 or (select count(*) from private.p12_domains()) <> 15 then
    raise exception 'Phase 12 contract: 18 recommendation kinds across 15 domains';
  end if;
end $$;

-- Phase 13 role workspaces, workspace assignment and the management control tower (20261215700000).
do $$
begin
  if not (select relrowsecurity from pg_class where oid = 'public.workspace_assignments'::regclass)
     or has_table_privilege('anon', 'public.workspace_assignments', 'select') or has_table_privilege('authenticated', 'public.workspace_assignments', 'select')
     or has_table_privilege('authenticated', 'public.workspace_assignments', 'insert') then
    raise exception 'Phase 13 contract: public.workspace_assignments is reached only through workspace_command';
  end if;
  if has_function_privilege('anon', 'public.workspace_command(text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.workspace_command(text,jsonb)', 'execute')
     or not (select prosecdef from pg_proc where oid = 'public.workspace_command(text,jsonb)'::regprocedure) then
    raise exception 'Phase 13 contract: workspace_command is a security-definer command for signed-in staff only';
  end if;
  if has_function_privilege('authenticated', 'private.p13_attention(uuid,uuid,text,text)', 'execute')
     or has_function_privilege('authenticated', 'private.p13_control_tower(uuid,text)', 'execute') then
    raise exception 'Phase 13 contract: attention and the control tower are read only through workspace_command';
  end if;
  if (select count(*) from private.p13_workspaces()) <> 22 then
    raise exception 'Phase 13 contract: 22 workspaces';
  end if;
end $$;

-- Phase 14 configurator engineering integration read (20261215800000).
do $$
begin
  if has_function_privilege('anon', 'public.configurator_integration_command(text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.configurator_integration_command(text,jsonb)', 'execute')
     or not (select prosecdef from pg_proc where oid = 'public.configurator_integration_command(text,jsonb)'::regprocedure) then
    raise exception 'Phase 14 contract: configurator_integration_command is a security-definer read for signed-in staff only';
  end if;
  if has_function_privilege('authenticated', 'private.p14_configuration_findings(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'private.p14_integration_map(uuid,uuid)', 'execute') then
    raise exception 'Phase 14 contract: findings and the integration map are read only through configurator_integration_command';
  end if;
end $$;

-- Phase 15 security posture and audit coverage (20261216100000).
do $$
declare v_failed text;
begin
  if has_function_privilege('anon', 'public.governance_command(text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.governance_command(text,jsonb)', 'execute')
     or not (select prosecdef from pg_proc where oid = 'public.governance_command(text,jsonb)'::regprocedure) then
    raise exception 'Phase 15 contract: governance_command is a security-definer read for signed-in staff only';
  end if;
  select string_agg(check_key, ', ') into v_failed from private.p15_security_checks() where state = 'fail';
  if v_failed is not null then
    raise exception 'Phase 15 contract: database security checks fail: %', v_failed;
  end if;
end $$;

-- Phase 16 performance and observability (20261216200000).
do $$
declare v_failed text;
begin
  if has_function_privilege('anon', 'public.operations_health_command(text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.operations_health_command(text,jsonb)', 'execute')
     or not (select prosecdef from pg_proc where oid = 'public.operations_health_command(text,jsonb)'::regprocedure) then
    raise exception 'Phase 16 contract: operations_health_command is a security-definer read for signed-in staff only';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.operational_incidents'::regclass)
     or has_table_privilege('authenticated', 'public.operational_incidents', 'update')
     or has_table_privilege('anon', 'public.operational_incidents', 'select') then
    raise exception 'Phase 16 contract: operational_incidents changes only through the command';
  end if;
  select string_agg(check_key || ' (' || finding_count || ')', ', ') into v_failed from private.p16_performance_checks() where state = 'fail';
  if v_failed is not null then
    raise exception 'Phase 16 contract: performance checks fail: %', v_failed;
  end if;
end $$;

-- Phase 17 business continuity (20261216300000).
do $$
declare v_table text;
begin
  if has_function_privilege('anon', 'public.continuity_command(text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.continuity_command(text,jsonb)', 'execute')
     or not (select prosecdef from pg_proc where oid = 'public.continuity_command(text,jsonb)'::regprocedure) then
    raise exception 'Phase 17 contract: continuity_command is a security-definer command for signed-in staff only';
  end if;
  foreach v_table in array array['continuity_backups', 'continuity_drills'] loop
    if not (select relrowsecurity from pg_class where oid = ('public.' || v_table)::regclass)
       or has_table_privilege('authenticated', 'public.' || v_table, 'insert') or has_table_privilege('authenticated', 'public.' || v_table, 'update')
       or has_table_privilege('authenticated', 'public.' || v_table, 'delete') or has_table_privilege('anon', 'public.' || v_table, 'select')
       or not exists (select 1 from pg_trigger where tgrelid = ('public.' || v_table)::regclass and tgname = 'p17_keep_record') then
      raise exception 'Phase 17 contract: % is append-only and written only through the command', v_table;
    end if;
  end loop;
  if (select (private.p17_objectives() ->> 'rpo_minutes')::int) <> 1440 or (select (private.p17_objectives() ->> 'rto_minutes')::int) <> 480 then
    raise exception 'Phase 17 contract: the approved objectives are one day of data and eight hours to recover';
  end if;
  -- FS-45: only the database connection of the office computer records its own receipts.
  if has_function_privilege('authenticated', 'private.record_office_backup(jsonb)', 'execute') or has_function_privilege('service_role', 'private.record_office_backup(jsonb)', 'execute') then
    raise exception 'FS-45 contract: record_office_backup is not callable through the API';
  end if;
end $$;

-- Phase 18 canonical KPI dictionary (20261216400000).
do $$
begin
  if has_function_privilege('anon', 'public.kpi_command(text,jsonb)', 'execute')
     or not has_function_privilege('authenticated', 'public.kpi_command(text,jsonb)', 'execute')
     or not (select prosecdef from pg_proc where oid = 'public.kpi_command(text,jsonb)'::regprocedure) then
    raise exception 'Phase 18 contract: kpi_command is a security-definer read for signed-in staff only';
  end if;
  if has_function_privilege('authenticated', 'private.p18_kpi_values(uuid,date,date,text)', 'execute')
     or has_function_privilege('authenticated', 'private.p18_workspace_base(date,date)', 'execute') then
    raise exception 'Phase 18 contract: the KPI computations are reachable only through their gateways';
  end if;
  if (select count(*) from private.p18_kpi_dictionary()) < 80
     or exists (select key from private.p18_kpi_dictionary() group by key having count(*) > 1) then
    raise exception 'Phase 18 contract: the KPI dictionary mirror is incomplete or has duplicate keys';
  end if;
  if exists (select 1 from pg_proc where pronamespace = 'private'::regnamespace and strpos(prosrc, 'round(v2 * 100 / nullif(v, 0), 1), case when coalesce(v, 0) > 0 then') > 0) then
    raise exception 'Phase 18 contract: the control tower must read the canonical order profitability';
  end if;
end $$;

-- FS-89: a session writes a table directly only where the allowlist names the server action that does so.
do $$ declare v text; begin
  select string_agg(c.relname || ' ' || op, ', ' order by c.relname, op) into v
  from pg_class c cross join unnest(array['INSERT','UPDATE','DELETE']) op
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v')
    and (has_table_privilege('authenticated', c.oid, op) or (op <> 'DELETE' and has_any_column_privilege('authenticated', c.oid, op)))
    and not exists (select 1 from private.fs_direct_write_allowlist a where (a.table_name, a.operation) = (c.relname, op));
  if v is not null then raise exception 'FS-89 contract: direct writes without a listed server action: %', v; end if;
end $$;

-- FS-43: every business table has row security, and nobody outside a session reads or writes one.
do $$ declare v text; begin
  select string_agg(relname, ', ' order by relname) into v from pg_class where relnamespace = 'public'::regnamespace and relkind in ('r','p') and not relrowsecurity;
  if v is not null then raise exception 'FS-43 contract: tables without row security: %', v; end if;
  select string_agg(relname, ', ' order by relname) into v from pg_class c where relnamespace = 'public'::regnamespace and relkind in ('r','p','v')
    and (has_table_privilege('anon', oid, 'select') or has_table_privilege('anon', oid, 'insert') or has_table_privilege('anon', oid, 'update') or has_table_privilege('anon', oid, 'delete'));
  if v is not null then raise exception 'FS-43 contract: tables open without a sign-in: %', v; end if;
end $$;

-- FS-101: a new trigger on a core table states what it is for.
do $$ declare v text; begin
  select string_agg(c.relname || '.' || t.tgname, ', ') into v from pg_trigger t join pg_class c on c.oid = t.tgrelid
  where not t.tgisinternal and c.relnamespace = 'public'::regnamespace and c.relname in ('dispatches','invoices','orders','production_jobs','quotes')
    and coalesce(obj_description(t.oid, 'pg_trigger'), '') !~ '\S';
  if v is not null then raise exception 'FS-101 contract: comment on trigger is missing for %', v; end if;
end $$;

-- FS-102: large commands stay split. The first five listed functions are single reads or not built from separate
-- commands. The doc_ and trade_ ones reached main later and are still to be split; no other may be added.
do $$ declare v text; begin
  select string_agg(p.proname || ' ' || length(replace(p.prosrc, E'\r', '')), ', ') into v from pg_proc p
  where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and length(replace(p.prosrc, E'\r', '')) > 20000
    and p.proname not in ('collaboration_workflow_command','die_engineering_command','get_operation_database_page','p12_signals','p18_kpi_values',
      'doc_dataset_catalog','doc_list_catalog','doc_type_catalog','document_command','document_read',
      'trade_cmd_books','trade_cmd_notes','trade_cmd_order','trade_cmd_setup','trade_cmd_supply','trade_read','trade_report','trade_special');
  if v is not null then raise exception 'FS-102 contract: split these functions into one per command: %', v; end if;
end $$;

-- FS-103: one permissive policy per table and action, and no index that repeats another.
do $$ declare v text; begin
  select string_agg(tablename || ' ' || a, ', ') into v from (
    select tablename, a from pg_policies p, unnest(case when cmd = 'ALL' then array['SELECT','INSERT','UPDATE','DELETE'] else array[cmd] end) a
    where schemaname = 'public' and permissive = 'PERMISSIVE' group by 1, 2 having count(*) > 1) x;
  if v is not null then raise exception 'FS-103 contract: overlapping policies on %', v; end if;
  select string_agg(r, ', ') into v from (select indrelid::regclass::text r from pg_index join pg_class c on c.oid = indrelid where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace)
    group by indrelid, indkey::text, indclass::text, coalesce(pg_get_expr(indpred, indrelid), ''), coalesce(pg_get_expr(indexprs, indrelid), ''), indoption::text having count(*) > 1) x;
  if v is not null then raise exception 'FS-103 contract: repeated indexes on %', v; end if;
end $$;

-- FS-104: a text state column has a list of values, or a stated reason for being free text.
do $$ declare v text; begin
  select string_agg(c.table_name || '.' || c.column_name, ', ') into v from information_schema.columns c
  join pg_class k on k.relname = c.table_name and k.relnamespace = 'public'::regnamespace and k.relkind = 'r'
  where c.table_schema = 'public' and c.data_type = 'text' and c.column_name ~ '(^|_)(status|stage|state)$'
    and not exists (select 1 from pg_constraint x join pg_attribute a on a.attrelid = x.conrelid and a.attnum = any(x.conkey)
      where x.conrelid = k.oid and x.contype in ('c','f') and a.attname = c.column_name)
    and not exists (select 1 from private.fs_state_columns s where (s.table_name, s.column_name) = (c.table_name, c.column_name) and s.free_text_reason is not null);
  if v is not null then raise exception 'FS-104 contract: state columns without a list: %', v; end if;
end $$;

-- Core pilot quote approval coverage.
do $$
begin
  if has_function_privilege('anon', 'private.pilot_missing_quote_approval_types(uuid)', 'execute')
     or has_function_privilege('authenticated', 'private.pilot_missing_quote_approval_types(uuid)', 'execute')
     or has_function_privilege('service_role', 'private.pilot_missing_quote_approval_types(uuid)', 'execute') then
    raise exception 'Core pilot contract: quote approval coverage is private to the acceptance gate';
  end if;
  if has_function_privilege('authenticated', 'private.exact_quote_invoice_goods_amount(public.packing_list_items,text,numeric,numeric,numeric)', 'execute')
     or has_function_privilege('authenticated', 'private.lock_exact_quote_invoice_order(uuid,uuid)', 'execute')
     or has_function_privilege('anon', 'private.exact_quote_invoice_goods_amount(public.packing_list_items,text,numeric,numeric,numeric)', 'execute') then
    raise exception 'Core pilot contract: quote-based allocation and its order lock are private to invoice workflows';
  end if;
  if strpos(pg_get_functiondef('private.save_invoice_atomic(uuid,jsonb,jsonb,boolean)'::regprocedure), 'private.lock_exact_quote_invoice_order') = 0
     or strpos(pg_get_functiondef('private.save_reviewed_invoice_atomic(uuid,jsonb,jsonb,boolean)'::regprocedure), 'private.lock_exact_quote_invoice_order') = 0 then
    raise exception 'Core pilot contract: invoice review and save must share the accepted-quote order lock';
  end if;
  if has_function_privilege('authenticated','private.issue_work_order_spare(uuid,uuid,jsonb)','execute')
     or has_function_privilege('anon','private.issue_work_order_spare(uuid,uuid,jsonb)','execute')
     or not (select relrowsecurity from pg_class where oid='private.work_order_spare_issue_requests'::regclass)
     or has_table_privilege('authenticated','private.work_order_spare_issue_requests','insert') then
    raise exception 'Core pilot contract: actual work-order spare issue must use the authenticated engineering gateway';
  end if;
  if has_function_privilege('anon','private.pilot_purchase_receipt_match(uuid,uuid,uuid)','execute')
     or has_function_privilege('authenticated','private.pilot_purchase_receipt_match(uuid,uuid,uuid)','execute')
     or has_function_privilege('service_role','private.pilot_purchase_receipt_match(uuid,uuid,uuid)','execute') then
    raise exception 'Core pilot contract: certified receipt matching is private to the purchase lifecycle';
  end if;
  if has_table_privilege('authenticated','public.foundry_batches','update')
     or has_function_privilege('anon','public.save_foundry_record(text,uuid,uuid,timestamptz,jsonb)','execute')
     or strpos(pg_get_functiondef('public.save_foundry_record(text,uuid,uuid,timestamptz,jsonb)'::regprocedure),'''charge_basis''')=0 then
    raise exception 'Core pilot contract: weighed heat creation and progression use the scoped foundry save command';
  end if;
  if has_function_privilege('anon','private.pilot_tally_supplier_rows(uuid,date,jsonb)','execute')
     or has_function_privilege('authenticated','private.pilot_tally_supplier_rows(uuid,date,jsonb)','execute')
     or has_function_privilege('service_role','private.pilot_tally_supplier_rows(uuid,date,jsonb)','execute')
     or strpos(pg_get_functiondef('private.ap5_close_checklist(uuid,date)'::regprocedure),'private.pilot_tally_supplier_rows')=0 then
    raise exception 'Core pilot contract: supplier comparison is private and feeds the month close';
  end if;
  if has_table_privilege('authenticated','public.accounting_period_locks','insert')
     or has_table_privilege('authenticated','public.accounting_period_locks','update')
     or has_table_privilege('authenticated','public.accounting_period_locks','delete')
     or strpos(pg_get_functiondef('private.set_books_locked_through(date,text)'::regprocedure),'The books lock cannot move back')=0 then
    raise exception 'Core pilot contract: lifetime books lock advances only and history is closed to direct client writes';
  end if;
  if has_function_privilege('authenticated','private.core_pilot_press_move_hold(public.production_plan_slots)','execute')
     or has_function_privilege('anon','private.core_pilot_guard_released_slot_move()','execute')
     or has_function_privilege('service_role','private.core_pilot_guard_released_slot_move()','execute')
     or has_table_privilege('authenticated','public.schedule_change_requests','update')
     or (select count(*) from pg_trigger where tgrelid='public.production_plan_slots'::regclass and tgenabled<>'D'
          and tgname in ('ab_core_pilot_guard_released_slot_move','ab_core_pilot_guard_released_slot_delete'))<>2
     or strpos(pg_get_functiondef('public.aps_command(text,jsonb)'::regprocedure),'private.core_pilot_press_move_hold')=0 then
    raise exception 'Core pilot contract: released press revisions require an active hold, approved request and protected application proof';
  end if;
  if has_function_privilege('authenticated','private.core_pilot_post_finishing_explanation()','execute')
     or has_function_privilege('anon','private.core_pilot_keep_finishing_explanation()','execute')
     or has_function_privilege('service_role','private.core_pilot_post_finishing_explanation()','execute')
     or has_table_privilege('authenticated','public.finishing_custody_adjustments','update')
     or has_table_privilege('service_role','public.finishing_custody_adjustments','insert')
     or (select count(*) from pg_trigger where tgrelid='public.finishing_custody_adjustments'::regclass and tgenabled<>'D'
          and tgname in ('core_pilot_finishing_explanation_post','core_pilot_finishing_explanation_history'))<>2 then
    raise exception 'Core pilot contract: finishing settlement and reversal must post through the protected custody journal';
  end if;
  if has_function_privilege('authenticated','private.core_pilot_sync_vendor_settlement()','execute')
     or has_function_privilege('service_role','private.fs_post_vendor_ledger_balance(uuid,uuid,text,date,uuid)','execute')
     or has_table_privilege('authenticated','private.fs_vendor_custody_rows','select')
     or not exists (select 1 from pg_trigger where tgrelid='public.finishing_custody_adjustments'::regclass
          and tgname='zz_core_pilot_sync_vendor_settlement' and tgenabled<>'D') then
    raise exception 'Core pilot contract: the vendor stock projection must follow the posted custody settlement only';
  end if;
  if strpos(pg_get_functiondef('private.enforce_accounting_period_lock()'::regprocedure),'from public.companies where id = v_company for key share')=0
     or strpos(pg_get_functiondef('private.ap5_previous_period(text,jsonb)'::regprocedure),'from public.companies where id = c.company_id for update')=0
     or strpos(pg_get_functiondef('private.ap_open_reopen(uuid,date)'::regprocedure),'clock_timestamp()')=0
     or has_function_privilege('authenticated','private.ap_open_reopen(uuid,date)','execute')
     or (select count(*) from pg_trigger where tgfoid='private.enforce_accounting_period_lock()'::regprocedure and tgenabled='O')<>8 then
    raise exception 'Core pilot contract: dated finance postings wait for month close and reclose, and expired correction windows stay closed';
  end if;
end $$;
