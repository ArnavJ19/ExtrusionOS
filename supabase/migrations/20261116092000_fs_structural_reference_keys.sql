-- FS-116. Expand safely; preserve unresolved evidence and expose it for reconciliation.
begin;
set local lock_timeout='5s';
create table private.fs_reference_targets (
  child_table text not null, child_column text not null, parent_table text not null,
  constraint_name text not null unique, primary key(child_table,child_column)
);
revoke all on private.fs_reference_targets from public,anon,authenticated;
insert into private.fs_reference_targets values
 ('die_corrections','die_id','dies','fs_die_corrections_die_fk'),
 ('die_trials','die_id','dies','fs_die_trials_die_fk'),
 ('die_health_metrics','die_id','dies','fs_die_health_die_fk'),
 ('sample_events','die_id','dies','fs_sample_events_die_fk'),
 ('order_cost_breakdown','order_id','orders','fs_order_cost_order_fk'),
 ('job_profit_snapshots','order_id','orders','fs_job_profit_order_fk'),
 ('export_orders','order_id','orders','fs_export_order_fk'),
 ('tenders','converted_order_id','orders','fs_tender_order_fk'),
 ('production_exceptions','order_id','orders','fs_production_exception_order_fk'),
 ('production_exceptions','machine_id','machines','fs_production_exception_machine_fk'),
 ('remnant_lots','source_job_id','production_jobs','fs_remnant_job_fk'),
 ('toll_movements','customer_id','customers','fs_toll_movement_customer_fk'),
 ('toll_statements','customer_id','customers','fs_toll_statement_customer_fk'),
 ('technical_queries','customer_id','customers','fs_technical_query_customer_fk'),
 ('stock_transfer_lines','profile_id','aluminium_profiles','fs_stock_transfer_profile_fk');

-- No maintenance_records table or writer exists. Do not guess whether this means
-- a completion, schedule or breakdown. Preserve old values; refuse new ambiguity.
create function private.fs_guard_unmapped_maintenance_reference() returns trigger
language plpgsql set search_path=pg_catalog as $$ begin
  if new.maintenance_record_id is not null and (tg_op='INSERT' or new.maintenance_record_id is distinct from old.maintenance_record_id) then
    raise exception 'The maintenance reference has no canonical target; link the expense through its supported source document' using errcode='23514'; end if;
  return new;
end $$;
revoke all on function private.fs_guard_unmapped_maintenance_reference() from public,anon,authenticated;
create trigger fs_unmapped_maintenance_reference before insert or update of maintenance_record_id on public.expense_ledger
  for each row execute function private.fs_guard_unmapped_maintenance_reference();

do $$ declare r record; orphans bigint; begin
  for r in select distinct parent_table from private.fs_reference_targets loop
    if not exists(select 1 from pg_index ix where ix.indrelid=to_regclass('public.'||r.parent_table)
      and ix.indisunique and ix.indisvalid and ix.indpred is null and ix.indexprs is null and ix.indnkeyatts=2
      and array[ix.indkey[0],ix.indkey[1]] @> array[
        (select attnum from pg_attribute where attrelid=ix.indrelid and attname='company_id'),
        (select attnum from pg_attribute where attrelid=ix.indrelid and attname='id')]) then
      execute format('create unique index if not exists %I on public.%I(company_id,id)',
        'fs_'||r.parent_table||'_company_id_key',r.parent_table);
    end if;
  end loop;
  for r in select * from private.fs_reference_targets order by child_table,child_column loop
    execute format('alter table public.%I add constraint %I foreign key(company_id,%I) references public.%I(company_id,id) on delete restrict not valid',
      r.child_table,r.constraint_name,r.child_column,r.parent_table);
    if not exists(select 1 from pg_index ix join pg_class idx on idx.oid=ix.indexrelid join pg_am am on am.oid=idx.relam
      where ix.indrelid=to_regclass('public.'||r.child_table) and ix.indisvalid and ix.indpred is null and ix.indexprs is null
      and ix.indnkeyatts>=2 and am.amname='btree' and array[ix.indkey[0],ix.indkey[1]] @> array[
        (select attnum from pg_attribute where attrelid=ix.indrelid and attname='company_id'),
        (select attnum from pg_attribute where attrelid=ix.indrelid and attname=r.child_column)]) then
      execute format('create index if not exists %I on public.%I(company_id,%I)',
        r.constraint_name||'_idx',r.child_table,r.child_column);
    end if;
    execute format('select count(*) from public.%I c where c.%I is not null and not exists(select 1 from public.%I p where p.id=c.%I and p.company_id=c.company_id)',
      r.child_table,r.child_column,r.parent_table,r.child_column) into orphans;
    if orphans=0 then execute format('alter table public.%I validate constraint %I',r.child_table,r.constraint_name);
    else raise notice '% preserves % unresolved references; reconcile before validation',r.constraint_name,orphans;
    end if;
  end loop;
end $$;

create function public.get_fs_reference_health() returns jsonb
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); r record; n bigint; examples jsonb; result jsonb:='[]'; valid boolean;
begin
  if c is null or private.get_current_user_role() not in ('owner','admin') then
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
  select count(*) into n from public.expense_ledger where company_id=c and maintenance_record_id is not null;
  return result||jsonb_build_array(jsonb_build_object('table','expense_ledger','column','maintenance_record_id',
    'parent',null,'constraint','fs_unmapped_maintenance_reference','validated',false,'unresolved',n,'examples','[]'::jsonb,
    'blocker','No canonical maintenance record target exists. Map completion, schedule or breakdown before enabling this reference.'));
end $$;
revoke all on function public.get_fs_reference_health() from public,anon;
grant execute on function public.get_fs_reference_health() to authenticated;
commit;
