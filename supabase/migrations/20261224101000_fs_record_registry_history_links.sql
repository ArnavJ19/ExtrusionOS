-- FS-79, FS-117 and FS-131. More record types in the shared registry, which now also drives search
-- and the History panel for them, and one existence check for type-and-id links.
begin;
set local lock_timeout = '10s';

alter table public.entity_types add column registry_read boolean not null default false;
comment on column public.entity_types.registry_read is
  'The record is read only through commands, so search and history use search_roles instead of a table grant.';

insert into public.entity_types (
  type_key, table_name, display_label, page_url_pattern, search_number_fields, search_title_field,
  search_status_field, search_keyword_fields, search_read_relation, search_roles, registry_read
) values
  ('die_preparation', 'die_preparations', 'Die preparation', '/dies/preparation/{id}', null::text[], 'oven_reference', 'status', null::text[], 'die_preparations', array['owner','admin','production_manager','production','factory_manager','quality','viewer'], true),
  ('customer_complaint', 'customer_complaints', 'Customer complaint', '/quality/complaints/{id}', array['complaint_number'], 'description', 'status', array['customer_reference','category'], 'customer_complaints', array['owner','admin','sales_manager','sales','production_manager','production','factory_manager','inventory_manager','dispatch_manager','dispatch','accounts','quality','viewer'], true),
  ('quality_ncr', 'quality_ncrs', 'Non-conformance report', '/quality/ncrs/{id}', array['ncr_number'], 'title', 'status', null::text[], 'quality_ncrs', array['owner','admin','quality','production_manager'], true),
  ('inspection_plan', 'inspection_plans', 'Inspection plan', '/quality/plans/{id}', null::text[], 'standard_reference', 'status', array['temper','surface_class'], 'inspection_plans', array['owner','admin','production_manager','quality','viewer'], true),
  ('alloy_specification', 'alloy_specifications', 'Alloy specification', '/quality/alloy-specifications/{id}', array['alloy'], 'source_reference', 'status', array['standard_reference'], 'alloy_specifications', array['owner','admin','production_manager','production','factory_manager','inventory_manager','quality'], true),
  ('quality_containment', 'quality_containments', 'Quality containment', '/quality/containment/{id}', array['containment_number'], 'defect', 'status', array['stage'], 'quality_containments', array['owner','admin','production_manager','production','factory_manager','quality','viewer'], true),
  ('quality_reversal', 'quality_reversals', 'Quality reversal', '/quality/reversals/{id}', array['reversal_number'], 'reason', null, array['reference'], 'quality_reversals', array['owner','admin','production_manager','production','factory_manager','quality','viewer'], true),
  ('billet_certificate', 'billet_certificates', 'Mill test certificate', '/quality/certificates/{id}', array['heat_number'], 'file_name', 'status', array['alloy'], 'billet_certificates', array['owner','admin','production_manager','factory_manager','inventory_manager','quality'], true),
  ('quote_enquiry', 'quote_enquiries', 'Quote enquiry', '/quotes/enquiries/{id}', array['enquiry_number'], 'sender_name', 'status', array['sender_phone'], 'quote_enquiries', array['owner','admin','sales_manager','sales'], true),
  ('rate_card', 'rate_cards', 'Rate card', '/quotes/rate-cards/{id}', array['card_number'], 'customer_name', null, null::text[], 'rate_cards', array['owner','admin','sales_manager','sales','accounts'], true),
  ('development_project', 'development_projects', 'Profile development', '/profiles/development/{id}', array['project_number'], 'title', 'stage', array['drawing_reference','sample_reference'], 'development_projects', array['owner','admin','sales_manager','sales','production_manager','production','factory_manager','quality'], true),
  ('safety_incident', 'safety_incidents', 'Safety incident', '/safety/{id}', array['incident_number'], 'area', 'status', array['kind','severity'], 'safety_incidents', array['owner','admin','sales_manager','sales','production_manager','production','factory_manager','inventory_manager','dispatch_manager','dispatch','accounts','quality','viewer'], true),
  ('safety_permit', 'safety_permits', 'Work permit', '/safety/permits/{id}', array['permit_number'], 'work_description', 'status', array['area','permit_type'], 'safety_permits', array['owner','admin','sales_manager','sales','production_manager','production','factory_manager','inventory_manager','dispatch_manager','dispatch','accounts','quality','viewer'], true),
  ('maintenance_work_order', 'maintenance_work_orders', 'Maintenance work order', '/maintenance/work-orders/{id}', array['work_order_number'], 'title', 'status', array['priority'], 'maintenance_work_orders', array['owner','admin','production_manager'], true),
  ('scrap_sale', 'scrap_sales', 'Scrap sale', '/foundry/scrap-sales/{id}', array['sale_number'], 'invoice_number', 'status', array['vehicle_registration','weighbridge_ref'], 'scrap_sales', array['owner','admin','production_manager','factory_manager','inventory_manager','accounts'], true),
  ('scrap_receipt', 'foundry_scrap_receipts', 'Scrap receipt', '/foundry/scrap/receipts/{id}', array['receipt_number'], 'vehicle_number', 'status', array['challan_number','weighbridge_reference','invoice_number'], 'foundry_scrap_receipts', array['owner','admin','production_manager','production','factory_manager','accounts'], true),
  ('finished_goods_transfer', 'fg_transfers', 'Finished-goods transfer', '/packaging/fg-transfers/{id}', array['transfer_number'], null, 'status', null::text[], 'fg_transfers', array['owner','admin','production_manager','production','factory_manager','inventory_manager','dispatch_manager','dispatch','viewer'], true),
  ('shift_handover', 'shift_handovers', 'Shift handover', '/production/handover/{id}', null::text[], 'shift_label', 'status', array['prepared_by_name'], 'shift_handovers', array['owner','admin','production_manager','production','factory_manager','dispatch_manager','quality','viewer'], true),
  ('press_register', 'register_captures', 'Press register', '/production/registers/{id}', array['capture_number'], 'file_name', 'status', array['shift_day'], 'register_captures', array['owner','admin','production_manager','production','factory_manager'], true),
  ('system_configuration', 'system_configurations', 'Door or window project', '/systems-configurator/projects/{id}', array['configuration_number'], 'project_name', 'status', array['design_reference','location_label'], 'system_configurations', array['owner','admin','sales_manager','sales','production_manager','production','factory_manager','inventory_manager','accounts','viewer'], true),
  ('system_template', 'system_templates', 'Door or window template', '/systems-configurator/templates/{id}', array['template_code'], 'template_name', null, array['system_type'], 'system_templates', array['owner','admin','sales_manager','sales','production_manager','production','factory_manager','inventory_manager','accounts','viewer'], true),
  ('task_blueprint', 'task_blueprints', 'Task blueprint', '/tasks/blueprints/{id}', null::text[], 'title', null, array['task_kind'], 'task_blueprints', array['owner','admin','sales_manager','sales','production_manager','production','factory_manager','inventory_manager','dispatch_manager','dispatch','accounts','quality','viewer'], true),
  ('operating_procedure', 'operating_procedures', 'Operating procedure', '/tasks/procedures/{id}', null::text[], 'title', null, array['scope_label'], 'operating_procedures', array['owner','admin','sales_manager','sales','production_manager','production','factory_manager','inventory_manager','dispatch_manager','dispatch','accounts','quality','viewer'], true),
  ('task_trigger_rule', 'task_trigger_rules', 'Task trigger rule', '/tasks/triggers/{id}', null::text[], 'name', null, array['event_type'], 'task_trigger_rules', array['owner','admin','factory_manager'], true),
  ('supplier_comparison', 'supplier_comparison_requests', 'Supplier comparison', '/vendors/comparisons/{id}', null::text[], 'title', null, array['specification'], 'supplier_comparison_requests', array['owner','admin','accounts'], true),
  ('loading_session', 'loading_sessions', 'Loading session', '/dispatches/loading/{id}', array['vehicle_number'], 'transporter_name', 'status', array['lr_number','driver_name'], 'loading_sessions', array['owner','admin','factory_manager','inventory_manager','dispatch_manager','dispatch'], true),
  ('order_exception', 'olo_exceptions', 'Order exception', '/orders/exceptions/{id}', array['exception_number'], 'title', 'status', array['code','severity'], 'olo_exceptions', array['owner','admin','sales_manager','sales','production_manager','production','factory_manager','inventory_manager','dispatch_manager','dispatch','accounts','quality','viewer'], true),
  ('expense_payment', 'expense_payments', 'Supplier payment', '/expenses/payments/{id}', array['reference_number'], 'payment_method', 'status', array['bank_account'], 'expense_payments', array['owner','admin','accounts','viewer'], true),
  ('gate_pass', 'returnable_gate_passes', 'Returnable gate pass', '/inventory/workflows/gate-passes/{id}', array['pass_number'], 'item_label', 'status', array['serial_ref','custodian_name'], 'returnable_gate_passes', array['owner','admin','factory_manager','production_manager','production','quality','inventory_manager','dispatch_manager','dispatch','viewer'], true),
  ('supplier_claim', 'supplier_claims', 'Supplier claim', '/vendors/workflows/supplier-claims/{id}', array['claim_number'], 'claim_type', 'status', null::text[], 'supplier_claims', array['owner','admin','factory_manager','inventory_manager','accounts','quality'], true),
  ('return_authorization', 'return_authorizations', 'Return authorisation', '/dispatches/workflows/return-resolution/{id}', null::text[], 'reason', 'status', array['response'], 'return_authorizations', array['owner','admin','sales_manager','sales','factory_manager','inventory_manager','dispatch_manager','accounts','quality','viewer'], true),
  ('quote_reprice', 'quote_reprice_runs', 'Repricing run', '/quotes/reprice/{id}', null::text[], 'source', null, array['rate_day'], 'quote_reprice_runs', array['owner','admin','sales_manager','sales','accounts'], true);

