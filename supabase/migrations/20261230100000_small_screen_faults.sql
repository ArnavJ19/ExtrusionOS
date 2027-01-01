-- Three screens refused people the work they were given:
--   1. Tasks: staff could not mark a task assigned to them as completed. Only owners, admins and two managers could.
--   2. Quotation assistant: every analysis failed, because company_settings_authorized did not carry the AI settings it reads.
--   3. Profile database: the menu offers it to sales, production and quality, but the shared list refused them.
-- Nothing is removed. Costs, margins and who may create, assign or cancel tasks stay as they were.
begin;
set local lock_timeout = '5s';

-- 1. The person a factory task is assigned to may start, reopen or complete it. Viewers stay read-only, and only the
--    people who could cancel before may cancel or bring back a cancelled task. All completion checks on public.tasks still apply.
create or replace function public.set_manual_task_status(p_task uuid, p_status text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  actor uuid:=auth.uid();
  actor_role text:=private.get_current_user_role();
  actor_dealer uuid:=private.get_current_user_dealer_id();
  task public.tasks;
  previous_status text;
begin
  if company is null or coalesce(actor_role,'') not in
    ('owner','admin','sales_manager','factory_manager','sales','production_manager','production','inventory_manager',
      'dispatch_manager','dispatch','accounts','quality','dealer_admin','dealer_staff') then
    raise exception 'Permission denied to update tasks' using errcode='42501';
  end if;
  if p_task is null or p_status is null or p_status not in ('open','in_progress','completed','cancelled') then
    raise exception 'Invalid task or status' using errcode='22023';
  end if;
  select * into task from public.tasks where company_id=company and id=p_task for update;
  if not found or not (
    (actor_dealer is null and actor_role in ('owner','admin')) or
    (actor_dealer is null and actor_role not in ('dealer_admin','dealer_staff') and task.assigned_to is not distinct from actor) or
    (actor_dealer is not null and task.dealership_id is not distinct from actor_dealer and
      (actor_role='dealer_admin' or (actor_role='dealer_staff' and task.assigned_to is not distinct from actor)))
  ) then raise exception 'Permission denied to update this task' using errcode='42501'; end if;
  if task.status=p_status then return to_jsonb(task); end if;
  if 'cancelled' in (p_status,task.status)
    and actor_role not in ('owner','admin','sales_manager','factory_manager','dealer_admin','dealer_staff') then
    raise exception 'Ask an owner or admin to cancel this task or bring it back' using errcode='42501';
  end if;
  previous_status:=task.status;
  update public.tasks set status=p_status, completed_at=case when p_status='completed' then now() end
    where id=p_task and company_id=company returning * into task;
  insert into public.audit_logs_enterprise(company_id,actor_user_id,actor_role,actor_company_id,actor_dealer_id,
    action_type,module_name,entity_type,entity_id,previous_value,new_value,change_summary)
  values(company,actor,actor_role,company,actor_dealer,'task_status_changed','tasks','task',task.id,
    jsonb_build_object('status',previous_status),jsonb_build_object('status',task.status),'Task status changed');
  return to_jsonb(task);
end $$;

-- 2. The six AI settings hold no price, cost or key. New columns go at the end; every existing column keeps its rule.
do $migration$
declare
  body text;
  added constant text := E',\n    s.ai_enabled, s.ai_provider, s.ai_model, s.allow_external_ai, s.max_context_records, s.redact_sensitive_data\n   FROM company_settings s';
  source constant text := E'\n   FROM company_settings s';
begin
  if exists (select 1 from pg_attribute where attrelid = 'public.company_settings_authorized'::regclass and attname = 'ai_enabled') then return; end if;
  set local search_path = public; -- so that the definition is read and written back with the same names
  body := regexp_replace(replace(pg_get_viewdef('public.company_settings_authorized'::regclass), E'\r', ''), ';\s*$', '');
  if (length(body) - length(replace(body, source, ''))) / length(source) <> 1 then
    raise exception 'Unexpected version of company_settings_authorized';
  end if;
  execute 'create or replace view public.company_settings_authorized with (security_barrier = true) as ' || replace(body, source, added);
end;
$migration$;

-- 3. Only the reader list of the profiles entry changes.
do $migration$
declare
  fn constant regprocedure := (select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'get_operation_database_page');
  body text := replace(pg_get_functiondef(fn), E'\r', '');
  old_text constant text := '"section_weight_kg_per_m","billet_diameter_required_inch"],"roles":["owner","admin","production_manager","factory_manager","inventory_manager","viewer"]}';
  new_text constant text := '"section_weight_kg_per_m","billet_diameter_required_inch"],"roles":["owner","admin","sales_manager","sales","production_manager","production","factory_manager","inventory_manager","quality","viewer"]}';
begin
  if (length(body) - length(replace(body, old_text, ''))) / length(old_text) <> 1 then
    raise exception 'Unexpected version of get_operation_database_page';
  end if;
  execute replace(body, old_text, new_text);
end;
$migration$;
commit;
