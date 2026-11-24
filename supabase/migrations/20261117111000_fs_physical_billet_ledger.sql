-- FS-08: expand the SAME ledger to physical billets. Allocations reserve metal;
-- only receipt/issue/return/weight correction changes billet stock on hand.
begin;
set local lock_timeout='5s';
create unique index if not exists fs_physical_billet_company_key on public.foundry_billets(company_id,id);
alter table public.stock_ledger_accounts alter column inventory_item_id drop not null;
alter table public.stock_ledger_accounts add column material_kind text not null default 'inventory_item'
  check(material_kind in ('inventory_item','foundry_billet'));
alter table public.stock_ledger_accounts add column foundry_billet_id uuid;
alter table public.stock_ledger_accounts add column opening_snapshot jsonb not null default '{}'::jsonb;
alter table public.stock_ledger_accounts add constraint fs_stock_account_source check(
  (material_kind='inventory_item' and inventory_item_id is not null and foundry_billet_id is null) or
  (material_kind='foundry_billet' and inventory_item_id is null and foundry_billet_id is not null and unit='kg'));
alter table public.stock_ledger_accounts add constraint fs_stock_billet_account_fk foreign key(company_id,foundry_billet_id)
  references public.foundry_billets(company_id,id) on delete restrict;
create unique index fs_stock_billet_account_once on public.stock_ledger_accounts(company_id,foundry_billet_id) where foundry_billet_id is not null;

create table public.billet_stock_events (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id) on delete restrict,
  foundry_billet_id uuid not null, quantity_kg numeric(18,3) not null check(quantity_kg<>0 and quantity_kg::text not in ('NaN','Infinity','-Infinity')),
  movement_type text not null check(movement_type in ('receipt','issue','return','correction')),
  before_snapshot jsonb, after_snapshot jsonb not null,
  actor_id uuid references public.app_users(id) on delete restrict, recorded_at timestamptz not null default clock_timestamp(),
  unique(company_id,id), foreign key(company_id,foundry_billet_id) references public.foundry_billets(company_id,id) on delete restrict
);
create index fs_billet_stock_events_idx on public.billet_stock_events(company_id,foundry_billet_id,recorded_at,id);
alter table public.billet_stock_events enable row level security;
revoke all on public.billet_stock_events from public,anon,authenticated;
grant select on public.billet_stock_events to authenticated;
create policy fs_billet_stock_events_read on public.billet_stock_events for select to authenticated using(
  company_id=(select private.get_current_user_company_id()) and (select private.get_current_user_role()) in ('owner','admin','inventory_manager','factory_manager','production_manager','accounts'));
create trigger fs_billet_stock_event_immutable before update or delete on public.billet_stock_events for each row execute function private.fs_immutable_ledger();
alter table public.stock_movements alter column source_movement_id drop not null;
alter table public.stock_movements drop constraint stock_movements_owner_type_check;
alter table public.stock_movements add constraint stock_movements_owner_type_check check(owner_type in ('company','unverified'));
alter table public.stock_movements add column source_billet_event_id uuid;
alter table public.stock_movements add constraint fs_stock_event_source check((source_movement_id is null)<>(source_billet_event_id is null));
alter table public.stock_movements add constraint fs_stock_billet_event_fk foreign key(company_id,source_billet_event_id)
  references public.billet_stock_events(company_id,id) on delete restrict;
create unique index fs_stock_billet_event_once on public.stock_movements(company_id,source_billet_event_id) where source_billet_event_id is not null;

create function private.fs_billet_on_hand(b public.foundry_billets) returns numeric
language plpgsql immutable set search_path=pg_catalog as $$
declare weight numeric:=coalesce(b.measured_weight_kg,b.weight_kg);
begin
  if weight is null or weight<0 or weight::text in ('NaN','Infinity','-Infinity') then raise exception 'Billet weight must be finite and nonnegative'; end if;
  return case when b.status in ('cast','allocated') then weight else 0 end;
end $$;
revoke all on function private.fs_billet_on_hand(public.foundry_billets) from public,anon,authenticated;
insert into public.stock_ledger_accounts(company_id,material_kind,foundry_billet_id,unit,observed_opening_quantity,opening_snapshot)
select company_id,'foundry_billet',id,'kg',private.fs_billet_on_hand(b),to_jsonb(b) from public.foundry_billets b;

create function private.fs_capture_physical_billet() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare prior_quantity numeric:=0; next_quantity numeric; delta numeric; account public.stock_ledger_accounts;
  event_id uuid; actor uuid; movement text; balance numeric;
