begin;
set local lock_timeout = '5s';

create or replace function private.fs_project_inventory_packaging()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  item public.inventory_items;
  material public.packaging_materials;
  mappings integer;
  delta numeric;
begin
  if new.reference_type = 'packaging_material_movements' then return new; end if;
  select * into item from public.inventory_items where (company_id,id) = (new.company_id,new.inventory_item_id);
  if item.item_code not like 'PKG-%' then return new; end if;
  select count(*) into mappings from public.packaging_materials where company_id = item.company_id
    and concat('PKG-',upper(regexp_replace(coalesce(material_code,'MAT'),'[^a-zA-Z0-9]+','-','g'))) = item.item_code;
  if mappings = 0 then return new; end if;
  if mappings > 1 then raise exception 'Packaging code maps several materials; reconcile the mapping' using errcode = '23514'; end if;
  select * into material from public.packaging_materials where company_id = item.company_id
    and concat('PKG-',upper(regexp_replace(coalesce(material_code,'MAT'),'[^a-zA-Z0-9]+','-','g'))) = item.item_code for update nowait;
  if item.unit is distinct from material.unit then
    raise exception 'Reconcile packaging and inventory before continuing' using errcode = '23514';
  end if;

  -- The purchase trigger already changes the material and central balances before writing this receipt movement.
  if new.reference_type = 'packaging_material_purchases' and pg_trigger_depth() > 1 then
    if material.current_stock is distinct from item.current_stock then
      raise exception 'Reconcile packaging and inventory before continuing' using errcode = '23514';
    end if;
    return new;
  end if;

  delta := private.fs_inventory_delta(new.movement_type,new.quantity);
  if material.current_stock + delta < 0 or material.current_stock + delta <> item.current_stock then
    raise exception 'Reconcile packaging and inventory before continuing' using errcode = '23514';
  end if;
  update public.packaging_materials set current_stock = current_stock + delta, updated_at = clock_timestamp()
  where (company_id,id) = (material.company_id,material.id);
  return new;
end;
$$;

commit;
