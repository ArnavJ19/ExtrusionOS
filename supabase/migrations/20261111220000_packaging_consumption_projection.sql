-- Keep the central purchase inventory in step with recorded packaging issues/restores.
begin;
create or replace function private.project_packaging_consumption()
returns trigger language plpgsql security definer set search_path = public, private as $$
declare m public.packaging_materials%rowtype; item public.inventory_items%rowtype; delta numeric;
begin
  select * into m from public.packaging_materials where id = new.material_id and company_id = new.company_id for update;
  select * into item from public.inventory_items where company_id = new.company_id
    and item_code = concat('PKG-', upper(regexp_replace(coalesce(m.material_code, 'MAT'), '[^a-zA-Z0-9]+', '-', 'g'))) for update;
  -- Legacy opening stock may have no central purchase item; do not invent an opening balance.
  if not found then return new; end if;
  if item.unit is distinct from m.unit then raise exception 'Packaging inventory units do not match' using errcode = '23514'; end if;
  delta := case when new.movement_type = 'issue' then -new.quantity else new.quantity end;
  if item.current_stock + delta < 0 then
    raise exception 'Packaging central stock needs reconciliation before consumption' using errcode = '23514';
  end if;
  update public.inventory_items set current_stock = current_stock + delta, updated_at = now() where id = item.id;
  insert into public.inventory_movements(company_id, inventory_item_id, movement_type, quantity, unit,
    reference_type, reference_id, rate, amount, movement_date, notes, created_by)
  values (new.company_id, item.id, case when delta < 0 then 'adjustment_out' else 'adjustment_in' end,
    abs(delta), m.unit, 'packaging_material_movements', new.id, item.average_rate,
    round(abs(delta) * coalesce(item.average_rate, 0), 2), current_date,
    'Packaging ' || new.movement_type, new.created_by);
  return new;
end;
$$;
revoke all on function private.project_packaging_consumption() from public, anon, authenticated;
create trigger project_packaging_consumption after insert on public.packaging_material_movements
for each row execute function private.project_packaging_consumption();
commit;
