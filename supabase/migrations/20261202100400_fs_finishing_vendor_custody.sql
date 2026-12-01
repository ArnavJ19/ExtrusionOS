begin;
set local lock_timeout = '5s';

create unique index if not exists fs_finishing_job_company_key on public.finishing_jobs(company_id,id);
create unique index if not exists fs_finishing_vendor_company_key on public.vendors(company_id,id);
create table private.fs_vendor_job_work_policy (
  company_id uuid primary key references public.companies(id),
  return_days integer not null check (return_days between 1 and 2000),
  warning_days integer not null check (warning_days between 1 and return_days),
  evidence text not null check (length(evidence) between 8 and 240),
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (company_id,recorded_by) references public.app_users(company_id,id)
);
create table private.fs_finishing_custody_events (
  company_id uuid not null,
  finishing_id uuid not null,
  vendor_id uuid not null,
  phase text not null check (phase in ('sent_to_vendor','received','rejected','completed')),
  document_number text not null,
  movement_date date not null,
  sent_kg numeric not null check (sent_kg >= 0),
  good_kg numeric check (good_kg >= 0),
  rejected_kg numeric check (rejected_kg >= 0),
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (company_id,finishing_id,phase),
  foreign key (company_id,finishing_id) references public.finishing_jobs(company_id,id),
  foreign key (company_id,vendor_id) references public.vendors(company_id,id)
);
create index fs_finishing_custody_vendor on private.fs_finishing_custody_events(company_id,vendor_id,movement_date);
alter table private.fs_vendor_job_work_policy enable row level security;
alter table private.fs_finishing_custody_events enable row level security;
revoke all on private.fs_vendor_job_work_policy,private.fs_finishing_custody_events from public,anon,authenticated,service_role;

insert into private.fs_finishing_custody_events(company_id,finishing_id,vendor_id,phase,document_number,movement_date,sent_kg)
select f.company_id,f.id,f.vendor_id,'sent_to_vendor','JW-' || upper(replace(f.id::text,'-','')),f.sent_date,f.input_weight_kg
from public.finishing_jobs f join public.vendors v on (v.company_id,v.id) = (f.company_id,f.vendor_id)
where f.sent_date is not null and f.input_weight_kg >= 0 and f.status not in ('planned','not_required');
insert into private.fs_finishing_custody_events(company_id,finishing_id,vendor_id,phase,document_number,movement_date,sent_kg,good_kg,rejected_kg)
select f.company_id,f.id,e.vendor_id,f.status,e.document_number,f.received_date,e.sent_kg,f.output_weight_kg,f.rejection_weight_kg
from public.finishing_jobs f join private.fs_finishing_custody_events e on (e.company_id,e.finishing_id) = (f.company_id,f.id)
where f.status in ('received','rejected','completed') and f.received_date is not null
  and coalesce(f.output_weight_kg,0) >= 0 and coalesce(f.rejection_weight_kg,0) >= 0;

create function private.fs_capture_vendor_custody() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare issued private.fs_finishing_custody_events;
begin
  select * into issued from private.fs_finishing_custody_events
    where (company_id,finishing_id,phase) = (new.company_id,new.id,'sent_to_vendor');
  if issued.finishing_id is not null and (new.vendor_id,new.sent_date,new.input_weight_kg)
    is distinct from (issued.vendor_id,issued.movement_date,issued.sent_kg) then
    raise exception 'Vendor, send date and weighed quantity are fixed after challan issue' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and old.status = new.status then return null; end if;
  if new.status = 'sent_to_vendor' and new.vendor_id is not null then
    if new.sent_date is null or coalesce(new.input_weight_kg,0) <= 0 then
      raise exception 'Record the sent date and weighed material before issuing the challan' using errcode = '23514';
    end if;
    insert into private.fs_finishing_custody_events(company_id,finishing_id,vendor_id,phase,document_number,movement_date,sent_kg)
      values(new.company_id,new.id,new.vendor_id,new.status,'JW-' || upper(replace(new.id::text,'-','')),new.sent_date,new.input_weight_kg)
      on conflict do nothing;
  elsif issued.finishing_id is not null and new.status in ('received','rejected','completed') and new.received_date is not null then
    insert into private.fs_finishing_custody_events(company_id,finishing_id,vendor_id,phase,document_number,movement_date,sent_kg,good_kg,rejected_kg)
      values(new.company_id,new.id,issued.vendor_id,new.status,issued.document_number,new.received_date,
        issued.sent_kg,new.output_weight_kg,new.rejection_weight_kg) on conflict do nothing;
  end if;
  return null;
