-- PR #25 review fixes to Phase 5 APS (20261213900000). Additive: replaces two function bodies by anchor.
--
-- 1. Frozen horizon. A slot moved into 'scheduled' from draft (or any other state) with its start inside the fence
--    escaped the guard, because the update branch only looked at slots that were already scheduled. A planner could
--    create a draft and then schedule it inside the fence without a manager. Scheduling into the fence is now treated
--    as a change. A reschedule request only covers an already scheduled slot, so the refusal says a manager must do it.
-- 2. Scenario die failure / billet shortage. Every matching job had its earliest start pushed to the end of the outage,
--    so work that could run before the outage began was delayed too. The outage is now a blocked interval for the
--    matching jobs: they run before it, pause during it and resume after it.
do $patch$
declare v_def text; v_new text;
begin
  v_def := pg_get_functiondef('private.aps_frozen_guard()'::regprocedure);
  v_new := replace(v_def,
$a$    v_changed := old.status = 'scheduled' and (new.machine_id is distinct from old.machine_id or new.planned_start_at is distinct from old.planned_start_at
      or new.planned_end_at is distinct from old.planned_end_at or new.status in ('draft', 'cancelled'));
    v_in_fence := old.status = 'scheduled' and (old.planned_start_at < v_until or new.planned_start_at < v_until);$a$,
$a$    v_changed := (old.status = 'scheduled' and (new.machine_id is distinct from old.machine_id or new.planned_start_at is distinct from old.planned_start_at
      or new.planned_end_at is distinct from old.planned_end_at or new.status in ('draft', 'cancelled')))
      or (old.status is distinct from 'scheduled' and new.status = 'scheduled');
    v_in_fence := (old.status = 'scheduled' and (old.planned_start_at < v_until or new.planned_start_at < v_until))
      or (old.status is distinct from 'scheduled' and new.status = 'scheduled' and new.planned_start_at < v_until);$a$);
  if v_new = v_def then raise exception 'APS review fix: frozen guard change anchor not found'; end if;
  v_def := v_new;
  v_new := replace(v_def,
$a$  if not (v_role = any(private.olo_manager_roles())) then
$a$,
$a$  if not (v_role = any(private.olo_manager_roles())) then
    if tg_op <> 'DELETE' and new.status = 'scheduled' and (tg_op = 'INSERT' or old.status is distinct from 'scheduled') then
      raise exception 'This slot is inside the frozen schedule (until %). Only a manager can schedule new work there',
        to_char(v_until at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') using errcode = '42501';
    end if;
$a$);
  if v_new = v_def then raise exception 'APS review fix: frozen guard refusal anchor not found'; end if;
  execute v_new;

  v_def := pg_get_functiondef('private.scenario_simulate(jsonb,jsonb)'::regprocedure);
  v_new := replace(v_def,
$a$then jsonb_set(x,'{planned_idx}',to_jsonb(greatest((x->>'planned_idx')::integer,v_until))) else x end)$a$,
$a$then jsonb_set(x,'{blocked}',coalesce(x->'blocked','[]'::jsonb)||jsonb_build_array(jsonb_build_array((ch->>'from_date')::date-v_start,v_until))) else x end)$a$);
  if v_new = v_def then raise exception 'APS review fix: scenario outage anchor not found'; end if;
  v_def := v_new;
  v_new := replace(v_def,
$a$      v_cap:=(v_caps->v_machine->'caps'->>d)::numeric; v_take:=least(v_rem,v_cap);$a$,
$a$      -- A die or billet outage blocks only its own interval for the matching job.
      continue when exists(select 1 from jsonb_array_elements(coalesce(rec.job->'blocked','[]'::jsonb)) b where d>=(b->>0)::integer and d<(b->>1)::integer);
      v_cap:=(v_caps->v_machine->'caps'->>d)::numeric; v_take:=least(v_rem,v_cap);$a$);
  if v_new = v_def then raise exception 'APS review fix: scenario allocation anchor not found'; end if;
  v_def := v_new;
  v_new := replace(replace(v_def,
    $a$rec.job||jsonb_build_object('simulated',false$a$, $a$(rec.job-'blocked')||jsonb_build_object('simulated',false$a$),
    $a$rec.job||jsonb_build_object('simulated',true$a$, $a$(rec.job-'blocked')||jsonb_build_object('simulated',true$a$);
  if v_new = v_def then raise exception 'APS review fix: scenario output anchor not found'; end if;
  execute v_new;
end
$patch$;
