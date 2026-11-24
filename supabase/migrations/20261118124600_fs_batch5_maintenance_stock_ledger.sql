begin;
set local lock_timeout = '5s';

lock table public.maintenance_spare_parts, public.breakdown_spare_part_usage in share row exclusive mode;

create unique index fs_breakdown_company_key on public.breakdown_logs(company_id,id);
create unique index fs_maintenance_spare_company_key on public.maintenance_spare_parts(company_id,id);
create index fs_breakdown_spare_usage_part_idx on public.breakdown_spare_part_usage(company_id,spare_part_id);

alter table public.breakdown_spare_part_usage add constraint fs_spare_usage_breakdown_fk
  foreign key(company_id,breakdown_id) references public.breakdown_logs(company_id,id) on delete restrict not valid;
alter table public.breakdown_spare_part_usage add constraint fs_spare_usage_part_fk
  foreign key(company_id,spare_part_id) references public.maintenance_spare_parts(company_id,id) on delete restrict not valid;
insert into private.fs_reference_targets values
  ('breakdown_spare_part_usage','breakdown_id','breakdown_logs','fs_spare_usage_breakdown_fk'),
  ('breakdown_spare_part_usage','spare_part_id','maintenance_spare_parts','fs_spare_usage_part_fk');
do $$ begin
  if not exists (select 1 from public.breakdown_spare_part_usage child
    where not exists (select 1 from public.breakdown_logs parent where parent.company_id=child.company_id and parent.id=child.breakdown_id)) then
    alter table public.breakdown_spare_part_usage validate constraint fs_spare_usage_breakdown_fk;
  end if;
  if not exists (select 1 from public.breakdown_spare_part_usage child
    where not exists (select 1 from public.maintenance_spare_parts parent where parent.company_id=child.company_id and parent.id=child.spare_part_id)) then
    alter table public.breakdown_spare_part_usage validate constraint fs_spare_usage_part_fk;
  end if;
end $$;

alter table public.stock_ledger_accounts add column maintenance_spare_part_id uuid;
alter table public.stock_ledger_accounts drop constraint stock_ledger_accounts_material_kind_check;
alter table public.stock_ledger_accounts add constraint stock_ledger_accounts_material_kind_check
  check (material_kind in ('inventory_item','foundry_billet','maintenance_spare'));
alter table public.stock_ledger_accounts drop constraint fs_stock_account_source;
alter table public.stock_ledger_accounts add constraint fs_stock_account_source check(
  num_nonnulls(inventory_item_id,foundry_billet_id,maintenance_spare_part_id)=1 and
  ((material_kind='inventory_item' and inventory_item_id is not null) or
   (material_kind='foundry_billet' and foundry_billet_id is not null and unit='kg') or
   (material_kind='maintenance_spare' and maintenance_spare_part_id is not null)));
alter table public.stock_ledger_accounts add constraint fs_stock_spare_part_account_fk
  foreign key(company_id,maintenance_spare_part_id) references public.maintenance_spare_parts(company_id,id) on delete restrict;
create unique index fs_stock_spare_part_account_once on public.stock_ledger_accounts(company_id,maintenance_spare_part_id)
  where maintenance_spare_part_id is not null;

create table public.maintenance_spare_stock_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  spare_part_id uuid not null,
  breakdown_id uuid not null,
  -- A reversal must survive removal of the erroneous usage from the live breakdown.
  usage_id uuid not null,
  movement_type text not null check(movement_type in ('spare_issue','spare_return')),
  quantity numeric(12,3) not null constraint fs_spare_original_quantity_check check(quantity::text not in ('NaN','Infinity','-Infinity')
    and ((movement_type='spare_issue' and quantity<0) or (movement_type='spare_return' and quantity>0))),
  recorded_at timestamptz not null default clock_timestamp(),
  unique(company_id,id),
  unique(company_id,usage_id,movement_type),
  foreign key(company_id,spare_part_id) references public.maintenance_spare_parts(company_id,id) on delete restrict,
  foreign key(company_id,breakdown_id) references public.breakdown_logs(company_id,id) on delete restrict
);
create index fs_spare_events_part_idx on public.maintenance_spare_stock_events(company_id,spare_part_id,recorded_at);
create index fs_spare_events_breakdown_idx on public.maintenance_spare_stock_events(company_id,breakdown_id);
alter table public.maintenance_spare_stock_events enable row level security;
revoke all on public.maintenance_spare_stock_events from public,anon,authenticated;
create trigger fs_spare_event_immutable before update or delete on public.maintenance_spare_stock_events
  for each row execute function private.fs_immutable_ledger();

