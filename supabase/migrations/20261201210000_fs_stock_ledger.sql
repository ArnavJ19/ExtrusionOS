begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- The first central-inventory deployment already has these two tables.
create unique index if not exists fs_inventory_item_company_key on public.inventory_items(company_id,id);
create unique index if not exists fs_inventory_movement_company_key on public.inventory_movements(company_id,id);
create table if not exists public.stock_ledger_accounts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  inventory_item_id uuid,
  unit text not null,
  observed_opening_quantity numeric(18,3) not null,
  opening_basis text not null default 'observed_projection' check(opening_basis='observed_projection'),
  observed_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,inventory_item_id) references public.inventory_items(company_id,id),
  unique(company_id,inventory_item_id), unique(company_id,id)
);
create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  account_id uuid not null,
  source_movement_id uuid,
  quantity numeric(18,3) not null,
  unit text not null,
  movement_type text not null,
  source_type text,
  source_id uuid,
  owner_type text not null default 'company',
  location_id uuid references public.branches(id),
  occurred_on date not null,
  recorded_at timestamptz not null,
  actor_id uuid references public.app_users(id),
  foreign key(company_id,account_id) references public.stock_ledger_accounts(company_id,id),
  foreign key(company_id,source_movement_id) references public.inventory_movements(company_id,id),
  unique(company_id,source_movement_id)
);
alter table public.stock_ledger_accounts
  alter column inventory_item_id drop not null,
  add column if not exists material_kind text not null default 'inventory_item',
  add column material_id uuid,
  add column opening_position jsonb not null default '{}'::jsonb,
  add column opened_with_source boolean not null default false;
-- Earlier releases already give physical billets and maintenance spares their
-- own immutable accounts. Keep those keys rather than opening a second ledger.
alter table public.stock_ledger_accounts drop constraint if exists stock_ledger_accounts_material_kind_check;
alter table public.stock_ledger_accounts drop constraint if exists fs_stock_account_source;
alter table public.stock_ledger_accounts add constraint fs_stock_material_identity check (
  num_nonnulls(inventory_item_id,foundry_billet_id,maintenance_spare_part_id,profile_stock_batch_id,finishing_job_id,foundry_scrap_id,material_id)=1
  and case material_kind
    when 'inventory_item' then inventory_item_id is not null
    when 'foundry_billet' then foundry_billet_id is not null and unit='kg'
    when 'maintenance_spare' then maintenance_spare_part_id is not null
    when 'finished_stock' then profile_stock_batch_id is not null and unit='kg' and opening_custody is not null
    when 'finishing_custody' then finishing_job_id is not null and unit='kg' and opening_custody is not null
    when 'foundry_scrap' then foundry_scrap_id is not null and unit='kg' and opening_custody='scrap_bin'
    else material_id is not null end
);
alter table public.stock_movements alter column source_movement_id drop not null;
alter table public.stock_movements drop constraint if exists stock_movements_quantity_check;
alter table public.stock_movements drop constraint if exists stock_movements_owner_type_check;
alter table public.stock_movements drop constraint if exists fs_stock_event_source;
alter table public.stock_movements drop constraint if exists fs_stock_movement_quantity;
alter table public.stock_movements drop constraint if exists fs_stock_movement_owner;
alter table public.stock_movements
  add column owner_id uuid,
  add column rack_id uuid,
  add column location_label text,
  add column if not exists custody text,
  add column pieces integer not null default 0,
  add column note text,
  add constraint fs_stock_movement_finite check (
    quantity::text not in ('NaN','Infinity','-Infinity') and length_m::text not in ('NaN','Infinity','-Infinity')
    and (quantity<>0 or pieces<>0 or (source_custody_event_id is not null and (quantity_pieces<>0 or length_m<>0)))
  ),
  add constraint fs_stock_movement_owner check (
    (owner_type in ('company','unverified') and owner_id is null and owner_dealer_id is null)
    or (owner_type='customer' and owner_id is not null and owner_dealer_id is null)
    or (owner_type='dealer' and coalesce(owner_id,owner_dealer_id) is not null
      and (owner_id is null or owner_dealer_id is null or owner_id=owner_dealer_id))
  ),
  add constraint fs_stock_event_source check (
    (num_nonnulls(source_movement_id,source_billet_event_id,source_spare_event_id,source_custody_event_id)=1
      and (source_custody_event_id is null or custody is not null))
    or (num_nonnulls(source_movement_id,source_billet_event_id,source_spare_event_id,source_custody_event_id)=0
      and source_type is not null and source_id is not null)
  );
