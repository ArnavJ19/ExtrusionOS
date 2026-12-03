begin;
set local lock_timeout = '5s';

-- The expense writer already identifies its breakdown with source_table and
-- source_record_id. Keep that contract and derive the key from the same row.
alter table public.expense_ledger add column maintenance_breakdown_id uuid
  generated always as (case when source_table='breakdown_logs' then source_record_id end) stored;
alter table public.expense_ledger add constraint fs_expense_breakdown_source_fk
  foreign key(company_id,maintenance_breakdown_id) references public.breakdown_logs(company_id,id) on delete restrict not valid;
alter table public.expense_ledger add constraint fs_expense_legacy_maintenance_fk
  foreign key(company_id,maintenance_record_id) references public.breakdown_logs(company_id,id) on delete restrict not valid;
create index fs_expense_breakdown_source_idx on public.expense_ledger(company_id,maintenance_breakdown_id)
  where maintenance_breakdown_id is not null;
create index fs_expense_legacy_maintenance_idx on public.expense_ledger(company_id,maintenance_record_id)
  where maintenance_record_id is not null;

insert into private.fs_reference_targets values
  ('expense_ledger','maintenance_breakdown_id','breakdown_logs','fs_expense_breakdown_source_fk'),
  ('expense_ledger','maintenance_record_id','breakdown_logs','fs_expense_legacy_maintenance_fk');
do $$ begin
  if not exists (select 1 from public.expense_ledger e where e.maintenance_breakdown_id is not null and not exists
    (select 1 from public.breakdown_logs b where (b.company_id,b.id)=(e.company_id,e.maintenance_breakdown_id))) then
    alter table public.expense_ledger validate constraint fs_expense_breakdown_source_fk;
  end if;
  if not exists (select 1 from public.expense_ledger e where e.maintenance_record_id is not null and not exists
    (select 1 from public.breakdown_logs b where (b.company_id,b.id)=(e.company_id,e.maintenance_record_id))) then
    alter table public.expense_ledger validate constraint fs_expense_legacy_maintenance_fk;
  end if;
end $$;

create or replace function private.fs_guard_unmapped_maintenance_reference() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if tg_op='UPDATE' and row(new.company_id,new.maintenance_record_id,new.source_table,new.source_record_id)
      is not distinct from row(old.company_id,old.maintenance_record_id,old.source_table,old.source_record_id) then
    return new;
  end if;
  if new.source_table='breakdown_logs' and new.source_record_id is null then
    raise exception 'A breakdown expense requires its source record' using errcode='23514';
  end if;
  if new.maintenance_record_id is not null and
      (new.source_table is distinct from 'breakdown_logs' or new.maintenance_record_id is distinct from new.source_record_id) then
    raise exception 'The legacy maintenance reference must match the supported breakdown source' using errcode='23514';
  end if;
  return new;
end $$;
drop trigger fs_unmapped_maintenance_reference on public.expense_ledger;
create trigger fs_unmapped_maintenance_reference before insert or update of company_id,maintenance_record_id,source_table,source_record_id
  on public.expense_ledger for each row execute function private.fs_guard_unmapped_maintenance_reference();

create or replace function public.get_fs_reference_health() returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare c uuid:=private.get_current_user_company_id(); r record; n bigint; examples jsonb; result jsonb:='[]'; valid boolean;
begin
  if c is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then
    raise exception 'Only an active owner or admin can inspect reference health' using errcode='42501'; end if;
  for r in select * from private.fs_reference_targets order by child_table,child_column loop
    execute format('select count(*) from public.%I c where c.company_id=$1 and c.%I is not null and not exists(select 1 from public.%I p where p.id=c.%I and p.company_id=c.company_id)',
      r.child_table,r.child_column,r.parent_table,r.child_column) into n using c;
    execute format('select coalesce(jsonb_agg(x),''[]'') from (select c.id, c.%I as missing_parent_id from public.%I c where c.company_id=$1 and c.%I is not null and not exists(select 1 from public.%I p where p.id=c.%I and p.company_id=c.company_id) order by c.id limit 10) x',
      r.child_column,r.child_table,r.child_column,r.parent_table,r.child_column) into examples using c;
    select convalidated into valid from pg_constraint where conname=r.constraint_name and conrelid=('public.'||r.child_table)::regclass;
    result:=result||jsonb_build_array(jsonb_build_object('table',r.child_table,'column',r.child_column,'parent',r.parent_table,
      'constraint',r.constraint_name,'validated',valid,'unresolved',n,'examples',examples));
  end loop;
  select count(*) into n from public.expense_ledger where company_id=c and maintenance_record_id is not null
    and maintenance_record_id is distinct from maintenance_breakdown_id;
  if n>0 then
    result:=result||jsonb_build_array(jsonb_build_object(
      'table','expense_ledger','column','maintenance_record_id','parent',null,
      'constraint','fs_unmapped_maintenance_reference','validated',false,'unresolved',n,
      'examples','[]'::jsonb,'blocker','Review source evidence for legacy IDs that do not match their recorded breakdown.'));
  end if;
  return result;
