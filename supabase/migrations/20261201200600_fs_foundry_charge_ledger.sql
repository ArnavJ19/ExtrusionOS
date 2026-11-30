begin;
set local lock_timeout = '5s';

create function private.foundry_actor(p_roles text[]) returns uuid
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
begin
  if auth.uid() is null or company is null
     or not coalesce(private.get_current_user_role() = any(p_roles), false) then
    raise exception 'This foundry action requires an authorised company user' using errcode = '42501';
  end if;
  return company;
end;
$$;
revoke all on function private.foundry_actor(text[]) from public, anon, authenticated;

create function private.foundry_readable(p_company uuid) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select p_company = private.get_current_user_company_id()
    and private.get_current_user_role() in
      ('owner','admin','factory_manager','production_manager','production','quality','inventory_manager','accounts','viewer')
$$;
revoke all on function private.foundry_readable(uuid) from public, anon;
grant execute on function private.foundry_readable(uuid) to authenticated;

create function private.foundry_keep_history() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  raise exception 'Posted foundry evidence is immutable; record a new observation or correction' using errcode = '23514';
end;
$$;
revoke all on function private.foundry_keep_history() from public, anon, authenticated;

create unique index foundry_heat_company_id on public.foundry_batches(company_id,id);
create unique index foundry_scrap_company_id on public.foundry_aluminium_scrap(company_id,id);
create unique index foundry_external_company_id on public.foundry_external_aluminium_sources(company_id,id);

alter table public.foundry_batches add column charge_basis text not null default 'legacy'
  check (charge_basis in ('legacy','weighed'));
alter table public.foundry_aluminium_scrap add column bin_label text check (length(btrim(bin_label)) between 1 and 80);
create unique index foundry_scrap_active_bin on public.foundry_aluminium_scrap(company_id,lower(btrim(bin_label)))
  where bin_label is not null and coalesce(available_weight_kg,weight_kg)>0;
alter table public.scrap_yard_weighings add column scrap_lot_id uuid,
  add constraint scrap_yard_weighings_lot_fk foreign key(company_id,scrap_lot_id)
    references public.foundry_aluminium_scrap(company_id,id);
alter table public.scrap_yard_weighings drop constraint scrap_yard_weighings_weighed_kg_check,
  add constraint scrap_yard_weighings_weighed_kg_check check (
    weighed_kg between 0 and 100000000 and (weighed_kg>0 or scrap_lot_id is not null)
  );
create index scrap_yard_weighings_lot_time on public.scrap_yard_weighings(company_id,scrap_lot_id,recorded_at desc);
grant select on public.scrap_yard_weighings to authenticated;
create policy foundry_yard_count_read on public.scrap_yard_weighings for select to authenticated
  using(scrap_lot_id is not null and private.foundry_readable(company_id));

create table public.scrap_stock_movements (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  lot_id uuid not null,
  movement text not null check (movement in
    ('observed_opening','generated','received','remelt','remelt_return','sale','sale_return','adjustment','sent_to_processor','returned_to_supplier')),
  quantity_kg numeric(14,3) not null check (quantity_kg <> 0),
  balance_kg numeric(14,3) not null check (balance_kg >= 0),
  source_id uuid,
  reference text,
  recorded_by uuid references auth.users(id),
  posted_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,lot_id) references public.foundry_aluminium_scrap(company_id,id)
);
create index scrap_stock_movements_lot_time on public.scrap_stock_movements(company_id,lot_id,posted_at desc,id);
create index scrap_stock_movements_company_time on public.scrap_stock_movements(company_id,posted_at,movement);
alter table public.scrap_stock_movements enable row level security;
revoke all on public.scrap_stock_movements from public, anon, authenticated;
grant select on public.scrap_stock_movements to authenticated;
create policy scrap_stock_movements_read on public.scrap_stock_movements for select to authenticated
  using (private.foundry_readable(company_id));
create trigger scrap_stock_movements_history before update or delete on public.scrap_stock_movements
  for each row execute function private.foundry_keep_history();