create unique index fs_stock_material_account on public.stock_ledger_accounts
  (company_id,material_kind,(coalesce(material_id,inventory_item_id,foundry_billet_id,maintenance_spare_part_id)));
create index if not exists fs_stock_movement_account_idx on public.stock_movements(company_id,account_id,occurred_on,id);
create index if not exists fs_stock_movement_source_idx on public.stock_movements(company_id,source_type,source_id);
create unique index fs_stock_rack_scan_leg on public.stock_movements(company_id,source_id,movement_type) where source_type='rack_scan';

alter table public.stock_ledger_accounts enable row level security;
alter table public.stock_movements enable row level security;
revoke all on public.stock_ledger_accounts,public.stock_movements from public,anon,authenticated,service_role;
grant select on public.stock_ledger_accounts,public.stock_movements to authenticated,service_role;
drop policy if exists fs_stock_accounts_read on public.stock_ledger_accounts;
drop policy if exists fs_stock_movements_read on public.stock_movements;
create policy fs_stock_accounts_read on public.stock_ledger_accounts for select to authenticated using (
  company_id=(select private.get_current_user_company_id()) and (select private.get_current_user_dealer_id()) is null
  and (select private.get_current_user_role()) in ('owner','admin','inventory_manager','factory_manager','production_manager','accounts')
);
create policy fs_stock_movements_read on public.stock_movements for select to authenticated using (
  company_id=(select private.get_current_user_company_id()) and (select private.get_current_user_dealer_id()) is null
  and (select private.get_current_user_role()) in ('owner','admin','inventory_manager','factory_manager','production_manager','accounts')
);
drop trigger if exists fs_stock_account_immutable on public.stock_ledger_accounts;
drop trigger if exists fs_stock_movements_immutable on public.stock_movements;
create trigger fs_stock_account_immutable before update or delete on public.stock_ledger_accounts
  for each row execute function private.fs_guard_append_only();
create trigger fs_stock_movements_immutable before update or delete on public.stock_movements
  for each row execute function private.fs_guard_append_only();

create function private.fs_stock_position(p_company uuid, p_row jsonb, p_owner text, p_owner_id uuid, p_custody text)
returns jsonb language sql stable set search_path=pg_catalog as $$
  select jsonb_build_object(
    'owner_type',p_owner,'owner_id',p_owner_id,'custody',p_custody,
    'site_id',coalesce(r.branch_id,site.id),'rack_id',r.id,
    'location',case when p_custody='in_transit' then 'In transit'
      else coalesce(r.location_name,nullif(btrim(p_row->>'location'),''),site.branch_name) end
  )
  from (values (1)) x(n)
  left join lateral (
    select l.id,l.branch_id,l.location_name from public.inventory_locations l
    where l.company_id=p_company and l.is_active and l.dealer_id is not distinct from
      case when p_owner='dealer' then p_owner_id else null end
      and (l.id::text=p_row->>'warehouse_id' or l.id::text=p_row->>'stock_location_id' or l.id::text=p_row->>'inventory_location_id'
        or lower(l.location_name)=lower(btrim(p_row->>'location')))
    order by (l.id::text in (p_row->>'warehouse_id',p_row->>'stock_location_id',p_row->>'inventory_location_id')) desc nulls last,l.id
    limit 1
  ) r on p_custody<>'in_transit'
  left join public.branches site on site.company_id=p_company and site.id::text in (p_row->>'branch_id',p_row->>'warehouse_id')
    and site.id::text=coalesce(p_row->>'branch_id',p_row->>'warehouse_id')
    and p_custody<>'in_transit';
$$;

