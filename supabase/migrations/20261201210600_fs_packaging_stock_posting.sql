begin;
set local lock_timeout='5s';

create or replace function private.project_packaging_consumption()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare material public.packaging_materials; item public.inventory_items; delta numeric; mappings integer;
begin
  select * into material from public.packaging_materials where (company_id,id)=(new.company_id,new.material_id);
  if not found then raise exception 'Packaging material is unavailable for this movement' using errcode='23514'; end if;
  select * into item from public.inventory_items where company_id=material.company_id
    and item_code=concat('PKG-',upper(regexp_replace(coalesce(material.material_code,'MAT'),'[^a-zA-Z0-9]+','-','g'))) for update nowait;
  if not found then
    raise exception 'Reconcile packaging opening stock with inventory before continuing' using errcode='23514';
  end if;
  select count(*) into mappings from public.packaging_materials where company_id=material.company_id
    and concat('PKG-',upper(regexp_replace(coalesce(material_code,'MAT'),'[^a-zA-Z0-9]+','-','g')))=item.item_code;
  delta:=case new.movement_type when 'issue' then -new.quantity when 'restore' then new.quantity end;
  if mappings<>1 or item.unit<>material.unit or delta is null or item.current_stock+delta<0
    or item.current_stock+delta<>material.current_stock then
    raise exception 'Reconcile packaging and inventory before continuing' using errcode='23514';
  end if;
  update public.inventory_items set current_stock=current_stock+delta,updated_at=clock_timestamp() where (company_id,id)=(item.company_id,item.id);
  insert into public.inventory_movements(company_id,inventory_item_id,movement_type,quantity,unit,reference_type,reference_id,
    rate,amount,movement_date,notes,created_by)
  values(new.company_id,item.id,case when delta<0 then 'adjustment_out' else 'adjustment_in' end,abs(delta),item.unit,'packaging_material_movements',new.id,
    item.average_rate,round(abs(delta)*coalesce(item.average_rate,0),2),private.business_today(),'Packaging '||new.movement_type,new.created_by);
  return new;
end $$;

do $$ begin
  if not exists(select 1 from pg_trigger where tgrelid='public.packaging_material_movements'::regclass
    and tgfoid='private.project_packaging_consumption()'::regprocedure and tgenabled<>'D') then
    create trigger fs_project_packaging_stock after insert on public.packaging_material_movements
      for each row execute function private.project_packaging_consumption();
  end if;
end $$;

create function private.fs_project_inventory_packaging() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare item public.inventory_items; material public.packaging_materials; mappings integer; delta numeric;
begin
  if new.reference_type='packaging_material_movements' then return new; end if;
  select * into item from public.inventory_items where (company_id,id)=(new.company_id,new.inventory_item_id);
  if item.item_code not like 'PKG-%' then return new; end if;
  select count(*) into mappings from public.packaging_materials where company_id=item.company_id
    and concat('PKG-',upper(regexp_replace(coalesce(material_code,'MAT'),'[^a-zA-Z0-9]+','-','g')))=item.item_code;
  if mappings=0 then return new; end if;
  if mappings>1 then raise exception 'Packaging code maps several materials; reconcile the mapping' using errcode='23514'; end if;
  select * into material from public.packaging_materials where company_id=item.company_id
    and concat('PKG-',upper(regexp_replace(coalesce(material_code,'MAT'),'[^a-zA-Z0-9]+','-','g')))=item.item_code for update nowait;
  delta:=private.fs_inventory_delta(new.movement_type,new.quantity);
  if item.unit<>material.unit or material.current_stock+delta<0 or material.current_stock+delta<>item.current_stock then
    raise exception 'Reconcile packaging and inventory before continuing' using errcode='23514';
  end if;
  update public.packaging_materials set current_stock=current_stock+delta,updated_at=clock_timestamp()
  where (company_id,id)=(material.company_id,material.id);
  return new;
end $$;
create trigger zz_fs_packaging_inventory after insert on public.inventory_movements
  for each row execute function private.fs_project_inventory_packaging();
revoke all on function private.project_packaging_consumption(),private.fs_project_inventory_packaging()
  from public,anon,authenticated,service_role;
commit;