-- Keep the pre-migration balance as an observed opening. A yard count confirms it separately.
insert into public.scrap_stock_movements(company_id,lot_id,movement,quantity_kg,balance_kg,source_id,reference)
select company_id,id,'observed_opening',coalesce(available_weight_kg,weight_kg),coalesce(available_weight_kg,weight_kg),id,
  'Availability observed at ledger activation'
from public.foundry_aluminium_scrap where coalesce(available_weight_kg,weight_kg)>0;

create function private.capture_scrap_stock_movement() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  closing numeric := coalesce(new.available_weight_kg,new.weight_kg);
  movement_type text;
  event_source uuid;
  event_reference text := new.origin_reference;
  delta numeric;
  posting text[] := string_to_array(nullif(current_setting('extrusionos.foundry_scrap_posting',true),''), ':');
begin
  if tg_op = 'INSERT' then
    delta := closing;
    movement_type := case when new.scrap_source = 'in_house' then 'generated' else 'received' end;
    event_source := coalesce(new.source_scrap_record_id,new.id);
  else
    delta := closing - coalesce(old.available_weight_kg,old.weight_kg);
    if delta = 0 then return new; end if;
    movement_type := coalesce(posting[1],'adjustment');
    event_source := coalesce(posting[2]::uuid,new.id);
    event_reference := coalesce(posting[3],event_reference);
  end if;
  if delta <> 0 then
    insert into public.scrap_stock_movements(company_id,lot_id,movement,quantity_kg,balance_kg,source_id,reference,recorded_by)
    values(new.company_id,new.id,movement_type,delta,closing,event_source,event_reference,coalesce(auth.uid(),new.created_by));
  end if;
  return new;
end;
$$;
revoke all on function private.capture_scrap_stock_movement() from public, anon, authenticated;
create trigger foundry_scrap_ledger after insert or update on public.foundry_aluminium_scrap
  for each row execute function private.capture_scrap_stock_movement();

