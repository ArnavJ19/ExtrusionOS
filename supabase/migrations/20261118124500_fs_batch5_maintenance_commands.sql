begin;
set local lock_timeout = '5s';

create table private.maintenance_save_requests (
  company_id uuid not null references public.companies(id) on delete restrict,
  request_id uuid not null,
  actor_id uuid not null references public.app_users(id) on delete restrict,
  kind text not null,
  payload_hash text not null,
  result_id uuid not null,
  primary key (company_id, request_id)
);
revoke all on private.maintenance_save_requests from public, anon, authenticated;

create function private.require_maintenance_writer() returns uuid
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
begin
  if company is null or coalesce(private.get_current_user_role(), '') not in ('owner', 'admin', 'production_manager') then
    raise exception 'Permission denied to write maintenance records' using errcode = '42501';
  end if;
  return company;
end $$;
revoke all on function private.require_maintenance_writer() from public, anon, authenticated;

update storage.buckets
set file_size_limit = case when file_size_limit is null then 10485760 else least(file_size_limit, 10485760) end,
    allowed_mime_types = case when allowed_mime_types is null then array['application/pdf','image/png','image/jpeg','image/webp']
      else array(select unnest(allowed_mime_types) intersect select unnest(array['application/pdf','image/png','image/jpeg','image/webp'])) end
where id = 'maintenance-bills';

create function public.save_maintenance_record(p_request uuid, p_kind text, p_payload jsonb) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.require_maintenance_writer();
  actor uuid := auth.uid();
  actor_name text;
  prior private.maintenance_save_requests;
  request_hash text;
  machine public.machines;
  part public.maintenance_spare_parts;
  result uuid;
  machine_type text;
  cost numeric;
  quantity numeric;
  spare_id uuid;
  bill text;
  attachment text;
  issue text;
  due_date date;
