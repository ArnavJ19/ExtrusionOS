begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- The existing request journal keeps the original release commitment, the
-- revised time, both staff identities and the exact application timestamp.
alter table public.schedule_change_requests
  add column released_move_applied_at timestamptz;

create or replace function private.aps_slot_state(s public.production_plan_slots) returns jsonb
language sql immutable set search_path = pg_catalog as $$
  select jsonb_build_object('machine_id', s.machine_id, 'planned_start_at', s.planned_start_at, 'planned_end_at', s.planned_end_at, 'status', s.status)
    || case when s.status = 'released' then jsonb_build_object('locked_by', s.locked_by, 'locked_at', s.locked_at,
      'capacity_kg', s.capacity_kg, 'shift', s.shift, 'sequence_number', s.sequence_number)
      else '{}'::jsonb end
$$;
revoke all on function private.aps_slot_state(public.production_plan_slots) from public, anon, authenticated;

-- Serialize against the job's resume transaction. The slot is already locked
-- by APS, so NOWAIT avoids reversing the job/slot lock order.
create function private.core_pilot_press_move_hold(p_slot public.production_plan_slots) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare v_hold uuid;
begin
  perform 1 from public.production_jobs j
    where j.id=p_slot.production_job_id and j.company_id=p_slot.company_id
      and j.machine_id=p_slot.machine_id and j.status='on_hold' for update nowait;
  if not found then return null; end if;
  select h.id into v_hold from public.production_job_holds h
    where h.production_job_id=p_slot.production_job_id and h.company_id=p_slot.company_id
      and h.status='active' and h.previous_status='in_progress'
    for update nowait;
  return v_hold;
exception when lock_not_available then
  raise exception 'The held job is changing. Refresh and retry the schedule request.' using errcode='55P03';
end;
$$;
revoke all on function private.core_pilot_press_move_hold(public.production_plan_slots) from public, anon, authenticated, service_role;

create function private.core_pilot_guard_released_slot_move() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare r public.schedule_change_requests%rowtype; v_hold uuid;
begin
  if tg_op='DELETE' then
    raise exception 'Released press commitments retain their history.' using errcode='23514';
  end if;
  -- Prevent reopening a released slot by direct table edits. Normal terminal
  -- cancellation remains available when the source job itself is cancelled.
  if new.status='cancelled' and (to_jsonb(new)-'status'-'updated_at')=(to_jsonb(old)-'status'-'updated_at')
    and exists (select 1 from public.production_jobs j where j.id=old.production_job_id and j.company_id=old.company_id and j.status='cancelled') then
    return new;
  end if;
  if (to_jsonb(new)-'updated_at')=(to_jsonb(old)-'updated_at') then return new; end if;
  if new.status <> 'released' or (to_jsonb(new)-'planned_start_at'-'planned_end_at'-'updated_at')
      is distinct from (to_jsonb(old)-'planned_start_at'-'planned_end_at'-'updated_at') then
    raise exception 'Released press commitments can only change their time through an approved held-job request.' using errcode='23514';
  end if;
  v_hold := private.core_pilot_press_move_hold(old);
  if v_hold is null then raise exception 'Place the running job on hold before revising its released slot.' using errcode='23514'; end if;
  select * into r from public.schedule_change_requests q
    where q.company_id=old.company_id and q.slot_id=old.id and q.status='approved'
      and q.kind='move' and q.decided_by=auth.uid() and q.requested_by<>q.decided_by
      and q.id::text=current_setting('extrusionos.core_pilot_released_move',true)
      and q.released_move_applied_at is null and q.before_state=private.aps_slot_state(old)
      and q.proposed->>'hold_id'=v_hold::text
      and q.proposed->>'status'='released'
      and (q.proposed->>'machine_id')::uuid=new.machine_id
      and (q.proposed->>'planned_start_at')::timestamptz=new.planned_start_at
      and (q.proposed->>'planned_end_at')::timestamptz=new.planned_end_at
    for update;
  if not found then
    raise exception 'A fresh independently approved held-job schedule request is required.' using errcode='42501';
  end if;
  -- The existing capacity, calendar, machine, billet, and collision triggers
  -- run in the same transaction. Any refusal rolls back this application mark.
  update public.schedule_change_requests set released_move_applied_at=clock_timestamp() where id=r.id;
  return new;
end;
$$;
revoke all on function private.core_pilot_guard_released_slot_move() from public, anon, authenticated, service_role;
create trigger ab_core_pilot_guard_released_slot_move
  before update on public.production_plan_slots for each row when (old.status='released')
  execute function private.core_pilot_guard_released_slot_move();
create trigger ab_core_pilot_guard_released_slot_delete
  before delete on public.production_plan_slots for each row when (old.status='released')
  execute function private.core_pilot_guard_released_slot_move();

-- Keep the existing APS role and ordinary scheduled-slot paths. A released
-- commitment is an eligible time-only move when its original running job has
-- a recorded active hold. Approval keeps the job held and the release intact.
do $migration$
declare definition text := replace(pg_get_functiondef('public.aps_command(text,jsonb)'::regprocedure),chr(13),'');
  old_text text; new_text text;