end $$;

create or replace function public.get_fs_reference_orphans(p_constraint text, p_page integer default 1)
returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  child_table_name text;
  reference_column text;
  parent_table_name text;
  filters text;
  total bigint;
  items jsonb;
begin
  if company is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then
    raise exception 'Reference reconciliation is restricted to owner and admin' using errcode='42501';
  end if;
  if p_page is null or p_page not between 1 and 100000 then
    raise exception 'Invalid reference reconciliation page' using errcode='22023';
  end if;
  if p_constraint='fs_unmapped_maintenance_reference' then
    child_table_name:='expense_ledger';
    reference_column:='maintenance_record_id';
    filters:='from public.expense_ledger item where item.company_id=$1 and item.maintenance_record_id is not null
      and item.maintenance_record_id is distinct from item.maintenance_breakdown_id';
  else
    select child_table,child_column,parent_table into child_table_name, reference_column, parent_table_name
      from private.fs_reference_targets where constraint_name=p_constraint;
    if not found then raise exception 'Unknown structural reference' using errcode='22023'; end if;
    filters:=format('from public.%I item where item.company_id=$1 and item.%I is not null
      and not exists(select 1 from public.%I parent where parent.company_id=item.company_id and parent.id=item.%I)',
      child_table_name,reference_column,parent_table_name,reference_column);
  end if;
  execute format('select count(*) %s',filters) into total using company;
  execute format('select coalesce(jsonb_agg(to_jsonb(page) order by page.id),''[]''::jsonb)
    from (select item.id,item.%I as missing_parent_id %s order by item.id limit 10 offset $2) page',reference_column,filters)
    into items using company,(p_page-1)*10;
  return jsonb_build_object('table',child_table_name,'column',reference_column,'parent',parent_table_name,'rows',items,'total',total);
end $$;

create or replace function public.validate_fs_reference_constraints(p_reason text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare c uuid:=private.get_current_user_company_id(); r record; invalid boolean; done jsonb:='[]'; pending jsonb:='[]';
  maintenance_mapping_required boolean;
begin
  if c is null or auth.uid() is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then
    raise exception 'Only an active owner or admin may validate reference repairs' using errcode='42501';
  end if;
  if length(btrim(coalesce(p_reason,''))) not between 10 and 2000 then raise exception 'Record the reviewed reconciliation evidence'; end if;
  perform set_config('lock_timeout','3s',true);
  for r in select t.* from private.fs_reference_targets t join pg_constraint k on k.conname=t.constraint_name
    and k.conrelid=to_regclass('public.'||t.child_table) where not k.convalidated order by t.child_table,t.child_column loop
    execute format('select exists(select 1 from public.%I ch where ch.%I is not null and not exists(select 1 from public.%I p where (p.company_id,p.id)=(ch.company_id,ch.%I)))',
      r.child_table,r.child_column,r.parent_table,r.child_column) into invalid;
    if invalid then pending:=pending||to_jsonb(r.constraint_name);
    else
      execute format('alter table public.%I validate constraint %I',r.child_table,r.constraint_name);
      done:=done||to_jsonb(r.constraint_name);
    end if;
  end loop;
  select exists(select 1 from public.expense_ledger where company_id=c and maintenance_record_id is not null
    and maintenance_record_id is distinct from maintenance_breakdown_id) into maintenance_mapping_required;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'structural_references_validated','company',c,
      jsonb_build_object('reason',btrim(p_reason),'validated',done,'pending',pending));
  return jsonb_build_object('validated',done,'pending',pending,'maintenance_mapping_required',maintenance_mapping_required);
end $$;

commit;
