-- Phase 4 (§13) SOP enforcement engine 2.0, built on the guided SOP engine (20261028010000) rather than beside it.
--
-- Already in place and kept: version-controlled procedures with maker-checker release, department/owner, role-based
-- normal and elevated verification, mandatory sequential steps, numeric measurements with approved ranges (out of range
-- stops for an independent rework decision), live transaction evidence that is rechecked at submission and completion
-- (a checklist cannot override a failed physical or financial prerequisite), independent verification (performer can
-- never verify), repeat inspections (retry), reassignment as a new attempt, recurring opening/closing routines,
-- procedure improvements with trials and measured effectiveness, competency register, measuring-instrument register.
--
-- Added here:
--   * Evidence kinds: photo (floor-media bucket), document (documents bucket), signature (typed full name of the
--     signed-in employee), scan (QR/barcode code matched to a die, billet, bundle, machine or instrument record).
--   * Step modifiers: instrument (a measurement must cite an active instrument with a passed, current calibration
--     whose range covers the value), wait_minutes (mandatory waiting period after the previous step), when (conditional
--     branch on an earlier measurement), group (parallel prerequisites: contiguous steps done in any order).
--   * Plan-level qualification: the performer must hold the required competency, unexpired and unrevoked, at start
--     and at completion.
--   * Department coverage: each procedure can be tagged with one of the 36 §13.1 areas; the coverage register shows
--     covered / instructions only / draft / missing. Missing areas are not filled with invented procedures.
begin;
set local lock_timeout = '5s';

alter table public.sop_step_events add column if not exists evidence_ref text check (evidence_ref is null or length(evidence_ref) between 1 and 300);
alter table public.sop_step_events drop constraint sop_step_events_event_check;
alter table public.sop_step_events add constraint sop_step_events_event_check
  check (event = any (array['check','measurement','transaction','retry','photo','document','signature','scan']));
alter table public.sop_execution_plans add column if not exists required_competency_id uuid references public.competencies(id);

create function private.sop_areas()
returns table(code text, label text, ord integer) language sql immutable set search_path = pg_catalog as $$
  select * from (values
    ('sales_enquiry', 'Sales and enquiry management', 1),
    ('quotation_costing', 'Quotation costing', 2),
    ('pricing_discounts', 'Pricing and discounts', 3),
    ('customer_negotiation', 'Customer negotiation', 4),
    ('order_verification', 'Order verification', 5),
    ('finance', 'Finance', 6),
    ('credit_management', 'Credit management', 7),
    ('procurement', 'Procurement', 8),
    ('scrap_receiving', 'Scrap receiving', 9),
    ('foundry_charging', 'Foundry charging', 10),
    ('melting_degassing', 'Melting and degassing', 11),
    ('casting', 'Casting', 12),
    ('homogenization', 'Homogenization', 13),
    ('billet_release', 'Billet release', 14),
    ('die_development', 'Die development', 15),
    ('die_maintenance', 'Die maintenance', 16),
    ('press_preparation', 'Press preparation', 17),
    ('extrusion', 'Extrusion', 18),
    ('stretcher', 'Stretcher operations', 19),
    ('quenching', 'Quenching', 20),
    ('ageing', 'Ageing', 21),
    ('cutting', 'Cutting', 22),
    ('machining', 'Machining', 23),
    ('finishing', 'Finishing', 24),
    ('quality_inspection', 'Quality inspection', 25),
    ('packaging', 'Packaging', 26),
    ('warehouse_movement', 'Warehouse movement', 27),
    ('dispatch', 'Dispatch', 28),
    ('preventive_maintenance', 'Preventive maintenance', 29),
    ('breakdown_maintenance', 'Breakdown maintenance', 30),
    ('safety', 'Safety', 31),
    ('customer_complaints', 'Customer complaints', 32),
    ('rework', 'Rework', 33),
    ('scrap_remelting', 'Scrap and remelting', 34),
    ('financial_reconciliation', 'Financial reconciliation', 35),
    ('period_closure', 'Period closure', 36)) as x(code, label, ord)
$$;

alter table public.operating_procedures add column if not exists department_area text;
create function private.valid_sop_area(p text) returns boolean language sql immutable set search_path = pg_catalog as $$
  select p is null or p in (select code from private.sop_areas())
$$;
alter table public.operating_procedures add constraint operating_procedures_department_area_check check (private.valid_sop_area(department_area));
create index if not exists operating_procedures_area_idx on public.operating_procedures(company_id, department_area) where department_area is not null;

