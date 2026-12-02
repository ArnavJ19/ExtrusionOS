begin;
set local lock_timeout = '5s';

-- Use the identifiers present on the corresponding operational records.
update public.entity_types as e set search_number_fields = string_to_array(s.number_fields, ','),
  search_keyword_fields = string_to_array(s.keywords, ','), search_status_field = s.status_field
from (values
  ('customer', null, 'company_name,contact_person,phone,whatsapp_number,email,gst_number,city,state,pincode', 'customer_type'),
  ('finishing_job', 'lot_source_reference', 'color_code,shade_name', 'status'),
  ('outsourced_billet_batch', 'batch_number,receipt_lot_label', 'supplier_heat_number,alloy,temper,weighbridge_reference', 'status'),
  ('packed_bundle', 'bundle_number', 'section_code,customer_component_code', null),
  ('payment', 'reference_number', null, 'payment_status'),
  ('profile_stock_batch', 'bundle_number', 'location,origin_reference', 'status'),
  ('purchase_order', 'po_number', null, 'status'),
  ('quality_inspection', 'batch_number', null, 'status'),
  ('shipment', 'shipment_number', 'lr_number,eway_bill_number,vehicle_number', 'status'),
  ('task', null, 'task_type', 'status'),
  ('vendor', null, 'gst_number,city', 'vendor_type')
) s(type_key,number_fields,keywords,status_field)
where e.type_key=s.type_key;

update public.entity_types as e set
  search_number_fields=string_to_array(s.number_fields,','), search_title_field=s.title_field,
  search_status_field=s.status_field, search_keyword_fields=string_to_array(s.keywords,','),
  search_read_relation=e.table_name, search_roles=string_to_array(s.roles,',')
from (values
  ('customer_project','project_code','name','status','site_name,city','owner,admin,sales_manager,sales,production_manager,factory_manager,dispatch_manager,dispatch,accounts,viewer'),
  ('breakdown_log','bill_number,invoice_number','machine_type','status',null,'owner,admin,production_manager'),
  ('foundry_external_source','source_number','item_type','status','source_origin,alloy,weighbridge_reference','owner,admin,production_manager,production,factory_manager,quality,viewer'),
  ('foundry_scrap','scrap_number','scrap_source','status','origin_reference,weighbridge_reference,alloy','owner,admin,production_manager,production,factory_manager,quality,inventory_manager,viewer'),
  ('purchase_receipt','reference',null,null,null,'owner,admin,inventory_manager,accounts'),
  ('cycle_count',null,'location','status',null,'owner,admin,factory_manager,inventory_manager,dispatch_manager,dispatch,accounts,viewer')
) s(type_key,number_fields,title_field,status_field,keywords,roles)
where e.type_key=s.type_key;

-- Workflow tables have restricted ACLs. Check the same active staff identity,
-- tenant and read permissions used by the owning workflow commands.
create function private.fs_workflow_search_visible(p_company uuid, p_type text, p_record uuid)
returns boolean language plpgsql stable security definer set search_path=pg_catalog as $$
declare actor_role text;
begin
  select role::text into actor_role from public.app_users
  where id=auth.uid() and company_id=p_company and is_active and dealer_id is null;
  if actor_role is null or p_company is distinct from private.get_current_user_company_id() then return false; end if;
  return case p_type
    when 'lab_request' then private.specialist_read_allowed(actor_role,'lab')
      and exists (select 1 from public.lab_requests where company_id=p_company and id=p_record)
    when 'weighing_session' then private.specialist_read_allowed(actor_role,'weighing')
      and exists (select 1 from public.weighing_sessions where company_id=p_company and id=p_record)
    when 'stock_transfer' then private.specialist_read_allowed(actor_role,'transfers')
      and exists (select 1 from public.stock_transfers where company_id=p_company and id=p_record)
    when 'measuring_instrument' then private.assurance_read_allowed(actor_role,'instruments')
      and exists (select 1 from public.measuring_instruments where company_id=p_company and id=p_record)
    when 'cycle_count' then private.assurance_read_allowed(actor_role,'counts')
      and exists (select 1 from public.cycle_counts where company_id=p_company and id=p_record)
    else false end;
end
$$;
revoke all on function private.fs_workflow_search_visible(uuid,text,uuid) from public,anon;
grant execute on function private.fs_workflow_search_visible(uuid,text,uuid) to authenticated;

create or replace function private.fs_search_record_visible(p_company uuid, p_type text, p_record uuid)
returns boolean language plpgsql stable security invoker set search_path=pg_catalog cost 1000 as $$
declare source public.entity_types; visible boolean;
begin
  if p_company is distinct from private.get_current_user_company_id() then return false; end if;
  if p_type in ('lab_request','weighing_session','stock_transfer','measuring_instrument','cycle_count') then
    return private.fs_workflow_search_visible(p_company,p_type,p_record);
  end if;
  select * into source from public.entity_types where type_key=p_type;
  if not found or source.search_read_relation is null
    or not coalesce(private.get_current_user_role()=any(source.search_roles),false) then return false; end if;
  execute format('select exists(select 1 from public.%I where company_id=$1 and id=$2)',source.search_read_relation)
    into visible using p_company,p_record;
  return visible;
exception when insufficient_privilege then return false;
end
$$;

do $$
declare source public.entity_types;
begin
  for source in select * from public.entity_types where type_key in
    ('customer_project','breakdown_log','foundry_external_source','foundry_scrap','purchase_receipt','cycle_count')
    order by table_name
  loop
    execute format('create trigger fs_sync_search_index after insert or update or delete on public.%I
      for each row execute function private.fs_sync_search_index(%L)',source.table_name,source.type_key);
  end loop;
  for source in select * from public.entity_types where type_key in
    ('customer','finishing_job','outsourced_billet_batch','packed_bundle','payment','profile_stock_batch',
    'purchase_order','quality_inspection','shipment','task','vendor',
    'customer_project','breakdown_log','foundry_external_source','foundry_scrap','purchase_receipt','cycle_count')
    order by table_name
  loop
    execute format('insert into public.search_index select r.company_id,$2,r.id,p.* from public.%I r
      cross join lateral private.fs_search_projection($1,to_jsonb(r)) p
      on conflict (company_id,type_key,record_id) do update set
      (record_number,title,status,match_number,match_text)=(excluded.record_number,excluded.title,excluded.status,excluded.match_number,excluded.match_text)',
      source.table_name) using source,source.type_key;
  end loop;
end
$$;

commit;
