-- FS-08 expand stage. Reuse central inventory events; an observed opening is
-- explicitly provisional and never represents a signed physical stock count.
begin;
set local lock_timeout='5s';
create unique index if not exists fs_inventory_item_company_key on public.inventory_items(company_id,id);
create unique index if not exists fs_inventory_movement_company_key on public.inventory_movements(company_id,id);
create table public.stock_ledger_accounts (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id) on delete restrict,
  inventory_item_id uuid not null, unit text not null,
  observed_opening_quantity numeric(18,3) not null check(observed_opening_quantity::text not in ('NaN','Infinity','-Infinity')),
  opening_basis text not null default 'observed_projection' check(opening_basis='observed_projection'),
  observed_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,inventory_item_id) references public.inventory_items(company_id,id) on delete restrict,
  unique(company_id,inventory_item_id),unique(company_id,id)
);
create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),company_id uuid not null references public.companies(id) on delete restrict,
  account_id uuid not null,source_movement_id uuid not null,
  quantity numeric(18,3) not null check(quantity<>0 and quantity::text not in ('NaN','Infinity','-Infinity')),
  unit text not null,movement_type text not null,source_type text,source_id uuid,
  owner_type text not null default 'company' check(owner_type='company'),location_id uuid references public.branches(id) on delete restrict,
  occurred_on date not null,recorded_at timestamptz not null,actor_id uuid references public.app_users(id) on delete restrict,
  foreign key(company_id,account_id) references public.stock_ledger_accounts(company_id,id) on delete restrict,
  foreign key(company_id,source_movement_id) references public.inventory_movements(company_id,id) on delete restrict,
  unique(company_id,source_movement_id)
);
create index fs_stock_movement_account_idx on public.stock_movements(company_id,account_id,occurred_on,id);
create index fs_stock_movement_source_idx on public.stock_movements(company_id,source_type,source_id);
alter table public.stock_ledger_accounts enable row level security;
alter table public.stock_movements enable row level security;
revoke all on public.stock_ledger_accounts,public.stock_movements from public,anon,authenticated;
grant select on public.stock_ledger_accounts,public.stock_movements to authenticated;
create policy fs_stock_accounts_read on public.stock_ledger_accounts for select to authenticated using(
  company_id=(select private.get_current_user_company_id()) and (select private.get_current_user_role()) in ('owner','admin','inventory_manager','factory_manager','production_manager','accounts'));
create policy fs_stock_movements_read on public.stock_movements for select to authenticated using(
  company_id=(select private.get_current_user_company_id()) and (select private.get_current_user_role()) in ('owner','admin','inventory_manager','factory_manager','production_manager','accounts'));
create trigger fs_stock_account_immutable before update or delete on public.stock_ledger_accounts for each row execute function private.fs_immutable_ledger();
create trigger fs_stock_movements_immutable before update or delete on public.stock_movements for each row execute function private.fs_immutable_ledger();

create function private.fs_inventory_delta(p_type text,p_quantity numeric) returns numeric
language plpgsql immutable set search_path=pg_catalog as $$ begin
  if p_quantity is null or p_quantity<0 or p_quantity::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid stock movement quantity'; end if;
  if p_type in ('purchase_in','production_in','scrap_in','adjustment_in','return_in') then return p_quantity; end if;
  if p_type in ('production_issue','dispatch_out','scrap_out','adjustment_out','purchase_return') then return -p_quantity; end if;
  raise exception 'Unknown stock movement type %',p_type;
end $$;
revoke all on function private.fs_inventory_delta(text,numeric) from public,anon,authenticated;
insert into public.stock_ledger_accounts(company_id,inventory_item_id,unit,observed_opening_quantity)
select i.company_id,i.id,i.unit,i.current_stock-coalesce((select sum(private.fs_inventory_delta(m.movement_type,m.quantity))
  from public.inventory_movements m where m.company_id=i.company_id and m.inventory_item_id=i.id and m.unit=i.unit),0)
from public.inventory_items i;
insert into public.stock_movements(company_id,account_id,source_movement_id,quantity,unit,movement_type,source_type,source_id,location_id,occurred_on,recorded_at,actor_id)
select m.company_id,a.id,m.id,private.fs_inventory_delta(m.movement_type,m.quantity),m.unit,m.movement_type,m.reference_type,m.reference_id,
  coalesce(m.warehouse_id,m.branch_id),m.movement_date,m.created_at,
  case when exists(select 1 from public.app_users u where u.id=m.created_by and u.company_id=m.company_id) then m.created_by end
