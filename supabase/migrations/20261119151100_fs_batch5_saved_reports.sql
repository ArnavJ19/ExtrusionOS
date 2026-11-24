begin;
set local lock_timeout = '5s';

-- This immutable migration snapshot is tested against reportFieldMap. It includes display-only payment fields.
create function private.fs_report_allowed_fields(p_source text)
returns text[] language sql immutable set search_path=pg_catalog as $$
  select case p_source
    when 'customers' then array['customer_name','company_name','customer_type','city','state','created_at']
    when 'quotes' then array['quote_number','quote_date','status','grand_total','customer_id','created_at']
    when 'orders' then array['order_number','order_date','current_stage','order_value','customer_id','created_at']
    when 'dispatches' then array['dispatch_date','delivery_status','vehicle_number','total_weight_kg','created_at']
    when 'invoices' then array['invoice_number','invoice_date','due_date','status','customer_id','grand_total','amount_paid','credited_amount','balance_due','customer_credit_due','created_at']
    when 'payments' then array['payment_date','payment_method','payment_type','payment_status','amount','signed_amount','collection_amount','reference_number','invoice_id','created_at']
    when 'credit_notes' then array['credit_note_number','credit_date','status','invoice_id','reason','subtotal','tax_total','grand_total','created_at']
    when 'expenses' then array['expense_number','expense_category','expense_subcategory','vendor_name_snapshot','invoice_date','currency','total_amount','amount_paid','refunded_amount','credited_amount','balance_amount','supplier_credit_due','payment_status','approval_status','invoice_number','created_at']
    when 'expense_payments' then array['payment_date','amount_paid','payment_method','reference_number','status','expense_ledger_id','created_at']
    when 'inventory' then array['item_code','item_name','item_category','current_stock','reorder_level','created_at']
    when 'production_jobs' then array['job_number','planned_quantity_kg','actual_quantity_kg','status','planned_date','created_at']
    when 'scrap_records' then array['scrap_type','weight_kg','reason','recorded_date','production_job_id','created_at']
    when 'dies' then array['die_number','die_status','total_production_kg','total_runs','last_used_date','created_at']
    when 'quality_tests' then array['inspection_date','status','batch_number','quantity_checked_kg','inspector_name','created_at']
    when 'vendors' then array['vendor_name','vendor_type','city','state','is_active','created_at']
    when 'packaging_material_purchases' then array['purchase_number','received_date','material_id','vendor_id','quantity','rate','total_amount','payment_status','invoice_number','created_at']
    when 'purchases' then array['purchase_number','received_date','material_id','vendor_id','quantity','rate','total_amount','payment_status','invoice_number','created_at']
  end;
$$;
revoke all on function private.fs_report_allowed_fields(text) from public,anon,authenticated;