-- Same company, active staff (never a dealer sign-in), a role that may open the page, and a live row.
create function private.fs_registry_record_visible(p_company uuid, p_type text, p_record uuid)
returns boolean language plpgsql stable security definer cost 1000 set search_path = pg_catalog as $$
declare source public.entity_types; actor_role text; visible boolean;
begin
  if p_company is null or p_company is distinct from private.get_current_user_company_id() then return false; end if;
  select role::text into actor_role from public.app_users
    where id = auth.uid() and company_id = p_company and is_active and dealer_id is null;
  select * into source from public.entity_types where type_key = p_type and registry_read;
  if source.type_key is null or actor_role is null or not actor_role = any(source.search_roles) then return false; end if;
  execute format('select exists(select 1 from public.%I where company_id = $1 and id = $2)', source.table_name)
    into visible using p_company, p_record;
  return visible;
end
$$;
revoke all on function private.fs_registry_record_visible(uuid,text,uuid) from public, anon, authenticated;
grant execute on function private.fs_registry_record_visible(uuid,text,uuid) to authenticated;

do $visible$
declare v_def text := replace(pg_get_functiondef('private.fs_search_record_visible(uuid,text,uuid)'::regprocedure), E'\r', '');
  v_anchor constant text := '  select * into source from public.entity_types where type_key=p_type;';
