begin;
set local lock_timeout = '5s';

create extension if not exists pg_trgm with schema extensions;
-- Resolve the operator class and comparison operators in the extension's installed schema.
set local search_path = pg_catalog, extensions, public;

insert into public.entity_types(type_key, table_name, display_label, page_url_pattern) values
  ('packed_bundle', 'packing_list_items', 'Packed bundle', '/dispatches/bundles/{id}'),
  ('shipment', 'shipments', 'Shipment', '/shipments/{id}'),
  ('measuring_instrument', 'measuring_instruments', 'Measuring instrument', '/quality/workflows/instruments/{id}'),
  ('purchase_order', 'purchase_orders', 'Purchase order', '/vendors/purchasing/{id}'),
  ('expense', 'expense_ledger', 'Expense', '/expenses/{id}')
on conflict (type_key) do nothing;

update public.entity_types set page_url_pattern = case type_key
  when 'lab_request' then '/quality/workflows/lab/{id}'
  when 'stock_transfer' then '/inventory/workflows/warehouse-transfers/{id}'
  when 'weighing_session' then '/dispatches/workflows/weighbridge/{id}'
  when 'cycle_count' then '/inventory/workflows/cycle-counts/{id}'
  when 'bundle_transformation' then '/inventory/workflows/bundle-transformations/{id}' end
where type_key in ('lab_request', 'stock_transfer', 'weighing_session', 'cycle_count', 'bundle_transformation');

alter table public.entity_types
  add column search_number_fields text[],
  add column search_title_field text,
  add column search_status_field text,
  add column search_keyword_fields text[],
  add column search_read_relation text,
  add column search_roles text[];

-- Index identifiers and approved lookup fields. Transaction values, costs and private notes are excluded.
update public.entity_types e set
  search_number_fields = string_to_array(s.number_fields, ','),
  search_title_field = s.title_field,
  search_status_field = s.status_field,
  search_keyword_fields = string_to_array(s.keyword_fields, ','),
  search_read_relation = coalesce(s.read_relation, e.table_name),
  search_roles = string_to_array(s.roles, ',')