end;
$$;
create trigger fs_capture_vendor_custody after insert or update on public.finishing_jobs
for each row execute function private.fs_capture_vendor_custody();

create view private.fs_vendor_custody_rows as
select f.company_id,f.id,f.production_job_id,f.order_id,f.finishing_type,f.status,v.id vendor_id,v.vendor_name,
  e.document_number,e.movement_date sent_on,r.movement_date returned_on,e.sent_kg,
  coalesce(r.good_kg,0) good_kg,coalesce(r.rejected_kg,0) rejected_kg,
  case when r.movement_date is not null then round(coalesce(r.good_kg,0) + coalesce(r.rejected_kg,0) - e.sent_kg,3) end change_kg,
  m.coating_gain_kg recorded_change_kg,
  greatest(0,round(e.sent_kg - coalesce(r.good_kg,0) - coalesce(r.rejected_kg,0) + coalesce(m.coating_gain_kg,0),3)) outstanding_kg,
  greatest(0,coalesce(r.movement_date,private.business_today()) - e.movement_date) age_days,
  e.movement_date + policy.return_days due_on,policy.warning_days,
  f.color_code,f.shade_name,shade.accepted shade_accepted,shade.checked shade_checked
from private.fs_finishing_custody_events e
join public.finishing_jobs f on (f.company_id,f.id) = (e.company_id,e.finishing_id)
join public.vendors v on (v.company_id,v.id) = (e.company_id,e.vendor_id)
left join private.fs_vendor_job_work_policy policy on policy.company_id = e.company_id
left join public.metal_finishing_adjustments m on (m.company_id,m.finishing_id) = (e.company_id,e.finishing_id)
left join lateral (
  select p.* from private.fs_finishing_custody_events p
  where (p.company_id,p.finishing_id) = (e.company_id,e.finishing_id) and p.phase <> 'sent_to_vendor'
  order by (p.phase = f.status) desc,p.recorded_at desc,p.phase limit 1
) r on true
left join lateral (
  select count(*) filter (where d.decision = 'match') accepted,count(*) checked
  from public.shade_decisions d where (d.company_id,d.finishing_job_id,d.status) = (e.company_id,e.finishing_id,'active')
) shade on true
where e.phase = 'sent_to_vendor';

create function public.set_finishing_return_policy(p_days integer,p_warning integer,p_evidence text) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin']);
begin
  if p_days is null or p_warning is null or p_days not between 1 and 2000 or p_warning not between 1 and p_days
    or length(btrim(coalesce(p_evidence,''))) not between 8 and 240 then
    raise exception 'Enter the approved return window, warning days and supporting reference' using errcode = '22023';
  end if;
  insert into private.fs_vendor_job_work_policy(company_id,return_days,warning_days,evidence,recorded_by)
  values(c,p_days,p_warning,btrim(p_evidence),auth.uid()) on conflict (company_id) do update
    set return_days=excluded.return_days,warning_days=excluded.warning_days,evidence=excluded.evidence,
      recorded_by=excluded.recorded_by,recorded_at=clock_timestamp();
end;
$$;