-- Validates the Phase 4 modifiers of one execution-plan step against the whole plan.
create function private.sop_plan_step_check(p_step jsonb, p_steps jsonb)
returns void language plpgsql immutable set search_path = pg_catalog as $$
declare v_no integer := (p_step->>'step_no')::integer; v_ref jsonb; v_prev jsonb; v_next jsonb;
begin
  if p_step ? 'wait_minutes' and (jsonb_typeof(p_step->'wait_minutes') <> 'number' or (p_step->>'wait_minutes')::numeric <> trunc((p_step->>'wait_minutes')::numeric)
     or (p_step->>'wait_minutes')::numeric not between 1 and 10080 or v_no = 1) then
    raise exception 'A waiting period is 1 to 10080 whole minutes after an earlier step';
  end if;
  if p_step ? 'instrument' and (p_step->>'kind' <> 'measurement' or jsonb_typeof(p_step->'instrument') <> 'boolean') then
    raise exception 'Only a measurement can require an instrument';
  end if;
  if p_step->>'kind' = 'scan' and coalesce(p_step->>'scan_of', '') not in ('die', 'billet', 'bundle', 'machine', 'instrument') then
    raise exception 'Choose what the scan identifies: die, billet, bundle, machine or instrument';
  end if;
  if p_step ? 'when' then
    if jsonb_typeof(p_step->'when') <> 'object' or exists (select 1 from jsonb_object_keys(p_step->'when') k where k not in ('step_no', 'op', 'value'))
       or jsonb_typeof(p_step->'when'->'step_no') <> 'number' or coalesce(p_step->'when'->>'op', '') not in ('gt', 'lt')
       or jsonb_typeof(p_step->'when'->'value') <> 'number' or (p_step->'when'->>'step_no')::integer >= v_no then
      raise exception 'A condition needs an earlier measurement step, greater or less than, and a value';
    end if;
    select x into v_ref from jsonb_array_elements(p_steps) x where (x->>'step_no')::integer = (p_step->'when'->>'step_no')::integer;
    if v_ref is null or v_ref->>'kind' <> 'measurement' then raise exception 'A condition needs an earlier measurement step, greater or less than, and a value'; end if;
  end if;
  if p_step ? 'group' then
    if jsonb_typeof(p_step->'group') <> 'string' or (p_step->>'group') !~ '^[a-z0-9]{1,20}$' then raise exception 'A parallel group name is 1 to 20 lowercase letters or digits'; end if;
    if p_step ? 'wait_minutes' or p_step ? 'when' then raise exception 'Parallel steps cannot also wait or be conditional'; end if;
    select x into v_prev from jsonb_array_elements(p_steps) x where (x->>'step_no')::integer = v_no - 1;
    select x into v_next from jsonb_array_elements(p_steps) x where (x->>'step_no')::integer = v_no + 1;
    if coalesce(v_prev->>'group', '') <> p_step->>'group' and coalesce(v_next->>'group', '') <> p_step->>'group' then
      raise exception 'Parallel steps must be at least two neighbouring steps in the same group';
    end if;
    if exists (select 1 from jsonb_array_elements(p_steps) x where x->>'group' = p_step->>'group'
        and abs((x->>'step_no')::integer - v_no) > 1
        and exists (select 1 from jsonb_array_elements(p_steps) y where (y->>'step_no')::integer between least(v_no, (x->>'step_no')::integer) and greatest(v_no, (x->>'step_no')::integer)
          and y->>'group' is distinct from p_step->>'group')) then
      raise exception 'Steps of one parallel group must be neighbours';
    end if;
  end if;
end;
$$;

create function private.sop_require_qualification(p public.sop_execution_plans, p_employee uuid)
returns void language plpgsql stable security definer set search_path = pg_catalog as $$
declare v_name text; v_standing jsonb;
begin
  if p.required_competency_id is null then return; end if;
  -- Same rule as the existing action gates (private.require_competency): only independent standing performs alone.
  v_standing := private.competency_standing(p_employee, p.required_competency_id);
  if v_standing ->> 'effective' = 'independent' then return; end if;
  select name into v_name from public.competencies where id = p.required_competency_id;
  raise exception 'This procedure needs independent qualification in "%": %', coalesce(v_name, 'the required competency'),
    case v_standing ->> 'reason' when 'expired' then 'the qualification has expired' when 'not_granted' then 'no qualification is recorded'
      when 'procedure_revised' then 'the procedure was revised since qualifying' else 'competency has not been confirmed as independent' end
    using errcode = '42501';
end;
$$;

-- Evidence for the non-transaction kinds. Returns what is stored on the step event.
create function private.sop_step_evidence(p_company uuid, p_run uuid, p_actor_name text, p_step jsonb, p_payload jsonb, p_value numeric)
returns table(source_type text, source_id uuid, ref text) language plpgsql stable security definer set search_path = pg_catalog as $$
declare v_path text := btrim(coalesce(p_payload->>'evidence_path', '')); v_code text := upper(btrim(coalesce(p_payload->>'code', '')));
  i public.measuring_instruments; v_check public.instrument_checks; v_id uuid;
