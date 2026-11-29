-- FS-101. Combine the general history triggers while keeping both audit records.
begin;

create function private.fs_write_audit_header(p_company uuid, p_table text, p_schema text, p_operation text, p_row uuid)
returns void language plpgsql set search_path = pg_catalog as $$
begin
  if p_company is null then return; end if;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(p_company,auth.uid(),lower(p_operation) || '_' || p_table,p_table,p_row,
      jsonb_build_object('table',p_table,'operation',p_operation,'schema',p_schema));
exception when others then
  -- Preserve the original lightweight audit's failure handling.
  return;
end
$$;

create function private.fs_write_core_history(
  p_company uuid, p_row uuid, p_table text, p_operation text,
  p_kind text, p_module text, p_ref_field text, p_before jsonb, p_after jsonb
) returns void language plpgsql set search_path = pg_catalog as $$
declare
  actor record;
  actor_id uuid := auth.uid();
  action_suffix text;
  row_ref text;
  before_values jsonb := p_before;
  after_values jsonb := p_after;
begin
  if p_table = 'production_jobs' then
    if p_company is null or (p_operation = 'DELETE' and not exists(select 1 from public.companies where id = p_company)) then
      return;
    end if;
    if p_operation = 'UPDATE' then
      select jsonb_object_agg(o.key,o.value) into before_values
      from jsonb_each(p_before) o where o.key <> 'updated_at' and p_after -> o.key is distinct from o.value;
      if before_values is null then return; end if;
      select jsonb_object_agg(n.key,n.value) into after_values
      from jsonb_each(p_after) n where n.key <> 'updated_at' and p_before -> n.key is distinct from n.value;
    end if;
    insert into public.audit_logs_enterprise(
      company_id,actor_user_id,actor_name,actor_role,actor_company_id,actor_dealer_id,
      action_type,module_name,entity_type,entity_id,entity_reference_number,previous_value,new_value,change_summary,status
    ) values(
      p_company,actor_id,(select coalesce(nullif(btrim(u.full_name),''),u.email) from public.app_users u where u.id = actor_id),
      case when actor_id is not null then private.get_current_user_role() end,
      case when actor_id is not null then private.get_current_user_company_id() end,
      case when actor_id is not null then private.get_current_user_dealer_id() end,
      lower(p_operation) || '_' || p_table,p_module,p_table,p_row,null,
      coalesce(before_values,'{}'),coalesce(after_values,'{}'),initcap(lower(p_operation)) || ' ' || replace(p_table,'_',' '),'success');
    return;
  end if;
  select full_name,email,role,company_id,dealer_id into actor from public.app_users where id = actor_id;
  action_suffix := case p_operation when 'INSERT' then 'created' when 'UPDATE' then 'edited' when 'DELETE' then 'deleted' end;
  row_ref := coalesce(p_after ->> p_ref_field,p_before ->> p_ref_field,p_row::text);
  insert into public.audit_logs_enterprise(
    company_id,actor_user_id,actor_name,actor_role,actor_company_id,actor_dealer_id,
    action_type,module_name,entity_type,entity_id,entity_reference_number,previous_value,new_value,
    change_summary,status,related_order_id,related_quote_id,related_inventory_id
  ) values(
    p_company,actor_id,coalesce(actor.full_name,actor.email,'System'),actor.role,actor.company_id,actor.dealer_id,
    p_kind || '_' || action_suffix,p_module,p_kind,p_row,row_ref,coalesce(p_before,'{}'),coalesce(p_after,'{}'),
    initcap(replace(p_kind,'_',' ')) || ' ' || action_suffix,'success',
    case when p_kind = 'order' then p_row end,case when p_kind = 'quote' then p_row end,null);
end
$$;

create function private.fs_record_core_history() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  row_id uuid := case when tg_op = 'DELETE' then old.id else new.id end;
  company uuid := case when tg_op = 'DELETE' then old.company_id else new.company_id end;
  before_values jsonb := case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end;
  after_values jsonb := case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end;
begin
  perform private.fs_write_audit_header(company,tg_table_name,tg_table_schema,tg_op,row_id);
  perform private.fs_write_core_history(company,row_id,tg_table_name,tg_op,tg_argv[0],tg_argv[1],tg_argv[2],before_values,after_values);
  return null;
end
$$;
revoke all on function private.fs_write_audit_header(uuid,text,text,text,uuid),
  private.fs_write_core_history(uuid,uuid,text,text,text,text,text,jsonb,jsonb), private.fs_record_core_history()
  from public, anon, authenticated, service_role;

drop trigger audit_production_jobs on public.production_jobs;
drop trigger fs_history_audit on public.production_jobs;
create trigger audit_10_core_history after insert or update or delete on public.production_jobs
for each row execute function private.fs_record_core_history('production_job','production_jobs','job_number');

drop trigger audit_orders on public.orders;
drop trigger audit_orders_business_change on public.orders;
create trigger audit_10_core_history after insert or update or delete on public.orders
for each row execute function private.fs_record_core_history('order','orders','order_number');

drop trigger audit_quotes on public.quotes;
drop trigger audit_quotes_business_change on public.quotes;
create trigger audit_10_core_history after insert or update or delete on public.quotes
for each row execute function private.fs_record_core_history('quote','quotes','quote_number');

drop trigger audit_dispatches on public.dispatches;
drop trigger audit_dispatches_business_change on public.dispatches;
create trigger audit_10_core_history after insert or update or delete on public.dispatches
for each row execute function private.fs_record_core_history('dispatch','dispatches','dispatch_number');

drop trigger audit_invoices on public.invoices;
drop trigger audit_invoices_business_change on public.invoices;
create trigger audit_10_core_history after insert or update or delete on public.invoices
for each row execute function private.fs_record_core_history('invoice','financials','invoice_number');

comment on function private.fs_record_core_history() is
  'Records both the lightweight and detailed audit for each core workflow write.';

commit;