from (values
  ('customer', 'customer_code', 'customer_name', 'customer_type', 'company_name,contact_person,phone,whatsapp_number,email,gst_number,city,state,pincode', null, 'owner,admin,sales_manager,sales,production_manager,factory_manager,dispatch_manager,accounts,viewer'),
  ('profile', 'profile_code', 'profile_name', 'application_category', 'alloy,temper', null, 'owner,admin,sales_manager,sales,production_manager,production,factory_manager,inventory_manager,quality,viewer'),
  ('die', 'die_number', 'die_code', 'die_status', 'customer_die_reference,rack_location', null, 'owner,admin,sales_manager,sales,production_manager,production,quality,viewer'),
  ('quote', 'quote_number', null, 'status', null, 'quotes_authorized', 'owner,admin,sales_manager,sales,accounts,viewer'),
  ('order', 'order_number', null, 'current_stage', null, 'orders_authorized', 'owner,admin,sales_manager,sales,production_manager,production,factory_manager,dispatch_manager,dispatch,inventory_manager,accounts,quality,viewer'),
  ('dispatch', 'dispatch_number', null, 'delivery_status', 'vehicle_number,lr_number,eway_bill_number', null, 'owner,admin,sales_manager,sales,factory_manager,dispatch_manager,dispatch,inventory_manager,accounts,viewer'),
  ('dealer_order', 'order_number', null, 'status', null, null, 'owner,admin,sales_manager,sales,factory_manager,inventory_manager,dealer_admin,dealer_staff'),
  ('invoice', 'invoice_number', null, 'status', null, null, 'owner,admin,accounts,viewer'),
  ('payment', 'reference_number,payment_number', null, 'payment_status', 'receipt_number', null, 'owner,admin,accounts,viewer'),
  ('production_job', 'job_number', null, 'status', null, null, 'owner,admin,production_manager,production,factory_manager,viewer'),
  ('foundry_batch', 'batch_number', 'heat_number', 'status', 'heat_number,furnace_name,alloy,temper', null, 'owner,admin,production_manager,production,factory_manager,quality,viewer'),
  ('foundry_billet', 'billet_code', null, 'status', 'alloy,temper', null, 'owner,admin,production_manager,production,factory_manager,quality,viewer'),
  ('outsourced_billet_batch', 'batch_number', null, 'status', 'supplier_batch_number,alloy,temper,weighbridge_reference', null, 'owner,admin,production_manager,production,factory_manager,quality,viewer'),
  ('packed_bundle', 'bundle_number', null, 'status', null, null, 'owner,admin,sales_manager,sales,factory_manager,dispatch_manager,dispatch,inventory_manager,accounts,viewer'),
  ('vendor', 'vendor_code', 'vendor_name', 'vendor_type', 'gst_number,city', null, 'owner,admin,sales_manager,production_manager,accounts,viewer'),
  ('task', 'task_number', 'title', 'status', 'task_type', null, 'owner,admin,sales_manager,sales,production_manager,production,factory_manager,dispatch_manager,dispatch,inventory_manager,accounts,quality,viewer,dealer_admin,dealer_staff'),
  ('inventory_item', 'item_code', 'item_name', 'item_category', 'location', null, 'owner,admin,production_manager,production,factory_manager,dispatch_manager,inventory_manager,viewer'),
  ('quality_inspection', 'inspection_number,batch_number', null, 'status', null, null, 'owner,admin,production_manager,factory_manager,quality,viewer'),
  ('quality_sample', 'occurrence_key', 'kind', 'status', null, null, 'owner,admin,production_manager,production,factory_manager,quality'),
  ('profile_stock_batch', 'bundle_number,batch_number', null, 'status', 'location', null, 'owner,admin,production_manager,production,factory_manager,inventory_manager,dispatch_manager,dispatch'),
  ('finishing_job', 'finishing_job_number,job_number', 'finishing_type', 'status', null, null, 'owner,admin,production_manager,production,factory_manager,viewer'),
  ('packaging_job', 'packaging_number', null, 'status', null, null, 'owner,admin,production_manager,production,factory_manager,dispatch_manager,dispatch,viewer'),
  ('machine', 'machine_code', 'machine_name', 'status', 'machine_type', null, 'owner,admin,production_manager,production,viewer'),
  ('lab_request', 'request_number', 'sample_ref', 'status', 'lab_sample_ref,dispatch_ref', null, 'owner,admin,production_manager,factory_manager,quality,viewer'),
  ('weighing_session', 'session_number', 'vehicle_registration', 'status', 'instrument_ref', null, 'owner,admin,factory_manager,dispatch_manager,dispatch,inventory_manager,accounts,viewer'),
  ('stock_transfer', 'transfer_number', 'destination', 'status', 'gate_ref,transport_ref', null, 'owner,admin,factory_manager,inventory_manager,dispatch_manager,dispatch,viewer'),
  ('shipment', 'shipment_number', null, 'status', 'tracking_number,lr_number', null, 'owner,admin,sales_manager,sales,factory_manager,dispatch_manager,dispatch,inventory_manager,accounts,viewer'),
  ('measuring_instrument', 'code', 'name', 'status', 'location', null, 'owner,admin,production_manager,quality,viewer'),
  ('purchase_order', 'po_number,purchase_order_number', null, 'status', null, null, 'owner,admin,accounts,inventory_manager'),
  ('expense', 'expense_number', null, 'approval_status', 'invoice_number,expense_category', null, 'owner,admin,accounts,viewer')
) as s(type_key, number_fields, title_field, status_field, keyword_fields, read_relation, roles)
where e.type_key = s.type_key;

create table public.search_index (
  company_id uuid not null references public.companies(id) on delete cascade,
  type_key text not null references public.entity_types(type_key),
  record_id uuid not null,
  record_number text not null,
  title text not null,
  status text not null,
  match_number text not null,
  match_text text not null,
  primary key (company_id, type_key, record_id)
);
create index fs_search_text_trgm on public.search_index using gin (match_text gin_trgm_ops);
create index fs_search_number_trgm on public.search_index using gin (match_number gin_trgm_ops);
alter table public.search_index enable row level security;
revoke all on public.search_index from public, anon, authenticated;
grant select on public.search_index to authenticated;

create function private.fs_search_compact(value text) returns text
language sql immutable set search_path = pg_catalog as $$
  select regexp_replace(lower(coalesce(value, '')), '[[:space:][:punct:]]+', '', 'g')
$$;
revoke all on function private.fs_search_compact(text) from public, anon;
grant execute on function private.fs_search_compact(text) to authenticated;

create function private.fs_search_projection(source public.entity_types, record jsonb)
returns table(record_number text, title text, status text, match_number text, match_text text)
language sql stable set search_path = pg_catalog as $$
  with display as (
    select coalesce((select btrim(record->>field) from unnest(source.search_number_fields) with ordinality n(field, priority)
      where nullif(btrim(record->>field), '') is not null order by priority limit 1), '') record_number,
      coalesce(nullif(btrim(record->>source.search_title_field), ''), '') title,
      coalesce(record->>source.search_status_field, '') status
  ), terms as (
    select string_agg(nullif(private.fs_search_compact(left(record->>field, 500)), ''), ' ')
      from unnest(coalesce(source.search_number_fields, '{}') || coalesce(source.search_keyword_fields, '{}')) field
  )
  select left(d.record_number, 200), left(coalesce(nullif(d.title, ''), nullif(d.record_number, ''), source.display_label), 240),
    left(d.status, 80), private.fs_search_compact(left(coalesce(nullif(d.record_number, ''), d.title), 240)),
    concat_ws(' ', private.fs_search_compact(left(d.title, 240)), (select * from terms))
  from display d
  where record->>'deleted_at' is null
    and (source.type_key <> 'production_job' or record->>'is_active' is distinct from 'false')