begin
  if p_step->>'kind' = 'measurement' then
    if coalesce((p_step->>'instrument')::boolean, false) then
      select * into i from public.measuring_instruments m where m.id = (p_payload->>'instrument_id')::uuid and m.company_id = p_company and m.status = 'active';
      if i.id is null then raise exception 'Choose the active measuring instrument used for this reading'; end if;
      select * into v_check from public.instrument_checks k where k.instrument_id = i.id and k.company_id = p_company order by k.checked_on desc, k.recorded_at desc limit 1;
      if v_check.id is null or v_check.result <> 'pass' or v_check.valid_until < (now() at time zone 'Asia/Kolkata')::date then
        raise exception 'Instrument % has no passed, current calibration check', i.code;
      end if;
      if p_value < i.range_min or p_value > i.range_max then raise exception 'The reading is outside the measuring range of instrument %', i.code; end if;
      return query select 'measuring_instrument'::text, i.id, i.code;
    end if;
    return query select null::text, null::uuid, null::text;
  elsif p_step->>'kind' = 'photo' then
    if v_path !~ ('^' || p_company || '/sop_step/' || p_run || '/[0-9a-f-]{36}\.(jpg|png|webp)$')
       or not exists (select 1 from storage.objects o where o.bucket_id = 'floor-media' and o.name = v_path) then
      raise exception 'Take or upload the photo for this step first';
    end if;
    return query select null::text, null::uuid, v_path;
  elsif p_step->>'kind' = 'document' then
    if v_path !~ ('^' || p_company || '/sop-evidence/' || p_run || '/[0-9a-f-]{36}\.(pdf|jpg|png|webp|xlsx|csv)$')
       or not exists (select 1 from storage.objects o where o.bucket_id = 'documents' and o.name = v_path) then
      raise exception 'Upload the document for this step first';
    end if;
    return query select null::text, null::uuid, v_path;
  elsif p_step->>'kind' = 'signature' then
    if lower(regexp_replace(btrim(coalesce(p_payload->>'signature', '')), '\s+', ' ', 'g')) <> lower(regexp_replace(btrim(p_actor_name), '\s+', ' ', 'g')) then
      raise exception 'Type your full name exactly as registered to sign this step';
    end if;
    return query select null::text, null::uuid, btrim(p_payload->>'signature');
  elsif p_step->>'kind' = 'scan' then
    -- A scanned ExtrusionOS label carries the record id (scan_id); a typed or printed code is matched by number.
    v_id := case when p_payload ? 'scan_id' then (p_payload->>'scan_id')::uuid end;
    if v_id is null and length(v_code) not between 2 and 80 then raise exception 'Scan or type the code on the label'; end if;
    case p_step->>'scan_of'
      when 'die' then select d.id, d.die_number into v_id, v_code from public.dies d where d.company_id = p_company and (d.id = v_id or (v_id is null and upper(d.die_number) = v_code)) limit 1;
      when 'billet' then select b.id, b.billet_code into v_id, v_code from public.foundry_billets b where b.company_id = p_company and (b.id = v_id or (v_id is null and upper(b.billet_code) = v_code)) limit 1;
      when 'bundle' then select b.id, b.bundle_number into v_id, v_code from public.packing_list_items b where b.company_id = p_company and (b.id = v_id or (v_id is null and upper(b.bundle_number) = v_code)) limit 1;
      when 'machine' then select m.id, coalesce(m.machine_code, m.machine_name) into v_id, v_code from public.machines m where m.company_id = p_company and (m.id = v_id or (v_id is null and upper(m.machine_code) = v_code)) limit 1;
      when 'instrument' then select m.id, m.code into v_id, v_code from public.measuring_instruments m where m.company_id = p_company and m.status = 'active' and (m.id = v_id or (v_id is null and m.code = v_code)) limit 1;
      else v_id := null;
    end case;
    if not found then v_id := null; end if;
    if v_id is null then raise exception 'The scanned code does not match a % on record', p_step->>'scan_of'; end if;
    return query select p_step->>'scan_of', v_id, v_code;
  end if;
  return query select null::text, null::uuid, null::text;
end;
$$;

create or replace function private.sop_run_view(t public.tasks)
returns jsonb language plpgsql stable security definer set search_path = public, private as $function$
declare r public.sop_runs; p public.sop_execution_plans; v_step jsonb; e public.sop_step_events; c public.sop_step_events; rows jsonb:='[]'; next_step integer:=null;
  v_state text; valid boolean; effective_role text; v_skip boolean; v_no integer; v_allowed jsonb:='[]'; v_open_group text; v_collect boolean:=true;
  v_last timestamptz; v_last_group text; v_avail timestamptz;
begin
  select * into r from public.sop_runs where task_id=t.id order by attempt desc limit 1;
  if r.id is null then return jsonb_build_object('task_id',t.id,'task_status',t.status,'can_start',coalesce(t.assigned_to=auth.uid(),false),'run',null,'steps','[]'::jsonb,'next_step',null,
    'allowed_steps','[]'::jsonb,'verification_history','[]'::jsonb); end if;
  select * into p from public.sop_execution_plans where id=r.plan_id;
  for v_step in select value from jsonb_array_elements(p.steps) order by (value->>'step_no')::int loop
    v_no:=(v_step->>'step_no')::int;
    select * into e from public.sop_step_events where run_id=r.id and step_no=v_no order by recorded_at desc,id desc limit 1;
    -- Conditional step: applies only when the referenced earlier measurement meets the condition.
    v_skip:=false;
    if v_step ? 'when' then
      select * into c from public.sop_step_events where run_id=r.id and step_no=(v_step->'when'->>'step_no')::int order by recorded_at desc,id desc limit 1;
      if c.outcome='done' and c.value is not null then
        v_skip:=not case v_step->'when'->>'op' when 'gt' then c.value>(v_step->'when'->>'value')::numeric else c.value<(v_step->'when'->>'value')::numeric end;
      end if;
    end if;
    valid:=e.outcome='done'; v_state:=null;
    if e.event='transaction' then
      v_state:=private.sop_evidence_state(t,e.source_type,e.source_id,private.get_current_user_role());
      valid:=coalesce(valid and v_state in (select jsonb_array_elements_text(v_step->'states')),false);
    end if;
    if v_skip then valid:=true; end if;
    -- Mandatory waiting period, counted from the evidence of the previous applicable step (or group).
    v_avail:=case when v_step ? 'wait_minutes' and v_last is not null then v_last+make_interval(mins=>(v_step->>'wait_minutes')::int) end;
    if not coalesce(valid,false) and next_step is null then next_step:=v_no; v_open_group:=v_step->>'group'; end if;
    if next_step is not null and v_no<>next_step and (v_open_group is null or v_step->>'group' is distinct from v_open_group) then v_collect:=false; end if;
    if not coalesce(valid,false) and v_collect and (v_no=next_step or (v_open_group is not null and v_step->>'group'=v_open_group)) then v_allowed:=v_allowed||to_jsonb(v_no); end if;
    if not v_skip then
      v_last:=case when v_step->>'group' is not null and v_step->>'group'=v_last_group then greatest(v_last,e.recorded_at) else e.recorded_at end;
      v_last_group:=v_step->>'group';
    end if;
    rows:=rows || jsonb_build_array(v_step || jsonb_build_object('evidence',case when e.id is not null and not v_skip then to_jsonb(e)-'company_id'-'request_payload' end,'valid',coalesce(valid,false),
      'skipped',v_skip,'available_at',v_avail,'current_source_state',v_state,
      'options',case when v_step->>'kind'='transaction' then private.sop_source_choices(t,v_step->>'source_type',array(select jsonb_array_elements_text(v_step->'states')))
        when v_step->>'kind'='measurement' and coalesce((v_step->>'instrument')::boolean,false) then coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'label',m.code||' / '||m.name||' ('||m.range_min||' to '||m.range_max||' '||m.unit||')') order by m.code)
          from public.measuring_instruments m where m.company_id=t.company_id and m.status='active'
            and (select k.result='pass' and k.valid_until>=(now() at time zone 'Asia/Kolkata')::date from public.instrument_checks k where k.instrument_id=m.id and k.company_id=t.company_id order by k.checked_on desc,k.recorded_at desc limit 1)),'[]'::jsonb)
        else '[]'::jsonb end));
  end loop;
  effective_role:=case when r.elevated or t.priority in ('high','urgent') then p.elevated_role else p.normal_role end;
  return jsonb_build_object('task_id',t.id,'task_status',t.status,'can_start',coalesce(t.assigned_to=auth.uid(),false),'run',(to_jsonb(r)-'company_id') || jsonb_build_object('required_role',effective_role,'elevated',r.elevated or t.priority in ('high','urgent'),
    'verification_current',r.verified_by is not null and r.required_role is not distinct from effective_role and next_step is null),'steps',rows,'next_step',next_step,'allowed_steps',v_allowed,
    'required_competency',(select jsonb_build_object('id',cp.id,'code',cp.code,'name',cp.name) from public.competencies cp where cp.id=p.required_competency_id),
    'verification_history',coalesce((select jsonb_agg(to_jsonb(x)) from (select decision,actor_name,note,evidence_revision,recorded_at from public.sop_verification_events where run_id=r.id order by recorded_at desc,id desc limit 10)x),'[]'::jsonb));
