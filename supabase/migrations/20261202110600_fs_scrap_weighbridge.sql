begin;

create unique index scrap_sales_company_id_idx on public.scrap_sales(company_id,id);
alter table public.weighing_sessions
  add column scrap_sale_id uuid,
  add foreign key (company_id,scrap_sale_id) references public.scrap_sales(company_id,id),
  drop constraint weighing_sessions_movement_kind_check,
  add check (movement_kind in ('dispatch','purchase_receipt','scrap_sale')),
  add check ((movement_kind = 'scrap_sale') = (scrap_sale_id is not null));
create unique index weighing_sessions_open_scrap on public.weighing_sessions(company_id,scrap_sale_id)
  where scrap_sale_id is not null and status in ('open','paired','finalized');
alter table public.scrap_sales add column weighing_session_id uuid,
  add foreign key (company_id,weighing_session_id) references public.weighing_sessions(company_id,id);
create unique index scrap_sales_weighing_once on public.scrap_sales(company_id,weighing_session_id)
  where weighing_session_id is not null;

create function public.fs_scrap_sale_weighbridge(p_command text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  actor record;
  sale public.scrap_sales;
  weighing public.weighing_sessions;
  gross public.weighing_readings;
  tare public.weighing_readings;
  plate text;
  slip text;
  cal date;
  instrument text;
  new_session_id uuid;
begin
  select * into actor from private.ap_ctx(array['owner','admin','factory_manager','inventory_manager','accounts','production_manager']);
  select * into sale from public.scrap_sales where (company_id,id) = (actor.company_id,private.ap_uuid(p_payload,'sale_id')) for update;
  if not found then raise exception 'AP: Scrap sale not found.'; end if;
  select * into weighing from public.weighing_sessions
    where (company_id,scrap_sale_id) = (actor.company_id,sale.id) and status in ('open','paired','finalized') for update;
  if p_command = 'read' then
    perform private.ap_keys(p_payload,array['sale_id']);
    return private.fs_document_weighing_summary(weighing);
  end if;
  if actor.role not in ('owner','admin','factory_manager','inventory_manager','accounts') then raise exception 'Not permitted' using errcode = '42501'; end if;
  if p_command = 'open' then
    perform private.ap_keys(p_payload,array['sale_id','vehicle','instrument','calibration']);
    if sale.status <> 'ordered' then raise exception 'AP: The scrap sale is no longer open for weighing.'; end if;
    if weighing.id is not null then return private.fs_document_weighing_summary(weighing); end if;
    plate := private.ap4_norm_vehicle(p_payload ->> 'vehicle');
    if plate is null or length(plate) not between 4 and 15 then raise exception 'AP: Enter the vehicle plate.'; end if;
    cal := (p_payload ->> 'calibration')::date;
    if cal is null or cal < private.business_today() then raise exception 'AP: Record a current calibration date.'; end if;
    instrument := private.ap_text(p_payload ->> 'instrument','Weighbridge instrument',2,60);
    new_session_id := gen_random_uuid();
    insert into public.weighing_sessions(id,company_id,session_number,vehicle_registration,movement_kind,scrap_sale_id,
      instrument_ref,calibration_valid_until,tolerance_kg,opened_by)
    values (new_session_id,actor.company_id,'WB-S-' || upper(left(new_session_id::text,12)),plate,'scrap_sale',sale.id,instrument,cal,0,actor.actor_id)
    returning * into weighing;
    return private.fs_document_weighing_summary(weighing);
  elsif p_command = 'post' then
    perform private.ap_keys(p_payload,array['sale_id','lot_id','session_id']);
    if sale.weighing_session_id = private.ap_uuid(p_payload,'session_id') and sale.status <> 'ordered' then
      return private.fs_document_weighing_summary(weighing);
    end if;
    if sale.status <> 'ordered' or weighing.id is distinct from private.ap_uuid(p_payload,'session_id')
      or weighing.status not in ('paired','finalized') or weighing.calibration_valid_until < private.business_today() then
      raise exception 'AP: Pair a current weighbridge session for this scrap sale.';
    end if;
    if private.fs_weighing_has_manual(weighing) and private.fs_weighing_approval(weighing) is null then
      raise exception 'AP: A different manager must approve the manual weighbridge readings.';
    end if;
    select * into gross from public.weighing_readings where (company_id,session_id,id,kind) =
      (actor.company_id,weighing.id,weighing.gross_reading_id,'gross') and stable and vehicle_registration_read = weighing.vehicle_registration;
    select * into tare from public.weighing_readings where (company_id,session_id,id,kind) =
      (actor.company_id,weighing.id,weighing.tare_reading_id,'tare') and stable and vehicle_registration_read = weighing.vehicle_registration;
    if gross.id is null or tare.id is null or gross.weight_kg - tare.weight_kg is distinct from weighing.net_kg
      or weighing.net_kg <= 0 then raise exception 'AP: Stable gross and tare readings must match the paired net.'; end if;
    slip := coalesce(nullif(btrim(gross.slip_ref),''), weighing.session_number);
    update public.weighing_sessions set status='finalized',finalized_at=coalesce(finalized_at,clock_timestamp()),
      finalized_by=coalesce(finalized_by,actor.actor_id) where id=weighing.id returning * into weighing;
    update public.scrap_sales set weighing_session_id=weighing.id where id=sale.id;
    perform public.weigh_scrap_sale_from_lot(sale.id,private.ap_uuid(p_payload,'lot_id'),gross.weight_kg,tare.weight_kg,slip,weighing.vehicle_registration);
    return private.fs_document_weighing_summary(weighing);
  end if;
  raise exception 'AP: Unknown scrap weighing action.';
end;
$$;
revoke all on function public.fs_scrap_sale_weighbridge(text,jsonb) from public,anon;
grant execute on function public.fs_scrap_sale_weighbridge(text,jsonb) to authenticated;

create function private.fs_guard_scrap_session_basis() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if old.weighing_session_id is not null and new.weighing_session_id is distinct from old.weighing_session_id then
    raise exception 'The posted scrap sale weighing session is immutable.' using errcode = '23514';
  end if;
  if old.status = 'ordered' and new.status = 'weighed'
    and exists (select 1 from public.weighing_sessions w where (w.company_id,w.scrap_sale_id) = (new.company_id,new.id)
      and w.status in ('open','paired','finalized'))
    and not exists (select 1 from public.weighing_sessions w where (w.company_id,w.scrap_sale_id,w.id,w.status,w.net_kg) =
      (new.company_id,new.id,new.weighing_session_id,'finalized',new.net_kg)) then
    raise exception 'AP: Post weight from the sale''s active weighbridge session.';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_guard_scrap_session_basis() from public,anon,authenticated;
create trigger fs_guard_scrap_session_basis before update on public.scrap_sales for each row
  execute function private.fs_guard_scrap_session_basis();

commit;
