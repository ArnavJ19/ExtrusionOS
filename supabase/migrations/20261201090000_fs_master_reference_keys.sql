-- FS-116. Preserve existing history while enforcing same-company references on new writes.
begin;
set local lock_timeout = '5s';

create table if not exists private.fs_reference_targets (
  child_table text not null,
  child_column text not null,
  parent_table text not null,
  constraint_name text not null unique,
  primary key (child_table, child_column)
);
revoke all on private.fs_reference_targets from public, anon, authenticated;

alter table public.expense_ledger add column if not exists maintenance_breakdown_id uuid
  generated always as (case when source_table = 'breakdown_logs' then source_record_id end) stored;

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
  ('stock_transfer_lines','profile_id','aluminium_profiles','fs_stock_transfer_profile_fk'),
  ('expense_ledger','maintenance_record_id','breakdown_logs','fs_expense_legacy_maintenance_fk'),
  ('expense_ledger','maintenance_breakdown_id','breakdown_logs','fs_expense_breakdown_source_fk')
on conflict (child_table, child_column) do update
set parent_table = excluded.parent_table, constraint_name = excluded.constraint_name;

do $references$
declare
  target record;
  parent_relation regclass;
  child_relation regclass;
  child_keys smallint[];
  parent_keys smallint[];
  existing record;
  has_orphans boolean;
begin
  for target in select * from private.fs_reference_targets order by child_table, child_column loop
    parent_relation := format('public.%I', target.parent_table)::regclass;
    child_relation := format('public.%I', target.child_table)::regclass;
    select array_agg(attnum order by (attname <> 'company_id')) into child_keys
      from pg_attribute where attrelid = child_relation and attname in ('company_id', target.child_column) and not attisdropped;
    select array_agg(attnum order by (attname <> 'company_id')) into parent_keys
      from pg_attribute where attrelid = parent_relation and attname in ('company_id', 'id') and not attisdropped;
    if cardinality(child_keys) is distinct from 2 or cardinality(parent_keys) is distinct from 2 then
      raise exception 'Structural reference columns missing for %', target.constraint_name;
    end if;
    if not exists(
      select 1 from pg_index i where i.indrelid = parent_relation and i.indisunique and i.indisvalid
        and i.indimmediate and i.indpred is null and i.indnkeyatts = 2
        and array[i.indkey[0], i.indkey[1]] @> parent_keys
    ) then
      execute format('create unique index %I on %s (company_id, id)', 'fs_' || target.parent_table || '_company_id_key', parent_relation);
    end if;
    if not exists(
      select 1 from pg_index i join pg_class c on c.oid = i.indexrelid join pg_am a on a.oid = c.relam
      where i.indrelid = child_relation and i.indisvalid and i.indpred is null and i.indnkeyatts >= 2
        and a.amname = 'btree' and array[i.indkey[0], i.indkey[1]] @> child_keys
    ) then
      execute format('create index %I on %s (company_id, %I)', target.constraint_name || '_idx', child_relation, target.child_column);
    end if;
    select * into existing from pg_constraint where conrelid = child_relation and conname = target.constraint_name;
    if found then
      if existing.contype <> 'f' or existing.conkey <> child_keys or existing.confrelid <> parent_relation
          or existing.confkey <> parent_keys or existing.confdeltype <> 'r' then
        raise exception 'Unexpected existing definition for %', target.constraint_name;
      end if;
      if existing.convalidated then continue; end if;
    else
      execute format(
        'alter table %s add constraint %I foreign key (company_id, %I) references %s (company_id, id) on delete restrict not valid',
        child_relation, target.constraint_name, target.child_column, parent_relation);
    end if;
    execute format('select exists (select 1 from %s c where c.%I is not null and not exists (
      select 1 from %s p where (p.company_id, p.id) = (c.company_id, c.%I)))',
      child_relation, target.child_column, parent_relation, target.child_column) into has_orphans;
    if not has_orphans then
      execute format('alter table %s validate constraint %I', child_relation, target.constraint_name);
    end if;
  end loop;
end
$references$;

-- The composite key now owns this relationship. Remove the older cascading rule.
alter table public.die_health_metrics drop constraint if exists die_health_metrics_die_fk;

create or replace function private.fs_guard_unmapped_maintenance_reference() returns trigger
language plpgsql set search_path = pg_catalog as $guard$
begin
  if tg_op = 'UPDATE' and row(new.company_id, new.maintenance_record_id, new.source_table, new.source_record_id)
      is not distinct from row(old.company_id, old.maintenance_record_id, old.source_table, old.source_record_id) then
    return new;
  end if;
  if new.source_table = 'breakdown_logs' and new.source_record_id is null then
    raise exception 'A breakdown expense requires its source record' using errcode = '23514';
  end if;
  if new.maintenance_record_id is not null and
      (new.source_table is distinct from 'breakdown_logs' or new.maintenance_record_id is distinct from new.source_record_id) then
    raise exception 'The maintenance reference must match the recorded breakdown' using errcode = '23514';
  end if;
  return new;
end
$guard$;
revoke all on function private.fs_guard_unmapped_maintenance_reference() from public, anon, authenticated;
drop trigger if exists fs_unmapped_maintenance_reference on public.expense_ledger;
create trigger fs_unmapped_maintenance_reference
before insert or update of company_id, maintenance_record_id, source_table, source_record_id on public.expense_ledger
for each row execute function private.fs_guard_unmapped_maintenance_reference();

create or replace function public.get_fs_reference_health() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $health$
declare
  company uuid := private.get_current_user_company_id();
  target record;
  result jsonb := '[]';
  orphan_count bigint;
  examples jsonb;
begin
  if company is null or coalesce(private.get_current_user_role(), '') not in ('owner','admin') then
    raise exception 'Only active owners and administrators can inspect reference health' using errcode = '42501';
  end if;
  for target in
    select t.*, c.convalidated as validated
    from private.fs_reference_targets t
    join pg_constraint c on c.conname = t.constraint_name and c.conrelid = format('public.%I', t.child_table)::regclass
    order by t.child_table, t.child_column
  loop
    execute format('with unresolved as (
      select c.id, c.%1$I as missing_parent_id from public.%2$I c
      where c.company_id = $1 and c.%1$I is not null and not exists (
        select 1 from public.%3$I p where (p.company_id,p.id) = (c.company_id,c.%1$I)))
      select (select count(*) from unresolved),
        coalesce((select jsonb_agg(x order by x.id) from (select * from unresolved order by id limit 5) x), ''[]'')',
      target.child_column, target.child_table, target.parent_table)
      into orphan_count, examples using company;
    result := result || jsonb_build_array(jsonb_build_object(
      'table', target.child_table, 'column', target.child_column, 'parent', target.parent_table,
      'constraint', target.constraint_name, 'validated', target.validated,
      'unresolved', orphan_count, 'examples', examples));
  end loop;
  select count(*) into orphan_count from public.expense_ledger
  where company_id = company and maintenance_record_id is not null
    and maintenance_record_id is distinct from maintenance_breakdown_id;
  if orphan_count > 0 then
    result := result || jsonb_build_array(jsonb_build_object(
      'table', 'expense_ledger', 'column', 'maintenance_record_id', 'parent', null,
      'constraint', 'fs_unmapped_maintenance_reference', 'validated', false, 'unresolved', orphan_count, 'examples', '[]'::jsonb));
  end if;
  return result;
end
$health$;
revoke all on function public.get_fs_reference_health() from public, anon;
grant execute on function public.get_fs_reference_health() to authenticated;

commit;