end $function$;

CREATE OR REPLACE FUNCTION public.guided_sop_command(p_command text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  actor uuid:=auth.uid(); company uuid:=private.get_current_user_company_id(); role_name text:=private.get_current_user_role(); actor_name text;
  manager boolean; reviewer boolean; t public.tasks; b public.task_procedure_bindings; pv public.procedure_versions; op public.operating_procedures;
  p public.sop_execution_plans; r public.sop_runs; e public.sop_step_events; v_step jsonb; v_id uuid; v_no integer; v_value numeric; v_text text; v_state text;
  v_view jsonb; v_steps jsonb; v_src_type text; v_src_id uuid; v_ref text; v_expected int; v_required text; v_elevated boolean; v_search text;v_filter text;v_sort text;v_allowed text[]:=array['owner','admin','factory_manager','production_manager','dispatch_manager','inventory_manager','quality','accounts','sales_manager'];
begin
  if actor is null or company is null then raise exception 'Authentication required' using errcode='42501'; end if;
  select coalesce(nullif(full_name,''),'Employee') into actor_name from public.app_users where id=actor and company_id=company and role=role_name and is_active and dealer_id is null;
  if actor_name is null or role_name in ('dealer_admin','dealer_staff') or jsonb_typeof(p_payload) is distinct from 'object' or p_command is null or p_command not in ('plan.load','plan.save','plan.release','run.load','run.start','step.record','step.retry','run.submit','run.verify','run.return','run.complete','review.queue') then raise exception 'Action not permitted' using errcode='42501'; end if;
  manager:=role_name in ('owner','admin','factory_manager','production_manager');
  if role_name='viewer' and p_command not in ('plan.load','run.load') then raise exception 'Action not permitted' using errcode='42501'; end if;

  if p_command like 'plan.%' then
    select * into pv from public.procedure_versions where id=(p_payload->>'version_id')::uuid and company_id=company for update;
    if pv.id is null then raise exception 'Procedure version is unavailable'; end if;
    select * into op from public.operating_procedures where id=pv.procedure_id;
    reviewer:=coalesce(role_name in ('owner','admin') or actor in (op.owner_id,op.backup_id),false);
    select * into p from public.sop_execution_plans where version_id=pv.id for update;
    if p_command='plan.load' then return jsonb_build_object('plan',case when p.id is not null then to_jsonb(p)-'company_id' end,'can_manage',reviewer,'instructions',pv.steps,
      'competencies',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'code',c.code,'name',c.name) order by c.name) from public.competencies c where c.company_id=company and c.is_active),'[]'::jsonb)); end if;
    if not reviewer then raise exception 'Only the process owner, backup or administrator can configure execution' using errcode='42501'; end if;
    if pv.status<>'released' then raise exception 'Release the instructions before configuring execution'; end if;
    if p_command='plan.release' then
      if p.id is null or p.status<>'draft' then raise exception 'Choose a draft execution plan'; end if;
      if p.author_id=actor then raise exception 'A different reviewer must release the execution plan' using errcode='42501'; end if;
      if p.revision is distinct from (p_payload->>'expected_revision')::int then raise exception 'The plan changed. Reload before reviewing'; end if;
      update public.sop_execution_plans set status='released',reviewer_id=actor,reviewer_name=actor_name,released_at=clock_timestamp() where id=p.id returning * into p;
      return to_jsonb(p)-'company_id';
    end if;
    if p.status='released' then raise exception 'Released execution plans are kept unchanged'; end if;
    if p.id is not null and p.revision is distinct from (p_payload->>'expected_revision')::int then raise exception 'The plan changed. Reload before saving'; end if;
    v_steps:=p_payload->'steps';
    if jsonb_typeof(v_steps) is distinct from 'array' then raise exception 'Configure every instruction step'; end if;
    if jsonb_array_length(v_steps)<>jsonb_array_length(pv.steps) or jsonb_array_length(v_steps) not between 1 and 30
       or (select count(distinct (x->>'step_no')::int) from jsonb_array_elements(v_steps) x)<>jsonb_array_length(v_steps) then raise exception 'Configure every instruction step exactly once'; end if;
    for v_step in select value from jsonb_array_elements(v_steps) loop
      if jsonb_typeof(v_step) is distinct from 'object' or jsonb_typeof(v_step->'step_no') is distinct from 'number' then raise exception 'Choose a valid step and evidence kind';end if;
      v_no:=(v_step->>'step_no')::int;
      if v_no is null or v_no not between 1 and jsonb_array_length(pv.steps) or coalesce(v_step->>'kind','') not in ('check','measurement','transaction','photo','document','signature','scan') then raise exception 'Choose a valid step and evidence kind'; end if;
      if exists(select 1 from jsonb_object_keys(v_step) key where not key=any(array['step_no','kind','wait_minutes','when','group'] || case v_step->>'kind'
        when 'measurement' then array['min','max','unit','instrument'] when 'transaction' then array['source_type','states'] when 'scan' then array['scan_of'] else array[]::text[] end)) then raise exception 'Choose a valid step and evidence kind';end if;
      perform private.sop_plan_step_check(v_step, v_steps);
      if v_step->>'kind'='measurement' then
        if jsonb_typeof(v_step->'min') is distinct from 'number' or jsonb_typeof(v_step->'max') is distinct from 'number' or jsonb_typeof(v_step->'unit') is distinct from 'string' then raise exception 'Measurements need valid limits and a unit';end if;
        if (v_step->>'min') is null or (v_step->>'max') is null or (v_step->>'min')::numeric > (v_step->>'max')::numeric or
          abs((v_step->>'min')::numeric)>1e9 or abs((v_step->>'max')::numeric)>1e9 or length(btrim(coalesce(v_step->>'unit',''))) not between 1 and 20 then raise exception 'Measurements need valid limits and a unit'; end if;
      elsif v_step->>'kind'='transaction' then
        if coalesce(v_step->>'source_type','') not in ('order','production_job','quality_inspection','dispatch','quote','invoice','breakdown_log') or jsonb_typeof(v_step->'states') is distinct from 'array' then raise exception 'Choose a supported transaction and accepted states'; end if;
        if jsonb_array_length(v_step->'states')=0 or exists(select 1 from jsonb_array_elements_text(v_step->'states') s where s is null or not s=any(private.task_source_states(v_step->>'source_type'))) then raise exception 'Choose valid accepted transaction states'; end if;
      end if;
    end loop;
    if not coalesce((p_payload->>'elevated_role')=any(v_allowed),false) or ((p_payload->>'normal_role') is not null and not (p_payload->>'normal_role')=any(v_allowed)) then raise exception 'Choose a verification role'; end if;
    if (p_payload->>'required_competency_id') is not null and not exists(select 1 from public.competencies c
        where c.id=(p_payload->>'required_competency_id')::uuid and c.company_id=company and c.is_active) then raise exception 'Choose an active qualification'; end if;
    if p.id is null then
      insert into public.sop_execution_plans(id,company_id,version_id,steps,normal_role,elevated_role,author_id,author_name,required_competency_id)
      values((p_payload->>'id')::uuid,company,pv.id,v_steps,p_payload->>'normal_role',p_payload->>'elevated_role',actor,actor_name,(p_payload->>'required_competency_id')::uuid) returning * into p;
    else
      update public.sop_execution_plans set steps=v_steps,normal_role=p_payload->>'normal_role',elevated_role=p_payload->>'elevated_role',author_id=actor,author_name=actor_name,
        required_competency_id=(p_payload->>'required_competency_id')::uuid,revision=revision+1 where id=p.id returning * into p;
    end if;
    return to_jsonb(p)-'company_id';
  end if;

  if p_command='review.queue' then
    v_no:=coalesce((p_payload->>'page')::int,1); if v_no not between 1 and 100000 then raise exception 'Invalid page'; end if;
    v_search:=lower(btrim(coalesce(p_payload->>'search','')));v_filter:=coalesce(p_payload->>'risk','all');v_sort:=coalesce(p_payload->>'sort','oldest');
    if length(v_search)>80 or v_filter not in ('all','normal','elevated') or v_sort not in ('oldest','newest','title') then raise exception 'Invalid guided procedure request';end if;
    with pending as (
      select sr.id,sr.task_id,tt.title,sr.performer_name,sr.submitted_at,sr.elevated or tt.priority in ('high','urgent') as elevated,
        case when sr.elevated or tt.priority in ('high','urgent') then ep.elevated_role else ep.normal_role end as required_role
      from public.sop_runs sr join public.tasks tt on tt.id=sr.task_id join public.sop_execution_plans ep on ep.id=sr.plan_id
      where sr.company_id=company and sr.status='review' and sr.performer_id<>actor and tt.status in ('open','in_progress')
    ), eligible as (select * from pending where (role_name=required_role or role_name in ('owner','admin')) and (v_filter='all' or elevated=(v_filter='elevated'))
      and (v_search='' or position(v_search in lower(title||' '||performer_name))>0))
    select jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(x)) from (select * from eligible order by case when v_sort='title' then lower(title) end,case when v_sort='newest' then submitted_at end desc,submitted_at,id limit 10 offset (v_no-1)*10)x),'[]'::jsonb),
      'total_count',(select count(*) from eligible)) into v_view;
    return v_view;
  end if;
  select * into t from public.tasks where id=(p_payload->>'task_id')::uuid and company_id=company and dealership_id is null for update;
  if t.id is null then raise exception 'Task is unavailable'; end if;
  select * into r from public.sop_runs where task_id=t.id order by attempt desc limit 1 for update;
  if p_command='run.load' then return private.sop_run_view(t); end if;
  if p_command='run.start' then
    if not coalesce(t.assigned_to=actor,false) then raise exception 'Only the assigned employee can start guided work' using errcode='42501'; end if;
    if t.status not in ('open','in_progress') then raise exception 'This task is closed'; end if;
    -- The status trigger applies releases effective at start before choosing execution rules.
    if t.status='open' then
      update public.tasks set status='in_progress',updated_at=clock_timestamp() where id=t.id returning * into t;
    end if;
    if r.id is not null and r.performer_id=actor then return private.sop_run_view(t); end if;
    if r.id is not null then
      -- Reassignment starts a new attempt; the earlier employee's evidence and decisions stay intact.
      update public.sop_runs set status='superseded' where id=r.id;
    end if;
    select * into b from public.task_procedure_bindings where task_id=t.id;
    select * into p from public.sop_execution_plans where version_id=b.version_id and status='released';
    if p.id is null then raise exception 'This task has no reviewed execution plan'; end if;
    perform private.sop_require_qualification(p, actor);
    v_elevated:=coalesce(r.elevated,false) or t.priority in ('high','urgent');
    insert into public.sop_runs(company_id,task_id,plan_id,attempt,performer_id,performer_name,elevated,required_role)
    values(company,t.id,p.id,coalesce(r.attempt,0)+1,actor,actor_name,v_elevated,case when v_elevated then p.elevated_role else p.normal_role end) returning * into r;
    return private.sop_run_view(t);
  end if;
  if r.id is null then raise exception 'Start guided work first'; end if;
  if p_command in ('step.record','step.retry') then
    select * into e from public.sop_step_events where id=(p_payload->>'id')::uuid;
    if e.id is not null then
      if e.run_id=r.id and e.actor_id=actor and e.request_payload=p_payload then return private.sop_run_view(t); end if;
      raise exception 'This request reference was already used with different details';
    end if;
  end if;
  if r.revision is distinct from (p_payload->>'expected_revision')::int then raise exception 'The execution changed. Reload before continuing'; end if;
  if r.status='completed' then raise exception 'This execution is complete'; end if;
  select * into p from public.sop_execution_plans where id=r.plan_id;
  if p_command not in ('step.retry','run.verify','run.return') and (r.performer_id<>actor or t.assigned_to is distinct from actor) then raise exception 'Only the assigned performer can record this work' using errcode='42501'; end if;
  if t.status not in ('open','in_progress') then raise exception 'This task is closed'; end if;
  if t.status='open' then raise exception 'Start or resume guided work before recording evidence'; end if;
  if p_command in ('run.submit','run.verify','run.complete') then
    for e in select distinct on (source_type,source_id) * from public.sop_step_events where run_id=r.id and event='transaction' order by source_type,source_id,recorded_at desc loop
      perform private.lock_sop_source(company,e.source_type,e.source_id);
    end loop;
  end if;
  v_view:=private.sop_run_view(t);
  if p_command='run.return' then
    if r.status<>'review' then raise exception 'Only submitted work can be returned for correction'; end if;
    v_required:=case when r.elevated or t.priority in ('high','urgent') then p.elevated_role else p.normal_role end;
    if not coalesce((actor=r.performer_id and actor=t.assigned_to) or role_name=v_required or role_name in ('owner','admin'),false) then
      raise exception 'Only the performer or designated reviewer can return this work' using errcode='42501';
    end if;
    v_text:=btrim(coalesce(p_payload->>'note','')); if length(v_text) not between 3 and 500 then raise exception 'Explain the correction required'; end if;
    v_no:=coalesce((p_payload->>'step_no')::int,(v_view->>'next_step')::int,1);
    if v_no not between 1 and jsonb_array_length(p.steps) then raise exception 'Choose the first step to redo'; end if;
    -- A return invalidates the chosen step and its downstream steps without editing prior facts.
    for v_step in select value from jsonb_array_elements(p.steps) where (value->>'step_no')::int>=v_no loop
      insert into public.sop_step_events(id,company_id,run_id,step_no,event,note,outcome,actor_id,actor_name,request_payload)
        values(gen_random_uuid(),company,r.id,(v_step->>'step_no')::int,'retry',v_text,'retry',actor,actor_name,p_payload);
    end loop;
    insert into public.sop_verification_events(company_id,run_id,decision,evidence_revision,required_role,actor_id,actor_name,note)
      values(company,r.id,'returned',r.revision,v_required,actor,actor_name,v_text);
    update public.sop_runs set status='active',verified_by=null,verified_by_name=null,verification_note=null,verified_at=null,revision=revision+1 where id=r.id;
    return private.sop_run_view(t);
  end if;
  if p_command in ('step.record','step.retry') then
    v_id:=(p_payload->>'id')::uuid;
    select * into e from public.sop_step_events where id=v_id;
    if e.id is not null then
      if e.run_id=r.id and e.actor_id=actor and e.request_payload=p_payload then return private.sop_run_view(t); end if;
      raise exception 'This request reference was already used with different details';
    end if;
    if r.status<>'active' then raise exception 'Execution is waiting for verification'; end if;
    v_no:=(p_payload->>'step_no')::int;
    if v_no is null or not coalesce((v_view->'allowed_steps') @> to_jsonb(v_no), false) then raise exception 'Complete the current step before continuing'; end if;
    if p_command='step.record' then
      select (x->>'available_at')::timestamptz into v_ref from jsonb_array_elements(v_view->'steps') x where (x->>'step_no')::int=v_no;
      if v_ref is not null and v_ref::timestamptz>clock_timestamp() then
        raise exception 'This step has a mandatory waiting period. Record it from %', to_char(v_ref::timestamptz at time zone 'Asia/Kolkata','DD Mon YYYY HH24:MI');
      end if;
      v_ref:=null;
    end if;
    select value into v_step from jsonb_array_elements(p.steps) where (value->>'step_no')::int=v_no;
    select * into e from public.sop_step_events where run_id=r.id and step_no=v_no order by recorded_at desc,id desc limit 1;
    v_text:=btrim(coalesce(p_payload->>'note',''));
    if length(v_text) not between 3 and 500 then raise exception 'Record an observation of 3 to 500 characters'; end if;
    if p_command='step.retry' then
      if not coalesce(role_name=p.elevated_role or role_name in ('owner','admin'),false) or r.performer_id=actor then raise exception 'An independent authorized reviewer must route the retry' using errcode='42501'; end if;
      if e.outcome is distinct from 'review' then raise exception 'Only an out-of-range step can be routed for retry'; end if;
      insert into public.sop_step_events(id,company_id,run_id,step_no,event,note,outcome,actor_id,actor_name,request_payload) values(v_id,company,r.id,v_no,'retry',v_text,'retry',actor,actor_name,p_payload);
    else
      if e.outcome='review' then raise exception 'The measurement is outside the approved range. Obtain a rework decision'; end if;
      v_state:=null; v_value:=null;
      if v_step->>'kind'='measurement' then
        v_value:=(p_payload->>'value')::numeric;
        if v_value is null or abs(v_value)>1e9 or v_value::text in ('NaN','Infinity','-Infinity') then raise exception 'Enter a finite measurement'; end if;
      elsif v_step->>'kind'='transaction' then
        v_state:=private.sop_evidence_state(t,v_step->>'source_type',(p_payload->>'source_id')::uuid,role_name);
        if v_state is null or not v_state in (select jsonb_array_elements_text(v_step->'states')) then raise exception 'The transaction is unavailable, unrelated or not in an accepted state'; end if;
      end if;
      v_src_type:=case when v_step->>'kind'='transaction' then v_step->>'source_type' end;
      v_src_id:=case when v_step->>'kind'='transaction' then (p_payload->>'source_id')::uuid end; v_ref:=null;
      if v_step->>'kind'<>'transaction' then
        select x.source_type,x.source_id,x.ref into v_src_type,v_src_id,v_ref from private.sop_step_evidence(company,r.id,actor_name,v_step,p_payload,v_value) x;
      end if;
      insert into public.sop_step_events(id,company_id,run_id,step_no,event,value,note,outcome,source_type,source_id,source_state,actor_id,actor_name,request_payload,evidence_ref)
      values(v_id,company,r.id,v_no,v_step->>'kind',v_value,v_text,case when v_value is not null and (v_value<(v_step->>'min')::numeric or v_value>(v_step->>'max')::numeric) then 'review' else 'done' end,
        v_src_type,v_src_id,v_state,actor,actor_name,p_payload,v_ref);
      if v_value is not null and (v_value<(v_step->>'min')::numeric or v_value>(v_step->>'max')::numeric) then r.elevated:=true; end if;
    end if;
    update public.sop_runs set revision=revision+1,elevated=r.elevated,required_role=case when r.elevated or t.priority in ('high','urgent') then p.elevated_role else required_role end,
      verified_by=null,verified_by_name=null,verification_note=null,verified_at=null where id=r.id;
    return private.sop_run_view(t);
  end if;
  if (v_view->>'next_step') is not null then raise exception 'Complete every step with current evidence first'; end if;
  -- Risk is rechecked against the task at both submission and completion.
  v_elevated:=r.elevated or t.priority in ('high','urgent');
  v_required:=case when v_elevated then p.elevated_role else p.normal_role end;
  if p_command='run.submit' then
    if r.status<>'active' then raise exception 'Execution is already submitted'; end if;
    update public.sop_runs set status=case when v_required is null then 'active' else 'review' end,elevated=v_elevated,required_role=v_required,submitted_at=clock_timestamp(),revision=revision+1 where id=r.id;
  elsif p_command='run.verify' then
    if r.status<>'review' or v_required is null then raise exception 'This execution does not await verification'; end if;
    if r.performer_id=actor or not coalesce(role_name=v_required or role_name in ('owner','admin'),false) then raise exception 'Verification needs a different employee with the required role' using errcode='42501'; end if;
    v_text:=btrim(coalesce(p_payload->>'note','')); if length(v_text) not between 3 and 500 then raise exception 'Record the verification finding'; end if;
    insert into public.sop_verification_events(company_id,run_id,decision,evidence_revision,required_role,actor_id,actor_name,note)
      values(company,r.id,'verified',r.revision,v_required,actor,actor_name,v_text);
    update public.sop_runs set status='active',verified_by=actor,verified_by_name=actor_name,verification_note=v_text,verified_at=clock_timestamp(),elevated=v_elevated,required_role=v_required,revision=revision+1 where id=r.id;
  elsif p_command='run.complete' then
    perform private.sop_require_qualification(p, r.performer_id);
    if v_required is not null and (r.verified_by is null or r.required_role is distinct from v_required) then raise exception 'Independent verification is required for this risk level'; end if;
    if r.status<>'active' then raise exception 'Execution is waiting for verification'; end if;
    update public.sop_runs set status='completed',completed_at=clock_timestamp(),revision=revision+1 where id=r.id;
    update public.tasks set status='completed',completed_at=clock_timestamp(),updated_at=clock_timestamp() where id=t.id;
  end if;
  return private.sop_run_view(t);
