-- FS-89: first privileged legacy writers move behind validated audited commands.
begin;
set local lock_timeout='5s';
create table private.fs_die_create_requests (
  company_id uuid not null, request_id uuid not null, payload_hash text not null, die_id uuid not null,
  primary key(company_id,request_id), foreign key(die_id) references public.dies(id) on delete restrict
);
revoke all on private.fs_die_create_requests from public,anon,authenticated;

create function public.create_die_atomic(p_request uuid,p_payload jsonb) returns uuid
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); r text:=private.get_current_user_role();
  payload jsonb; prior private.fs_die_create_requests; d uuid; key text; value numeric;
begin
  if c is null or auth.uid() is null or coalesce(r,'') not in ('owner','admin','sales_manager','production_manager') then
    raise exception 'Permission denied to create dies' using errcode='42501'; end if;
  if p_request is null or jsonb_typeof(p_payload) is distinct from 'object' then raise exception 'A request key and die details are required'; end if;
  payload:=private.keep_jsonb_keys(p_payload,array[
    'die_number','die_code','internal_die_reference','customer_die_reference','profile_id','customer_id','ownership_type','die_status',
    'die_type','number_of_cavities','number_of_holes','die_class','application_category','end_use_industry','press_compatibility','priority_level',
    'die_diameter_mm','die_thickness_mm','die_stack_height_mm','backer_diameter_mm','bolster_diameter_mm','bearing_length_mm','entry_angle_degrees',
    'relief_angle_degrees','tongue_ratio','extrusion_ratio','ccd_mm','output_per_stroke_kg','feeder_plate_details','mandrel_details','bridge_details',
    'porthole_details','welding_chamber_details','bearing_corrections','pocketing_details','choke_details','drawing_revision','drawing_approval_status',
    'die_steel_grade','die_vendor_id','purchase_order_reference','manufacturing_date','receipt_date','heat_treatment_status','hardness_before_nitriding',
    'hardness_after_nitriding','hrc_value','hv_value','dimensional_inspection_status','performance_grade','die_blocked_reason','die_retirement_reason',
    'storage_bin','billet_diameter_required_inch','rack_location','total_production_kg','total_runs','last_used_date','die_manufacturer','die_cost',
    'purchase_date','correction_history','drawing_url','notes']);
  if nullif(btrim(payload->>'die_number'),'') is null or length(payload->>'die_number')>100 then raise exception 'Enter a die number of at most 100 characters'; end if;
  payload:=payload||jsonb_build_object('die_number',btrim(payload->>'die_number'));
  if coalesce(payload->>'die_status','') not in ('design','ordered','received','under_trial','approved','active','under_correction','under_maintenance','blocked','retired','scrapped','trial','correction','nitriding','inactive','dead') then raise exception 'Select a supported die status'; end if;
  if coalesce(payload->>'ownership_type','') not in ('company_owned','customer_owned','shared','trial','archived') then raise exception 'Select a supported die ownership'; end if;
  if coalesce(payload->>'die_type','solid') not in ('solid','hollow','semi_hollow','porthole','bridge','feeder','multi_cavity','flat','special')
    or coalesce(payload->>'priority_level','normal') not in ('low','normal','high','critical')
    or coalesce(payload->>'drawing_approval_status','pending') not in ('pending','approved','rejected','superseded')
    or coalesce(payload->>'performance_grade','good') not in ('excellent','good','average','problematic','blocked') then raise exception 'Invalid die classification'; end if;
  foreach key in array array['number_of_cavities','number_of_holes','die_diameter_mm','die_thickness_mm','die_stack_height_mm','backer_diameter_mm','bolster_diameter_mm','bearing_length_mm','entry_angle_degrees','relief_angle_degrees','tongue_ratio','extrusion_ratio','ccd_mm','output_per_stroke_kg','hardness_before_nitriding','hardness_after_nitriding','hrc_value','hv_value','billet_diameter_required_inch','total_production_kg','total_runs','die_cost'] loop
    if payload->>key is not null then
      if jsonb_typeof(payload->key)<>'number' then raise exception 'Die % must be numeric',key; end if;
      value:=(payload->>key)::numeric;
      if value::text in ('NaN','Infinity','-Infinity') or value<0
        or (key not in ('number_of_holes','total_production_kg','total_runs','die_cost') and value=0)
        or (key in ('number_of_cavities','number_of_holes','total_runs') and value<>trunc(value)) then raise exception 'Invalid die %',key; end if;
    end if;
  end loop;
  if not exists(select 1 from public.aluminium_profiles where id=(payload->>'profile_id')::uuid and company_id=c and is_active) then raise exception 'Select an active profile in this company'; end if;
  if payload->>'customer_id' is not null and not exists(select 1 from public.customers where id=(payload->>'customer_id')::uuid and company_id=c) then raise exception 'Customer does not belong to this company'; end if;
  if payload->>'ownership_type'='customer_owned' and payload->>'customer_id' is null then raise exception 'A customer-owned die requires its customer'; end if;
  if payload->>'die_vendor_id' is not null and not exists(select 1 from public.vendors where id=(payload->>'die_vendor_id')::uuid and company_id=c) then raise exception 'Vendor does not belong to this company'; end if;
  if r not in ('owner','admin') and (coalesce((payload->>'total_production_kg')::numeric,0)<>0 or coalesce((payload->>'total_runs')::numeric,0)<>0 or payload->>'last_used_date' is not null) then raise exception 'Opening die usage requires owner review'; end if;
  perform pg_advisory_xact_lock(hashtextextended(c::text||':fs-die-create:'||p_request::text,0));
  select * into prior from private.fs_die_create_requests where company_id=c and request_id=p_request;
  if found then
    if prior.payload_hash<>md5(payload::text) then raise exception 'This request key was used for different die details'; end if;
    return prior.die_id;
  end if;
  d:=private.insert_jsonb_row('public.dies'::regclass,payload||jsonb_build_object('company_id',c,'created_by',auth.uid()));
  insert into private.fs_die_create_requests values(c,p_request,md5(payload::text),d);
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'die_created','die',d,jsonb_build_object('die_number',payload->>'die_number','profile_id',payload->>'profile_id','request_id',p_request));
  return d;