begin
  if tg_op='UPDATE' and new.company_id is distinct from old.company_id then raise exception 'A physical billet cannot change company'; end if;
  if tg_op='UPDATE' then prior_quantity:=private.fs_billet_on_hand(old); end if;
  next_quantity:=private.fs_billet_on_hand(new); delta:=next_quantity-prior_quantity;
  insert into public.stock_ledger_accounts(company_id,material_kind,foundry_billet_id,unit,observed_opening_quantity,opening_snapshot)
    values(new.company_id,'foundry_billet',new.id,'kg',prior_quantity,case when tg_op='UPDATE' then to_jsonb(old) else jsonb_build_object('basis','new_source_record') end)
    on conflict(company_id,foundry_billet_id) where foundry_billet_id is not null do nothing;
  select * into account from public.stock_ledger_accounts where company_id=new.company_id and foundry_billet_id=new.id for update;
  select account.observed_opening_quantity+coalesce(sum(quantity),0) into balance from public.stock_movements where company_id=new.company_id and account_id=account.id;
  if balance is distinct from prior_quantity then raise exception 'Physical billet ledger differs from its source; reconcile before posting' using errcode='23514'; end if;
  if delta=0 then return new; end if;
  if exists(select 1 from public.app_users where company_id=new.company_id and id=auth.uid() and is_active) then actor:=auth.uid(); end if;
  movement:=case when tg_op='INSERT' then 'receipt' when old.status in ('cast','allocated') and new.status='issued' then 'issue'
    when old.status in ('issued','consumed') and new.status in ('cast','allocated') then 'return' else 'correction' end;
  insert into public.billet_stock_events(company_id,foundry_billet_id,quantity_kg,movement_type,before_snapshot,after_snapshot,actor_id)
    values(new.company_id,new.id,delta,movement,case when tg_op='UPDATE' then to_jsonb(old) end,to_jsonb(new),actor) returning id into event_id;
  insert into public.stock_movements(company_id,account_id,source_billet_event_id,quantity,unit,movement_type,source_type,source_id,occurred_on,recorded_at,actor_id,owner_type)
    values(new.company_id,account.id,event_id,delta,'kg',movement,'foundry_billet',new.id,private.business_today(),clock_timestamp(),actor,'unverified');
  return new;
end $$;
revoke all on function private.fs_capture_physical_billet() from public,anon,authenticated;
create trigger zz_fs_physical_stock_capture after insert or update on public.foundry_billets for each row execute function private.fs_capture_physical_billet();

create function public.get_physical_billet_stock_reconciliation(p_page integer default 1,p_search text default '',p_direction text default 'asc') returns jsonb
language plpgsql stable security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); rows jsonb; total bigint;
begin
  if c is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','inventory_manager','factory_manager','production_manager','accounts') then raise exception 'Physical stock review is restricted to stores and management' using errcode='42501'; end if;
  if p_page is null or p_page<1 or p_page>100000 or p_search is null or length(p_search)>100 or p_direction is null or p_direction not in ('asc','desc') then raise exception 'Invalid physical stock page'; end if;
  select count(*) into total from public.foundry_billets where company_id=c and billet_code ilike '%'||p_search||'%';
  select coalesce(jsonb_agg(x),'[]') into rows from (
    select b.id,b.billet_code,b.status,private.fs_billet_on_hand(b) current_quantity,
      a.observed_opening_quantity,a.observed_opening_quantity+coalesce(m.quantity,0) ledger_balance,
      case when b.measured_weight_kg is null then 'recorded_weight_unverified' else 'measured_weight' end weight_basis,
      case when a.id is null then 'not_captured' when a.observed_opening_quantity+coalesce(m.quantity,0)<>private.fs_billet_on_hand(b) then 'balance_mismatch' else 'observed_opening_pending_acceptance' end state
    from public.foundry_billets b left join public.stock_ledger_accounts a on a.company_id=b.company_id and a.foundry_billet_id=b.id
      left join lateral(select sum(quantity) quantity from public.stock_movements where company_id=c and account_id=a.id) m on true
    where b.company_id=c and b.billet_code ilike '%'||p_search||'%' order by case when p_direction='asc' then b.billet_code end asc,case when p_direction='desc' then b.billet_code end desc,b.id limit 10 offset(p_page-1)*10
  ) x;
  return jsonb_build_object('rows',rows,'total',total,'page',p_page,'page_size',10,'scope',
    'Billet stores on hand only: allocation retains kg; issue moves kg out of stores. Ownership is unverified until lot custody is reconciled; customer metal is not asserted to be company-owned. Issued work in progress, other materials, signed openings and plant mass balance remain separate acceptance gates. Recorded weights without a measurement are explicitly unverified.');
end $$;
revoke all on function public.get_physical_billet_stock_reconciliation(integer,text,text) from public,anon;
grant execute on function public.get_physical_billet_stock_reconciliation(integer,text,text) to authenticated;
commit;
