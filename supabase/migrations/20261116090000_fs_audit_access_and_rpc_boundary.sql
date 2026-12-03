-- FS-06/90/96/136. Preserve evidence and old definitions; narrow the callable surface.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

revoke insert, update, delete on public.audit_logs, public.audit_logs_enterprise,
  public.receipt_allocation_audits, public.compliance_audit_records from public, anon, authenticated;
do $$ declare p record; begin
  for p in select tablename, policyname from pg_policies where schemaname = 'public'
    and tablename in ('audit_logs', 'audit_logs_enterprise', 'receipt_allocation_audits', 'compliance_audit_records')
    and cmd in ('INSERT','UPDATE','DELETE','ALL') loop
    execute format('drop policy %I on public.%I', p.policyname, p.tablename);
  end loop;
end $$;
create policy fs_compliance_audit_read on public.compliance_audit_records for select to authenticated using (
  company_id=private.get_current_user_company_id() and private.get_current_user_role() in ('owner','admin','quality')
);
create trigger fs_audit_logs_immutable before update or delete on public.audit_logs
  for each row execute function public.prevent_audit_log_mutation();

-- These legacy tables have no executor. Retain rows, but no client may manufacture a run.
revoke insert, update, delete on public.automation_rules, public.automation_runs from public, anon, authenticated;

revoke all on function public.create_order_from_quote_with_dealer_workflow_atomic(uuid,text,date,date,text,numeric,text)
  from public, anon, authenticated;
revoke all on function public.create_order_from_quote_with_dealer_workflow_atomic(uuid,text,date,date,text,numeric,text,text,text)
  from public, anon, authenticated;
revoke all on function public.submit_dealer_receipt_atomic_legacy(uuid,uuid,uuid,text,jsonb,text,text,text)
  from public, anon, authenticated;

-- Replace overlapping/self-referencing access policies with non-recursive identity helpers.
do $$ declare p record; begin
  for p in select policyname from pg_policies where schemaname='public' and tablename='app_users'
    and cmd in ('SELECT','UPDATE','ALL') loop
    execute format('drop policy %I on public.app_users', p.policyname);
  end loop;
end $$;
create policy fs_staff_read on public.app_users for select to authenticated using (
  id = auth.uid() or (company_id = private.get_current_user_company_id() and (
    private.get_current_user_role() not in ('dealer_admin','dealer_staff')
    or (dealer_id is not null and dealer_id = private.get_current_user_dealer_id())
  ))
);
revoke update on public.app_users from public, anon, authenticated;
grant update(full_name, phone) on public.app_users to authenticated;
create policy fs_staff_self_contact on public.app_users for update to authenticated
  using (id=auth.uid() and is_active) with check (id=auth.uid() and is_active);

create function public.manage_staff_access(p_user_id uuid, p_action text, p_role text default null, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  c uuid := private.get_current_user_company_id();
  r text := private.get_current_user_role();
  u public.app_users%rowtype;
  prior jsonb;
begin
  if c is null or auth.uid() is null or r not in ('owner','admin') then
    raise exception 'Only an active owner or admin can manage access' using errcode='42501';
  end if;
  if length(btrim(coalesce(p_reason,''))) not between 10 and 2000 then
    raise exception 'Give an access-change reason of at least 10 characters' using errcode='23514';
  end if;
  -- Serializes access changes, including attempts to remove the last owner.
  perform 1 from public.companies where id=c for update;
  select role into r from public.app_users where id=auth.uid() and company_id=c and is_active for share;
  if not found or r not in ('owner','admin') then raise exception 'Your access changed; reload before managing staff' using errcode='42501'; end if;
  select * into u from public.app_users where id=p_user_id and company_id=c for update;
  if not found then raise exception 'Staff member not found for this company' using errcode='42501'; end if;
  if u.id=auth.uid() then raise exception 'Another owner must review changes to your own access' using errcode='42501'; end if;
  if r <> 'owner' and (u.role in ('owner','admin') or p_role in ('owner','admin')) then
    raise exception 'Only an owner can manage owner or admin access' using errcode='42501';
  end if;
  if p_action is null or p_action not in ('deactivate','reactivate','change_role') then
    raise exception 'Unsupported access action' using errcode='23514';
  end if;
  if p_action='change_role' and (p_role is null or p_role not in (
    'owner','admin','sales_manager','sales','production_manager','production','dispatch_manager','dispatch',
    'accounts','quality','viewer','factory_manager','inventory_manager','dealer_admin','dealer_staff')) then
    raise exception 'Select a supported default role' using errcode='23514';
  end if;
  if p_action='change_role' and ((p_role in ('dealer_admin','dealer_staff')) is distinct from (u.dealer_id is not null)) then
    raise exception 'Dealer and factory access cannot be interchanged by a role change' using errcode='23514';
  end if;
  if u.role='owner' and u.is_active and (p_action='deactivate' or (p_action='change_role' and p_role<>'owner'))
    and not exists(select 1 from public.app_users where company_id=c and role='owner' and is_active and id<>u.id) then
    raise exception 'The company must retain an active owner' using errcode='23514';
  end if;
  if (p_action='deactivate' and not u.is_active) or (p_action='reactivate' and u.is_active)
    or (p_action='change_role' and u.role=p_role) then
    return jsonb_build_object('id',u.id,'unchanged',true);
  end if;
  prior := jsonb_build_object('role',u.role,'is_active',u.is_active,'status',u.status);
  update public.app_users set
    role=case when p_action='change_role' then p_role else role end,
    is_active=case when p_action='deactivate' then false when p_action='reactivate' then true else is_active end,
    status=case when p_action='deactivate' then 'deactivated' when p_action='reactivate' then 'active' else status end,
    deactivated_by=case when p_action='deactivate' then auth.uid() when p_action='reactivate' then null else deactivated_by end,
    deactivated_at=case when p_action='deactivate' then now() when p_action='reactivate' then null else deactivated_at end,
    role_changed_by=case when p_action='change_role' then auth.uid() else role_changed_by end,
    role_changed_at=case when p_action='change_role' then now() else role_changed_at end,
    updated_at=now()
    where id=u.id returning * into u;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'staff_access_'||p_action,'app_user',u.id,jsonb_build_object(
      'old',prior,'new',jsonb_build_object('role',u.role,'is_active',u.is_active,'status',u.status),'reason',btrim(p_reason)));
  return jsonb_build_object('id',u.id,'role',u.role,'is_active',u.is_active,'status',u.status);