begin
  for old_text,new_text in values
    ($old$  v_start timestamptz; v_end timestamptz; v_machine uuid;$old$,
     $new$  v_start timestamptz; v_end timestamptz; v_machine uuid; v_held_release uuid;$new$),
    ($old$          'pending_request', exists (select 1 from public.schedule_change_requests q where q.slot_id = fz.id and q.status = 'pending')) order by fz.planned_start_at)$old$,
     $new$          'held_released',fz.status='released',
          'pending_request', exists (select 1 from public.schedule_change_requests q where q.slot_id = fz.id and q.status = 'pending')) order by (fz.status='released') desc, fz.planned_start_at)$new$),
    ($old$        from (select * from public.production_plan_slots x where x.company_id = v_company and x.status = 'scheduled' and x.planned_start_at >= now() - interval '12 hours'
                and x.planned_start_at < private.aps_frozen_until(v_company) order by x.planned_start_at limit 50) fz$old$,
     $new$        from (select * from public.production_plan_slots x where x.company_id = v_company and
              ((x.status = 'scheduled' and x.planned_start_at >= now() - interval '12 hours' and x.planned_start_at < private.aps_frozen_until(v_company))
               or (x.status='released' and exists (select 1 from public.production_jobs j join public.production_job_holds h
                    on h.company_id=j.company_id and h.production_job_id=j.id
                    where j.id=x.production_job_id and j.company_id=v_company and j.machine_id=x.machine_id and j.status='on_hold'
                      and h.status='active' and h.previous_status='in_progress')))
              order by (x.status='released') desc,x.planned_start_at limit 50) fz$new$),
    ($old$    if s.status <> 'scheduled' then raise exception 'Only a scheduled slot can be rescheduled' using errcode = '22023'; end if;
    v_kind := p_payload ->> 'kind';$old$,
     $new$    v_kind := p_payload ->> 'kind';
    if s.status='released' then
      v_held_release := private.core_pilot_press_move_hold(s);
      if v_held_release is null or v_kind<>'move' or
        (nullif(p_payload->>'machine_id','') is not null and (p_payload->>'machine_id')::uuid<>s.machine_id) then
        raise exception 'A released slot can only change time on its original press while its running job is on hold.' using errcode='22023';
      end if;
    elsif s.status <> 'scheduled' then raise exception 'Only a scheduled slot can be rescheduled' using errcode = '22023'; end if;$new$),
    ($old$      v_proposed := jsonb_build_object('machine_id', v_machine, 'planned_start_at', v_start, 'planned_end_at', v_end, 'status', 'scheduled');$old$,
     $new$      v_proposed := jsonb_build_object('machine_id', v_machine, 'planned_start_at', v_start, 'planned_end_at', v_end,
        'status', case when v_held_release is null then 'scheduled' else 'released' end)
        || case when v_held_release is null then '{}'::jsonb else jsonb_build_object('hold_id',v_held_release) end;
      if v_held_release is not null and (v_start,v_end) is not distinct from (s.planned_start_at,s.planned_end_at) then
        raise exception 'Choose a revised schedule time for the held job.' using errcode='22023';
      end if;$new$),
    ($old$    if p_command = 'request.approve' then
      -- The existing slot triggers recheck capacity, die, billet, calendar and breakdown feasibility here.$old$,
     $new$    if p_command = 'request.approve' then
      if r.before_state->>'status'='released' then
        v_held_release := private.core_pilot_press_move_hold(s);
        if v_held_release is null or v_held_release::text is distinct from r.proposed->>'hold_id' then
          update public.schedule_change_requests set status='stale',decision_note='The original job hold is no longer active',decided_at=clock_timestamp()
            where id=r.id returning * into r;
          return to_jsonb(r)-'company_id';
        end if;
        update public.schedule_change_requests set status='approved', decided_by=v_actor, decided_by_name=v_name,
          decided_at=clock_timestamp(), decision_note=v_note where id=r.id returning * into r;
        perform set_config('extrusionos.core_pilot_released_move',r.id::text,true);
      end if;
      -- The existing slot triggers recheck capacity, die, billet, calendar and breakdown feasibility here.$new$),
    ($old$      perform set_config('extrusionos.aps_approved_slot', '', true);$old$,
     $new$      perform set_config('extrusionos.aps_approved_slot', '', true);
      perform set_config('extrusionos.core_pilot_released_move','',true);$new$)
  loop
    if length(definition)-length(replace(definition,old_text,''))<>length(old_text) then
      raise exception 'Review the installed APS command before enabling approved held-slot moves.';
    end if;
    definition := replace(definition,old_text,new_text);
  end loop;
  execute definition;
end;
$migration$;

-- A filed revision must reach a decision before the original hold can resume.
-- Unchanged ordinary holds do not acquire a new operating prerequisite.
do $migration$
declare definition text := replace(pg_get_functiondef('public.production_hold_command(text,jsonb)'::regprocedure),chr(13),'');
  anchor constant text := $old$  v_issues := private.production_readiness_issues(v_company, v_job.id, v_hold.previous_status, true);$old$;
begin
  if length(definition)-length(replace(definition,anchor,''))<>length(anchor) then
    raise exception 'Review the installed production hold command before guarding pending moves.';
  end if;
  execute replace(definition,anchor,$new$  if exists (
    select 1 from public.schedule_change_requests r join public.production_plan_slots s on s.company_id=r.company_id and s.id=r.slot_id
      where s.company_id=v_company and s.production_job_id=v_job.id and r.status='pending' and r.proposed->>'hold_id'=v_hold.id::text
  ) then raise exception 'Cannot resume yet. Resolve the pending released-slot schedule request.' using errcode='23514'; end if;
  v_issues := private.production_readiness_issues(v_company, v_job.id, v_hold.previous_status, true);$new$);
end;
$migration$;

commit;