create function private.fs_stock_material(p_kind text, p_row jsonb)
returns table(label text,unit text,quantity numeric,pieces integer,placement jsonb,document_id uuid)
language sql stable set search_path=pg_catalog as $$
  select coalesce(p_row->>'item_code',p_row->>'material_code',p_row->>'part_code',p_row->>'bundle_number',
      p_row->>'billet_code',p_row->>'batch_number',p_row->>'scrap_number',p_row->>'source_number',p_row->>'lot_number',p_row->>'id'),
    coalesce(p_row->>'unit','kg'),
    case p_kind
      when 'inventory_item' then (p_row->>'current_stock')::numeric
      when 'packaging' then (p_row->>'current_stock')::numeric
      when 'maintenance_spare' then (p_row->>'current_stock')::numeric
      when 'finished_profile' then case when p_row->>'status' in ('available','reserved','rejected','in_transit') then (p_row->>'total_weight_kg')::numeric else 0 end
      when 'foundry_billet' then case when p_row->>'status' in ('cast','allocated') then coalesce((p_row->>'measured_weight_kg')::numeric,(p_row->>'weight_kg')::numeric) else 0 end
      when 'legacy_billet' then (p_row->>'available_weight_kg')::numeric
      when 'scrap' then coalesce((p_row->>'available_weight_kg')::numeric,case when p_row->>'status' in ('available','reserved','rejected') then (p_row->>'weight_kg')::numeric else 0 end)
      when 'foundry_source' then coalesce((p_row->>'available_weight_kg')::numeric,case when p_row->>'status' in ('available','reserved','rejected') then (p_row->>'weight_kg')::numeric else 0 end)
      when 'short_length' then case when p_row->>'status' in ('available','held') then round((p_row->>'pieces')::numeric*(p_row->>'weight_per_piece_kg')::numeric,3) else 0 end
      else 0
    end,
    case when p_kind='finished_profile' and p_row->>'status' in ('available','reserved','rejected','in_transit') then (p_row->>'quantity_pieces')::integer
      when p_kind='short_length' and p_row->>'status' in ('available','held') then (p_row->>'pieces')::integer else 0 end,
    private.fs_stock_position((p_row->>'company_id')::uuid,p_row,
      case when p_row->>'dealer_id' is not null then 'dealer'
        when p_kind in ('legacy_billet','packaging','foundry_billet','maintenance_spare') then 'unverified' else 'company' end,
      (p_row->>'dealer_id')::uuid,
      case when p_kind='finished_profile' and p_row->>'status'='in_transit' then 'in_transit'
        when p_kind in ('legacy_billet','packaging') then 'compatibility' else 'on_hand' end),
    coalesce(case when p_row->>'origin_type' in ('cutting_output','cutting_remnant')
        and (p_row->>'origin_reference')~*'^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then (p_row->>'origin_reference')::uuid end,
      (p_row->>'production_job_id')::uuid,(p_row->>'source_job_id')::uuid,(p_row->>'foundry_batch_id')::uuid,
      (p_row->>'outsourced_billet_batch_id')::uuid,(p_row->>'id')::uuid)
  where p_row is not null;
$$;

create view private.fs_stock_physical_sources with (security_invoker=true) as
select d.company_id,d.id,d.kind,m.* from (
  select company_id,id,'inventory_item'::text kind,to_jsonb(s) source from public.inventory_items s
  union all select company_id,id,'packaging',to_jsonb(s) from public.packaging_materials s
  union all select company_id,id,'maintenance_spare',to_jsonb(s) from public.maintenance_spare_parts s
  union all select company_id,id,'finished_profile',to_jsonb(s) from public.profile_stock_batches s
  union all select company_id,id,'foundry_billet',to_jsonb(s) from public.foundry_billets s
  union all select company_id,id,'legacy_billet',to_jsonb(s) from public.billet_batches s
  union all select company_id,id,'scrap',to_jsonb(s) from public.foundry_aluminium_scrap s
  union all select company_id,id,'foundry_source',to_jsonb(s) from public.foundry_external_aluminium_sources s
  union all select company_id,id,'short_length',to_jsonb(s) from public.remnant_lots s
) d cross join lateral private.fs_stock_material(d.kind,d.source) m;
create view private.fs_stock_sources with (security_invoker=true) as select * from private.fs_stock_physical_sources;

