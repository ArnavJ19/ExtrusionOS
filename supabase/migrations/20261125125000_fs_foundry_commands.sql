begin;
set local lock_timeout = '5s';

create table private.fs_foundry_save_requests (
  company_id uuid not null,
  request_id uuid not null,
  staff_id uuid not null,
  result_id uuid not null,
  payload jsonb not null,
  primary key(company_id,request_id),
  foreign key(company_id,staff_id) references public.app_users(company_id,id)
);
revoke all on private.fs_foundry_save_requests from public,anon,authenticated,service_role;

create function public.save_foundry_record(p_kind text,p_request uuid,p_id uuid,p_expected_updated_at timestamptz,p_record jsonb)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  c uuid := private.commercial_actor(array['owner','admin','factory_manager','production_manager','production']);
  actor uuid := auth.uid();
  v_table regclass;
  v_fields text[];
  v_receipt_fields text[] := array['weight_kg','unit','rate','base_amount','tax_amount','freight_amount','discount_amount','total_amount',
    'invoice_number','invoice_date','due_date','payment_status','payment_method','vendor_id','received_date','alloy','weighbridge_reference','status','notes'];
  v_payload jsonb := jsonb_build_object('kind',p_kind,'id',p_id,'version',p_expected_updated_at,'record',p_record);
  prior private.fs_foundry_save_requests;
  before_version timestamptz;
  result_id uuid;
  cols text;
  selected text;
  assignments text;
begin
  case p_kind
  when 'heat' then
    v_table := 'public.foundry_batches'::regclass;
    v_fields := array['batch_number','furnace_number','furnace_name','batch_sequence','production_date','scrap_id','external_source_id',
      'scrap_percentage','external_aluminium_percentage','furnace_efficiency_percent','required_furnace_charge_kg','scrap_aluminium_kg',
      'external_aluminium_kg','ingot_kg','alloy','temper','alloy_density_kg_m3','billet_length_mm','billet_diameter_mm',
      'billet_diameter_inch','billet_count','status','alloy_composition_default','alloy_composition_actual','alloy_composition_altered',
      'alloy_composition_source','heat_number','notes'];
  when 'external_source' then
    v_table := 'public.foundry_external_aluminium_sources'::regclass;
    v_fields := v_receipt_fields || array['item_type','quantity','source_origin','quality_grade'];
  when 'scrap' then
    v_table := 'public.foundry_aluminium_scrap'::regclass;
    v_fields := v_receipt_fields || array['scrap_source','scrap_quality','origin_reference'];
  else raise exception 'Unsupported foundry record' using errcode='22023';
  end case;
  if p_request is null or (p_id is null) <> (p_expected_updated_at is null) or jsonb_typeof(p_record) is distinct from 'object'
    or p_record='{}' or octet_length(p_record::text)>20000 or p_record-v_fields<>'{}' then
    raise exception 'Review the foundry record and its editable fields before saving' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(c::text || ':foundry-save:' || p_request::text,0));
  select * into prior from private.fs_foundry_save_requests where company_id=c and request_id=p_request;
  if found then
    if prior.staff_id=actor and prior.payload=v_payload then return prior.result_id; end if;
    raise exception 'This save request has already been used' using errcode='23505';
  end if;
  if p_record ? 'vendor_id' and p_record->>'vendor_id' is not null and not exists (
    select 1 from public.vendors v where v.company_id=c and v.id=(p_record->>'vendor_id')::uuid) then
    raise exception 'Select a vendor from this company' using errcode='23503';
  end if;
  if p_kind='heat' then
    if p_id is null and coalesce(p_record->>'status','planned') <> 'planned' then
      raise exception 'New foundry batches must start as planned' using errcode='23514';
    end if;
    if p_record ? 'billet_count' and (p_record->>'billet_count')::integer not between 1 and 100000 then
      raise exception 'Enter a positive billet count' using errcode='22023';
    end if;
    if p_id is null then p_record:=p_record-'batch_number'; end if;
  elsif p_id is null and coalesce((p_record->>'weight_kg')::numeric,0)<=0 then
    raise exception 'A metal receipt requires positive measured kilograms' using errcode='22023';
  end if;
  if exists(select 1 from jsonb_each(p_record) where key=any(array['weight_kg','quantity','rate','base_amount','tax_amount',
      'freight_amount','discount_amount','total_amount','billet_length_mm','billet_diameter_mm','billet_diameter_inch',
      'scrap_percentage','external_aluminium_percentage','furnace_efficiency_percent','required_furnace_charge_kg',
      'scrap_aluminium_kg','external_aluminium_kg','ingot_kg','alloy_density_kg_m3']) and value<>'null'::jsonb
      and (jsonb_typeof(value)<>'number' or (value#>>'{}')::numeric<0)) then
    raise exception 'Enter finite nonnegative quantities and amounts' using errcode='22023';
  end if;

  select string_agg(format('%I',key),',' order by key),string_agg(format('f.%I',key),',' order by key),
    string_agg(format('%1$I=f.%1$I',key),',' order by key)
    into cols,selected,assignments from jsonb_object_keys(p_record) k(key);
  if cols is null then raise exception 'No editable foundry fields were supplied' using errcode='22023'; end if;
  if p_id is null then
    execute format('insert into %1$s(company_id,created_by,%2$s) select $2,$3,%3$s from jsonb_populate_record(null::%1$s,$1) f returning id',
      v_table,cols,selected) into result_id using p_record,c,actor;
  else
    execute format('select updated_at from %s where company_id=$1 and id=$2 for update',v_table) into before_version using c,p_id;
    if before_version is null then raise exception 'Foundry record is unavailable' using errcode='P0002'; end if;
    if before_version is distinct from p_expected_updated_at then
      raise exception 'Foundry record changed. Reload and review it before saving.' using errcode='40001';
    end if;
    execute format('update %1$s t set %2$s from jsonb_populate_record(null::%1$s,$1) f where t.company_id=$2 and t.id=$3 returning t.id',
      v_table,assignments) into result_id using p_record,c,p_id;
  end if;
  insert into private.fs_foundry_save_requests(company_id,request_id,staff_id,result_id,payload)
  values(c,p_request,actor,result_id,v_payload);
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
  values(c,actor,case when p_id is null then 'foundry_record_created' else 'foundry_record_updated' end,
    case p_kind when 'heat' then 'foundry_batch' when 'external_source' then 'foundry_external_source' else 'foundry_scrap' end,
    result_id,jsonb_build_object('request_id',p_request,'fields',to_jsonb(array(select jsonb_object_keys(p_record) order by 1))));
  return result_id;
end;
$$;
revoke all on function public.save_foundry_record(text,uuid,uuid,timestamptz,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.save_foundry_record(text,uuid,uuid,timestamptz,jsonb) to authenticated;

revoke insert,update,delete,truncate on public.foundry_batches,public.foundry_external_aluminium_sources,
  public.foundry_aluminium_scrap,public.foundry_billets,public.outsourced_billet_batches from public,anon,authenticated;

commit;
