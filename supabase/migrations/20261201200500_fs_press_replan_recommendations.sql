begin;
set local lock_timeout = '5s';

create function private.fs_press_alternative(p_company uuid,p_job uuid,p_before date)
returns jsonb language sql stable security definer set search_path = public, private as $$
  with work as (
    select j.*,j job_row,s.id slot_id,s.capacity_kg
    from public.production_jobs j join public.production_plan_slots s on s.company_id = j.company_id and s.production_job_id = j.id
    where j.company_id = p_company and j.id = p_job and j.status in ('planned','ready','on_hold') and s.status = 'scheduled'
  ), candidates as materialized (
    select r.machine_id,m.machine_name,d.id die_id,d.die_number,w.shift,w.starts_at,
      w.starts_at + make_interval(mins=>least(1441,t.minutes)::integer) ends_at
    from work j
    join public.press_recipe_revisions r on r.company_id = j.company_id and r.profile_id = j.profile_id and r.status = 'approved'
    join public.machines m on m.company_id = j.company_id and m.id = r.machine_id
    join public.dies d on d.company_id = j.company_id and d.profile_id = j.profile_id and d.die_status in ('active','approved') and d.deleted_at is null
    cross join lateral private.fs_press_billet_spec(p_company,j.profile_id,d.id,j.order_id) b
    cross join lateral (select ceil(j.capacity_kg * 60 / r.standard_kg_per_hour + r.die_change_minutes) minutes) t
    cross join lateral private.fs_press_free_windows(p_company,m.id,d.id,private.ist_today(),least(p_before,private.ist_today()+13),j.slot_id) w
    where t.minutes <= 1440 and b.alloy is not null and b.diameter is not null and not b.prep_conflict
      and private.fs_press_fits(p_company,j.profile_id,m.id,b.diameter) and j.capacity_kg <= w.kg+0.001
      and w.ends_at-w.starts_at >= make_interval(mins=>least(1441,t.minutes)::integer)
      and private.fs_press_job_billet_need(p_company,j.job_row,b.alloy,b.diameter,j.capacity_kg,r.standard_recovery_percent) <=
        private.fs_press_uncommitted_billet(p_company,b.alloy,b.diameter,j.id)+0.001
  )
  select to_jsonb(x) from candidates x order by x.ends_at,x.machine_id,x.die_id limit 1
$$;
revoke all on function private.fs_press_alternative(uuid,uuid,date) from public,anon,authenticated;

alter function public.fs_promise(text,jsonb) rename to fs_promise_core;
revoke all on function public.fs_promise_core(text,jsonb) from public,anon,authenticated;
alter function public.fs_promise_core(text,jsonb) set schema private;

create function public.fs_promise(p_command text,p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare c record; v_result jsonb; v_group text; v_rows jsonb;
begin
  v_result := private.fs_promise_core(p_command,p_payload);
  if p_command <> 'reflow' then return v_result; end if;
  select * into c from private.ap_ctx(array['owner','admin','sales_manager','sales','factory_manager','production_manager']);
  foreach v_group in array array['breakdowns','dies'] loop
    select coalesce(jsonb_agg(risk.value || jsonb_build_object('work',coalesce((select jsonb_agg(job.value ||
      jsonb_build_object('alternative',case when job.position <= 10
        then private.fs_press_alternative(c.company_id,(job.value ->> 'job_id')::uuid,private.ist_today()+13) end)
      order by job.position) from jsonb_array_elements(risk.value -> 'work') with ordinality job(value,position)),'[]')) order by risk.position),'[]')
      into v_rows from jsonb_array_elements(v_result -> v_group) with ordinality risk(value,position);
    v_result := jsonb_set(v_result,array[v_group],v_rows);
  end loop;
  return v_result;
end
$$;
revoke all on function public.fs_promise(text,jsonb) from public,anon;
grant execute on function public.fs_promise(text,jsonb) to authenticated;

commit;
