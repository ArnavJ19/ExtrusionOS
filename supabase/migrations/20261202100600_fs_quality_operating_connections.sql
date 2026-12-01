begin;
set local lock_timeout = '5s';

create function private.fs_flag_recalled_stock() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  update public.profile_stock_batches b set qc_status = 'on_hold'
  from private.fs_trace_walk(new.company_id,new.source_kind,new.source_id,true,true) r
  where (b.company_id,b.id,r.kind) = (new.company_id,r.id,'stock')
    and b.status in ('available','reserved','in_transit') and b.qc_status in ('released','not_required');
  return null;
end;
$$;
create trigger fs_flag_recalled_stock after insert on public.quality_recalls
for each row execute function private.fs_flag_recalled_stock();

create function public.get_quality_drawing_revision(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager','production_manager','production']);
declare result jsonb;
begin
  select jsonb_build_object('id',r.id,'number',d.drawing_number,'revision',r.revision_label,
    'state',private.drawing_state(c,r.id),'effective_at',event.recorded_at,'approver',u.full_name,
    'storage_bucket',d.storage_bucket,'storage_path',d.storage_path,'sha256',r.file_sha256,
    'orders',coalesce((select jsonb_agg(to_jsonb(q) order by order_number,id) from (
      select o.id,o.order_number from public.orders o
      where o.company_id=c and o.deleted_at is null and o.current_stage not in ('closed','cancelled','delivered')
        and exists (select 1 from public.order_items i where (i.company_id,i.order_id,i.profile_id)=(c,o.id,r.profile_id))
      order by o.order_number,o.id limit 50
    ) q),'[]'),
    'dies',coalesce((select jsonb_agg(to_jsonb(q) order by die_number,id) from (
      select die.id,die.die_number from public.dies die where (die.company_id,die.profile_id)=(c,r.profile_id)
      order by die.die_number,die.id limit 50
    ) q),'[]')) into result
  from public.drawing_revisions r join public.technical_drawings d on (d.company_id,d.id)=(r.company_id,r.drawing_id)
  left join lateral (
    select e.recorded_by,e.recorded_at from public.drawing_revision_events e
    where (e.company_id,e.revision_id,e.event)=(c,r.id,'released')
    order by e.recorded_at desc,e.id desc limit 1
  ) event on true
  left join public.app_users u on (u.company_id,u.id)=(c,event.recorded_by)
  where (r.company_id,r.id)=(c,p_id);
  return result;
end;
$$;

create function private.fs_quality_rework_readings() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare measurements jsonb;
begin
  if new.resolution_id is null or new.status <> 'approved' then return new; end if;
  select o.reinspection into measurements from public.quality_rework_resolutions r
  join public.quality_rework_orders o on (o.company_id,o.inspection_id)=(r.company_id,r.source_inspection_id)
  where (r.company_id,r.id)=(new.company_id,new.resolution_id);
  if measurements is not null then
    new.hardness_webster := nullif(measurements->'readings'->>'hardness_webster','')::numeric;
    new.weight_per_meter_actual := nullif(measurements->'readings'->>'weight_per_meter_actual','')::numeric;
  end if;
  return new;
end;
$$;
create trigger a0_fs_quality_rework_readings before insert on public.quality_inspections
for each row execute function private.fs_quality_rework_readings();

create table private.fs_quality_sample_retests (
  company_id uuid not null,
  requirement_id uuid not null references public.qc_sample_requirements(id),
  reading_id uuid not null references public.qc_sample_results(id),
  observed numeric,
  visual_ok boolean,
  report text not null,
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (company_id,requirement_id,reading_id),
  foreign key (company_id,recorded_by) references public.app_users(company_id,id)
);
alter table private.fs_quality_sample_retests enable row level security;
revoke all on private.fs_quality_sample_retests from public,anon,authenticated,service_role;

create function public.get_failed_sample_readings(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager']);
begin
  return coalesce((select jsonb_agg(jsonb_build_object('id',r.id,'characteristic',i.characteristic,'unit',i.unit,
      'min',i.lower_limit,'max',i.upper_limit,'observed',r.observed) order by i.seq,r.id)
    from public.qc_sample_results r join public.inspection_plan_items i on (i.company_id,i.id)=(r.company_id,r.item_id)
    where (r.company_id,r.requirement_id,r.outcome)=(c,p_id,'fail') and not exists (
      select 1 from private.fs_quality_sample_retests t where (t.company_id,t.requirement_id,t.reading_id)=(c,p_id,r.id))), '[]');
end;
$$;

create function public.record_quality_sample_retest(p_id uuid,p_report text,p_readings jsonb) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare c uuid := private.commercial_actor(array['owner','admin','quality','factory_manager']);
declare reading record;
declare measured numeric;
declare supplied text;
declare verified boolean;
begin
  if length(btrim(coalesce(p_report,''))) not between 8 and 1000 or jsonb_typeof(p_readings) is distinct from 'object' then
    raise exception 'Record the retest report and passing readings' using errcode = '22023';
  end if;
  perform private.fs_quality_movement_lock(c,true);
  perform 1 from public.qc_sample_requirements where (company_id,id,status)=(c,p_id,'recorded') for update;
  if not found then raise exception 'Sample is unavailable for retest' using errcode = '23514'; end if;
  for reading in select r.id,i.unit,i.lower_limit,i.upper_limit
    from public.qc_sample_results r join public.inspection_plan_items i on (i.company_id,i.id)=(r.company_id,r.item_id)
    where (r.company_id,r.requirement_id,r.outcome)=(c,p_id,'fail') and not exists (
      select 1 from private.fs_quality_sample_retests t where (t.company_id,t.requirement_id,t.reading_id)=(c,p_id,r.id))
  loop
    supplied := p_readings->>reading.id::text;
    verified := null;
    measured := null;
    if reading.unit = 'visual' then
      if supplied is distinct from 'true' then raise exception 'The visual retest must pass' using errcode = '23514'; end if;
      verified := true;
    else
      measured := nullif(supplied,'')::numeric;
      if measured is null or measured::text in ('NaN','Infinity','-Infinity')
        or measured < reading.lower_limit or measured > reading.upper_limit then
        raise exception 'The retest reading must be within the approved limits' using errcode = '23514';
      end if;
    end if;
    insert into private.fs_quality_sample_retests values(c,p_id,reading.id,measured,verified,btrim(p_report),auth.uid(),clock_timestamp());
  end loop;
  return p_id;
end;
$$;

create or replace function private.fs_quality_job_hold(p_company uuid, p_job uuid) returns text
language sql stable set search_path = pg_catalog as $$
  select case
    when exists (
      select 1 from private.fs_quality_records q join public.lab_requests l on (l.company_id,l.id) = (q.company_id,q.id)
      where (q.company_id,q.job_id,q.kind,q.outcome) = (p_company,p_job,'laboratory','fail')
      and not exists (select 1 from public.lab_requests retest where retest.company_id=p_company and retest.production_job_id=p_job
        and retest.retest_of=l.id and retest.decision='release')
    ) then 'Laboratory nonconformance or retest remains unresolved'
    when exists (
      select 1 from public.qc_sample_requirements s join public.qc_sample_results r
        on (r.company_id,r.requirement_id) = (s.company_id,s.id)
      where (s.company_id,s.production_job_id,r.outcome) = (p_company,p_job,'fail')
        and not exists (select 1 from private.fs_quality_sample_retests q
          where (q.company_id,q.requirement_id,q.reading_id) = (r.company_id,s.id,r.id))
    ) then 'An in-process measurement failed its inspection plan'
  end
$$;

revoke all on function private.fs_flag_recalled_stock(),private.fs_quality_rework_readings(),public.get_quality_drawing_revision(uuid),
  public.get_failed_sample_readings(uuid),public.record_quality_sample_retest(uuid,text,jsonb)
from public,anon,authenticated,service_role;
grant execute on function public.get_quality_drawing_revision(uuid),public.get_failed_sample_readings(uuid),public.record_quality_sample_retest(uuid,text,jsonb)
to authenticated;
commit;