create function public.save_report_configuration(p_request uuid,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  role_name text:=coalesce(private.get_current_user_role(),'');
  report_name text;
  source_name text;
  report_visibility text;
  group_field text;
  allowed_fields text[];
  query_fields text[];
  entry jsonb;
  field_name text;
  comparison text;
  filter_value text;
  range_from text;
  range_to text;
  range_parts text[];
  input_digest text;
  previous jsonb;
  saved public.saved_reports;
begin
  if company is null or auth.uid() is null or private.get_current_user_dealer_id() is not null
    or role_name not in ('owner','admin','sales_manager','accounts') then
    raise exception 'Permission denied to save reports' using errcode='42501';
  end if;
  if not exists(select 1 from public.feature_flags where company_id=company and module_name='report_builder' and is_enabled) then
    raise exception 'Report Builder is disabled for this company' using errcode='42501';
  end if;
  if p_request is null or jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text)>45000
    or p_payload-array['report_name','data_source','selected_fields','filters','grouping','date_range','visibility'] <> '{}'::jsonb then
    raise exception 'Invalid saved report request' using errcode='22023';
  end if;
  report_name:=private.fs_commercial_text(p_payload,'report_name',500);
  source_name:=p_payload->>'data_source';
  report_visibility:=p_payload->>'visibility';
  if char_length(report_name)<3 or report_visibility is null or report_visibility not in ('private','company','owner_only') then
    raise exception 'Check the report name and visibility' using errcode='22023';
  end if;
  if report_visibility='owner_only' and role_name not in ('owner','admin') then
    raise exception 'Permission denied to save owner-only reports' using errcode='42501';
  end if;
  allowed_fields:=private.fs_report_allowed_fields(source_name);
  if allowed_fields is null then raise exception 'Choose a supported report source' using errcode='22023'; end if;
  query_fields:=allowed_fields;
  if source_name='payments' then
    query_fields:=array_remove(array_remove(query_fields,'signed_amount'),'collection_amount');
  end if;
  if jsonb_typeof(p_payload->'selected_fields') is distinct from 'array'
    or jsonb_typeof(p_payload->'filters') is distinct from 'array'
    or jsonb_typeof(p_payload->'date_range') is distinct from 'object' then
    raise exception 'Check the report fields, filters and date range' using errcode='22023';
  end if;
  if jsonb_array_length(p_payload->'selected_fields')=0
    or exists(select 1 from jsonb_array_elements_text(p_payload->'selected_fields') f(value)
      where value is null or not (value=any(allowed_fields)))
    or exists(select 1 from jsonb_array_elements_text(p_payload->'selected_fields') f(value) group by value having count(*)>1) then
    raise exception 'Select valid, distinct columns for this report source' using errcode='22023';
  end if;
  group_field:=p_payload->>'grouping';
  if group_field is not null and not (group_field=any(query_fields)) then
    raise exception 'Choose a grouping column available in this report source' using errcode='22023';
  end if;
  for entry in select value from jsonb_array_elements(p_payload->'filters') loop
    if jsonb_typeof(entry)<>'object' or entry-array['field','operator','value'] <> '{}'::jsonb then
      raise exception 'Invalid report filter' using errcode='22023';
    end if;
    field_name:=entry->>'field';
    comparison:=entry->>'operator';
    filter_value:=private.fs_commercial_text(entry,'value',1000);
    if field_name is null or not (field_name=any(query_fields)) or comparison is null
      or comparison not in ('equals','contains','gt','lt','between')
      or (field_name ~ 'amount|weight|quantity|stock|level|rate|count|percent|pieces|total|(_date|_at)$' and comparison='contains')
      or (field_name !~ 'amount|weight|quantity|stock|level|rate|count|percent|pieces|total|(_date|_at)$' and comparison in ('gt','lt','between')) then
      raise exception 'Choose a valid filter field and operator for this report source' using errcode='22023';
    end if;
    if comparison='between' then
      range_parts:=string_to_array(filter_value,'|');
      if cardinality(range_parts)<>2 or btrim(range_parts[1])='' or btrim(range_parts[2])='' then
        raise exception 'Enter both values for the between filter' using errcode='22023';
      end if;
    end if;
  end loop;
  range_from:=p_payload#>>'{date_range,from}';
  range_to:=p_payload#>>'{date_range,to}';
  if (p_payload->'date_range')-array['from','to'] <> '{}'::jsonb
    or (range_from is not null and range_from !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
    or (range_to is not null and range_to !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') then
    raise exception 'Enter valid report dates' using errcode='22023';
  end if;
  begin
    perform range_from::date,range_to::date;
    if range_from::date>range_to::date then raise exception 'Report end date must follow the start date' using errcode='22023'; end if;
  exception when invalid_datetime_format or datetime_field_overflow then
    raise exception 'Enter valid report dates' using errcode='22023';
  end;

  input_digest:=encode(extensions.digest(convert_to(p_payload::text,'UTF8'),'sha256'),'hex');
  previous:=private.fs_commercial_replay(company,p_request,'save_report',input_digest);
  if previous is not null then
    select * into saved from public.saved_reports where company_id=company and id=(previous->>'id')::uuid;
    if not found then raise exception 'The original saved report is unavailable' using errcode='23503'; end if;
  else
    insert into public.saved_reports(company_id,report_name,data_source,config_json,visibility,created_by)
    values(company,report_name,source_name,
      jsonb_build_object('selected_fields',p_payload->'selected_fields','filters',p_payload->'filters',
        'grouping',group_field,'date_range',jsonb_build_object('from',range_from,'to',range_to)),
      report_visibility,auth.uid())
    returning * into saved;
    insert into private.fs_commercial_requests(company_id,request_id,actor_id,command,payload_digest,result)
    values(company,p_request,auth.uid(),'save_report',input_digest,jsonb_build_object('id',saved.id));
  end if;
  return to_jsonb(saved);
end $$;

create trigger audit_saved_reports after insert or update or delete on public.saved_reports
  for each row execute function private.audit_row_change('report_builder');
revoke insert,update,delete,truncate on public.saved_reports from public,anon,authenticated;
revoke all on function public.save_report_configuration(uuid,jsonb) from public,anon;
grant execute on function public.save_report_configuration(uuid,jsonb) to authenticated;
commit;
