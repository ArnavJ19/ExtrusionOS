begin;
set local lock_timeout = '5s';

create unique index if not exists fs_ledger_staff_company_key on public.app_users(company_id, id);
create unique index if not exists fs_ledger_dealer_company_key on public.dealers(company_id, id);
create unique index if not exists fs_ledger_finishing_company_key on public.finishing_jobs(company_id, id);

alter table public.profile_stock_batches
  add column inventory_location_id uuid,
  add column custody_transfer_line_id uuid,
  add constraint fs_stock_location_fk foreign key(company_id, inventory_location_id)
    references public.inventory_locations(company_id, id),
  add constraint fs_stock_transfer_line_fk foreign key(company_id, custody_transfer_line_id)
    references public.stock_transfer_lines(company_id, id);
alter table public.stock_transfer_lines
  add column source_inventory_location_id uuid,
  add constraint fs_transfer_source_location_fk foreign key(company_id, source_inventory_location_id)
    references public.inventory_locations(company_id, id);

update public.profile_stock_batches b set custody_transfer_line_id = l.id
from public.stock_transfer_lines l
where (l.company_id, l.batch_id) = (b.company_id, b.id) and l.state = 'in_transit' and b.status = 'in_transit';

alter table public.stock_ledger_accounts
  add column profile_stock_batch_id uuid,
  add column finishing_job_id uuid,
  add column opening_custody text,
  add column opening_pieces bigint not null default 0,
  add column opening_length_m numeric(18,3) not null default 0,
  drop constraint stock_ledger_accounts_material_kind_check,
  drop constraint fs_stock_account_source,
  add constraint fs_stock_account_source check (
    num_nonnulls(inventory_item_id, foundry_billet_id, maintenance_spare_part_id, profile_stock_batch_id, finishing_job_id) = 1
    and case material_kind
      when 'inventory_item' then inventory_item_id is not null
      when 'foundry_billet' then foundry_billet_id is not null and unit = 'kg'
      when 'maintenance_spare' then maintenance_spare_part_id is not null
      when 'finished_stock' then profile_stock_batch_id is not null and unit = 'kg' and opening_custody is not null
      when 'finishing_custody' then finishing_job_id is not null and unit = 'kg' and opening_custody is not null
      else false end),
  add constraint fs_stock_profile_batch_fk foreign key(company_id, profile_stock_batch_id)
    references public.profile_stock_batches(company_id, id),
  add constraint fs_stock_finishing_job_fk foreign key(company_id, finishing_job_id)
    references public.finishing_jobs(company_id, id);
create unique index fs_stock_profile_account on public.stock_ledger_accounts(company_id, profile_stock_batch_id);
create unique index fs_stock_finishing_account on public.stock_ledger_accounts(company_id, finishing_job_id);

create table public.stock_custody_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  account_id uuid not null,
  event_kind text not null,
  source_type text not null,
  source_id uuid not null,
  actor_staff_id uuid,
  actor_name text,
  recorded_at timestamptz not null default clock_timestamp(),
  before_state jsonb,
  after_state jsonb not null,
  unique(company_id, account_id, id),
  foreign key(company_id, account_id) references public.stock_ledger_accounts(company_id, id),
  foreign key(company_id, actor_staff_id) references public.app_users(company_id, id)
);
create index fs_custody_event_source_idx on public.stock_custody_events(company_id, source_type, source_id);
alter table public.stock_custody_events enable row level security;
revoke all on public.stock_custody_events from public, anon, authenticated, service_role;
grant select on public.stock_custody_events to authenticated;
create policy fs_custody_event_read on public.stock_custody_events for select to authenticated using (
  company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_dealer_id()) is null
  and (select private.get_current_user_role()) in ('owner','admin','inventory_manager','factory_manager','production_manager','accounts'));
create trigger fs_custody_event_immutable before update or delete on public.stock_custody_events
  for each row execute function private.fs_immutable_ledger();

alter table public.stock_movements
  add column source_custody_event_id uuid,
  add column custody text,
  add column quantity_pieces bigint not null default 0,
  add column length_m numeric(18,3) not null default 0,
  add column owner_dealer_id uuid,
  drop constraint fs_stock_event_source,
  drop constraint stock_movements_quantity_check,
  drop constraint stock_movements_owner_type_check,
  add constraint fs_stock_event_source check (
    num_nonnulls(source_movement_id, source_billet_event_id, source_spare_event_id, source_custody_event_id) = 1
    and (custody is not null) = (source_custody_event_id is not null)),
  add constraint fs_stock_movement_quantity check (
    quantity::text not in ('NaN','Infinity','-Infinity') and length_m::text not in ('NaN','Infinity','-Infinity')
    and (quantity <> 0 or (source_custody_event_id is not null and (quantity_pieces <> 0 or length_m <> 0)))),
  add constraint fs_stock_movement_owner check (
    owner_type in ('company','unverified','dealer') and (owner_type = 'dealer') = (owner_dealer_id is not null)),
  add constraint fs_stock_custody_event_fk foreign key(company_id, account_id, source_custody_event_id)
    references public.stock_custody_events(company_id, account_id, id),
  add constraint fs_stock_dealer_owner_fk foreign key(company_id, owner_dealer_id) references public.dealers(company_id, id);