create function private.fs_post_stock(p_account public.stock_ledger_accounts,p_quantity numeric,p_pieces integer,
  p_position jsonb,p_event text,p_source text,p_source_id uuid,p_note text default null,p_inventory_id uuid default null,
  p_actor uuid default auth.uid(),p_date date default private.business_today(),p_recorded timestamptz default clock_timestamp())
returns void language sql set search_path=pg_catalog as $$
  insert into public.stock_movements(company_id,account_id,source_movement_id,quantity,pieces,unit,movement_type,source_type,source_id,
    owner_type,owner_id,location_id,rack_id,location_label,custody,occurred_on,recorded_at,actor_id,note)
  select p_account.company_id,p_account.id,p_inventory_id,p_quantity,p_pieces,p_account.unit,p_event,p_source,p_source_id,
    coalesce(p_position->>'owner_type','company'),(p_position->>'owner_id')::uuid,(p_position->>'site_id')::uuid,
    (p_position->>'rack_id')::uuid,p_position->>'location',coalesce(p_position->>'custody','on_hand'),p_date,p_recorded,
    (select id from public.app_users where company_id=p_account.company_id and id=p_actor),p_note
  where p_quantity<>0 or p_pieces<>0;
$$;

create or replace function private.fs_inventory_delta(p_type text,p_quantity numeric)
returns numeric language plpgsql immutable set search_path=pg_catalog as $$
begin
  if p_quantity is null or p_quantity<0 or p_quantity::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid stock movement quantity'; end if;
  if p_type='purchase_return' then return -p_quantity; end if;
  if private.inventory_movement_sign(p_type)=0 then raise exception 'Unknown inventory movement type %',p_type; end if;
  return private.inventory_movement_sign(p_type)*p_quantity;
end $$;

lock table public.inventory_items,public.inventory_movements,public.packaging_materials,public.maintenance_spare_parts,
  public.profile_stock_batches,public.foundry_billets,private.billet_batches,public.foundry_aluminium_scrap,
  public.foundry_external_aluminium_sources,public.remnant_lots in share row exclusive mode;
insert into public.stock_ledger_accounts(company_id,inventory_item_id,unit,observed_opening_quantity,opening_position)
select i.company_id,i.id,i.unit,i.current_stock-coalesce(history.quantity,0),
  private.fs_stock_position(i.company_id,to_jsonb(i),'company',null,'on_hand')
from public.inventory_items i
left join lateral (
  select sum(private.fs_inventory_delta(m.movement_type,m.quantity)) quantity from public.inventory_movements m
  where m.company_id=i.company_id and m.inventory_item_id=i.id and m.unit=i.unit
) history on true
on conflict(company_id,inventory_item_id) do nothing;

select private.fs_post_stock(a,private.fs_inventory_delta(m.movement_type,m.quantity),0,
  private.fs_stock_position(m.company_id,to_jsonb(m),'company',null,'on_hand'),
  m.movement_type,coalesce(m.reference_type,'inventory_movements'),coalesce(m.reference_id,m.id),m.notes,m.id,m.created_by,m.movement_date,m.created_at)
from public.inventory_movements m join public.stock_ledger_accounts a on a.company_id=m.company_id and a.inventory_item_id=m.inventory_item_id
where m.unit=a.unit and m.quantity<>0 and not exists (
  select 1 from public.stock_movements x where x.company_id=m.company_id and x.source_movement_id=m.id
);

insert into public.stock_ledger_accounts(company_id,material_kind,material_id,unit,observed_opening_quantity,opening_position)
select company_id,kind,id,unit,quantity,placement||jsonb_build_object('pieces',pieces)
from private.fs_stock_sources where kind not in ('inventory_item','foundry_billet','maintenance_spare');