exception when invalid_text_representation or numeric_value_out_of_range or not_null_violation then raise exception 'Invalid guided procedure request';
end $function$;

revoke all on function private.sop_areas(), private.valid_sop_area(text), private.sop_plan_step_check(jsonb, jsonb),
  private.sop_require_qualification(public.sop_execution_plans, uuid), private.sop_step_evidence(uuid, uuid, text, jsonb, jsonb, numeric),
  private.sop_run_view(public.tasks) from public, anon, authenticated;
revoke all on function public.guided_sop_command(text, jsonb) from public, anon;
grant execute on function public.guided_sop_command(text, jsonb) to authenticated;

-- Department coverage register (§13.1).
create function public.sop_coverage_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare v_actor uuid := auth.uid(); v_company uuid := private.get_current_user_company_id(); v_role text := private.get_current_user_role();
  op public.operating_procedures; v_area text;
begin
  if v_actor is null or v_company is null or private.get_current_user_dealer_id() is not null or v_role like 'dealer%'
     or not exists (select 1 from public.app_users u where u.id = v_actor and u.company_id = v_company and u.is_active) then
    raise exception 'Action not permitted' using errcode = '42501';
  end if;
  if p_command = 'coverage.list' then
    return jsonb_build_object('can_manage', v_role in ('owner', 'admin'), 'areas', coalesce((
      select jsonb_agg(jsonb_build_object('code', a.code, 'label', a.label, 'status', s.status, 'procedures', s.procedures) order by a.ord)
      from private.sop_areas() a
      cross join lateral (
        select case
            when bool_or(x.has_plan) then 'covered'
            when bool_or(x.has_release) then 'instructions_only'
            when count(x.id) > 0 then 'draft'
            else 'missing' end as status,
          coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'title', x.title, 'owner_name', x.owner_name, 'released', x.has_release, 'execution_plan', x.has_plan,
            'review_overdue', x.review_due < (now() at time zone 'Asia/Kolkata')::date) order by x.title) filter (where x.id is not null), '[]'::jsonb) as procedures
        from (
          select op2.id, op2.title, op2.owner_name, op2.review_due,
            exists (select 1 from public.procedure_versions v where v.procedure_id = op2.id and v.status = 'released') as has_release,
            exists (select 1 from public.procedure_versions v join public.sop_execution_plans ep on ep.version_id = v.id
              where v.procedure_id = op2.id and v.status = 'released' and ep.status = 'released') as has_plan
          from public.operating_procedures op2
          where op2.company_id = v_company and op2.department_area = a.code and op2.is_active
        ) x
      ) s), '[]'::jsonb),
      'unassigned', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'title', u.title) order by u.title)
        from public.operating_procedures u where u.company_id = v_company and u.is_active and u.department_area is null), '[]'::jsonb));
  elsif p_command = 'area.set' then
    select * into op from public.operating_procedures where id = (p_payload->>'procedure_id')::uuid and company_id = v_company for update;
    if op.id is null then raise exception 'Procedure is unavailable'; end if;
    if not (v_role in ('owner', 'admin') or v_actor in (op.owner_id, op.backup_id)) then
      raise exception 'Only the process owner, backup or administrator can set the department' using errcode = '42501';
    end if;
    v_area := nullif(p_payload->>'area', '');
    if not private.valid_sop_area(v_area) then raise exception 'Choose one of the listed departments' using errcode = '22023'; end if;
    update public.operating_procedures set department_area = v_area where id = op.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (v_company, v_actor, 'operating_procedure.area_set', 'operating_procedure', op.id, jsonb_build_object('before', op.department_area, 'after', v_area));
    return public.sop_coverage_command('coverage.list', '{}'::jsonb);
  end if;
  raise exception 'Unknown coverage command' using errcode = '22023';