create unique index fs_stock_custody_legs on public.stock_movements(company_id, account_id, source_custody_event_id, custody)
  where source_custody_event_id is not null;
create index fs_stock_custody_position on public.stock_movements(company_id, account_id, custody)
  where custody is not null;
revoke insert,update,delete,truncate on public.stock_movements,public.stock_ledger_accounts from service_role;

create type private.fs_stock_amount as (kg numeric, pieces bigint, metres numeric);

create function private.fs_finished_amount(b public.profile_stock_batches) returns private.fs_stock_amount
language sql immutable set search_path = pg_catalog as $$
  select case when b.id is null or b.status in ('transformed','scrap') then row(0,0,0)::private.fs_stock_amount
    else row(b.total_weight_kg,b.quantity_pieces,b.length_m)::private.fs_stock_amount end;
$$;

create function private.fs_finished_position(b public.profile_stock_batches) returns text
language sql immutable set search_path = pg_catalog as $$
  select case when b.status = 'in_transit' then coalesce('transfer:' || b.custody_transfer_line_id, 'unknown_transit')
    when b.inventory_location_id is not null then 'location:' || b.inventory_location_id
    when coalesce(b.warehouse_id,b.branch_id) is not null then 'branch:' || coalesce(b.warehouse_id,b.branch_id)
    when nullif(btrim(b.location),'') is not null then 'recorded:' || btrim(b.location)
    else 'unknown_location' end;
$$;

create function private.fs_stock_custody_balance(a public.stock_ledger_accounts, p_custody text default null)
returns private.fs_stock_amount language sql stable set search_path = pg_catalog as $$
  select row(
    case when p_custody is null or a.opening_custody = p_custody then a.observed_opening_quantity else 0 end + coalesce(sum(m.quantity),0),
    case when p_custody is null or a.opening_custody = p_custody then a.opening_pieces else 0 end + coalesce(sum(m.quantity_pieces),0),
    case when p_custody is null or a.opening_custody = p_custody then a.opening_length_m else 0 end + coalesce(sum(m.length_m),0)
  )::private.fs_stock_amount from public.stock_movements m
  where (m.company_id,m.account_id) = (a.company_id,a.id) and (p_custody is null or m.custody = p_custody);
$$;

insert into public.stock_ledger_accounts(company_id,material_kind,profile_stock_batch_id,unit,
  observed_opening_quantity,opening_pieces,opening_length_m,opening_custody,opening_snapshot)
select b.company_id,'finished_stock',b.id,'kg',q.kg,q.pieces,q.metres,private.fs_finished_position(b),
  jsonb_build_object('basis','observed_projection','status',b.status,'label',b.location,'dealer_id',b.dealer_id)
from public.profile_stock_batches b cross join lateral private.fs_finished_amount(b) q;

create function private.fs_new_custody_event(a public.stock_ledger_accounts, p_kind text, p_type text, p_id uuid,
  p_before jsonb, p_after jsonb) returns public.stock_custody_events
language plpgsql set search_path = pg_catalog as $$
declare v_actor public.app_users; v_event public.stock_custody_events;
begin
  select * into v_actor from public.app_users where company_id = a.company_id and id = auth.uid() and is_active;
  insert into public.stock_custody_events(company_id,account_id,event_kind,source_type,source_id,actor_staff_id,actor_name,before_state,after_state)
  values(a.company_id,a.id,p_kind,p_type,p_id,v_actor.id,v_actor.full_name,p_before,p_after) returning * into v_event;
  return v_event;
end;
$$;

create function private.fs_post_custody_leg(e public.stock_custody_events, p_position text, p_amount private.fs_stock_amount,
  p_dealer uuid default null, p_day date default null) returns void
language plpgsql set search_path = pg_catalog as $$
begin
  if p_amount = row(0,0,0)::private.fs_stock_amount then return; end if;
  insert into public.stock_movements(company_id,account_id,source_custody_event_id,custody,quantity,quantity_pieces,length_m,unit,
    movement_type,source_type,source_id,owner_type,owner_dealer_id,occurred_on,recorded_at,actor_id)
  values(e.company_id,e.account_id,e.id,p_position,p_amount.kg,p_amount.pieces,p_amount.metres,'kg',
    e.event_kind,e.source_type,e.source_id,case when p_dealer is null then 'unverified' else 'dealer' end,p_dealer,
    coalesce(p_day,private.business_today()),e.recorded_at,e.actor_staff_id);
end;
$$;