create or replace function private.fs_capture_inventory_movement()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare item public.inventory_items; account public.stock_ledger_accounts; delta numeric; balance numeric;
begin
  delta:=private.fs_inventory_delta(new.movement_type,new.quantity);
  if delta=0 then return new; end if;
  select * into item from public.inventory_items where company_id=new.company_id and id=new.inventory_item_id for update;
  if not found or item.unit is distinct from new.unit then
    raise exception 'Reconcile the movement unit and inventory item before posting' using errcode='23514';
  end if;
  insert into public.stock_ledger_accounts(company_id,inventory_item_id,unit,observed_opening_quantity,opening_position,opened_with_source)
  values(new.company_id,item.id,item.unit,item.current_stock-delta,
    private.fs_stock_position(item.company_id,to_jsonb(item),'company',null,'on_hand'),item.current_stock=delta)
  on conflict(company_id,inventory_item_id) do nothing;
  select * into account from public.stock_ledger_accounts where company_id=new.company_id and inventory_item_id=item.id for update;
  select account.observed_opening_quantity+coalesce(sum(quantity),0)+delta into balance
  from public.stock_movements where company_id=new.company_id and account_id=account.id;
  if account.unit is distinct from new.unit or balance is distinct from item.current_stock then
    raise exception 'Stock ledger disagrees with the inventory balance; reconcile before posting' using errcode='23514';
  end if;
  perform private.fs_post_stock(account,delta,0,
    private.fs_stock_position(item.company_id,to_jsonb(item)||jsonb_strip_nulls(to_jsonb(new)),'company',null,'on_hand'),
    new.movement_type,coalesce(new.reference_type,'inventory_movements'),coalesce(new.reference_id,new.id),
    new.notes,new.id,new.created_by,new.movement_date,new.created_at);
  return new;
end $$;
drop trigger if exists zz_fs_stock_capture on public.inventory_movements;
create trigger zz_fs_stock_capture after insert on public.inventory_movements
  for each row execute function private.fs_capture_inventory_movement();
revoke insert,update,delete on public.inventory_movements from public,anon,authenticated;

create function private.fs_capture_stock_material()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare
  before_row record; after_row record; account public.stock_ledger_accounts; c uuid; material uuid;
  balance numeric; actual_pieces bigint; before_qty numeric; after_qty numeric; before_pieces integer; after_pieces integer;
  kind text:=tg_argv[0]; event text; document_type text:=tg_table_name; document_id uuid; scan_note text;