alter table public.stock_movements add column source_spare_event_id uuid;
revoke truncate on public.stock_ledger_accounts, public.stock_movements from public,anon,authenticated;
alter table public.stock_movements drop constraint fs_stock_event_source;
alter table public.stock_movements add constraint fs_stock_event_source
  check(num_nonnulls(source_movement_id,source_billet_event_id,source_spare_event_id)=1);
alter table public.stock_movements add constraint fs_stock_spare_event_fk
  foreign key(company_id,source_spare_event_id) references public.maintenance_spare_stock_events(company_id,id) on delete restrict;
create unique index fs_stock_spare_event_once on public.stock_movements(company_id,source_spare_event_id) where source_spare_event_id is not null;

insert into public.stock_ledger_accounts(company_id,material_kind,maintenance_spare_part_id,unit,observed_opening_quantity,opening_snapshot)
select company_id,'maintenance_spare',id,unit,current_stock,jsonb_build_object('basis','opening_projection')
from public.maintenance_spare_parts;

create function private.fs_register_maintenance_spare() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_op='UPDATE' then
    if new.unit is distinct from old.unit or new.company_id is distinct from old.company_id then
      raise exception 'A registered spare stock account cannot change company or base unit' using errcode='23514';
    end if;
  else
    insert into public.stock_ledger_accounts(company_id,material_kind,maintenance_spare_part_id,unit,
      observed_opening_quantity,opening_snapshot)
    values (new.company_id,'maintenance_spare',new.id,new.unit,new.current_stock,jsonb_build_object('basis','opening_projection'));
  end if;
  return new;
end $$;
revoke all on function private.fs_register_maintenance_spare() from public,anon,authenticated;
create trigger fs_register_maintenance_spare after insert or update of unit,company_id on public.maintenance_spare_parts
  for each row execute function private.fs_register_maintenance_spare();

-- Compute the usage value under the existing part lock. Defer the balance change
-- until an actual insert, including when a privileged import uses ON CONFLICT.
create or replace function public.apply_breakdown_spare_part_usage() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare
  part public.maintenance_spare_parts;
begin
  select * into part from public.maintenance_spare_parts
    where company_id=new.company_id and id=new.spare_part_id and is_active for update;
  if not found then raise exception 'Active spare part not found for this company' using errcode='23514'; end if;
  if new.quantity_used is null or new.quantity_used<=0 or new.quantity_used::text in ('NaN','Infinity','-Infinity') then
    raise exception 'Invalid spare part issue quantity' using errcode='23514';
  end if;
  if part.current_stock<new.quantity_used then
    raise exception 'Insufficient spare part stock. Available %, requested %',part.current_stock,new.quantity_used using errcode='23514';
  end if;
  if coalesce(new.rate,0)<=0 then new.rate:=part.average_rate; end if;
  if new.rate < 0 or new.rate::text in ('NaN','Infinity','-Infinity') then
    raise exception 'Spare part rate must be finite and nonnegative' using errcode='23514';
  end if;
  new.amount:=round(new.quantity_used*new.rate,2);
  return new;
end $$;
revoke all on function public.apply_breakdown_spare_part_usage() from public,anon,authenticated;

