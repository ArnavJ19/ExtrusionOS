begin;
set local lock_timeout = '5s';

create table private.maintenance_failure_category_requests (
  company_id uuid not null references public.companies(id),
  request_id uuid not null,
  category text not null check (category in ('mechanical','electrical','hydraulic','unspecified')),
  primary key (company_id,request_id)
);
alter table private.maintenance_failure_category_requests enable row level security;
revoke all on private.maintenance_failure_category_requests from public,anon,authenticated,service_role;

-- The established command owns request idempotency, bill validation and spare
-- posting. Record the press category in the same transaction without replacing it.
create function public.save_maintenance_breakdown_category(p_request uuid,p_payload jsonb,p_category text)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare company uuid:=private.require_maintenance_writer();
  previous private.maintenance_save_requests; category_record text; existing_category text; result uuid; had_previous boolean;
begin
  if p_request is null or p_category is null or p_category not in ('mechanical','electrical','hydraulic','unspecified') then
    raise exception 'Select a valid breakdown category' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtext(company::text),hashtext(p_request::text));
  select * into previous from private.maintenance_save_requests where company_id=company and request_id=p_request;
  had_previous:=found;
  select category into category_record from private.maintenance_failure_category_requests
    where company_id=company and request_id=p_request;
  if found and category_record is distinct from p_category then
    raise exception 'This maintenance request was already used with a different category' using errcode='23514';
  end if;
  if had_previous and category_record is null and previous.kind='breakdown' then
    select failure_category into existing_category from public.breakdown_logs where company_id=company and id=previous.result_id;
    if existing_category is distinct from p_category then
      raise exception 'This maintenance request was already used with a different category' using errcode='23514';
    end if;
  end if;
  result:=public.save_maintenance_record(p_request,'breakdown',p_payload);
  if not had_previous then
    update public.breakdown_logs set failure_category=p_category where company_id=company and id=result;
  end if;
  insert into private.maintenance_failure_category_requests(company_id,request_id,category)
    values(company,p_request,p_category) on conflict(company_id,request_id) do nothing;
  return result;
end $$;
revoke all on function public.save_maintenance_breakdown_category(uuid,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function public.save_maintenance_breakdown_category(uuid,jsonb,text) to authenticated;

create function public.set_maintenance_spare_minimum(p_part uuid,p_minimum numeric,p_critical boolean)
returns uuid language plpgsql security definer set search_path=pg_catalog as $$
declare company uuid:=private.require_maintenance_writer(); result uuid;
begin
  if p_part is null or p_minimum is null or p_critical is null or p_minimum<0
    or p_minimum>999999999.999 or p_minimum<>round(p_minimum,3)
    or p_minimum::text in ('NaN','Infinity','-Infinity') then
    raise exception 'Enter a valid spare minimum with at most three decimal places' using errcode='22023';
  end if;
  update public.maintenance_spare_parts set reorder_level=p_minimum,is_critical=p_critical,updated_at=clock_timestamp()
    where company_id=company and id=p_part and is_active returning id into result;
  if result is null then raise exception 'This active spare is unavailable in your company' using errcode='23514'; end if;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
    values(company,auth.uid(),'maintenance_spare_minimum_updated','maintenance_spare_part',result,
      jsonb_build_object('reorder_level',p_minimum,'is_critical',p_critical));
  return result;
end $$;
revoke all on function public.set_maintenance_spare_minimum(uuid,numeric,boolean) from public,anon,authenticated,service_role;
grant execute on function public.set_maintenance_spare_minimum(uuid,numeric,boolean) to authenticated;
commit;