begin
  if tg_op='UPDATE' and (new.company_id,new.id) is distinct from (old.company_id,old.id) then
    raise exception 'Stock records cannot change company or identity' using errcode='23514';
  end if;
  c:=case when tg_op='DELETE' then old.company_id else new.company_id end;
  material:=case when tg_op='DELETE' then old.id else new.id end;
  select * into before_row from private.fs_stock_material(kind,case when tg_op<>'INSERT' then to_jsonb(old) end);
  select * into after_row from private.fs_stock_material(kind,case when tg_op<>'DELETE' then to_jsonb(new) end);
  before_qty:=coalesce(before_row.quantity,0);
  after_qty:=coalesce(after_row.quantity,0);
  before_pieces:=coalesce(before_row.pieces,0);
  after_pieces:=coalesce(after_row.pieces,0);
  if after_qty<0 or after_qty::text in ('NaN','Infinity','-Infinity') or after_pieces<0 then
    raise exception 'Stock cannot be negative or non-finite' using errcode='23514';
  end if;
  if tg_op='UPDATE' and before_qty=after_qty and before_pieces=after_pieces
    and before_row.placement is not distinct from after_row.placement and before_row.unit=after_row.unit then return new; end if;
  insert into public.stock_ledger_accounts(company_id,material_kind,material_id,unit,observed_opening_quantity,opening_position,opened_with_source)
  values(c,kind,material,coalesce(before_row.unit,after_row.unit),before_qty,
    coalesce(before_row.placement,after_row.placement)||jsonb_build_object('pieces',before_pieces),tg_op='INSERT')
  on conflict(company_id,material_kind,(coalesce(material_id,inventory_item_id,foundry_billet_id,maintenance_spare_part_id))) do nothing;
  select * into account from public.stock_ledger_accounts
  where company_id=c and material_kind=kind and material_id=material for update;
  select account.observed_opening_quantity+coalesce(sum(quantity),0),
    coalesce((account.opening_position->>'pieces')::integer,0)+coalesce(sum(pieces),0)
  into balance,actual_pieces from public.stock_movements where company_id=c and account_id=account.id;
  if account.unit<>coalesce(after_row.unit,before_row.unit) or balance<>before_qty or actual_pieces<>before_pieces then
    raise exception 'Stock ledger disagrees with % at %; reconcile before posting',kind,material using errcode='23514';
  end if;
  document_id:=coalesce(after_row.document_id,before_row.document_id,material);
  if kind='finished_profile' then
    select 'stock_transfers',l.transfer_id into document_type,document_id
    from public.stock_transfer_lines l where l.company_id=c and l.batch_id=material
    and (l.state='in_transit' or (to_jsonb(old)->>'status'='in_transit' and l.resolved_at>=transaction_timestamp()))
    order by l.resolved_at desc nulls last,l.id limit 1;
    if not found then document_type:=tg_table_name; document_id:=coalesce(after_row.document_id,before_row.document_id,material); end if;
    if tg_op='INSERT' and to_jsonb(new)->>'origin_type' in ('cutting_output','cutting_remnant') then
      document_type:='cutting_actual_runs';
    end if;
    if nullif(current_setting('app.stock_rack_scan',true),'') is not null then
      document_type:='rack_scan';
      document_id:=current_setting('app.stock_rack_scan',true)::uuid;
      scan_note:=current_setting('app.stock_rack_note',true);
    end if;
  end if;
  if kind='scrap' and tg_op='INSERT' and to_jsonb(new)->>'cutting_run_id' is not null then
    document_type:='cutting_actual_runs';
    document_id:=(to_jsonb(new)->>'cutting_run_id')::uuid;
  end if;
  if before_row.placement is distinct from after_row.placement and tg_op='UPDATE' then
    perform private.fs_post_stock(account,-before_qty,-before_pieces,before_row.placement,'transfer_out',document_type,document_id,scan_note);
    perform private.fs_post_stock(account,after_qty,after_pieces,after_row.placement,'transfer_in',document_type,document_id,scan_note);
  else
    event:=case when tg_op='INSERT' then 'receipt' when tg_op='DELETE' then 'reversal'
      when kind='foundry_billet' and after_qty<before_qty then 'issue'
      when kind='foundry_billet' and after_qty>before_qty and before_qty=0 then 'return'
      when kind='finished_profile' and to_jsonb(new)->>'status'='dispatched' then 'dispatch'
      when kind='finished_profile' and to_jsonb(new)->>'status'='scrap' then 'scrap'
      else 'adjustment' end;
    perform private.fs_post_stock(account,after_qty-before_qty,after_pieces-before_pieces,
      coalesce(after_row.placement,before_row.placement),event,document_type,document_id);
  end if;
  return null;
end $$;

do $triggers$
declare entry record;
begin
  for entry in select * from (values ('packaging_materials','packaging'),
    ('profile_stock_batches','finished_profile'),('billet_batches','legacy_billet'),
    ('foundry_aluminium_scrap','scrap'),('foundry_external_aluminium_sources','foundry_source'),('remnant_lots','short_length')) x(relation,kind)
  loop
    execute format('create trigger zz_fs_stock_material after insert or update or delete on %I.%I for each row execute function private.fs_capture_stock_material(%L)',
      case when entry.relation='billet_batches' then 'private' else 'public' end,entry.relation,entry.kind);
  end loop;
end $triggers$;

-- Quantity changes on these two materials are already recorded by their
-- source-specific event writers. Capture location changes without reposting kg.
create function private.fs_capture_legacy_stock_location() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare before_row record; after_row record; account public.stock_ledger_accounts; balance numeric;
  kind text:=tg_argv[0];