create or replace function private.reverse_breakdown_spare_part_usage() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_op='DELETE' then return old; end if;
  if row(new.quantity_used,new.spare_part_id,new.company_id,new.breakdown_id,new.rate,new.amount)
    is distinct from row(old.quantity_used,old.spare_part_id,old.company_id,old.breakdown_id,old.rate,old.amount) then
    raise exception 'Reverse the spare issue before recording corrected usage' using errcode='23514';
  end if;
  return new;
end $$;

create function private.fs_post_maintenance_spare_movement() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare
  usage public.breakdown_spare_part_usage;
  part public.maintenance_spare_parts;
  account public.stock_ledger_accounts;
  delta numeric;
  ledger_balance numeric;
  movement text;
  source_event uuid;
  actor uuid;
  measured_at timestamptz;
begin
  if tg_op='INSERT' then
    usage:=new;
    delta:=-new.quantity_used;
    movement:='spare_issue';
  else
    usage:=old;
    delta:=old.quantity_used;
    movement:='spare_return';
  end if;
  select * into part from public.maintenance_spare_parts where id=usage.spare_part_id and company_id=usage.company_id for update;
  select * into account from public.stock_ledger_accounts
    where company_id=usage.company_id and maintenance_spare_part_id=usage.spare_part_id for update;
  if part.id is null or account.id is null or part.unit is distinct from account.unit then
    raise exception 'Spare stock account is missing or has a different unit; reconcile it before posting' using errcode='23514';
  end if;
  select account.observed_opening_quantity+coalesce(sum(quantity),0) into ledger_balance
    from public.stock_movements where company_id=usage.company_id and account_id=account.id;
  if ledger_balance is distinct from part.current_stock then
    raise exception 'Spare ledger differs from its recorded balance; reconcile before posting' using errcode='23514';
  end if;
  select id into actor from public.app_users where id=auth.uid() and company_id=usage.company_id and is_active;
  insert into public.maintenance_spare_stock_events(company_id,spare_part_id,breakdown_id,usage_id,movement_type,quantity)
    values(usage.company_id,part.id,usage.breakdown_id,usage.id,movement,delta)
    returning id,recorded_at into source_event,measured_at;
  insert into public.stock_movements(company_id,account_id,source_spare_event_id,quantity,unit,movement_type,
    source_type,source_id,actor_id,occurred_on,recorded_at,owner_type)
    values(usage.company_id,account.id,source_event,delta,part.unit,movement,'breakdown_log',
      usage.breakdown_id,actor,private.business_today(),measured_at,'unverified');
  update public.maintenance_spare_parts set current_stock=ledger_balance+delta,updated_at=measured_at
    where company_id=usage.company_id and id=part.id;
  return null;
end $$;
revoke all on function private.fs_post_maintenance_spare_movement() from public,anon,authenticated;
create trigger zz_fs_post_maintenance_spare_movement after insert or delete on public.breakdown_spare_part_usage
  for each row execute function private.fs_post_maintenance_spare_movement();

create function public.get_maintenance_spare_ledger(p_part uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  result jsonb;
begin
  if company is null or coalesce(private.get_current_user_role(),'') not in
    ('owner','admin','production_manager','inventory_manager','factory_manager','accounts') then
    raise exception 'Spare ledger review is restricted to stores and management' using errcode='42501';
  end if;
  select jsonb_build_object('id',part.id,'unit',part.unit,'current_stock',part.current_stock,
    'opening',account.observed_opening_quantity,'ledger_balance',account.observed_opening_quantity + coalesce(totals.delta,0))
  into result
  from public.maintenance_spare_parts part
    left join public.stock_ledger_accounts account on account.company_id=part.company_id and account.maintenance_spare_part_id=part.id
    left join lateral (select sum(quantity) delta from public.stock_movements
      where company_id=account.company_id and account_id=account.id) totals on true
  where part.company_id=company and part.id=p_part;
  return result;
end $$;
revoke all on function public.get_maintenance_spare_ledger(uuid) from public,anon;
grant execute on function public.get_maintenance_spare_ledger(uuid) to authenticated;

commit;
