begin;
set local lock_timeout='5s';

-- Each extrusion press takes one billet size (Omalco: 1450 t takes 6 inch, 750 t takes 5 inch). Until now the billet size
-- lived only on the profile and die, so a job could not move to the other press: 6 inch work was refused on the smaller
-- press, and 5 inch work on the larger press was checked against the wrong billet stock.
-- The size now follows the press. A press with no size recorded behaves exactly as before.
alter table public.machines add column if not exists billet_diameter_inch numeric(5,2)
  constraint machines_billet_diameter_inch_check check (billet_diameter_inch is null or billet_diameter_inch between 2 and 20);
comment on column public.machines.billet_diameter_inch is 'Billet size an extrusion press takes, in inches.';

create function private.press_billet_inch(p_company uuid, p_machine uuid) returns numeric
language sql stable security definer set search_path=public,private as $$
  select m.billet_diameter_inch from public.machines m
  where m.company_id = p_company and m.id = p_machine and m.machine_type = 'extrusion_press'
$$;

-- The billet size of the press this order's profile is scheduled on. Null when it is not scheduled, or is on presses of
-- different sizes; the order, die or profile then decides as before.
create function private.order_press_billet_inch(p_company uuid, p_order uuid, p_profile uuid) returns numeric
language sql stable security definer set search_path=public,private as $$
  select case when count(distinct m.billet_diameter_inch) = 1 then min(m.billet_diameter_inch) end
  from public.production_jobs j
  join public.production_plan_slots s on s.company_id = j.company_id and s.production_job_id = j.id and s.status in ('scheduled','released')
  join public.machines m on m.company_id = s.company_id and m.id = s.machine_id
  where j.company_id = p_company and j.order_id = p_order and j.profile_id = p_profile and j.status <> 'cancelled'
    and m.billet_diameter_inch is not null
$$;

create or replace function private.fs_press_billet_spec(p_company uuid, p_profile uuid, p_die uuid, p_order uuid)
returns table(alloy text, diameter numeric, prep_conflict boolean)
language sql stable security definer set search_path=public,private as $$
  select upper(nullif(btrim(coalesce(requirement.alloy,p.alloy)),'')),
    coalesce(press.inch, d.billet_diameter_required_inch, requirement.billet_diameter_inch, p.billet_diameter_required_inch),
    coalesce(press.inch, requirement.billet_diameter_inch) is not null and d.billet_diameter_required_inch is not null
      and coalesce(press.inch, requirement.billet_diameter_inch) <> d.billet_diameter_required_inch
  from public.aluminium_profiles p left join public.dies d on d.company_id = p_company and d.id = p_die
  left join lateral (select r.alloy, r.billet_diameter_inch from public.order_billet_requirements r
    where r.company_id = p_company and r.order_id = p_order and r.profile_id = p_profile and r.status <> 'cancelled'
    order by r.id limit 1) requirement on true
  cross join lateral (select private.order_press_billet_inch(p_company,p_order,p_profile) inch) press
  where p.company_id = p_company and p.id = p_profile
$$;

-- The same question for one press being considered. Billets of another size already held for the work are a conflict.
create function private.fs_press_billet_spec(p_company uuid, p_profile uuid, p_die uuid, p_order uuid, p_machine uuid)
returns table(alloy text, diameter numeric, prep_conflict boolean)
language sql stable security definer set search_path=public,private as $$
  select b.alloy, coalesce(press.inch, b.diameter),
    case when press.inch is null then b.prep_conflict
      else exists (select 1 from public.dies d where d.company_id = p_company and d.id = p_die
          and d.billet_diameter_required_inch is not null and d.billet_diameter_required_inch <> press.inch)
        or exists (select 1 from public.foundry_billets f join public.order_billet_requirements r
            on r.company_id = f.company_id and r.id = f.allocation_requirement_id
          where r.company_id = p_company and r.order_id = p_order and r.profile_id = p_profile and f.status in ('allocated','issued')
            and abs(f.billet_diameter_mm - press.inch * 25.4) > 1) end
  from private.fs_press_billet_spec(p_company,p_profile,p_die,p_order) b
  cross join lateral (select private.press_billet_inch(p_company,p_machine) inch) press
