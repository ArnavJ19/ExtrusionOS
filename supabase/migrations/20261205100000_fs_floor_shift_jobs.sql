begin;

create function private.floor_shift_jobs(p_company uuid, p_actor uuid, p_at timestamptz)
returns jsonb
language sql stable
set search_path = pg_catalog
as $$
  with shift_window as materialized (
    select * from private.business_shift(p_company, p_at)
  ), assignments as (
    select s.production_job_id as job_id, s.machine_id, min(s.planned_start_at) as starts_at
    from public.production_plan_slots s
    cross join shift_window w
    where s.company_id = p_company and s.status in ('scheduled', 'released')
      and s.planned_start_at < w.ends_at
      and (s.planned_end_at > w.starts_at or (s.planned_end_at is null and s.planned_start_at >= w.starts_at))
    group by s.production_job_id, s.machine_id

    union all

    select j.id, j.machine_id, w.starts_at
    from public.production_jobs j
    cross join shift_window w
    where j.company_id = p_company and j.planned_date = w.shift_date and j.machine_id is not null
      and lower(btrim(j.shift)) = lower(btrim(w.code))
      and not exists (
        select 1 from public.production_plan_slots s
        where s.company_id = p_company and s.production_job_id = j.id and s.status in ('scheduled', 'released')
      )
  ), limited_jobs as (
    select a.starts_at, j.id, j.job_number, j.status, m.id as machine_id, m.machine_name
    from assignments a
    join public.production_jobs j on (j.company_id, j.id) = (p_company, a.job_id)
    join public.machines m on (m.company_id, m.id) = (p_company, a.machine_id)
    where j.status in ('planned', 'ready', 'released', 'in_progress', 'on_hold')
      and m.is_active and m.machine_type = 'extrusion_press'
    order by a.starts_at, j.job_number, j.id, m.id
    limit 101
  ), numbered_jobs as (
    select *, row_number() over (order by starts_at, job_number, id, machine_id) as position
    from limited_jobs
  )
  select jsonb_build_object(
    'company_id', p_company, 'user_id', p_actor, 'fetched_at', p_at,
    'shift', (select to_jsonb(w) from shift_window w),
    'truncated', count(*) > 100,
    'jobs', coalesce(jsonb_agg(to_jsonb(j) - 'position' - 'starts_at' order by j.position) filter (where j.position <= 100), '[]'::jsonb)
  )
  from numbered_jobs j;
$$;
revoke all on function private.floor_shift_jobs(uuid, uuid, timestamptz) from public, anon, authenticated;

create function public.get_floor_shift_jobs()
returns jsonb
language sql stable security definer
set search_path = pg_catalog
as $$
  select private.floor_shift_jobs(
    private.commercial_actor(array['owner','admin','production_manager','production','factory_manager']),
    auth.uid(), now()
  );
$$;
revoke all on function public.get_floor_shift_jobs() from public, anon, authenticated;
grant execute on function public.get_floor_shift_jobs() to authenticated;

commit;