create function public.get_finishing_vendor_custody(p_id uuid default null,p_page integer default 1,p_search text default '')
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager','production_manager','inventory_manager','dispatch_manager','accounts','production']);
declare result jsonb;
begin
  if p_page not between 1 and 10000 or length(p_search) > 120 then raise exception 'Invalid custody page' using errcode = '22023'; end if;
  if p_id is not null then
    select to_jsonb(r) - 'company_id' into result from private.fs_vendor_custody_rows r where (r.company_id,r.id) = (c,p_id);
    return result;
  end if;
  with rows as materialized (
    select * from private.fs_vendor_custody_rows where company_id = c
      and (p_search = '' or strpos(lower(concat_ws(' ',vendor_name,document_number,color_code,shade_name)),lower(p_search)) > 0)
  ), page as (
    select * from rows order by (outstanding_kg > 0) desc,sent_on,id limit 10 offset (p_page-1)*10
  ), vendors as (
    select vendor_name,count(*) jobs,round(avg(age_days) filter (where returned_on is not null),1) turnaround_days,
      round(100 * sum(rejected_kg)/nullif(sum(good_kg+rejected_kg),0),1) rejection_percent,
      round(100 * sum(shade_accepted)/nullif(sum(shade_checked),0),1) shade_percent
    from rows group by vendor_id,vendor_name order by count(*) desc,vendor_name limit 10
  )
  select jsonb_build_object('total',(select count(*) from rows),
    'rows',coalesce((select jsonb_agg(to_jsonb(p) - 'company_id' order by (outstanding_kg > 0) desc,sent_on,id) from page p),'[]'),
    'vendors',coalesce((select jsonb_agg(to_jsonb(v) order by jobs desc,vendor_name) from vendors v),'[]'),
    'today',private.business_today(),
    'policy',(select jsonb_build_object('return_days',return_days,'warning_days',warning_days,'evidence',evidence)
      from private.fs_vendor_job_work_policy where company_id = c)) into result;
  return result;
end;
$$;

create function private.fs_vendor_custody_alerts(p_company uuid) returns integer
language plpgsql set search_path = pg_catalog as $$
declare added integer;
begin
  insert into public.notifications(company_id,recipient_user_id,notification_type,severity,title,body,action_link,condition_key)
  select p_company,u.id,'job_work_return','warning','Vendor job-work return is due',
    r.vendor_name || ' still holds ' || r.outstanding_kg || ' kg under ' || r.document_number,
    '/production/finishing/' || r.id,'job-work-return:' || r.id || ':' || r.due_on || ':' || u.id
  from private.fs_vendor_custody_rows r join public.app_users u on u.company_id = r.company_id
    and u.role in ('owner','admin','factory_manager') and u.is_active and u.dealer_id is null
  where r.company_id = p_company and r.outstanding_kg > 0 and r.due_on - r.warning_days <= private.business_today()
  and not exists (select 1 from public.notifications n where n.company_id = p_company
    and n.condition_key = 'job-work-return:' || r.id || ':' || r.due_on || ':' || u.id);
  get diagnostics added = row_count;
  return added;
end;
$$;

alter function private.ap_job_execute(uuid,text,uuid) rename to ap_job_execute_before_vendor_custody;
create function private.ap_job_execute(p_company uuid,p_job text,p_run uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare result jsonb := private.ap_job_execute_before_vendor_custody(p_company,p_job,p_run);
begin
  if p_job = 'stock.reconcile' then
    result := jsonb_set(result,'{details}',coalesce(result->'details','{}') ||
      jsonb_build_object('vendor_return_alerts',private.fs_vendor_custody_alerts(p_company)));
  end if;
  return result;
end;
$$;

revoke all on private.fs_vendor_custody_rows from public,anon,authenticated,service_role;
revoke all on function private.fs_capture_vendor_custody(),private.fs_vendor_custody_alerts(uuid),private.ap_job_execute(uuid,text,uuid),
  public.set_finishing_return_policy(integer,integer,text),public.get_finishing_vendor_custody(uuid,integer,text)
from public,anon,authenticated,service_role;
grant execute on function public.set_finishing_return_policy(integer,integer,text),public.get_finishing_vendor_custody(uuid,integer,text) to authenticated;
commit;