begin
  if p_request is null or p_kind is null or p_kind not in ('schedule','breakdown')
      or jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text) > 20000 then
    raise exception 'Invalid maintenance request' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_object_keys(p_payload) as key
    where key <> all (case p_kind when 'schedule' then
      array['machine_id','machine_type','maintenance_type','description','frequency','due_date','assigned_to']
      else array['machine_id','machine_type','issue','root_cause','action_taken','cost','vendor','bill_number','bill_path','spare_id','spare_quantity'] end)
  ) or exists (
    select 1 from jsonb_each(p_payload) as field(key, value)
    where case when key in ('cost', 'spare_quantity') then jsonb_typeof(value) not in ('number','null')
      else jsonb_typeof(value) not in ('string','null') or length(value #>> '{}') > 4000 end
  ) then
    raise exception 'Invalid maintenance fields' using errcode = '22023';
  end if;

  request_hash := encode(extensions.digest(convert_to(p_payload::text,'UTF8'),'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtext(company::text), hashtext(p_request::text));
  select * into prior from private.maintenance_save_requests where company_id=company and request_id=p_request;
  if found then
    if prior.actor_id <> actor or prior.kind <> p_kind or prior.payload_hash <> request_hash then
      raise exception 'This maintenance request was already used with different details' using errcode = '23514';
    end if;
    return prior.result_id;
  end if;

  select * into machine from public.machines where company_id=company and id=(p_payload->>'machine_id')::uuid;
  if not found then raise exception 'Select a machine of this company' using errcode = '23514'; end if;
  machine_type := private.maintenance_machine_type(machine.id, p_payload->>'machine_type');
  if p_kind = 'schedule' then
    if coalesce(p_payload->>'due_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Enter a maintenance due date' using errcode = '22023';
    end if;
    due_date := (p_payload->>'due_date')::date;
    insert into public.maintenance_schedules (company_id,machine_ref_id,machine_id,machine_type,
      maintenance_type,description,frequency_type,next_due_date,assigned_to)
    values (company,machine.id,coalesce(machine.machine_code,machine.machine_name),machine_type,
      p_payload->>'maintenance_type',nullif(btrim(p_payload->>'description'),''),
      p_payload->>'frequency',due_date,nullif(btrim(p_payload->>'assigned_to'),''))
    returning id into result;
  else
    issue := nullif(btrim(p_payload->>'issue'),'');
    cost := coalesce((p_payload->>'cost')::numeric,0);
    bill := nullif(btrim(p_payload->>'bill_number'),'');
    attachment := nullif(p_payload->>'bill_path','');
    spare_id := (p_payload->>'spare_id')::uuid;
    quantity := coalesce((p_payload->>'spare_quantity')::numeric,0);
    if issue is null or cost < 0 or round(cost,2) > 9999999999.99 or quantity < 0 or quantity > 999999999.999
      or quantity <> round(quantity,3) or (spare_id is null) <> (quantity = 0) then
      raise exception 'Enter an issue, valid charge, and spare quantity of at most three decimal places' using errcode = '22023';
    end if;
    cost := round(cost,2);
    if cost > 0 and bill is null and attachment is null then
      raise exception 'Enter a bill number or upload the repair bill when a charge is logged' using errcode = '23514';
    end if;
    if attachment is not null and (
      attachment !~ ('^' || company::text || '/breakdowns/' || p_request::text || '-[a-zA-Z0-9._-]{1,140}$')
      or not exists (select 1 from storage.objects o where o.bucket_id='maintenance-bills' and o.name=attachment
        and coalesce(to_jsonb(o)->>'owner_id',to_jsonb(o)->>'owner')=actor::text for share)
    ) then
      raise exception 'The bill upload is unavailable. Attach the bill again.' using errcode = '23514';
    end if;
    if spare_id is not null then
      select * into part from public.maintenance_spare_parts where company_id=company and id=spare_id and is_active;
      if not found then raise exception 'Select an active spare part of this company' using errcode = '23514'; end if;
    end if;
    select full_name into actor_name from public.app_users where id=actor and company_id=company;
    insert into public.breakdown_logs (company_id,machine_ref_id,machine_id,machine_type,breakdown_date,start_time,
      issue_description,root_cause,action_taken,spare_parts_used,cost,reported_by,vendor_name,bill_number,bill_storage_bucket,bill_storage_path)
    values (company,machine.id,coalesce(machine.machine_code,machine.machine_name),machine_type,private.business_today(),now(),
      issue,nullif(btrim(p_payload->>'root_cause'),''),nullif(btrim(p_payload->>'action_taken'),''),
      case when spare_id is not null then concat(part.part_name,' x ',quantity) end,cost,actor_name,nullif(btrim(p_payload->>'vendor'),''),
      bill,case when attachment is not null then 'maintenance-bills' end,attachment)
    returning id into result;
    if spare_id is not null then
      insert into public.breakdown_spare_part_usage(company_id,breakdown_id,spare_part_id,quantity_used,notes)
      values (company,result,spare_id,quantity,'Used during breakdown logging');
    end if;
  end if;
  insert into private.maintenance_save_requests(company_id,request_id,actor_id,kind,payload_hash,result_id)
  values (company,p_request,actor,p_kind,request_hash,result);
  return result;
end $$;
revoke all on function public.save_maintenance_record(uuid,text,jsonb) from public, anon;
grant execute on function public.save_maintenance_record(uuid,text,jsonb) to authenticated;

create function public.resolve_maintenance_breakdown(p_id uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.require_maintenance_writer();
  prior_status text;
begin
  select status into prior_status from public.breakdown_logs
  where company_id=company and id=p_id for update;
  if not found then raise exception 'Breakdown not found for this company' using errcode = '23514'; end if;
  if prior_status <> 'resolved' then
    update public.breakdown_logs set status='resolved',
      resolved_by=(select full_name from public.app_users where id=auth.uid() and company_id=company)
    where id=p_id and company_id=company;
  end if;
  return p_id;
end $$;
revoke all on function public.resolve_maintenance_breakdown(uuid) from public, anon;
grant execute on function public.resolve_maintenance_breakdown(uuid) to authenticated;

create function public.reverse_maintenance_spare_usage(p_usage uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.require_maintenance_writer();
  usage public.breakdown_spare_part_usage;
begin
  if private.get_current_user_role() not in ('owner','admin') then
    raise exception 'Only an owner or admin can reverse a maintenance spare issue' using errcode='42501';
  end if;
  if p_reason is null or length(btrim(p_reason)) not between 10 and 2000 then
    raise exception 'Enter a correction reason of 10 to 2000 characters' using errcode='22023';
  end if;
  delete from public.breakdown_spare_part_usage where id=p_usage and company_id=company returning * into usage;
  if not found then
    if exists (select 1 from public.audit_logs where company_id=company and entity_id=p_usage
      and action='maintenance_spare_usage_reversed' and actor_id=auth.uid() and metadata_json->>'reason'=btrim(p_reason)) then
      return p_usage;
    end if;
    raise exception 'Spare usage not found for this company' using errcode='23514';
  end if;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
  values (company,auth.uid(),'maintenance_spare_usage_reversed','breakdown_spare_part_usage',p_usage,
    jsonb_build_object('reason',btrim(p_reason),'breakdown_id',usage.breakdown_id,'spare_part_id',usage.spare_part_id,'quantity',usage.quantity_used));
  return p_usage;
end $$;
revoke all on function public.reverse_maintenance_spare_usage(uuid,text) from public, anon;
grant execute on function public.reverse_maintenance_spare_usage(uuid,text) to authenticated;

revoke insert, update, delete, truncate on public.maintenance_schedules, public.breakdown_logs, public.breakdown_spare_part_usage
  from public, anon, authenticated;

commit;