$$;
revoke all on function private.fs_search_projection(public.entity_types, jsonb) from public, anon, authenticated;

create function private.fs_sync_search_index() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare source public.entity_types; entry record;
begin
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and (old.company_id, old.id) is distinct from (new.company_id, new.id)) then
    delete from public.search_index where (company_id, type_key, record_id) = (old.company_id, tg_argv[0], old.id);
  end if;
  if tg_op = 'DELETE' then return null; end if;
  select * into strict source from public.entity_types where type_key = tg_argv[0];
  select * into entry from private.fs_search_projection(source, to_jsonb(new));
  if not found then
    delete from public.search_index where (company_id, type_key, record_id) = (new.company_id, source.type_key, new.id);
    return null;
  end if;
  insert into public.search_index as idx values
    (new.company_id, source.type_key, new.id, entry.record_number, entry.title, entry.status, entry.match_number, entry.match_text)
    on conflict (company_id, type_key, record_id) do update set
      (record_number, title, status, match_number, match_text) =
      (excluded.record_number, excluded.title, excluded.status, excluded.match_number, excluded.match_text)
    where (idx.record_number, idx.title, idx.status, idx.match_number, idx.match_text) is distinct from
      (excluded.record_number, excluded.title, excluded.status, excluded.match_number, excluded.match_text);
  return null;
end
$$;
revoke all on function private.fs_sync_search_index() from public, anon, authenticated;

do $$
declare source public.entity_types;
begin
  -- Install the trigger before backfilling while the source's write lock is held.
  for source in select * from public.entity_types where search_read_relation is not null order by table_name loop
    execute format('create trigger fs_sync_search_index after insert or update or delete on public.%I
      for each row execute function private.fs_sync_search_index(%L)', source.table_name, source.type_key);
    execute format('insert into public.search_index select r.company_id, $2, r.id, p.* from public.%I r
      cross join lateral private.fs_search_projection($1, to_jsonb(r)) p', source.table_name) using source, source.type_key;
  end loop;
end
$$;

-- Run this check with the caller's grants and row policies, including dealer and task visibility.
create function private.fs_search_record_visible(p_company uuid, p_type text, p_record uuid) returns boolean
language plpgsql stable security invoker set search_path = pg_catalog cost 1000 as $$
declare source public.entity_types; visible boolean;
begin
  if p_company is distinct from private.get_current_user_company_id() then return false; end if;
  select * into source from public.entity_types where type_key = p_type;
  if not found or source.search_read_relation is null or
    not coalesce(private.get_current_user_role() = any(source.search_roles), false) then return false; end if;
  execute format('select exists(select 1 from public.%I where company_id = $1 and id = $2)', source.search_read_relation)
    into visible using p_company, p_record;
  return visible;
exception when insufficient_privilege then return false;
end
$$;
revoke all on function private.fs_search_record_visible(uuid, text, uuid) from public, anon;
grant execute on function private.fs_search_record_visible(uuid, text, uuid) to authenticated;

create policy fs_search_read on public.search_index for select to authenticated using (
  company_id = (select private.get_current_user_company_id()) and private.fs_search_record_visible(company_id, type_key, record_id)
);

create function public.search_records(p_query text, p_limit integer default 40)
returns table(type_key text, record_id uuid, record_number text, title text, status text)
language sql stable security invoker set search_path = pg_catalog
begin atomic
  with query as (select private.fs_search_compact(p_query) value where char_length(p_query) between 2 and 80)
  select i.type_key, i.record_id, i.record_number, i.title, i.status
  from public.search_index i cross join query q
  where i.company_id = (select private.get_current_user_company_id()) and char_length(q.value) >= 2
    and (i.match_text like '%' || q.value || '%' or (char_length(q.value) >= 4 and i.match_number % q.value
      and (q.value !~ '^[[:alpha:]]+[[:digit:]]' or substring(i.match_number from '^[[:alpha:]]+') = substring(q.value from '^[[:alpha:]]+'))))
  order by case when i.match_number = q.value then 0 when i.match_number like q.value || '%' then 1
    when i.match_text like '%' || q.value || '%' then 2 else 3 end,
    similarity(i.match_number, q.value) desc, i.type_key, i.record_number, i.title, i.record_id
  limit least(greatest(coalesce(p_limit, 40), 1), 100);
end;
revoke all on function public.search_records(text, integer) from public, anon;
grant execute on function public.search_records(text, integer) to authenticated;

commit;
