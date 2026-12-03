begin;
set local lock_timeout = '5s';

create table public.maintenance_spare_counts (
  id uuid primary key,
  company_id uuid not null references public.companies(id) on delete restrict,
  spare_part_id uuid not null,
  unit text not null,
  counted numeric(12,3) not null check(counted>=0 and counted::text not in ('NaN','Infinity','-Infinity')),
  recorded_before numeric(12,3) not null,
  ledger_before numeric(18,3) not null,
  movements_before bigint not null,
  reason text not null,
  counted_by uuid not null references public.app_users(id) on delete restrict,
  counted_at timestamptz not null default clock_timestamp(),
  unique (company_id,id),
  foreign key(company_id,spare_part_id) references public.maintenance_spare_parts(company_id,id) on delete restrict
);
create index fs_spare_counts_part_idx on public.maintenance_spare_counts(company_id,spare_part_id,counted_at desc,id);

create table public.maintenance_spare_count_decisions (
  company_id uuid not null,
  count_id uuid not null,
  decision text not null check(decision in ('approved','rejected')),
  review_note text not null,
  decided_by uuid not null references public.app_users(id) on delete restrict,
  decided_at timestamptz not null default clock_timestamp(),
  primary key(company_id,count_id),
  foreign key(company_id,count_id) references public.maintenance_spare_counts(company_id,id) on delete restrict
);
alter table public.maintenance_spare_counts enable row level security;
alter table public.maintenance_spare_count_decisions enable row level security;
revoke all on public.maintenance_spare_counts,public.maintenance_spare_count_decisions from public,anon,authenticated;
create trigger fs_spare_count_immutable before update or delete on public.maintenance_spare_counts
  for each row execute function private.fs_immutable_ledger();
create trigger fs_spare_count_decision_immutable before update or delete on public.maintenance_spare_count_decisions
  for each row execute function private.fs_immutable_ledger();

alter table public.maintenance_spare_stock_events
  alter column breakdown_id drop not null,
  alter column usage_id drop not null,
  add column count_id uuid,
  drop constraint maintenance_spare_stock_events_movement_type_check,
  drop constraint fs_spare_original_quantity_check;
alter table public.maintenance_spare_stock_events
  add constraint fs_spare_event_source check (
    (count_id is null and breakdown_id is not null and usage_id is not null
      and ((movement_type='spare_issue' and quantity<0) or (movement_type='spare_return' and quantity>0)))
    or (count_id is not null and breakdown_id is null and usage_id is null and movement_type='spare_count_adjustment' and quantity<>0)),
  add constraint fs_spare_event_finite_qty check(quantity::text not in ('NaN','Infinity','-Infinity')),
  add constraint fs_spare_event_count_fk foreign key(company_id,count_id)
    references public.maintenance_spare_counts(company_id,id) on delete restrict,
  add constraint fs_spare_event_count_once unique(company_id,count_id);

create function private.fs_spare_ledger_balance(p_company uuid,p_account uuid) returns numeric
language sql stable set search_path=pg_catalog as $$
  select a.observed_opening_quantity+coalesce((select sum(quantity) from public.stock_movements
    where company_id=p_company and account_id=p_account),0)
  from public.stock_ledger_accounts a where a.company_id=p_company and a.id=p_account and a.material_kind='maintenance_spare'
$$;
revoke all on function private.fs_spare_ledger_balance(uuid,uuid) from public,anon,authenticated;

create function private.fs_guard_spare_balance_projection() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare expected numeric;
begin
  if new.current_stock is not distinct from old.current_stock then return new; end if;
  select private.fs_spare_ledger_balance(new.company_id,a.id) into expected from public.stock_ledger_accounts a
    where a.company_id=new.company_id and a.maintenance_spare_part_id=new.id;
  if expected is distinct from new.current_stock then
    raise exception 'Record and approve a physical spare count to change its balance' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.fs_guard_spare_balance_projection() from public,anon,authenticated;
create trigger fs_guard_spare_balance_projection before update of current_stock on public.maintenance_spare_parts
  for each row execute function private.fs_guard_spare_balance_projection();

create function public.submit_maintenance_spare_count(p_request uuid,p_part uuid,p_counted numeric,p_reason text)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.require_maintenance_writer();
  actor uuid:=auth.uid();
  previous public.maintenance_spare_counts;
  part public.maintenance_spare_parts;
  account uuid;
  balance numeric;
begin
  if p_request is null or p_part is null or p_counted is null or p_counted::text in ('NaN','Infinity','-Infinity')
    or p_counted<0 or p_counted>999999999.999 or p_counted<>round(p_counted,3)
    or p_reason is null or length(btrim(p_reason)) not between 10 and 2000 then
    raise exception 'Enter an actual spare count and a reason of 10 to 2000 characters' using errcode='22023';
  end if;
  select * into part from public.maintenance_spare_parts where id=p_part and company_id=company and is_active for update;
  if not found then raise exception 'Active spare part not found for this company' using errcode='23514'; end if;
  select * into previous from public.maintenance_spare_counts where company_id=company and id=p_request;
  if found then
    if row(previous.spare_part_id,previous.counted,previous.reason,previous.counted_by)
      is distinct from row(p_part,p_counted,btrim(p_reason),actor) then
      raise exception 'This count request already records different evidence' using errcode='23514';
    end if;
    return p_request;
  end if;
  if exists(select 1 from public.maintenance_spare_counts c where c.company_id=company and c.spare_part_id=p_part and not exists(
    select 1 from public.maintenance_spare_count_decisions d where (d.company_id,d.count_id)=(c.company_id,c.id))) then
    raise exception 'Review the pending count for this spare before submitting another' using errcode='23514';
  end if;
  select a.id,private.fs_spare_ledger_balance(company,a.id) into account,balance from public.stock_ledger_accounts a
    where a.company_id=company and a.maintenance_spare_part_id=p_part and a.unit=part.unit;
  if balance is null then raise exception 'Spare ledger account is unavailable' using errcode='23514'; end if;
  insert into public.maintenance_spare_counts(id,company_id,spare_part_id,unit,counted,recorded_before,ledger_before,movements_before,reason,counted_by)
    values(p_request,company,p_part,part.unit,p_counted,part.current_stock,balance,
      (select count(*) from public.stock_movements where company_id=company and account_id=account),btrim(p_reason),actor);
  return p_request;