begin
  if strpos(v_def, v_anchor) = 0 then raise exception 'Review the installed search visibility rule before extending it'; end if;
  execute replace(v_def, v_anchor, v_anchor || E'\n  if source.registry_read then return private.fs_registry_record_visible(p_company,p_type,p_record); end if;');
end
$visible$;

do $index$
declare source public.entity_types;
begin
  for source in select * from public.entity_types e where e.search_roles is not null
    and private.history_source(e.table_name) is null order by e.table_name loop
    if source.registry_read then
    execute format('create trigger fs_sync_search_index after insert or update or delete on public.%I
      for each row execute function private.fs_sync_search_index(%L)', source.table_name, source.type_key);
    execute format('insert into public.search_index (company_id, type_key, record_id, record_number, title, status, match_number, match_text)
      select r.company_id, $2, r.id, p.* from public.%I r cross join lateral private.fs_search_projection($1, to_jsonb(r)) p', source.table_name)
      using source, source.type_key;
    end if;
    -- History needs the before and after values of each change.
    if not exists (select 1 from pg_trigger where tgrelid = to_regclass('public.' || source.table_name)
      and tgfoid = 'private.audit_row_change()'::regprocedure) then
      execute format('create trigger fs79_audit_history after insert or update or delete on public.%I
        for each row execute function private.audit_row_change(%L%s)', source.table_name, source.table_name,
        case when source.search_number_fields is null then '' else format(', %L', source.search_number_fields[1]) end);
    end if;
  end loop;
end
$index$;

-- History: any searchable registry type maps to its table; the fixed list still serves the earlier types.
alter function private.history_source(text) rename to fs79_fixed_history_source;
create function private.history_source(p_type text) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(private.fs79_fixed_history_source(p_type),
    (select e.table_name from public.entity_types e where e.search_roles is not null and p_type in (e.type_key, e.table_name)))
$$;
revoke all on function private.history_source(text) from public, anon, authenticated;
grant execute on function private.history_source(text), private.fs79_fixed_history_source(text) to authenticated;

do $history$
declare v_def text; v_new text;
begin
  v_def := replace(pg_get_functiondef('private.history_source_visible(text,uuid,uuid)'::regprocedure), E'\r', '');
  v_new := replace(v_def, $a$  if source_table = 'packaging_materials' then$a$,
    $b$  if private.fs79_fixed_history_source(p_type) is null then
    return private.fs_search_record_visible(p_company,(select e.type_key from public.entity_types e where e.table_name = source_table),p_id);
  end if;
  if source_table = 'packaging_materials' then$b$);
  if v_new = v_def then raise exception 'Review the installed history access rule before extending it'; end if;
  execute v_new;

  -- Registry types keep every plain value except identifiers, phone numbers, file paths and hashes.
  v_def := replace(pg_get_functiondef('private.project_record_history(public.audit_logs_enterprise)'::regprocedure), E'\r', '');
  v_new := replace(v_def, E'  if source_table is null or a.entity_id is null then return; end if;',
    $b$  if source_table is null or a.entity_id is null then return; end if;
  if private.fs79_fixed_history_source(source_table) is null then
    select coalesce(array_agg(k), '{}') into history_fields
    from (select jsonb_object_keys(before_row) k union select jsonb_object_keys(after_row)) keys
    where k <> 'id' and k !~ '(_id|_by|_ids|_hash|sha256|_path|_phone|fingerprint|^created_at|^updated_at|request_payload)$';
  end if;$b$);
  if v_new = v_def then raise exception 'Review the installed history projection before extending it'; end if;
  execute v_new;
end
$history$;

-- Tasks and notifications store the registry name. Incident actions were looked up by table name, so an incident
-- could otherwise have been closed while its corrective actions were still open.
do $incident$
declare v_def text := replace(pg_get_functiondef('public.ap_floor(text,jsonb)'::regprocedure), E'\r', ''); v_old constant text := 'k.related_entity_type = ''safety_incidents''';
begin
  if (select count(*) from regexp_matches(v_def, 'k\.related_entity_type = ''safety_incidents''', 'g')) < 3 then raise exception 'Review how incident actions are found before registering incidents'; end if;
  execute replace(v_def, v_old, 'k.related_entity_type in (''safety_incident'',''safety_incidents'')');
end
$incident$;

-- Which columns point at "some record", and what the database promises about each.
--   checked  : a registered type must name an existing record of the same company
--   reported : the nightly link check lists missing sources; the writer uses its own vocabulary
--   history  : kept after the record is gone, so never checked
create table private.fs_link_columns (
  table_name text primary key, type_column text, id_column text,
  mode text not null check (mode in ('checked','reported','history')),
  aliases jsonb not null default '{}'::jsonb check (jsonb_typeof(aliases) = 'object'), note text,
  check ((mode = 'history') = (type_column is null)), check ((mode = 'history') = (note is not null))
);
revoke all on private.fs_link_columns from public, anon, authenticated;
insert into private.fs_link_columns(table_name, type_column, id_column, mode, aliases, note) values
  ('ai_interactions', 'related_entity_type', 'related_entity_id', 'checked', '{}'::jsonb, null),
  ('approval_decisions', 'source_type', 'source_id', 'checked', '{}'::jsonb, null),
  ('automation_effects', 'source_type', 'source_id', 'checked', '{}'::jsonb, null),
  ('boundary_reconciliations', 'source_type', 'source_id', 'checked', '{}'::jsonb, null),
  ('checklist_responses', 'related_entity_type', 'related_entity_id', 'checked', '{}'::jsonb, null),
  ('customer_project_links', 'entity_type', 'entity_id', 'checked', '{}'::jsonb, null),
  ('document_communications', 'entity_type', 'entity_id', 'checked', '{}'::jsonb, null),
  ('document_packs', 'related_entity_type', 'related_entity_id', 'checked', '{}'::jsonb, null),
  ('exception_requests', 'entity_type', 'entity_id', 'checked', '{}'::jsonb, null),
  ('outbound_messages', 'related_entity_type', 'related_entity_id', 'checked', '{}'::jsonb, null),
  ('qr_codes', 'entity_type', 'entity_id', 'checked', '{}'::jsonb, null),
  ('operator_location_history', 'entity_type', 'entity_id', 'checked', '{}'::jsonb, null),
  ('improvement_problem_links', 'source_type', 'source_id', 'checked', '{}'::jsonb, null),
  ('floor_media', 'parent_kind', 'parent_id', 'checked', '{"breakdown":"breakdown_log","ncr":"quality_ncr"}'::jsonb, null),
  ('quality_ncrs', 'source_kind', 'source_id', 'checked', '{"complaint":"customer_complaint"}'::jsonb, null),
  ('authority_approvals', 'source_type', 'source_id', 'reported', '{}'::jsonb, null),
  ('alert_resolutions', 'source_kind', 'source_id', 'reported', '{}'::jsonb, null),
  ('scan_events', 'entity_type', 'entity_id', 'reported', '{}'::jsonb, null),
  ('order_change_impacts', 'record_type', 'record_id', 'reported', '{}'::jsonb, null),
  ('maintenance_work_orders', 'source_kind', 'source_id', 'reported', '{}'::jsonb, null),
  ('technical_reports', 'record_type', 'record_id', 'reported', '{}'::jsonb, null),
  ('olo_exceptions', 'source_type', 'source_id', 'reported', '{}'::jsonb, null),
  ('sop_step_events', 'source_type', 'source_id', 'reported', '{}'::jsonb, null),
  ('audit_logs', null, null, 'history', '{}'::jsonb, 'Audit evidence outlives the record'),
  ('audit_logs_enterprise', null, null, 'history', '{}'::jsonb, 'Audit evidence outlives the record'),
  ('record_history_events', null, null, 'history', '{}'::jsonb, 'Audit evidence outlives the record'),
  ('record_events', null, null, 'history', '{}'::jsonb, 'Audit evidence outlives the record'),
  ('entity_revisions', null, null, 'history', '{}'::jsonb, 'Earlier versions outlive the record'),
  ('domain_events', null, null, 'history', '{}'::jsonb, 'Published facts outlive the record'),
  ('domain_event_emit_errors', null, null, 'history', '{}'::jsonb, 'Published facts outlive the record'),
  ('lineage_edges', null, null, 'history', '{}'::jsonb, 'Metal trace uses its own material kinds'),
  ('material_lineage_links', null, null, 'history', '{}'::jsonb, 'Metal trace uses its own material kinds'),
  ('stock_movements', null, null, 'history', '{}'::jsonb, 'Ledger rows are guarded by the stock command'),
  ('stock_quantity_events', null, null, 'history', '{}'::jsonb, 'Ledger rows are guarded by the stock command'),
  ('inventory_transactions', null, null, 'history', '{}'::jsonb, 'Owner types, not record types'),
  ('quality_result_history', null, null, 'history', '{}'::jsonb, 'Results outlive the reading');

create function private.fs_check_polymorphic_link() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare link private.fs_link_columns; v_row jsonb := to_jsonb(new); v_type text; v_id uuid; entry public.entity_types; v_found boolean;
begin
  select * into strict link from private.fs_link_columns where table_name = tg_table_name;
  if tg_op = 'UPDATE' and (to_jsonb(old) -> link.type_column, to_jsonb(old) -> link.id_column)
    is not distinct from (v_row -> link.type_column, v_row -> link.id_column) then return null; end if;
  v_type := lower(btrim(v_row ->> link.type_column)); v_id := (v_row ->> link.id_column)::uuid;
  if v_type is null or v_id is null then return null; end if;
  v_type := coalesce(link.aliases ->> v_type, v_type);
  select * into entry from public.entity_types where v_type in (type_key, table_name);
  if entry.type_key is null then return null; end if;
  if entry.type_key = 'company' then v_found := v_id = (v_row ->> 'company_id')::uuid;
  else execute format('select exists(select 1 from public.%I where company_id = $1 and id = $2)', entry.table_name)
    into v_found using (v_row ->> 'company_id')::uuid, v_id; end if;
  if not v_found then
    raise exception 'The linked % does not exist in this company', lower(entry.display_label) using errcode = '23503'; end if;
  return null;
end
$$;
revoke all on function private.fs_check_polymorphic_link() from public, anon, authenticated;

do $links$
declare link private.fs_link_columns;
begin
  for link in select * from private.fs_link_columns where mode = 'checked' loop
    execute format('create constraint trigger fs117_check_link after insert or update on public.%I
      deferrable initially deferred for each row execute function private.fs_check_polymorphic_link()', link.table_name);
  end loop;
end
$links$;

-- The review page and the nightly check read the same list of links.
create or replace view private.fs_record_source_links as
 SELECT 'tasks'::text AS source_table,
    tasks.id,
    tasks.company_id,
    tasks.related_entity_type AS entity_type,
    tasks.related_entity_id AS entity_id,
    tasks.created_at
   FROM tasks
  WHERE ((tasks.related_entity_type IS NOT NULL) OR (tasks.related_entity_id IS NOT NULL))
UNION ALL
 SELECT 'notifications'::text AS source_table,
    notifications.id,
    notifications.company_id,
    notifications.related_entity_type AS entity_type,
    notifications.related_entity_id AS entity_id,
    notifications.created_at
   FROM notifications
  WHERE ((notifications.related_entity_type IS NOT NULL) OR (notifications.related_entity_id IS NOT NULL))
UNION ALL
 SELECT 'documents'::text AS source_table,
    documents.id,
    documents.company_id,
    documents.related_entity_type AS entity_type,
    documents.related_entity_id AS entity_id,
    documents.created_at
   FROM documents
UNION ALL
 SELECT 'technical_documents'::text AS source_table,
    technical_documents.id,
    technical_documents.company_id,
    technical_documents.linked_entity_type AS entity_type,
    technical_documents.linked_entity_id AS entity_id,
    technical_documents.created_at
   FROM technical_documents
UNION ALL
 SELECT 'outbound_messages'::text AS source_table,
    outbound_messages.id,
    outbound_messages.company_id,
    outbound_messages.related_entity_type AS entity_type,
    outbound_messages.related_entity_id AS entity_id,
    outbound_messages.created_at
   FROM outbound_messages
  WHERE ((outbound_messages.related_entity_id IS NOT NULL) OR (NULLIF(outbound_messages.related_entity_type, ''::text) IS NOT NULL))
UNION ALL
 SELECT 'technical_drawings'::text AS source_table,
    technical_drawings.id,
    technical_drawings.company_id,
    technical_drawings.related_entity_type AS entity_type,
    technical_drawings.related_entity_id AS entity_id,
    technical_drawings.created_at
   FROM technical_drawings
  WHERE (technical_drawings.related_entity_id IS NOT NULL)
UNION ALL
 SELECT 'stock_custody_events'::text AS source_table,
    stock_custody_events.id,
    stock_custody_events.company_id,
    stock_custody_events.source_type AS entity_type,
    stock_custody_events.source_id AS entity_id,
    stock_custody_events.recorded_at AS created_at
   FROM stock_custody_events
UNION ALL
 SELECT 'inventory_movements'::text AS source_table,
    inventory_movements.id,
    inventory_movements.company_id,
    inventory_movements.reference_type AS entity_type,
    inventory_movements.reference_id AS entity_id,
    inventory_movements.created_at
   FROM inventory_movements
  WHERE ((inventory_movements.reference_type IS NOT NULL) OR (inventory_movements.reference_id IS NOT NULL))
UNION ALL
 SELECT 'record_subscriptions'::text AS source_table,
    record_subscriptions.id,
    record_subscriptions.company_id,
    record_subscriptions.entity_type,
    record_subscriptions.entity_id,
    record_subscriptions.created_at
   FROM record_subscriptions
UNION ALL
 SELECT 'action_requests'::text AS source_table,
    action_requests.id,
    action_requests.company_id,
    action_requests.entity_type,
    action_requests.entity_id,
    action_requests.created_at
   FROM action_requests
  WHERE (action_requests.resolved_at IS NULL)
UNION ALL
 SELECT 'record_discussions'::text AS source_table,
    record_discussions.id,
    record_discussions.company_id,
    record_discussions.entity_type,
    record_discussions.entity_id,
    record_discussions.recorded_at AS created_at
   FROM record_discussions
UNION ALL
 SELECT 'record_document_links'::text AS source_table,
    record_document_links.id,
    record_document_links.company_id,
    record_document_links.entity_type,
    record_document_links.entity_id,
    record_document_links.created_at
   FROM record_document_links
  union all select 'ai_interactions', id, company_id, related_entity_type, related_entity_id, created_at from public.ai_interactions where related_entity_id is not null
  union all select 'approval_decisions', id, company_id, source_type, source_id, decided_at from public.approval_decisions where source_id is not null
  union all select 'automation_effects', id, company_id, source_type, source_id, recorded_at from public.automation_effects where source_id is not null
  union all select 'boundary_reconciliations', id, company_id, source_type, source_id, recorded_at from public.boundary_reconciliations where source_id is not null
  union all select 'checklist_responses', id, company_id, related_entity_type, related_entity_id, created_at from public.checklist_responses where related_entity_id is not null
  union all select 'customer_project_links', id, company_id, entity_type, entity_id, linked_at from public.customer_project_links where entity_id is not null
  union all select 'document_communications', id, company_id, entity_type, entity_id, created_at from public.document_communications where entity_id is not null
  union all select 'document_packs', id, company_id, related_entity_type, related_entity_id, created_at from public.document_packs where related_entity_id is not null
  union all select 'exception_requests', id, company_id, entity_type, entity_id, requested_at from public.exception_requests where entity_id is not null
  union all select 'qr_codes', id, company_id, entity_type, entity_id, created_at from public.qr_codes where entity_id is not null
  union all select 'operator_location_history', id, company_id, entity_type, entity_id, recorded_at from public.operator_location_history where entity_id is not null
  union all select 'improvement_problem_links', id, company_id, source_type, source_id, linked_at from public.improvement_problem_links where source_id is not null
  union all select 'floor_media', id, company_id, case parent_kind when 'breakdown' then 'breakdown_log' when 'ncr' then 'quality_ncr' else parent_kind end, parent_id, created_at from public.floor_media where parent_id is not null
  union all select 'quality_ncrs', id, company_id, case source_kind when 'complaint' then 'customer_complaint' else source_kind end, source_id, created_at from public.quality_ncrs where source_id is not null
  union all select 'authority_approvals', id, company_id, source_type, source_id, approved_at from public.authority_approvals where source_id is not null
  union all select 'alert_resolutions', id, company_id, source_kind, source_id, resolved_at from public.alert_resolutions where source_id is not null
  union all select 'scan_events', id, company_id, entity_type, entity_id, created_at from public.scan_events where entity_id is not null
  union all select 'order_change_impacts', id, company_id, record_type, record_id, null::timestamptz from public.order_change_impacts where record_id is not null
  union all select 'maintenance_work_orders', id, company_id, source_kind, source_id, created_at from public.maintenance_work_orders where source_id is not null
  union all select 'technical_reports', id, company_id, record_type, record_id, generated_at from public.technical_reports where record_id is not null
  union all select 'olo_exceptions', id, company_id, source_type, source_id, opened_at from public.olo_exceptions where source_id is not null
  union all select 'sop_step_events', id, company_id, source_type, source_id, recorded_at from public.sop_step_events where source_id is not null;

commit;