-- Each calling command declares the document inside its own function scope.
create function private.fs_stock_posting(p_kind text, p_type text, p_id uuid) returns void
language sql volatile set search_path = pg_catalog as $$
  select set_config('extrusionos.stock_posting',p_kind || ':' || p_type || ':' || p_id,true);
$$;

create function private.fs_capture_finished_stock() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_before private.fs_stock_amount := row(0,0,0);
  v_after private.fs_stock_amount := private.fs_finished_amount(new);
  v_from text := private.fs_finished_position(new);
  v_to text := v_from;
  v_prior jsonb;
  v_account public.stock_ledger_accounts;
  v_event public.stock_custody_events;
  v_kind text := 'stock_created';
  v_type text := 'profile_stock_batch';
  v_source uuid := new.id;
  v_context text[] := string_to_array(nullif(current_setting('extrusionos.stock_posting',true),''),':');
begin
  if tg_op = 'UPDATE' then
    if (new.company_id,new.id,new.profile_id,new.dealer_id) is distinct from (old.company_id,old.id,old.profile_id,old.dealer_id) then
      raise exception 'Stock identity and ownership cannot be edited after posting' using errcode = '23514';
    end if;
    v_before := private.fs_finished_amount(old);
    v_from := private.fs_finished_position(old);
    if v_before = v_after and v_from = v_to then return new; end if;
    v_kind := case when v_from = v_to then 'balance_change' else 'custody_change' end;
    v_prior := jsonb_build_object('amount',to_jsonb(v_before),'custody',v_from,'status',old.status,'label',old.location);
  end if;
  if v_after.kg < 0 or v_after.kg::text = 'NaN' or v_after.pieces < 0 or v_after.metres < 0 or v_after.metres::text = 'NaN' then
    raise exception 'Finished-stock quantities must be finite and nonnegative' using errcode = '23514';
  end if;
  if v_context is not null then
    v_kind := v_context[1]; v_type := v_context[2]; v_source := v_context[3]::uuid;
  elsif tg_op = 'INSERT' then
    v_kind := new.origin_type;
    if new.packaging_job_id is not null then v_type := 'packaging_job'; v_source := new.packaging_job_id;
    elsif new.production_job_id is not null then v_type := 'production_job'; v_source := new.production_job_id;
    elsif new.source_dispatch_id is not null then v_type := 'dispatch'; v_source := new.source_dispatch_id;
    end if;
  end if;

  if tg_op = 'INSERT' then
    insert into public.stock_ledger_accounts(company_id,material_kind,profile_stock_batch_id,unit,observed_opening_quantity,opening_custody,opening_snapshot)
    values(new.company_id,'finished_stock',new.id,'kg',0,v_to,jsonb_build_object('basis','created_with_ledger')) returning * into v_account;
  else
    select * into v_account from public.stock_ledger_accounts
    where company_id = new.company_id and profile_stock_batch_id = new.id for update;
    if not found or private.fs_stock_custody_balance(v_account) is distinct from v_before
      or private.fs_stock_custody_balance(v_account,v_from) is distinct from v_before
      or (v_from <> v_to and private.fs_stock_custody_balance(v_account,v_to) <> row(0,0,0)::private.fs_stock_amount) then
      raise exception 'Finished-stock ledger differs from its projection. Reconcile before posting.' using errcode = '23514';
    end if;
  end if;
  if v_before = v_after and v_from = v_to then return new; end if;
  v_event := private.fs_new_custody_event(v_account,v_kind,v_type,v_source,v_prior,
    jsonb_build_object('amount',to_jsonb(v_after),'custody',v_to,'status',new.status,'label',new.location));
  if v_from = v_to then
    perform private.fs_post_custody_leg(v_event,v_to,row(v_after.kg-v_before.kg,v_after.pieces-v_before.pieces,v_after.metres-v_before.metres),new.dealer_id);
  else
    perform private.fs_post_custody_leg(v_event,v_from,row(-v_before.kg,-v_before.pieces,-v_before.metres),new.dealer_id);
    perform private.fs_post_custody_leg(v_event,v_to,v_after,new.dealer_id);
  end if;
  return new;
end;
$$;

revoke all on function private.fs_finished_amount(public.profile_stock_batches), private.fs_finished_position(public.profile_stock_batches),
  private.fs_stock_custody_balance(public.stock_ledger_accounts,text), private.fs_new_custody_event(public.stock_ledger_accounts,text,text,uuid,jsonb,jsonb),
  private.fs_post_custody_leg(public.stock_custody_events,text,private.fs_stock_amount,uuid,date), private.fs_capture_finished_stock(),
  private.fs_stock_posting(text,text,uuid) from public, anon, authenticated, service_role;
create trigger zz_fs_finished_stock_capture after insert or update on public.profile_stock_batches
  for each row execute function private.fs_capture_finished_stock();

commit;
