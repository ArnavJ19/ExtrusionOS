-- FS-06: credential rotation and acceptance must agree under the same lock.
-- FS-89: nitriding is a validated, retry-safe server command, never a client insert.
begin;
set local lock_timeout='5s';

create function public.accept_invitation_credential_atomic(target_invitation_id uuid,target_user_id uuid,expected_token_hash text)
returns jsonb language plpgsql security definer set search_path=public,private as $$
declare c uuid; inv public.invitations; result jsonb;
begin
  select company_id into c from public.invitations where id=target_invitation_id;
  if c is null then return jsonb_build_object('status','not_found'); end if;
  perform pg_advisory_xact_lock(hashtextextended(c::text||':fs-access-review',0));
  select * into inv from public.invitations where id=target_invitation_id and company_id=c for update;
  if expected_token_hash is null or expected_token_hash !~ '^[0-9a-f]{64}$' or inv.token_hash is distinct from expected_token_hash then
    return jsonb_build_object('status','credential_changed');
  end if;
  if not exists(select 1 from auth.users u where u.id=target_user_id and lower(btrim(u.email))=lower(btrim(inv.email))) then
    return jsonb_build_object('status','invalid_identity');
  end if;
  if inv.status='pending' and inv.expires_at<=clock_timestamp() then
    update public.invitations set status='expired' where id=inv.id;
    return jsonb_build_object('status','expired');
  end if;
  result:=public.accept_invitation_atomic(target_invitation_id,target_user_id);
  if inv.status='pending' and result->>'status'='accepted' then
    insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
      values(c,target_user_id,'invitation_access_activated','invitation',inv.id,
        jsonb_build_object('user_id',target_user_id,'role_key',result->>'role_key','invited_by',inv.invited_by));
  end if;
  return result;
end $$;
revoke all on function public.accept_invitation_credential_atomic(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.accept_invitation_credential_atomic(uuid,uuid,text) to service_role;
-- The old function remains an implementation helper; no API caller may bypass
-- the credential check, including a stale application deployment.
revoke execute on function public.accept_invitation_atomic(uuid,uuid) from service_role;

create table private.fs_nitriding_requests (
  company_id uuid not null,request_id uuid not null,payload_hash text not null,
  record_id uuid not null references public.die_nitriding_history(id) on delete restrict,
  primary key(company_id,request_id)
);
revoke all on private.fs_nitriding_requests from public,anon,authenticated;
create function public.record_die_nitriding_atomic(p_request uuid,p_die uuid,p_payload jsonb) returns uuid
language plpgsql security definer set search_path=public,private as $$
declare c uuid:=private.get_current_user_company_id(); payload jsonb; prior private.fs_nitriding_requests;
  result uuid; key text; value numeric;
begin
  if c is null or auth.uid() is null or coalesce(private.get_current_user_role(),'') not in ('owner','admin','production_manager','factory_manager') then
    raise exception 'Only production management can record nitriding' using errcode='42501'; end if;
  if p_request is null or p_die is null or jsonb_typeof(p_payload) is distinct from 'object' then raise exception 'A retry key, die and nitriding details are required'; end if;
  payload:=private.keep_jsonb_keys(p_payload,array['nitriding_cycle_number','nitriding_vendor','nitriding_date','nitriding_process_type',
    'nitriding_temperature_c','nitriding_duration_hours','case_depth_mm','white_layer_thickness_mm','surface_hardness','core_hardness',
    'pre_nitriding_cleaning_done','post_nitriding_inspection_done','tons_since_last_nitriding','runs_since_last_nitriding','next_nitriding_due_date','status','notes']);
  if payload->>'nitriding_date' is null or (payload->>'nitriding_date')::date is null then raise exception 'Record the actual nitriding date'; end if;
  if coalesce(payload->>'status','') not in ('scheduled','in_progress','completed','failed') then raise exception 'Select a supported nitriding status'; end if;
  if payload->>'next_nitriding_due_date' is not null and (payload->>'next_nitriding_due_date')::date<(payload->>'nitriding_date')::date then raise exception 'Next nitriding cannot precede this cycle'; end if;
  if length(coalesce(payload->>'notes',''))>2000 or length(coalesce(payload->>'nitriding_vendor',''))>200 or length(coalesce(payload->>'nitriding_process_type',''))>200 then raise exception 'Nitriding text exceeds its allowed length'; end if;
  foreach key in array array['nitriding_cycle_number','nitriding_temperature_c','nitriding_duration_hours','case_depth_mm','white_layer_thickness_mm','surface_hardness','core_hardness','tons_since_last_nitriding','runs_since_last_nitriding'] loop
    if payload->>key is not null then
      if jsonb_typeof(payload->key)<>'number' then raise exception 'Nitriding % must be numeric',key; end if;
      value:=(payload->>key)::numeric;
      if value<0 or value::text in ('NaN','Infinity','-Infinity') or (key in ('nitriding_cycle_number','runs_since_last_nitriding') and value<>trunc(value)) then raise exception 'Invalid nitriding %',key; end if;
    end if;
  end loop;
  if coalesce((payload->>'nitriding_cycle_number')::numeric,0)<1 then raise exception 'Cycle number must be a positive integer'; end if;
  perform pg_advisory_xact_lock(hashtextextended(c::text||':fs-nitriding:'||p_request::text,0));
  select * into prior from private.fs_nitriding_requests where company_id=c and request_id=p_request;
  if found then
    if prior.payload_hash<>md5(jsonb_build_object('die',p_die,'payload',payload)::text) then raise exception 'This retry key was used for different nitriding details'; end if;
    return prior.record_id;
  end if;
  perform 1 from public.dies where company_id=c and id=p_die for update;
  if not found then raise exception 'Die not found for this company'; end if;
  result:=private.insert_jsonb_row('public.die_nitriding_history'::regclass,payload||jsonb_build_object('company_id',c,'die_id',p_die,'created_by',auth.uid()));
  insert into private.fs_nitriding_requests values(c,p_request,md5(jsonb_build_object('die',p_die,'payload',payload)::text),result);
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(c,auth.uid(),'die_nitriding_recorded','die',p_die,jsonb_build_object('nitriding_id',result,'request_id',p_request,'details',payload));
  return result;
end $$;
revoke all on function public.record_die_nitriding_atomic(uuid,uuid,jsonb) from public,anon;
grant execute on function public.record_die_nitriding_atomic(uuid,uuid,jsonb) to authenticated;
revoke insert,update,delete on public.die_nitriding_history from public,anon,authenticated;
create unique index fs_nitriding_company_id_key on public.die_nitriding_history(company_id,id);
alter table public.die_nitriding_history add constraint fs_nitriding_die_company_fk foreign key(company_id,die_id) references public.dies(company_id,id) on delete restrict not valid;
do $$ begin
  if not exists(select 1 from public.die_nitriding_history n where not exists(select 1 from public.dies d where (d.company_id,d.id)=(n.company_id,n.die_id))) then
    alter table public.die_nitriding_history validate constraint fs_nitriding_die_company_fk;
  end if;
end $$;
commit;
