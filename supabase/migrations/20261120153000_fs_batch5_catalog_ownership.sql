begin;
set local lock_timeout = '5s';

create function private.fs_catalog_payload(p_kind text,p_company uuid,p_row jsonb)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare
  text_fields text[];
  flags text[];
  positives text[] := '{}';
  nonnegatives text[] := '{}';
  percentages text[] := '{}';
  whole_counts text[] := '{}';
  name text;
  entry jsonb;
  measurement numeric;
  phone text;
  code text;
  entity_id uuid;
begin
  if jsonb_typeof(p_row) is distinct from 'object' then
    raise exception 'Enter a valid catalog record' using errcode='22023';
  end if;
  if p_kind='profile' then
    text_fields:=array['profile_code','profile_name','hsn_code','section_number','internal_profile_reference',
      'customer_profile_reference','application_category','product_family','system_type','end_use_industry',
      'alloy','temper','recommended_alloy','temper_requirement','profile_classification','complexity_rating',
      'tolerance_class','recommended_press','billet_alloy','billet_temperature_range','container_temperature_range',
      'die_temperature_range','ram_speed_range','exit_temperature_range','puller_speed_range','quench_method',
      'stretching_requirement','aging_requirement','cutting_instructions','handling_instructions','special_production_notes',
      'pre_treatment_requirement','primary_die_id','backup_die_id','drawing_revision','drawing_approval_status',
      'approval_status','drawing_url','cross_section_image_url','image_url','notes'];
    flags:=array['mill_finish_allowed','powder_coating_allowed','anodizing_allowed','wood_finish_allowed',
      'pvdf_allowed','special_finish_allowed','is_active'];
    positives:=array['section_weight_kg_per_m','actual_weight_kg_per_m','min_cutting_length_m','max_cutting_length_m',
      'billet_diameter_required_inch','section_perimeter_mm','circumscribing_circle_diameter_mm','nominal_wall_thickness_mm',
      'min_wall_thickness_mm','max_wall_thickness_mm','critical_wall_thickness_mm','bundle_quantity','pieces_per_bundle',
      'meter_per_bundle','kg_per_bundle','surface_area_per_meter_sqm','powder_coating_area_sqm','anodizing_area_sqm'];
    nonnegatives:=array['tensile_strength_mpa','yield_strength_mpa','standard_length_m','number_of_voids',
      'coating_thickness_microns','anodizing_micron_requirement','base_rate_per_kg','minimum_order_quantity_kg',
      'packing_cost_per_kg','production_cost_per_kg','energy_cost_per_kg'];
    percentages:=array['weight_tolerance_percent','elongation_percent','scrap_factor_percent','recovery_target_percent',
      'min_acceptable_recovery_percent'];
    whole_counts:=array['number_of_voids','bundle_quantity','pieces_per_bundle'];
    if p_row-(text_fields||flags||positives||nonnegatives||percentages||array['finish_options']) <> '{}'::jsonb then
      raise exception 'Unsupported profile fields' using errcode='22023';
    end if;
  else
    text_fields:=array['branch_name','branch_type','address','city','state','pincode','phone','manager_name'];
    flags:=array['is_active'];
    if p_row-(text_fields||flags)<>'{}'::jsonb then
      raise exception 'Unsupported branch fields' using errcode='22023';
    end if;
  end if;

  foreach name in array text_fields loop
    if coalesce(jsonb_typeof(p_row->name),'null') not in ('string','null') then
      raise exception 'Invalid %',replace(name,'_',' ') using errcode='22023';
    end if;
  end loop;
  foreach name in array flags loop
    if p_row ? name and jsonb_typeof(p_row->name) is distinct from 'boolean' then
      raise exception 'Invalid %',replace(name,'_',' ') using errcode='22023';
    end if;
  end loop;

  if p_kind='branch' then
    if coalesce(p_row->>'branch_name','') !~ '[^[:space:]]'
      or coalesce(p_row->>'branch_type','') not in ('head_office','factory','warehouse','sales_office','depot','dealer_location') then
      raise exception 'Enter a branch name and supported branch type' using errcode='22023';
    end if;
    phone:=nullif(btrim(p_row->>'phone'),'');
    if phone is not null and regexp_replace(phone,'[^0-9]','','g') !~ '^(0|91)?[6-9][0-9]{9}$' then
      raise exception 'Enter a valid Indian phone number' using errcode='22023';
    end if;
    return p_row||jsonb_build_object('branch_name',btrim(p_row->>'branch_name'),'phone',phone);
  end if;

  code:=btrim(p_row->>'profile_code');
  if coalesce(code,'') !~ '[^[:space:]]' or coalesce(p_row->>'profile_name','') !~ '[^[:space:]]'
    or jsonb_typeof(p_row->'section_weight_kg_per_m') is distinct from 'number'
    or coalesce(p_row->>'application_category','') not in ('sliding_window','casement_window','door','curtain_wall',
       'partition','railing','solar','heat_sink','industrial','electrical','automotive','aerospace','furniture','custom','other') then
    raise exception 'Enter the profile code, name, category and section weight' using errcode='22023';
  end if;
  if nullif(p_row->>'hsn_code','') is not null and (p_row->>'hsn_code') !~ '^([0-9]{4}|[0-9]{6}|[0-9]{8})$' then
    raise exception 'Enter a 4, 6 or 8 digit HSN' using errcode='22023';
  end if;
  if p_row ? 'finish_options' then
    if jsonb_typeof(p_row->'finish_options') is distinct from 'array' then
      raise exception 'Enter a list of finish options' using errcode='22023';
    end if;
    if exists(select 1 from jsonb_array_elements(p_row->'finish_options') f(value) where jsonb_typeof(f.value) is distinct from 'string') then
      raise exception 'Enter valid finish options' using errcode='22023';
    end if;
  end if;
  foreach name in array positives||nonnegatives||percentages loop
    entry:=p_row->name;
    if entry is null or entry='null'::jsonb then continue; end if;
    if jsonb_typeof(entry) is distinct from 'number' then
      raise exception 'Enter a numeric %',replace(name,'_',' ') using errcode='22023';
    end if;
    measurement:=(entry#>>'{}')::numeric;
    if measurement<0 or (name=any(positives) and measurement=0)
      or (name=any(percentages) and measurement>100)
      or (name in ('section_weight_kg_per_m','actual_weight_kg_per_m') and measurement>1000)
      or (name=any(whole_counts) and measurement<>trunc(measurement)) then
      raise exception 'Enter a valid %',replace(name,'_',' ') using errcode='22023';
    end if;
  end loop;
  if (p_row->>'min_wall_thickness_mm')::numeric>(p_row->>'max_wall_thickness_mm')::numeric
    or (p_row->>'min_cutting_length_m')::numeric>(p_row->>'max_cutting_length_m')::numeric then
    raise exception 'The minimum cannot exceed the maximum profile dimension' using errcode='22023';
  end if;
  foreach name in array array['primary_die_id','backup_die_id'] loop
    entity_id:=nullif(p_row->>name,'')::uuid;
    if entity_id is not null then perform private.fs_check_entity_reference(p_company,'die',entity_id,true); end if;
    if p_row ? name then p_row:=p_row||jsonb_build_object(name,entity_id); end if;
  end loop;
  return p_row||jsonb_build_object('profile_code',code,'profile_name',btrim(p_row->>'profile_name'));
end $$;
revoke all on function private.fs_catalog_payload(text,uuid,jsonb) from public,anon,authenticated;

create function public.create_catalog_records(p_request uuid,p_kind text,p_rows jsonb,p_import_job uuid default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid:=private.get_current_user_company_id();
  actor uuid:=auth.uid();
  catalog_table regclass;
  target_module text;
  request_digest text;
  previous jsonb;
  entry jsonb;
  payload jsonb;
  id_new uuid;
  reply jsonb;
  results jsonb:='[]'::jsonb;
begin
  if company is null or actor is null or private.get_current_user_dealer_id() is not null
    or not private.is_owner_or_admin() then
    raise exception 'Permission denied to create catalog records' using errcode='42501';
  end if;
  if p_request is null or p_kind is null or p_kind not in ('profile','branch')
    or jsonb_typeof(p_rows) is distinct from 'array' then
    raise exception 'Invalid catalog request' using errcode='22023';
  end if;
  if jsonb_array_length(p_rows)=0 then
    raise exception 'Enter at least one catalog record' using errcode='22023';
  end if;

  request_digest:=encode(extensions.digest(convert_to(jsonb_build_object('rows',p_rows,'job',p_import_job)::text,'UTF8'),'sha256'),'hex');
  previous:=private.fs_commercial_replay(company,p_request,'catalog_'||p_kind,request_digest);
  if previous is not null then return previous; end if;
  if p_kind='profile' then
    catalog_table:='public.aluminium_profiles'::regclass;
    target_module:='aluminium_profiles';
  else
    catalog_table:='public.branches'::regclass;
    target_module:='branches';
  end if;
  if p_import_job is not null then
    perform 1 from public.data_exchange_jobs j where j.id=p_import_job and j.id=p_request and j.company_id=company
      and j.started_by=actor and j.module_name=target_module and j.job_type='import' and j.status='running' for update;
    if not found then raise exception 'The import job is unavailable' using errcode='23503'; end if;
  end if;

  for entry in select value from jsonb_array_elements(p_rows) loop
    payload:=private.fs_catalog_payload(p_kind,company,entry)||jsonb_build_object('company_id',company);
    if p_kind='profile' then payload:=payload||jsonb_build_object('created_by',actor); end if;
    id_new:=private.insert_jsonb_row(catalog_table,payload);
    if p_kind='profile' then
      reply:=jsonb_build_object('id',id_new);
    else
      select jsonb_build_object('id',b.id,'branch_name',b.branch_name,'branch_type',b.branch_type,'city',b.city,
        'state',b.state,'manager_name',b.manager_name,'is_active',b.is_active) into reply
        from public.branches b where b.id=id_new and b.company_id=company;
    end if;
    results:=results||jsonb_build_array(reply);
  end loop;

  if p_import_job is not null then
    update public.data_exchange_jobs j set status='completed',result_json=jsonb_build_object('rows',jsonb_array_length(results)),
      completed_at=now(),error_message=null where j.id=p_import_job and j.company_id=company;
  end if;
  insert into private.fs_commercial_requests(company_id,request_id,actor_id,command,payload_digest,result)
    values(company,p_request,actor,'catalog_'||p_kind,request_digest,results);
  return results;
end $$;

-- Retain the existing audit_logs history and require the enterprise audit for creation.
create trigger audit_catalog_profile_creation after insert on public.aluminium_profiles
  for each row execute function private.audit_row_change('profiles','profile_code');
create trigger audit_catalog_branch_creation after insert on public.branches
  for each row execute function private.audit_row_change('enterprise','branch_name');
revoke insert,update,delete,truncate on public.aluminium_profiles,public.branches from public,anon,authenticated;
revoke all on function public.create_catalog_records(uuid,text,jsonb,uuid) from public,anon;
grant execute on function public.create_catalog_records(uuid,text,jsonb,uuid) to authenticated;
commit;