end;
$$;
revoke all on function public.sop_coverage_command(text, jsonb) from public, anon;
grant execute on function public.sop_coverage_command(text, jsonb) to authenticated;

-- Storage: SOP step photos (floor-media, folder sop_step) and documents (documents, folder sop-evidence).
drop policy if exists "floor media insert" on storage.objects;
create policy "floor media insert" on storage.objects
  for insert with check (
    bucket_id = 'floor-media'
    and (storage.foldername(name))[1] = public.get_current_user_company_id()::text
    and (storage.foldername(name))[2] in ('help_call', 'safety_incident', 'safety_permit', 'checklist_run', 'breakdown', 'ncr', 'sop_step')
    and public.get_current_user_role() in ('owner', 'admin', 'production_manager', 'production', 'factory_manager', 'quality', 'inventory_manager', 'dispatch_manager', 'dispatch',
      'sales_manager', 'sales', 'accounts')
  );
drop policy if exists "sop evidence documents insert" on storage.objects;
create policy "sop evidence documents insert" on storage.objects
  for insert with check (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = public.get_current_user_company_id()::text
    and (storage.foldername(name))[2] = 'sop-evidence'
    and public.get_current_user_role() in ('owner', 'admin', 'production_manager', 'production', 'factory_manager', 'quality', 'inventory_manager', 'dispatch_manager', 'dispatch',
      'sales_manager', 'sales', 'accounts')
  );
drop policy if exists "sop evidence documents read" on storage.objects;
create policy "sop evidence documents read" on storage.objects
  for select using (
    bucket_id = 'documents'
    and (storage.foldername(name))[1] = public.get_current_user_company_id()::text
    and (storage.foldername(name))[2] = 'sop-evidence'
    and public.get_current_user_role() in ('owner', 'admin', 'production_manager', 'production', 'factory_manager', 'quality', 'inventory_manager', 'dispatch_manager', 'dispatch',
      'sales_manager', 'sales', 'accounts', 'viewer')
  );
commit;
