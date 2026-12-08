-- Order lifecycle tasks always tagged their record link as an order, even when the source has no order (an invoice
-- raised without an order, a billet shortage not tied to an order). The entity-reference registry
-- (20261117114000) refuses a registered type without an identifier, so a single orderless invoice aborted the whole
-- payment follow-up evaluation. The link now falls back to the invoice for a payment follow-up, and to no link
-- otherwise. Function body only; signature and grants unchanged.
create or replace function private.olo_create_task(p_company uuid, p_kind text, p_department text, p_cycle integer, p_order uuid, p_job uuid,
  p_source uuid, p_title text, p_body text, p_priority text, p_link text, p_notify_extra text[]) returns integer
language plpgsql security definer set search_path = public, private as $$
declare v_key text := p_kind || ':' || coalesce(p_job, p_source)::text || ':' || p_cycle; v_id uuid := gen_random_uuid();
  v_roles text[] := private.olo_roles(p_company, p_department, 0); v_user uuid; s public.olo_settings := private.olo_settings_for(p_company); v_due timestamptz;
begin
  v_due := clock_timestamp() + make_interval(hours => s.action_sla_hours);
  v_user := private.olo_pick_assignee(p_company, v_roles);
  perform private.olo_system(true);
  insert into public.tasks(id, company_id, task_type, title, description, priority, status, assigned_to, due_date, related_entity_type, related_entity_id,
    workflow_key, workflow_kind, workflow_department, workflow_order_id, workflow_job_id, workflow_source_id, workflow_cycle, workflow_due_at)
  values (v_id, p_company, 'olo_' || p_kind, left(p_title, 200), left(p_body, 2000), p_priority, 'open', v_user, (v_due at time zone 'Asia/Kolkata')::date,
    case when p_job is not null then 'production_job' when p_order is not null then 'order' when p_kind = 'payment_followup' and p_source is not null then 'invoice' end,
    coalesce(p_job, p_order, case when p_kind = 'payment_followup' then p_source end), v_key, p_kind, p_department, p_order, p_job, p_source, p_cycle, v_due)
  on conflict (company_id, workflow_key) where workflow_key is not null do nothing;
  if not found then perform private.olo_system(false); return 0; end if;
  insert into public.olo_task_events(company_id, task_id, action, facts)
    values (p_company, v_id, 'created', jsonb_build_object('assigned_to', v_user, 'department', p_department, 'cycle', p_cycle, 'roles', to_jsonb(v_roles)));
  perform private.ap3_notify_roles(p_company, private.olo_uniq(v_roles || coalesce(p_notify_extra, '{}')), 'olo_' || p_kind,
    case p_priority when 'urgent' then 'critical' else 'warning' end, p_title, p_body, 'task', v_id, p_link, v_key, null);
  perform private.olo_system(false);
  return 1;
end;
$$;