$$;

revoke all on function private.press_billet_inch(uuid,uuid), private.order_press_billet_inch(uuid,uuid,uuid),
  private.fs_press_billet_spec(uuid,uuid,uuid,uuid), private.fs_press_billet_spec(uuid,uuid,uuid,uuid,uuid)
  from public,anon,authenticated,service_role;

-- Point the existing planning, stock and billet checks at the press being used.
do $migration$
declare
  edits constant jsonb:=jsonb_build_array(
    jsonb_build_array('private.fs_press_slot_guard()',1,
      $a$private.fs_press_billet_spec(new.company_id,j.profile_id,j.die_id,j.order_id)$a$,
      $a$private.fs_press_billet_spec(new.company_id,j.profile_id,j.die_id,j.order_id,new.machine_id)$a$),
    jsonb_build_array('private.fs_press_slot_guard()',1,
      $a$  if not private.fs_press_fits(new.company_id,j.profile_id,new.machine_id,b.diameter) or b.prep_conflict$a$,
      $a$  if b.prep_conflict and private.press_billet_inch(new.company_id,new.machine_id) is not null then
    raise exception 'This press takes % inch billets, but the die or the billets already held for this job are another size. Release those billets or choose the other press.',
      trim_scale(private.press_billet_inch(new.company_id,new.machine_id)) using errcode = '23514';
  end if;
  if not private.fs_press_fits(new.company_id,j.profile_id,new.machine_id,b.diameter) or b.prep_conflict$a$),
    jsonb_build_array('private.fs_press_suggest(uuid,uuid,uuid,date)',1,
      $a$private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,j.order_id)$a$,
      $a$private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,j.order_id,p_machine)$a$),
    jsonb_build_array('private.fs_press_alternative(uuid,uuid,date)',1,
      $a$private.fs_press_billet_spec(p_company,j.profile_id,d.id,j.order_id)$a$,
      $a$private.fs_press_billet_spec(p_company,j.profile_id,d.id,j.order_id,m.id)$a$),
    jsonb_build_array('private.fs4_promise_estimate(uuid,uuid,numeric,text)',1,
      $a$private.fs_press_billet_spec(p_company,p_profile,d.id,null)$a$,
      $a$private.fs_press_billet_spec(p_company,p_profile,d.id,null,r.machine_id)$a$),
    jsonb_build_array('private.ap6_plan_build(uuid,date,uuid,uuid)',1,
      $a$    select * into v_billet from private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,v_job.order_id);
$a$, $a$$a$),
    jsonb_build_array('private.ap6_plan_build(uuid,date,uuid,uuid)',1,
      $a$from pg_temp.ap6_windows x
      where private.fs_press_fits(p_company,j.profile_id,x.machine_id,v_billet.diameter) and not coalesce(v_billet.prep_conflict,false)$a$,
      $a$from pg_temp.ap6_windows x
      cross join lateral private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,v_job.order_id,x.machine_id) bs
      where private.fs_press_fits(p_company,j.profile_id,x.machine_id,bs.diameter) and not coalesce(bs.prep_conflict,false)$a$),
    jsonb_build_array('private.ap6_plan_build(uuid,date,uuid,uuid)',1,
      $a$ x.shift loop
$a$, $a$ x.shift loop
      select * into v_billet from private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,v_job.order_id,w.machine_id);