create function public.record_scrap_bin_count(p_lot uuid,p_label text,p_kg numeric,p_reference text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','inventory_manager','factory_manager','production_manager','production']);
  count_id uuid;
begin
  if p_kg is null or p_kg not between 0 and 100000000 or p_kg <> round(p_kg,3)
      or coalesce(length(btrim(p_label)),0) not between 1 and 80
      or coalesce(length(btrim(p_reference)),0) not between 3 and 80 then
    raise exception 'Enter a bin label, weight and count or slip reference' using errcode = '23514';
  end if;
  update public.foundry_aluminium_scrap set bin_label=btrim(p_label) where (company_id,id)=(company,p_lot);
  if not found then raise exception 'Scrap lot is unavailable for this company' using errcode = '42501'; end if;
  insert into public.scrap_yard_weighings(company_id,month,weighed_kg,reference,recorded_by,scrap_lot_id)
    values(company,date_trunc('month',private.ist_today())::date,p_kg,btrim(p_reference),auth.uid(),p_lot)
    returning id into count_id;
  return count_id;
end;
$$;
revoke all on function public.record_scrap_bin_count(uuid,text,numeric,text) from public, anon;
grant execute on function public.record_scrap_bin_count(uuid,text,numeric,text) to authenticated;

create function private.valid_foundry_assay(p_assay jsonb) returns boolean
language plpgsql immutable set search_path = pg_catalog as $$
declare
  component record;
  total numeric := 0;
  elements integer := 0;
begin
  if jsonb_typeof(p_assay) is distinct from 'object' then return false; end if;
  for component in select * from jsonb_each(p_assay) loop
    if component.key !~ '^[A-Z][a-z]?$' or jsonb_typeof(component.value) <> 'number'
        or (component.value #>> '{}')::numeric not between 0 and 100 then return false; end if;
    elements := elements + 1;
    total := total + (component.value #>> '{}')::numeric;
  end loop;
  return elements between 1 and 64 and total > 0 and total <= 100;
end;
$$;
revoke all on function private.valid_foundry_assay(jsonb) from public, anon, authenticated;

create table public.foundry_lot_assays (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  scrap_lot_id uuid,
  external_lot_id uuid,
  composition jsonb not null check(private.valid_foundry_assay(composition)),
  certificate_reference text not null check(length(btrim(certificate_reference)) between 3 and 120),
  recorded_by uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  check(num_nonnulls(scrap_lot_id,external_lot_id)=1),
  unique(company_id,id),
  foreign key(company_id,scrap_lot_id) references public.foundry_aluminium_scrap(company_id,id),
  foreign key(company_id,external_lot_id) references public.foundry_external_aluminium_sources(company_id,id)
);
create index foundry_lot_assays_scrap on public.foundry_lot_assays(company_id,scrap_lot_id,recorded_at desc);
create index foundry_lot_assays_external on public.foundry_lot_assays(company_id,external_lot_id,recorded_at desc);
alter table public.foundry_lot_assays enable row level security;
revoke all on public.foundry_lot_assays from public, anon, authenticated;
grant select on public.foundry_lot_assays to authenticated;
create policy foundry_lot_assays_read on public.foundry_lot_assays for select to authenticated using(private.foundry_readable(company_id));
create trigger foundry_lot_assays_history before update or delete on public.foundry_lot_assays
  for each row execute function private.foundry_keep_history();

create function public.record_foundry_lot_assay(p_kind text,p_lot uuid,p_assay jsonb,p_reference text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','quality']);
  assay_id uuid;
begin
  if p_lot is null or p_kind is null or p_kind not in ('scrap','external') or not private.valid_foundry_assay(p_assay)
      or coalesce(length(btrim(p_reference)),0) not between 3 and 120 then
    raise exception 'Enter valid measured element percentages and the lot certificate reference' using errcode = '23514';
  end if;
  -- The same lot locks serialise certificate revision and charge preview confirmation.
  if p_kind='scrap' then
    perform 1 from public.foundry_aluminium_scrap where (company_id,id)=(company,p_lot) for update;
  else
    perform 1 from public.foundry_external_aluminium_sources where (company_id,id)=(company,p_lot) for update;
  end if;
  if not found then raise exception 'Metal lot is unavailable for this company' using errcode = '42501'; end if;
  insert into public.foundry_lot_assays(company_id,scrap_lot_id,external_lot_id,composition,certificate_reference,recorded_by)
    values(company,case when p_kind='scrap' then p_lot end,case when p_kind='external' then p_lot end,
      p_assay,btrim(p_reference),auth.uid()) returning id into assay_id;
  return assay_id;
end;
$$;
revoke all on function public.record_foundry_lot_assay(text,uuid,jsonb,text) from public, anon;
grant execute on function public.record_foundry_lot_assay(text,uuid,jsonb,text) to authenticated;

create table public.foundry_charge_sheets (
  id uuid primary key,
  company_id uuid not null,
  heat_id uuid not null,
  alloy text not null,
  charged_kg numeric(14,3) not null check(charged_kg>0),
  predicted_chemistry jsonb not null,
  weighed_lots jsonb not null,
  reviewed_fingerprint text not null,
  posted_by uuid not null references auth.users(id),
  posted_at timestamptz not null default clock_timestamp(),
  unique(company_id,heat_id), unique(company_id,id),
  foreign key(company_id,heat_id) references public.foundry_batches(company_id,id)
);
create table public.foundry_charge_lines (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  sheet_id uuid not null,
  scrap_lot_id uuid,
  external_lot_id uuid,
  assay_id uuid,
  source_label text not null,
  charge_kg numeric(14,3) not null check(charge_kg > 0),
  weight_reference text not null,
  check(num_nonnulls(scrap_lot_id,external_lot_id)=1),
  foreign key(company_id,sheet_id) references public.foundry_charge_sheets(company_id,id),
  foreign key(company_id,scrap_lot_id) references public.foundry_aluminium_scrap(company_id,id),
  foreign key(company_id,external_lot_id) references public.foundry_external_aluminium_sources(company_id,id),
  foreign key(company_id,assay_id) references public.foundry_lot_assays(company_id,id)
);
create index foundry_charge_lines_sheet on public.foundry_charge_lines(company_id,sheet_id);
create index foundry_charge_lines_scrap_lot on public.foundry_charge_lines(company_id,scrap_lot_id) where scrap_lot_id is not null;
create index foundry_charge_lines_external_lot on public.foundry_charge_lines(company_id,external_lot_id) where external_lot_id is not null;
alter table public.foundry_charge_sheets enable row level security;
alter table public.foundry_charge_lines enable row level security;
revoke all on public.foundry_charge_sheets,public.foundry_charge_lines from public, anon, authenticated;
grant select on public.foundry_charge_sheets,public.foundry_charge_lines to authenticated;
create policy foundry_charge_sheets_read on public.foundry_charge_sheets for select to authenticated using(private.foundry_readable(company_id));
create policy foundry_charge_lines_read on public.foundry_charge_lines for select to authenticated using(private.foundry_readable(company_id));
create trigger foundry_charge_sheets_history before update or delete on public.foundry_charge_sheets
  for each row execute function private.foundry_keep_history();
create trigger foundry_charge_lines_history before update or delete on public.foundry_charge_lines
  for each row execute function private.foundry_keep_history();

create function private.weighed_heat_fields() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op='UPDATE' and new.charge_basis is distinct from old.charge_basis
     and (old.status <> 'planned' or new.charge_basis <> 'weighed' or new.status <> 'planned') then
    raise exception 'Only a planned heat can move to a weighed charge sheet' using errcode = '23514';
  end if;
  if new.charge_basis='weighed' then
    if new.scrap_id is not null or new.external_source_id is not null then
      raise exception 'A weighed heat takes its sources from the charge sheet' using errcode = '23514';
    end if;
    new.scrap_aluminium_kg := 0;
    new.external_aluminium_kg := 0;
    new.ingot_kg := 0;
    if new.status not in ('planned','cancelled') and not exists(
      select 1 from public.foundry_charge_sheets where (company_id,heat_id)=(new.company_id,new.id)
    ) then raise exception 'Post a weighed charge sheet before starting the heat' using errcode = '23514'; end if;
  end if;
  return new;
end;
$$;
revoke all on function private.weighed_heat_fields() from public, anon, authenticated;
-- Run after the planning calculation, ahead of the legacy material reservation triggers.
create trigger rf_weighed_heat_fields before insert or update on public.foundry_batches
  for each row execute function private.weighed_heat_fields();

create or replace function public.sync_foundry_scrap_usage() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  previous_kg numeric := 0;
  next_kg numeric := 0;
  saved_context text := current_setting('extrusionos.foundry_scrap_posting',true);
begin
  if tg_op='UPDATE' and old.status <> 'cancelled' then previous_kg := old.scrap_aluminium_kg; end if;
  if new.status <> 'cancelled' then next_kg := new.scrap_aluminium_kg; end if;
  if tg_op='UPDATE' and old.scrap_id is distinct from new.scrap_id and previous_kg>0 then
    perform set_config('extrusionos.foundry_scrap_posting','remelt_return:'||new.id,true);
    perform private.apply_foundry_source_delta('foundry_aluminium_scrap',new.company_id,old.scrap_id,previous_kg,null,0);
    previous_kg := 0;
  end if;
  perform set_config('extrusionos.foundry_scrap_posting',
    (case when previous_kg>next_kg then 'remelt_return:' else 'remelt:' end)||new.id,true);
  perform private.apply_foundry_source_delta('foundry_aluminium_scrap',new.company_id,
    case when tg_op='UPDATE' and previous_kg>0 then old.scrap_id end,previous_kg,new.scrap_id,next_kg);
  perform set_config('extrusionos.foundry_scrap_posting',coalesce(saved_context,''),true);
  return new;
end;
$$;

create function private.issue_foundry_charge_line() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  heat uuid;
  saved_context text := current_setting('extrusionos.foundry_scrap_posting',true);
begin
  if new.scrap_lot_id is not null then
    select heat_id into heat from public.foundry_charge_sheets where (company_id,id)=(new.company_id,new.sheet_id);
    perform set_config('extrusionos.foundry_scrap_posting','remelt:'||heat,true);
    perform private.apply_foundry_source_delta('foundry_aluminium_scrap',new.company_id,null,0,new.scrap_lot_id,new.charge_kg);
    perform set_config('extrusionos.foundry_scrap_posting',coalesce(saved_context,''),true);
  else
    perform private.apply_foundry_source_delta('foundry_external_aluminium_sources',new.company_id,null,0,new.external_lot_id,new.charge_kg);
  end if;
  return new;
end;
$$;
revoke all on function private.issue_foundry_charge_line() from public, anon, authenticated;
create trigger issue_foundry_charge_line after insert on public.foundry_charge_lines
  for each row execute function private.issue_foundry_charge_line();

create function private.review_foundry_charge(p_company uuid,p_heat uuid,p_alloy text,p_lines jsonb,p_lock boolean) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  line record;
  lot record;
  assay public.foundry_lot_assays;
  lines jsonb := '[]'::jsonb;
  predicted jsonb;
  total numeric := 0;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 500 then
    raise exception 'Enter between 1 and 500 weighed charge lines' using errcode = '23514';
  end if;
  if exists(select 1 from jsonb_to_recordset(p_lines) as x(kind text,lot_id uuid) group by kind,lot_id having count(*)>1) then
    raise exception 'Combine repeated weights for the same lot into one charge line' using errcode = '23514';
  end if;
  -- Lot ordering is shared by every charge so competing heats cannot overspend a lot.
  for line in select * from jsonb_to_recordset(p_lines)
    as x(kind text,lot_id uuid,kg numeric,reference text,reading_id uuid) order by kind,lot_id
  loop
    if line.kind is null or line.kind not in ('scrap','external') or line.lot_id is null
       or line.kg is null or line.kg not between 0.001 and 10000000 or line.kg<>round(line.kg,3)
       or coalesce(length(btrim(line.reference)),0) not between 2 and 100 then
      raise exception 'Every charge line needs a lot, a measured weight and weighing reference' using errcode = '23514';
    end if;
    if line.kind='scrap' then
      if p_lock then perform 1 from public.foundry_aluminium_scrap where (company_id,id)=(p_company,line.lot_id) for update; end if;
      select scrap_number label,coalesce(available_weight_kg,weight_kg) available,status,scrap_category category,
        'foundry_aluminium_scrap' source_table into lot
      from public.foundry_aluminium_scrap where (company_id,id)=(p_company,line.lot_id);
    else
      if p_lock then perform 1 from public.foundry_external_aluminium_sources where (company_id,id)=(p_company,line.lot_id) for update; end if;
      select source_number label,coalesce(available_weight_kg,weight_kg) available,status,item_type category,
        'foundry_external_aluminium_sources' source_table into lot
      from public.foundry_external_aluminium_sources where (company_id,id)=(p_company,line.lot_id);
    end if;
    if lot.label is null or lot.status not in ('available','reserved') or lot.available<line.kg then
      raise exception 'A selected lot lacks available stock for this charge' using errcode = '23514';
    end if;
    if lot.category='dross' or not private.foundry_source_alloy_compatible(p_company,lot.source_table,line.lot_id,p_alloy) then
      raise exception 'Lot % is unsuitable for alloy %; segregate dross and review alloy deviations',lot.label,p_alloy using errcode = '23514';
    end if;
    select * into assay from public.foundry_lot_assays where company_id=p_company
      and (case when line.kind='scrap' then scrap_lot_id else external_lot_id end)=line.lot_id
      order by recorded_at desc,id desc limit 1;
    lines := lines || jsonb_build_array(jsonb_build_object('kind',line.kind,'lot_id',line.lot_id,'label',lot.label,
      'kg',line.kg,'reference',btrim(line.reference),'reading_id',line.reading_id,'assay_id',assay.id,'composition',assay.composition));
    total := total + line.kg;
  end loop;
  -- A missing constituent stays unknown. Treating it as zero would bias the prediction.
  select coalesce(jsonb_object_agg(element,jsonb_build_object('percent',measured,'covered_kg',covered)),'{}')
  into predicted
  from (select el.key element,
      case when sum((l.row->>'kg')::numeric)=total then round(sum((l.row->>'kg')::numeric*(el.value#>>'{}')::numeric)/total,6) end measured,
      sum((l.row->>'kg')::numeric) covered
    from jsonb_array_elements(lines) l(row)
    cross join lateral jsonb_each(coalesce(nullif(l.row->'composition','null'::jsonb),'{}'::jsonb)) el
    group by el.key) m;
  return jsonb_build_object('charged_kg',total,'prediction',predicted,'lines',lines,
    'fingerprint',encode(extensions.digest(convert_to(p_heat::text||':'||p_alloy||':'||lines::text,'UTF8'),'sha256'),'hex'));
end;
$$;
revoke all on function private.review_foundry_charge(uuid,uuid,text,jsonb,boolean) from public, anon, authenticated;

create function public.foundry_charge_sheet(p_heat uuid,p_lines jsonb,p_request uuid default null,p_fingerprint text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','production']);
  heat public.foundry_batches;
  prior public.foundry_charge_sheets;
  reviewed jsonb;
begin
  select * into heat from public.foundry_batches where (company_id,id)=(company,p_heat) for update;
  if not found then raise exception 'Heat is unavailable for this company' using errcode = '42501'; end if;
  if p_request is not null then
    select * into prior from public.foundry_charge_sheets where (company_id,id)=(company,p_request);
    if found then
      if prior.heat_id<>p_heat or prior.posted_by<>auth.uid() or prior.reviewed_fingerprint is distinct from p_fingerprint then
        raise exception 'Charge submission identity already belongs to a different review' using errcode = '23514';
      end if;
      return jsonb_build_object('posted',true,'charged_kg',prior.charged_kg);
    end if;
  end if;
  if heat.status<>'planned' or heat.charge_basis<>'weighed' then
    raise exception 'A charge sheet can only be posted to a planned weighed heat' using errcode = '23514';
  end if;
  reviewed := private.review_foundry_charge(company,heat.id,heat.alloy,p_lines,p_request is not null);
  if p_request is null then return reviewed; end if;
  if reviewed->>'fingerprint' is distinct from p_fingerprint then
    raise exception 'Lot evidence changed. Review the updated sheet before posting' using errcode = '23514';
  end if;
  insert into public.foundry_charge_sheets(id,company_id,heat_id,alloy,charged_kg,predicted_chemistry,weighed_lots,
    reviewed_fingerprint,posted_by)
  values(p_request,company,heat.id,heat.alloy,(reviewed->>'charged_kg')::numeric,reviewed->'prediction',reviewed->'lines',
    p_fingerprint,auth.uid());
  insert into public.foundry_charge_lines(company_id,sheet_id,scrap_lot_id,external_lot_id,assay_id,source_label,charge_kg,weight_reference)
    select company,p_request,case when x.kind='scrap' then x.lot_id end,case when x.kind='external' then x.lot_id end,
      x.assay_id,x.label,x.kg,x.reference
    from jsonb_to_recordset(reviewed->'lines') as x(kind text,lot_id uuid,assay_id uuid,label text,kg numeric,reference text)
    order by x.kind,x.lot_id;
  update public.foundry_batches set status='melting' where (company_id,id)=(company,heat.id);
  return reviewed || jsonb_build_object('posted',true);
end;
$$;
revoke all on function public.foundry_charge_sheet(uuid,jsonb,uuid,text) from public, anon;
grant execute on function public.foundry_charge_sheet(uuid,jsonb,uuid,text) to authenticated;

commit;