end $$;
revoke all on function public.create_die_atomic(uuid,jsonb) from public,anon;
grant execute on function public.create_die_atomic(uuid,jsonb) to authenticated;
revoke insert,update,delete on public.dies from public,anon,authenticated;

create function private.fs_guard_die_identity() returns trigger
language plpgsql security definer set search_path=public,private as $$ begin
  if new.die_status is null or new.die_status not in ('design','ordered','received','under_trial','approved','active','under_correction','under_maintenance','blocked','retired','scrapped','trial','correction','nitriding','inactive','dead') then raise exception 'Select a supported die status'; end if;
  if not exists(select 1 from public.aluminium_profiles where id=new.profile_id and company_id=new.company_id) then raise exception 'Die profile must belong to this company'; end if;
  if new.customer_id is not null and not exists(select 1 from public.customers where id=new.customer_id and company_id=new.company_id) then raise exception 'Die customer must belong to this company'; end if;
  if new.die_vendor_id is not null and not exists(select 1 from public.vendors where id=new.die_vendor_id and company_id=new.company_id) then raise exception 'Die vendor must belong to this company'; end if;
  return new;
end $$;
revoke all on function private.fs_guard_die_identity() from public,anon,authenticated;
create trigger zz_fs_die_identity before insert or update of die_status,profile_id,customer_id,die_vendor_id on public.dies
  for each row execute function private.fs_guard_die_identity();

create function public.set_feature_flag(p_module text,p_enabled boolean,p_expected boolean) returns jsonb
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); old public.feature_flags; row public.feature_flags;
begin
  if c is null or auth.uid() is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then raise exception 'Only owner or admin may change module access' using errcode='42501'; end if;
  if p_enabled is null or p_expected is null or p_module is null or p_module not in ('ai_assistant','whatsapp_automation','dealer_portal','advanced_inventory','production_planning','quality_compliance','export_docs','tender_management','energy_monitoring','machine_maintenance','bis_compliance','profitability_intelligence','barcode_tracking','accounting_integrations','mobile_floor_app','multi_plant','systems_configurator','document_intelligence','die_intelligence','crm','report_builder','automation','command_center') then raise exception 'Select a supported module and state'; end if;
  perform pg_advisory_xact_lock(hashtextextended(c::text||':fs-feature-flags',0));
  select * into old from public.feature_flags where company_id=c and module_name=p_module for update;
  if coalesce(old.is_enabled,false) is distinct from p_expected then raise exception 'Module access changed after this screen loaded. Refresh and review again'; end if;
  insert into public.feature_flags(company_id,module_name,is_enabled,enabled_by,enabled_at)
    values(c,p_module,p_enabled,auth.uid(),now()) on conflict(company_id,module_name)
    do update set is_enabled=excluded.is_enabled,enabled_by=auth.uid(),enabled_at=now() returning * into row;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'module_access_changed','feature_flag',row.id,jsonb_build_object('module',p_module,'old_enabled',coalesce(old.is_enabled,false),'new_enabled',p_enabled));
  return to_jsonb(row);
end $$;
revoke all on function public.set_feature_flag(text,boolean,boolean) from public,anon;
grant execute on function public.set_feature_flag(text,boolean,boolean) to authenticated;
revoke insert,update,delete on public.feature_flags,public.roles,public.role_permissions from public,anon,authenticated;
commit;