$a$),
    jsonb_build_array('private.ap6_plan_build(uuid,date,uuid,uuid)',1,
      $a$private.fs_press_billet_spec(p_company,pj.profile_id,pj.die_id,pj.order_id) lb$a$,
      $a$private.fs_press_billet_spec(p_company,pj.profile_id,pj.die_id,pj.order_id,l.machine_id) lb$a$),
    jsonb_build_array('private.ap6_billet_inputs(uuid,uuid)',1,
      $a$'billet_diameter_mm', coalesce(p.billet_diameter_mm,$a$,
      $a$'billet_diameter_mm', coalesce(private.press_billet_inch(p_company, j.machine_id) * 25.4, p.billet_diameter_mm,$a$),
    jsonb_build_array('private.ap2_job_geometry(uuid)',1,
      $a$nullif(coalesce(nullif(p.billet_diameter_mm, 0),$a$,
      $a$nullif(coalesce(private.press_billet_inch(j.company_id, j.machine_id) * 25.4, nullif(p.billet_diameter_mm, 0),$a$),
    jsonb_build_array('private.ap10_cut_inputs(uuid,uuid,uuid[],uuid)',1,
      $a$'billet_diameter_mm', d.dia,$a$,
      $a$'billet_diameter_mm', coalesce(private.press_billet_inch(p_company, v_machine) * 25.4, d.dia),$a$),
    jsonb_build_array('private.save_production_job_atomic(uuid,jsonb,uuid[])',1,
      $a$      where id = v_profile_id and company_id = v_company_id;
$a$, $a$      where id = v_profile_id and company_id = v_company_id;
      v_req_diameter := coalesce(private.order_press_billet_inch(v_company_id, v_order_id, v_profile_id), v_req_diameter);
$a$),
    jsonb_build_array('public.rebuild_order_billet_requirements(uuid)',3,
      $a$coalesce(v_order.billet_diameter_required_inch, d.$a$,
      $a$coalesce(private.order_press_billet_inch(v_order.company_id, v_order.id, p.id), v_order.billet_diameter_required_inch, d.$a$),
    jsonb_build_array('private.rebuild_direct_order_billet_requirements_before_counter(uuid)',1,
      $a$material.billet_diameter_inch diameter,$a$,
      $a$coalesce(private.order_press_billet_inch(v_order.company_id,v_order.id,material.profile_id),material.billet_diameter_inch) diameter,$a$),
    jsonb_build_array('public.validate_order_billet_requirement_material()',1,
      $a$v_expected_diameter := coalesce(v_order.$a$,
      $a$v_expected_diameter := coalesce(private.order_press_billet_inch(new.company_id, new.order_id, new.profile_id), v_order.$a$));
  e jsonb; body text; found_count integer;
begin
  for e in select value from jsonb_array_elements(edits) loop
    body:=replace(pg_get_functiondef((e->>0)::regprocedure),E'\r','');
    found_count:=(length(body)-length(replace(body,e->>2,'')))/length(e->>2);
    if found_count<>(e->>1)::integer then raise exception 'Unexpected version of %: % matches',e->>0,found_count; end if;
    execute replace(body,e->>2,e->>3);
  end loop;
end;
$migration$;

-- When work is scheduled, moved or taken off a press, the order's billet requirement follows the press's size.
create function private.press_slot_sync_billets() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare w record;
begin
  for w in
    select distinct j.order_id, r.billet_diameter_inch held,
      coalesce(private.order_press_billet_inch(j.company_id,j.order_id,j.profile_id), o.billet_diameter_required_inch,
        d.billet_diameter_required_inch, p.billet_diameter_required_inch) wanted
    from public.production_jobs j
    join public.orders o on o.company_id = j.company_id and o.id = j.order_id
    join public.aluminium_profiles p on p.company_id = j.company_id and p.id = j.profile_id
    left join public.dies d on d.company_id = j.company_id and d.id = o.production_die_id
    join public.order_billet_requirements r on r.company_id = j.company_id and r.order_id = j.order_id and r.profile_id = j.profile_id and r.status <> 'cancelled'
    where j.company_id = new.company_id and j.id = new.production_job_id
      and not exists (select 1 from public.foundry_billets f where f.company_id = r.company_id and f.allocation_requirement_id = r.id
        and f.status in ('allocated','issued','consumed'))
  loop
    if w.wanted is not null and w.held is distinct from w.wanted then
      perform public.rebuild_order_billet_requirements(w.order_id);
      exit;
    end if;
  end loop;
  return null;
end;
$$;
revoke all on function private.press_slot_sync_billets() from public,anon,authenticated,service_role;
create trigger press_slot_sync_billets after insert or update of status, machine_id on public.production_plan_slots
  for each row execute function private.press_slot_sync_billets();
commit;