begin
  select * into before_row from private.fs_stock_material(kind,to_jsonb(old));
  select * into after_row from private.fs_stock_material(kind,to_jsonb(new));
  if before_row.placement is not distinct from after_row.placement then return new; end if;
  select * into account from public.stock_ledger_accounts
    where company_id=new.company_id and material_kind=kind
      and coalesce(foundry_billet_id,maintenance_spare_part_id)=new.id for update;
  if account.id is null then raise exception 'Legacy stock account is missing; reconcile before moving stock' using errcode='23514'; end if;
  select account.observed_opening_quantity+coalesce(sum(quantity),0) into balance
    from public.stock_movements where company_id=new.company_id and account_id=account.id;
  if balance is distinct from after_row.quantity then
    raise exception 'Stock ledger disagrees with %; reconcile before moving stock',kind using errcode='23514';
  end if;
  perform private.fs_post_stock(account,-after_row.quantity,0,before_row.placement,'transfer_out',tg_table_name,new.id);
  perform private.fs_post_stock(account,after_row.quantity,0,after_row.placement,'transfer_in',tg_table_name,new.id);
  return new;
end $$;
create trigger zzz_fs_legacy_stock_location after update on public.foundry_billets
  for each row execute function private.fs_capture_legacy_stock_location('foundry_billet');
create trigger zzz_fs_legacy_stock_location after update on public.maintenance_spare_parts
  for each row execute function private.fs_capture_legacy_stock_location('maintenance_spare');

create table private.stock_opening_reviews (
  company_id uuid not null, account_id uuid not null, counted_quantity numeric(18,3) not null,
  counted_pieces integer, latest_movement_id uuid, evidence text not null,
  reviewed_by uuid not null, reviewed_at timestamptz not null default clock_timestamp(),
  primary key(company_id,account_id), foreign key (company_id,account_id) references public.stock_ledger_accounts(company_id,id)
);
alter table private.stock_opening_reviews enable row level security;
create trigger fs_stock_opening_review_immutable before update or delete on private.stock_opening_reviews
  for each row execute function private.fs_guard_append_only();

create view private.fs_stock_reconciliation with (security_invoker=true) as
select a.company_id,a.id,a.material_kind,coalesce(a.inventory_item_id,a.material_id,a.foundry_billet_id,a.maintenance_spare_part_id) material_id,
  coalesce(s.label,coalesce(a.inventory_item_id,a.material_id,a.foundry_billet_id,a.maintenance_spare_part_id)::text) label,a.unit,
  coalesce(s.quantity,0) source_quantity,a.observed_opening_quantity+coalesce(m.quantity,0) ledger_quantity,
  coalesce((a.opening_position->>'pieces')::integer,0)+coalesce(m.pieces,0) ledger_pieces,s.pieces source_pieces,
  coalesce(s.placement,a.opening_position) placement,
  case when (s.unit is not null and a.unit<>s.unit)
    or coalesce(s.quantity,0)<>a.observed_opening_quantity+coalesce(m.quantity,0)
    or coalesce(s.pieces,0)<>coalesce((a.opening_position->>'pieces')::integer,0)+coalesce(m.pieces,0) then 'difference'
    when a.material_kind in ('packaging','legacy_billet') then 'legacy_projection'
    when a.opened_with_source or v.account_id is not null or a.observed_opening_quantity=0 then 'matched'
    else 'opening_count_due' end state
from public.stock_ledger_accounts a
left join private.fs_stock_sources s on s.company_id=a.company_id and s.kind=a.material_kind
  and s.id=coalesce(a.material_id,a.inventory_item_id,a.foundry_billet_id,a.maintenance_spare_part_id)
left join lateral (select sum(quantity) quantity,sum(pieces) pieces from public.stock_movements m
  where m.company_id=a.company_id and m.account_id=a.id) m on true
left join private.stock_opening_reviews v on v.company_id=a.company_id and v.account_id=a.id
where a.material_kind not in ('finished_stock','finishing_custody','foundry_scrap');

revoke all on private.stock_opening_reviews,private.fs_stock_physical_sources,private.fs_stock_sources,private.fs_stock_reconciliation from public,anon,authenticated,service_role;
revoke all on function private.fs_stock_position(uuid,jsonb,text,uuid,text),private.fs_stock_material(text,jsonb),
  private.fs_post_stock(public.stock_ledger_accounts,numeric,integer,jsonb,text,text,uuid,text,uuid,uuid,date,timestamptz),
  private.fs_inventory_delta(text,numeric),private.fs_capture_inventory_movement(),private.fs_capture_stock_material(),
  private.fs_capture_legacy_stock_location()
  from public,anon,authenticated,service_role;
commit;
