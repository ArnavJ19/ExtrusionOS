-- FS-08 stage 1. Reconcile the existing projections; do not create a competing ledger.
begin;
set local lock_timeout='5s';
create function public.get_packaging_reconciliation(p_page integer default 1,p_search text default '') returns jsonb
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); result jsonb;
begin
  if c is null or private.get_current_user_role() not in ('owner','admin','inventory_manager','factory_manager','production_manager') then
    raise exception 'Permission denied to inspect packaging reconciliation' using errcode='42501'; end if;
  if p_page is null or p_page<1 or p_page>100000 or length(coalesce(p_search,''))>100 then raise exception 'Invalid reconciliation filter' using errcode='23514'; end if;
  with mapped as (
    select m.id,m.material_code,m.material_name,m.unit,m.current_stock as packaging_stock,i.id inventory_item_id,
      i.unit inventory_unit,i.current_stock as inventory_stock,
      (select count(*) from public.packaging_materials m2 where m2.company_id=c
        and concat('PKG-',upper(regexp_replace(coalesce(m2.material_code,'MAT'),'[^a-zA-Z0-9]+','-','g')))=i.item_code) mapped_materials
    from public.packaging_materials m left join public.inventory_items i on i.company_id=m.company_id
      and i.item_code=concat('PKG-',upper(regexp_replace(coalesce(m.material_code,'MAT'),'[^a-zA-Z0-9]+','-','g')))
    where m.company_id=c and (coalesce(p_search,'')='' or m.material_code ilike '%'||p_search||'%' or m.material_name ilike '%'||p_search||'%')
  ), assessed as (
    select *,case when inventory_item_id is null then 'missing_inventory'
      when mapped_materials<>1 then 'ambiguous_mapping' when unit is distinct from inventory_unit then 'unit_mismatch'
      when packaging_stock is distinct from inventory_stock then 'balance_mismatch' else 'matched' end as reconciliation_status
    from mapped
  ), page as (select * from assessed order by material_code,id limit 10 offset (p_page-1)*10)
  select jsonb_build_object('total',(select count(*) from assessed),'unresolved',(select count(*) from assessed where reconciliation_status<>'matched'),
    'page',p_page,'rows',coalesce((select jsonb_agg(to_jsonb(p)) from page p),'[]'::jsonb),
    'scope','Packaging and central inventory projections only. Matching projections do not prove a physical count or a complete stock ledger.') into result;
  return result;
end $$;
revoke all on function public.get_packaging_reconciliation(integer,text) from public,anon;
grant execute on function public.get_packaging_reconciliation(integer,text) to authenticated;

create or replace function private.project_packaging_consumption() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare m public.packaging_materials%rowtype; item public.inventory_items%rowtype; delta numeric; mappings integer;
begin
  select * into m from public.packaging_materials where id=new.material_id and company_id=new.company_id for update;
  if not found then raise exception 'Packaging material not found for this company' using errcode='23514'; end if;
  select * into item from public.inventory_items where company_id=new.company_id
    and item_code=concat('PKG-',upper(regexp_replace(coalesce(m.material_code,'MAT'),'[^a-zA-Z0-9]+','-','g'))) for update;
  if not found then raise exception 'Reconcile packaging opening stock into central inventory before consumption' using errcode='23514'; end if;
  select count(*) into mappings from public.packaging_materials where company_id=m.company_id
    and concat('PKG-',upper(regexp_replace(coalesce(material_code,'MAT'),'[^a-zA-Z0-9]+','-','g')))=item.item_code;
  if mappings<>1 then raise exception 'Packaging code maps several materials to one inventory item; reconcile the mapping' using errcode='23514'; end if;
  if item.unit is distinct from m.unit then raise exception 'Packaging inventory units do not match' using errcode='23514'; end if;
  delta:=case when new.movement_type='issue' then -new.quantity else new.quantity end;
  -- The source trigger already changed m. Compare the proposed central result,
  -- holding both rows, before appending the existing inventory movement.
  if item.current_stock+delta is distinct from m.current_stock or item.current_stock+delta<0 then
    raise exception 'Packaging balances disagree; reconcile before recording consumption or return' using errcode='23514'; end if;
  update public.inventory_items set current_stock=current_stock+delta,updated_at=now() where id=item.id;
  insert into public.inventory_movements(company_id,inventory_item_id,movement_type,quantity,unit,reference_type,reference_id,rate,amount,movement_date,notes,created_by)
    values(new.company_id,item.id,case when delta<0 then 'adjustment_out' else 'adjustment_in' end,abs(delta),m.unit,
      'packaging_material_movements',new.id,item.average_rate,round(abs(delta)*coalesce(item.average_rate,0),2),
      private.business_today(),'Packaging '||new.movement_type,new.created_by);
  return new;
end $$;
commit;