end $$;
revoke all on function public.submit_maintenance_spare_count(uuid,uuid,numeric,text) from public,anon;
grant execute on function public.submit_maintenance_spare_count(uuid,uuid,numeric,text) to authenticated;

create function public.decide_maintenance_spare_count(p_count uuid,p_decision text,p_note text)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.require_maintenance_writer();
  actor uuid:=auth.uid();
  request public.maintenance_spare_counts;
  previous public.maintenance_spare_count_decisions;
  part public.maintenance_spare_parts;
  account uuid;
  balance numeric;
  event_id uuid;
  recorded_at timestamptz;
begin
  if private.get_current_user_role() not in ('owner','admin') then
    raise exception 'Only an owner or admin can review a spare count' using errcode='42501';
  end if;
  if p_decision is null or p_decision not in ('approved','rejected') or p_note is null or length(btrim(p_note)) not between 10 and 2000 then
    raise exception 'Choose a decision and give a review note of 10 to 2000 characters' using errcode='22023';
  end if;
  select * into request from public.maintenance_spare_counts where company_id=company and id=p_count;
  if not found then raise exception 'Spare count not found for this company' using errcode='23514'; end if;
  if actor=request.counted_by and p_decision='approved' then
    raise exception 'A second person must approve this spare count' using errcode='42501';
  end if;
  select * into part from public.maintenance_spare_parts where company_id=company and id=request.spare_part_id for update;
  select * into previous from public.maintenance_spare_count_decisions where company_id=company and count_id=p_count;
  if found then
    if row(previous.decision,previous.review_note,previous.decided_by) is distinct from row(p_decision,btrim(p_note),actor) then
      raise exception 'This count already has a recorded decision' using errcode='23514';
    end if;
    return p_count;
  end if;
  if p_decision='approved' then
    select a.id,private.fs_spare_ledger_balance(company,a.id) into account,balance from public.stock_ledger_accounts a
      where a.company_id=company and a.maintenance_spare_part_id=part.id and a.unit=part.unit;
    if not part.is_active or row(part.current_stock,balance,part.unit)
      is distinct from row(request.recorded_before,request.ledger_before,request.unit)
      or request.movements_before is distinct from (select count(*) from public.stock_movements where company_id=company and account_id=account) then
      raise exception 'Spare stock changed after the count. Reject this count and record a fresh observation.' using errcode='23514';
    end if;
    if request.counted<>balance then
      insert into public.maintenance_spare_stock_events(company_id,spare_part_id,count_id,movement_type,quantity)
        values(company,part.id,p_count,'spare_count_adjustment',request.counted-balance)
        returning id,maintenance_spare_stock_events.recorded_at into event_id,recorded_at;
      insert into public.stock_movements(company_id,account_id,source_spare_event_id,quantity,unit,movement_type,
        source_type,source_id,actor_id,occurred_on,recorded_at,owner_type)
        values(company,account,event_id,request.counted-balance,part.unit,'spare_count_adjustment','maintenance_spare_count',
          p_count,actor,private.business_today(),recorded_at,'unverified');
    end if;
    update public.maintenance_spare_parts set current_stock=request.counted,updated_at=clock_timestamp() where company_id=company and id=part.id;
  end if;
  insert into public.maintenance_spare_count_decisions(company_id,count_id,decision,review_note,decided_by)
    values(company,p_count,p_decision,btrim(p_note),actor);
  return p_count;
end $$;
revoke all on function public.decide_maintenance_spare_count(uuid,text,text) from public,anon;
grant execute on function public.decide_maintenance_spare_count(uuid,text,text) to authenticated;

create or replace function public.get_maintenance_spare_ledger(p_part uuid) returns jsonb
language plpgsql stable security definer set search_path=pg_catalog as $$
declare company uuid:=private.get_current_user_company_id(); result jsonb;
begin
  if company is null or coalesce(private.get_current_user_role(),'') not in
    ('owner','admin','production_manager','inventory_manager','factory_manager','accounts') then
    raise exception 'Spare ledger review is restricted to stores and management' using errcode='42501';
  end if;
  select jsonb_build_object('id',part.id,'unit',part.unit,'current_stock',part.current_stock,
    'opening',account.observed_opening_quantity,'ledger_balance',private.fs_spare_ledger_balance(company,account.id),
    'pending_count',pending.result)
  into result
  from public.maintenance_spare_parts part
  left join public.stock_ledger_accounts account on account.company_id=part.company_id and account.maintenance_spare_part_id=part.id
  left join lateral(
    select jsonb_build_object('id',c.id,'counted',c.counted,'recorded_before',c.recorded_before,
      'ledger_before',c.ledger_before,'reason',c.reason,'can_approve',c.counted_by<>auth.uid()) result
    from public.maintenance_spare_counts c where c.company_id=part.company_id and c.spare_part_id=part.id
    and not exists(select 1 from public.maintenance_spare_count_decisions d where (d.company_id,d.count_id)=(c.company_id,c.id))
    order by c.counted_at,c.id limit 1
  ) pending on true
  where part.company_id=company and part.id=p_part;
  return result;
end $$;

commit;
