begin;
set local lock_timeout = '5s';

create or replace function private.history_source(p_type text)
returns text language sql immutable set search_path = ''
as $$
  select coalesce(
    case p_type
      when 'order' then 'orders' when 'quote' then 'quotes' when 'invoice' then 'invoices'
      when 'dispatch' then 'dispatches' when 'payment' then 'payments' when 'production_job' then 'production_jobs'
      when 'expense' then 'expense_ledger' when 'app_user' then 'app_users'
      when 'purchase_order' then 'purchase_orders'
      when 'inventory_item' then 'inventory_items' when 'die' then 'dies'
      when 'customer' then 'customers' when 'profile' then 'aluminium_profiles'
      when 'shipment' then 'shipments' when 'dealer_order' then 'dealer_orders'
      when 'packaging_material' then 'packaging_materials'
      when 'packaging_purchase' then 'packaging_material_purchases'
    end,
    case when p_type in ('orders','quotes','invoices','dispatches','payments','production_jobs','expense_ledger',
      'app_users','inventory_items','dies','customers','aluminium_profiles','shipments','dealer_orders','vendors',
      'machines','foundry_batches','foundry_billets','outsourced_billet_batches','foundry_aluminium_scrap',
      'foundry_external_aluminium_sources','finishing_jobs','quality_inspections','packaging_jobs','purchase_orders',
      'expense_payments','breakdown_logs','maintenance_schedules','energy_readings','stock_transfers',
      'profile_stock_batches','tasks','technical_drawings','packaging_materials','packaging_material_purchases')
      then p_type end
  );
$$;

create or replace function private.history_source_visible(p_type text, p_company uuid, p_id uuid)
returns boolean language plpgsql stable security invoker set search_path = ''
as $$
declare
  source_table text := private.history_source(p_type);
  visible boolean;
begin
  if source_table = 'purchase_orders' then
    return private.history_purchase_order_visible(p_company,p_id);
  end if;
  if source_table = 'packaging_materials' then
    return private.fs_search_record_visible(p_company,'packaging_material',p_id);
  end if;
  if source_table = 'packaging_material_purchases' then
    return private.fs_search_record_visible(p_company,'packaging_purchase',p_id);
  end if;
  if source_table is null or not has_column_privilege(format('public.%I',source_table), 'id', 'SELECT')
    or not has_column_privilege(format('public.%I',source_table), 'company_id', 'SELECT')
  then return false; end if;
  if source_table = 'app_users' and private.get_current_user_role() not in ('owner','admin') then return false; end if;
  execute format('select exists (select 1 from public.%I where id=$1 and company_id=$2)',source_table)
    into visible using p_id,p_company;
  return visible;
exception when insufficient_privilege then
  return false;
end;
$$;

create or replace function private.project_record_history(a public.audit_logs_enterprise)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  source_table text := private.history_source(a.entity_type);
  before_row jsonb := case when jsonb_typeof(a.previous_value) = 'object' then a.previous_value else '{}' end;
  after_row jsonb := case when jsonb_typeof(a.new_value) = 'object' then a.new_value else '{}' end;
  history_fields text[] := array[
    'status','current_stage','stage','approval_status','approval_step','delivery_status','payment_status','priority',
    'role','is_active','quantity','net_weight_kg','quantity_kg','actual_weight_kg','expected_dispatch_date',
    'dispatch_date','inspection_date','quantity_checked_kg','surface_finish_ok','inspection_result','alloy','temper',
    'billet_count','billet_length_mm','profile_code','die_number','order_number','quote_number','invoice_number',
    'batch_number','purchase_order_number','po_number','payment_date','sessions','authenticators',
    'unit_cost','cost_per_kg','landed_cost_per_kg','unit_rate','quoted_rate','rate_per_kg','unit_price',
    'estimated_profit_percent','gross_margin','grand_total','amount','total_amount','balance_amount','discount_amount','credit_limit'
  ] || case source_table
      when 'packaging_materials' then array['material_code','material_name','material_type','unit','current_stock',
        'reorder_level','location','calculation_method','consumption_rate']
      when 'packaging_material_purchases' then array['purchase_number','received_date','unit','invoice_date','due_date',
        'rate','base_amount','tax_amount','freight_amount']
      else '{}'::text[]
    end;
begin
  if source_table is null or a.entity_id is null then return; end if;
  -- Posting links are audit evidence but do not change the receipt's displayed fields.
  if source_table in ('packaging_materials','packaging_material_purchases')
    and a.action_type = 'update_' || source_table
    and not exists (
      select 1 from unnest(history_fields) as tracked(field)
      where before_row->tracked.field is distinct from after_row->tracked.field
    )
  then return; end if;
  insert into public.record_history_events(id,company_id,entity_type,entity_id,action_type,occurred_at,actor_staff_id,actor_name,actor_role)
    values(a.id,a.company_id,source_table,a.entity_id,left(a.action_type,120),a.created_at,
      (select u.id from public.app_users u where u.id=a.actor_user_id and u.company_id=a.company_id),
      a.actor_name,a.actor_role)
    on conflict(id) do nothing;
  insert into public.record_history_fields(event_id,field,old_value,new_value,confidential)
  select a.id, key, before_row->key, after_row->key,
    key ~ '(cost|margin|profit|price|amount|rate|total|credit|discount)'
      and not (source_table = 'packaging_materials' and key = 'consumption_rate')
  from (select jsonb_object_keys(before_row) as key union select jsonb_object_keys(after_row)) k
  where before_row->key is distinct from after_row->key
    and key = any(history_fields)
    and coalesce(jsonb_typeof(before_row->key),'null') in ('null','number','boolean','string')
    and coalesce(jsonb_typeof(after_row->key),'null') in ('null','number','boolean','string')
  on conflict(event_id,field) do nothing;
end;
$$;

-- Packaging staff read the projected fields. Raw audit values stay under financial access.
create policy fs_packaging_raw_audit_scope on public.audit_logs_enterprise
as restrictive for select to authenticated
using (
  entity_type not in ('packaging_material','packaging_materials','packaging_purchase','packaging_material_purchases')
  or (
    (select private.get_current_user_dealer_id()) is null
    and (select private.get_current_user_role()) in ('owner','admin','accounts')
  )
);

create trigger fs_record_history_audit after insert or update or delete on public.packaging_materials
for each row execute function private.audit_row_change('packaging', 'material_code');

create trigger fs_record_history_audit after insert or update or delete on public.packaging_material_purchases
for each row execute function private.audit_row_change('packaging', 'purchase_number');

-- Use earlier audit evidence where it already exists.
do $$
declare
  entry public.audit_logs_enterprise%rowtype;
begin
  for entry in select * from public.audit_logs_enterprise where entity_id is not null
    and entity_type in ('packaging_material','packaging_materials','packaging_purchase','packaging_material_purchases')
  loop
    perform private.project_record_history(entry);
  end loop;
end;
$$;

commit;