end $$;
revoke all on function public.manage_staff_access(uuid,text,text,text) from public, anon;
grant execute on function public.manage_staff_access(uuid,text,text,text) to authenticated;

-- Retention/recovery are server commands, with their audit in the same transaction.
create function public.data_center_command(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare c uuid := private.get_current_user_company_id(); t text; rid uuid; changed integer; days integer;
begin
  if c is null or private.get_current_user_role() not in ('owner','admin') then
    raise exception 'Only an active owner or admin can manage company data' using errcode='42501';
  end if;
  if p_command='retention' then
    foreach t in array array['soft_delete_retention_days','export_retention_days','audit_log_retention_days'] loop
      days := (p_payload->>t)::integer;
      if days is null or days < 1 or days > 36500 then raise exception 'Invalid retention days' using errcode='23514'; end if;
    end loop;
    insert into public.data_retention_settings(company_id,soft_delete_retention_days,export_retention_days,audit_log_retention_days,auto_purge_enabled)
      values(c,(p_payload->>'soft_delete_retention_days')::integer,(p_payload->>'export_retention_days')::integer,
        (p_payload->>'audit_log_retention_days')::integer,false)
      on conflict(company_id) do update set soft_delete_retention_days=excluded.soft_delete_retention_days,
        export_retention_days=excluded.export_retention_days,audit_log_retention_days=excluded.audit_log_retention_days,auto_purge_enabled=false;
    insert into public.audit_logs(company_id,actor_id,action,entity_type,metadata_json)
      values(c,auth.uid(),'update_retention','data_retention_settings',jsonb_build_object(
        'soft_delete_retention_days',(p_payload->>'soft_delete_retention_days')::integer,
        'export_retention_days',(p_payload->>'export_retention_days')::integer,
        'audit_log_retention_days',(p_payload->>'audit_log_retention_days')::integer,'auto_purge_enabled',false));
  elsif p_command='restore' then
    t := p_payload->>'table'; rid := (p_payload->>'id')::uuid;
    if t is null or t not in ('customers','aluminium_profiles','dies','quotes','orders','invoices','documents') or rid is null then
      raise exception 'Unsupported recovery target' using errcode='23514';
    end if;
    execute format('update public.%I set deleted_at=null, deleted_by=null%s where id=$1 and company_id=$2 and deleted_at is not null',
      t,case when t in ('customers','aluminium_profiles') then ', is_active=true' else '' end) using rid,c;
    get diagnostics changed = row_count;
    if changed <> 1 then raise exception 'Deleted record not found for this company' using errcode='23514'; end if;
    insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
      values(c,auth.uid(),'restore_record',t,rid,'{}');
  else raise exception 'Unsupported data command' using errcode='23514';
  end if;
  return jsonb_build_object('ok',true);
end $$;
revoke all on function public.data_center_command(text,jsonb) from public, anon;
grant execute on function public.data_center_command(text,jsonb) to authenticated;
commit;