from public.inventory_movements m join public.stock_ledger_accounts a on a.company_id=m.company_id and a.inventory_item_id=m.inventory_item_id
where m.unit=a.unit and m.quantity<>0;

create function private.fs_capture_inventory_movement() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare item public.inventory_items; account public.stock_ledger_accounts; delta numeric; balance numeric;
begin
  delta:=private.fs_inventory_delta(new.movement_type,new.quantity);
  if delta=0 then return new; end if;
  select * into item from public.inventory_items where company_id=new.company_id and id=new.inventory_item_id for update;
  if not found then raise exception 'Inventory movement has no company-scoped item'; end if;
  if item.unit is distinct from new.unit then raise exception 'Stock ledger units must match the item; conversions require an approved policy'; end if;
  -- Existing writers project the balance before inserting their movement. This
  -- records the pre-event observation, not a fabricated receipt or physical count.
  insert into public.stock_ledger_accounts(company_id,inventory_item_id,unit,observed_opening_quantity)
    values(new.company_id,item.id,item.unit,item.current_stock-delta) on conflict(company_id,inventory_item_id) do nothing;
  select * into account from public.stock_ledger_accounts where company_id=new.company_id and inventory_item_id=item.id for update;
  if account.unit is distinct from new.unit then raise exception 'Reconcile the item unit with its immutable stock account'; end if;
  select account.observed_opening_quantity+coalesce(sum(quantity),0)+delta into balance from public.stock_movements where company_id=new.company_id and account_id=account.id;
  if balance is distinct from item.current_stock then raise exception 'Stock ledger disagrees with the projected balance; reconcile before posting' using errcode='23514'; end if;
  insert into public.stock_movements(company_id,account_id,source_movement_id,quantity,unit,movement_type,source_type,source_id,location_id,occurred_on,recorded_at,actor_id)
    values(new.company_id,account.id,new.id,delta,new.unit,new.movement_type,new.reference_type,new.reference_id,coalesce(new.warehouse_id,new.branch_id),new.movement_date,new.created_at,
      case when exists(select 1 from public.app_users where id=new.created_by and company_id=new.company_id) then new.created_by end);
  return new;
end $$;
revoke all on function private.fs_capture_inventory_movement() from public,anon,authenticated;
create trigger zz_fs_stock_capture after insert on public.inventory_movements for each row execute function private.fs_capture_inventory_movement();
revoke insert on public.inventory_movements from public,anon,authenticated;

create function public.get_stock_ledger_reconciliation(p_page integer default 1,p_search text default '') returns jsonb
language plpgsql stable security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); rows jsonb; total bigint;
begin
  if c is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','inventory_manager','factory_manager','production_manager','accounts') then raise exception 'Stock ledger review is restricted to stores and management' using errcode='42501'; end if;
  if p_page is null or p_page<1 or p_page>100000 or p_search is null or length(p_search)>100 then raise exception 'Invalid stock ledger page'; end if;
  select count(*) into total from public.inventory_items where company_id=c and (item_code ilike '%'||p_search||'%' or item_name ilike '%'||p_search||'%');
  select coalesce(jsonb_agg(x),'[]') into rows from (
    select i.id,i.item_code,i.item_name,i.unit,i.current_stock, a.observed_opening_quantity,
      case when a.id is null then null else a.observed_opening_quantity+coalesce(m.quantity,0) end ledger_balance,
      case when a.id is null then 'not_captured' when a.unit<>i.unit then 'unit_mismatch'
        when exists(select 1 from public.inventory_movements old where old.company_id=c and old.inventory_item_id=i.id and old.unit<>i.unit) then 'historical_unit_mismatch'
        when a.observed_opening_quantity+coalesce(m.quantity,0)<>i.current_stock then 'balance_mismatch' else 'observed_opening_pending_acceptance' end as state
    from public.inventory_items i left join public.stock_ledger_accounts a on a.company_id=i.company_id and a.inventory_item_id=i.id
      left join lateral(select sum(quantity) quantity from public.stock_movements where company_id=c and account_id=a.id) m on true
    where i.company_id=c and (i.item_code ilike '%'||p_search||'%' or i.item_name ilike '%'||p_search||'%') order by i.item_code,i.id limit 10 offset(p_page-1)*10
  ) x;
  return jsonb_build_object('rows',rows,'total',total,'page',p_page,'page_size',10,'scope','Central inventory events only. Observed openings are provisional; other material models and signed physical reconciliation remain pending.');
end $$;
revoke all on function public.get_stock_ledger_reconciliation(integer,text) from public,anon;
grant execute on function public.get_stock_ledger_reconciliation(integer,text) to authenticated;
commit;
