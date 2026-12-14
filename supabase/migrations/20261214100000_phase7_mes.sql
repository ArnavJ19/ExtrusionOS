-- Phase 7: advanced MES and factory digitalization (directive §21–23).
--   §21  one execution record per production job, assembled from the existing evidence (lines, billets, pushes,
--        measurements, recipe actuals, stops, scrap, corrections, rework, quality, handoffs). Nothing is copied.
--   §22  press recipe revisions gain a scope (die, alloy, temper, billet diameter, quench and heat treatment
--        requirement) and approved limits per setting with their engineering source; limits are never defaulted.
--        Deviation data per run feeds the analysis in lib/production/recipe-deviation.ts.
--   §23  more device kinds, simulated / commissioned / not-confirmed mode, simulated packets never post evidence,
--        device connection health and rejected-packet logging. ExtrusionOS reads equipment; it never writes to a
--        PLC and does not replace interlocks, emergency stops or safety systems.
-- Additive only.

-- ---------------------------------------------------------------- §22 recipe scope and approved limits
alter table public.press_recipe_revisions
  add column applies_die_id uuid references public.dies(id),
  add column applies_alloy text check (applies_alloy is null or length(btrim(applies_alloy)) between 2 and 40),
  add column applies_temper text check (applies_temper is null or length(btrim(applies_temper)) between 1 and 20),
  add column applies_billet_diameter_mm numeric(8,2) check (applies_billet_diameter_mm is null or applies_billet_diameter_mm between 50 and 600),
  add column quench_requirement text check (quench_requirement is null or length(btrim(quench_requirement)) between 2 and 120),
  add column heat_treatment_requirement text check (heat_treatment_requirement is null or length(btrim(heat_treatment_requirement)) between 2 and 160),
  add column limits jsonb check (limits is null or jsonb_typeof(limits) = 'object'),
  add column limits_source text check (limits_source is null or length(btrim(limits_source)) between 10 and 300),
  add column scope_set_by uuid references auth.users(id),
  add column scope_set_at timestamptz,
  add constraint press_recipe_limits_need_source check (limits is null or limits = '{}'::jsonb or limits_source is not null);

create function private.p7_recipe_numeric_keys() returns text[] language sql immutable as $$
  select array['billet_temperature_c','container_temperature_c','die_temperature_c','billet_length_mm','ram_speed_mm_s',
    'exit_temperature_c','puller_force_kn','stretch_percent'] $$;

-- An approved or superseded revision keeps its scope and limits.
create function private.p7_recipe_scope_fixed() returns trigger language plpgsql as $$
begin
  if old.status <> 'draft' and (new.applies_die_id, new.applies_alloy, new.applies_temper, new.applies_billet_diameter_mm,
      new.quench_requirement, new.heat_treatment_requirement, new.limits, new.limits_source)
      is distinct from (old.applies_die_id, old.applies_alloy, old.applies_temper, old.applies_billet_diameter_mm,
      old.quench_requirement, old.heat_treatment_requirement, old.limits, old.limits_source) then
    raise exception 'An approved recipe keeps its scope and limits; draft a new revision' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger p7_recipe_scope_fixed before update on public.press_recipe_revisions
  for each row execute function private.p7_recipe_scope_fixed();

create function private.p7_valid_limits(p_limits jsonb, p_settings jsonb) returns text language plpgsql immutable as $$
declare e record; lo numeric; hi numeric; setpoint numeric;
begin
  if p_limits is null or p_limits = '{}'::jsonb then return null; end if;
  if jsonb_typeof(p_limits) <> 'object' then return 'Limits must be an object'; end if;
  for e in select * from jsonb_each(p_limits) loop
    if not e.key = any(private.p7_recipe_numeric_keys()) then return format('%s is not a numeric recipe setting', e.key); end if;
    if jsonb_typeof(e.value) <> 'object' or jsonb_typeof(e.value->'min') <> 'number' or jsonb_typeof(e.value->'max') <> 'number'
       or (e.value - array['min','max']) <> '{}'::jsonb then return format('%s needs a numeric min and max', e.key); end if;
    lo := (e.value->>'min')::numeric; hi := (e.value->>'max')::numeric;
    if lo > hi then return format('%s minimum is above its maximum', e.key); end if;
    if jsonb_typeof(p_settings->e.key) = 'number' then
      setpoint := (p_settings->>e.key)::numeric;
      if setpoint < lo or setpoint > hi then return format('The %s setpoint %s is outside its own limits', e.key, setpoint); end if;
    end if;
  end loop;
  return null;
end $$;

-- ---------------------------------------------------------------- §23 device kinds, mode and health
alter table private.foundry_edge_devices drop constraint foundry_edge_devices_kind_check;
alter table private.foundry_edge_devices add constraint foundry_edge_devices_kind_check check (kind in ('weighbridge','platform_scale',
  'spectrometer','press_plc','oven','energy_meter','tensile_tester','hardness_tester','digital_caliper','billet_furnace','die_oven','packaging_scale'));
alter table private.foundry_edge_devices add constraint foundry_edge_devices_measuring_calibrated check (
  kind not in ('tensile_tester','hardness_tester','digital_caliper','packaging_scale') or calibration_until is not null);
alter table private.foundry_edge_devices
  add column mode text not null default 'not_confirmed' check (mode in ('simulated','commissioned','not_confirmed')),
  add column mode_reference text check (mode_reference is null or length(btrim(mode_reference)) between 5 and 200),
  add column mode_set_by uuid references auth.users(id),
  add column mode_set_at timestamptz;
alter table public.foundry_instrument_events add column simulated boolean not null default false;

create table public.edge_device_health (
  device_id uuid primary key,
  company_id uuid not null,
  last_packet_at timestamptz,
  last_accepted_at timestamptz,
  accepted_count bigint not null default 0,
  duplicate_count bigint not null default 0,
  rejected_count bigint not null default 0,
  last_rejected_at timestamptz,
  last_rejection text,
  foreign key (company_id, device_id) references private.foundry_edge_devices(company_id, id)
);
alter table public.edge_device_health enable row level security;
revoke all on public.edge_device_health from public, anon, authenticated;
grant select on public.edge_device_health to authenticated;
create policy edge_device_health_read on public.edge_device_health for select to authenticated
  using (company_id = private.get_current_user_company_id()
    and private.get_current_user_role() = any(array['owner','admin','factory_manager','production_manager','production','quality','inventory_manager','dispatch_manager','dispatch']));

create function private.p7_device_health(p_company uuid, p_device uuid, p_outcome text, p_reason text default null) returns void
language plpgsql security definer set search_path = pg_catalog as $$
begin
  insert into public.edge_device_health as h(device_id, company_id, last_packet_at, last_accepted_at, accepted_count, duplicate_count,
    rejected_count, last_rejected_at, last_rejection)
  values (p_device, p_company, clock_timestamp(), case when p_outcome = 'accepted' then clock_timestamp() end,
    (p_outcome = 'accepted')::int, (p_outcome = 'duplicate')::int, (p_outcome = 'rejected')::int,
    case when p_outcome = 'rejected' then clock_timestamp() end, case when p_outcome = 'rejected' then left(p_reason, 200) end)
  on conflict (device_id) do update set last_packet_at = clock_timestamp(),
    last_accepted_at = case when p_outcome = 'accepted' then clock_timestamp() else h.last_accepted_at end,
    accepted_count = h.accepted_count + (p_outcome = 'accepted')::int,
    duplicate_count = h.duplicate_count + (p_outcome = 'duplicate')::int,
    rejected_count = h.rejected_count + (p_outcome = 'rejected')::int,
    last_rejected_at = case when p_outcome = 'rejected' then clock_timestamp() else h.last_rejected_at end,
    last_rejection = case when p_outcome = 'rejected' then left(p_reason, 200) else h.last_rejection end;
end $$;
revoke all on function private.p7_device_health(uuid, uuid, text, text) from public, anon, authenticated;

-- Called by the instrument API after a refused packet, so connection health shows rejections.
create function public.record_instrument_rejection(p_device uuid, p_token text, p_packet text, p_reason text) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare device private.foundry_edge_devices;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then raise exception 'Invalid instrument credential' using errcode = '42501'; end if;
  select * into device from private.foundry_edge_devices where id = p_device and enabled and token_digest = extensions.digest(p_token, 'sha256');
  if not found then raise exception 'Invalid instrument credential' using errcode = '42501'; end if;
  perform private.p7_device_health(device.company_id, device.id, 'rejected',
    coalesce(left(regexp_replace(coalesce(p_packet, ''), '[^A-Za-z0-9_.-]', '', 'g'), 72), '') || ': ' || left(coalesce(p_reason, 'refused'), 120));
end $$;
revoke all on function public.record_instrument_rejection(uuid, text, text, text) from public, authenticated;
grant execute on function public.record_instrument_rejection(uuid, text, text, text) to anon;
create or replace function public.ingest_foundry_instrument_packet(p_device uuid,p_token text,p_packet text,p_time timestamptz,
  p_subject_kind text,p_subject uuid,p_values jsonb) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  device private.foundry_edge_devices;
  event public.foundry_instrument_events;
  session public.weighing_sessions;
  homogenising public.foundry_homogenising_runs;
  ageing public.treatment_batches;
  event_id uuid;
  value numeric;
  weight numeric;
  unit text;
begin
  if p_token is null or p_token !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid instrument credential' using errcode = '42501';
  end if;
  select * into device from private.foundry_edge_devices
    where id=p_device and enabled and token_digest=extensions.digest(p_token,'sha256') for share;
  if not found then raise exception 'Invalid instrument credential' using errcode = '42501'; end if;
  if p_packet is null or p_packet !~ '^[A-Za-z0-9_.-]{1,72}$' or p_subject is null or p_time is null
      or not isfinite(p_time) or jsonb_typeof(p_values) is distinct from 'object' or octet_length(p_values::text)>12000 then
    raise exception 'Invalid instrument packet' using errcode = '23514';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_device::text||':'||p_packet,0));
  select * into event from public.foundry_instrument_events where instrument_id=p_device and packet_id=p_packet;
  if found then
    if (event.subject_kind,event.subject_id,event.measured_at,event.readings) is distinct from (p_subject_kind,p_subject,p_time,p_values) then
      raise exception 'Instrument packet ID was already used for different readings' using errcode = '23514';
    end if;
    perform private.p7_device_health(device.company_id, device.id, 'duplicate');
    return event.id;
  end if;
  if p_time not between clock_timestamp()-interval '7 days' and clock_timestamp()+interval '30 seconds'
      or (device.calibration_until is not null and device.calibration_until<(p_time at time zone 'Asia/Kolkata')::date) then
    raise exception 'Instrument capture is outside the supported clock or calibration window' using errcode = '23514';
  end if;
  if device.kind='weighbridge' and p_subject_kind='weighing_session' then
    select * into session from public.weighing_sessions
      where (company_id,id)=(device.company_id,p_subject) for update;
    unit := p_values->>'unit';
    value := private.instrument_number(p_values,'value',0.001,100000);
    weight := value*case unit when 't' then 1000 else 1 end;
    if not found or session.status<>'open' or session.instrument_ref<>device.code or session.calibration_valid_until<(p_time at time zone 'Asia/Kolkata')::date
      or p_time<session.opened_at or coalesce(unit,'') not in ('kg','t') or coalesce(p_values->>'reading','') not in ('gross','tare')
      or p_values->'stable' is distinct from 'true'::jsonb or p_values->>'vehicle' is distinct from session.vehicle_registration
      or weight not between 1 and 100000 or length(coalesce(p_values->>'slip',''))>80 then
      raise exception 'Stable gross or tare must match the open calibrated weighing session and vehicle' using errcode = '23514';
    end if;
  elsif device.kind='platform_scale' and coalesce(p_subject_kind,'') in ('heat','scrap_bin') then
    perform private.instrument_number(p_values,'weight_kg',0,100000);
    if p_values->'stable' is distinct from 'true'::jsonb
       or (p_subject_kind='heat' and not exists(select 1 from public.foundry_batches
         where (company_id,id,status,charge_basis)=(device.company_id,p_subject,'planned','weighed')))
       or (p_subject_kind='scrap_bin' and not exists(select 1 from public.foundry_aluminium_scrap
         where (company_id,id)=(device.company_id,p_subject))) then raise exception 'Scale reading must match a heat or bin in this company' using errcode = '23514'; end if;
  elsif device.kind='spectrometer' and p_subject_kind='heat' then
    if not private.valid_foundry_assay(p_values->'composition') or not exists(select 1 from public.foundry_batches
        where (company_id,id)=(device.company_id,p_subject) and status in ('melting','cast','homogenizing','ready')) then
      raise exception 'Spectrometer assay does not match an active heat or contains impossible percentages' using errcode = '23514';
    end if;
  elsif device.kind='oven' and coalesce(p_subject_kind,'') in ('homogenising','treatment') then
    value := private.instrument_number(p_values,'temperature_c',0,800);
    if p_subject_kind='homogenising' then
      select * into homogenising from public.foundry_homogenising_runs
        where (company_id,id,status,machine_id)=(device.company_id,p_subject,'running',device.machine_id)
          and p_time>=started_at for update;
    else
      select * into ageing from public.treatment_batches
        where (company_id,id,status,machine_id)=(device.company_id,p_subject,'running',device.machine_id)
          and p_time>=started_at for update;
    end if;
    if not found then raise exception 'Temperature reading must match an active treatment on this oven' using errcode = '23514'; end if;
  elsif device.kind='press_plc' and p_subject_kind='production_job' then
    if mod(private.instrument_number(p_values,'billet_count',0,10000000),1)<>0 or not exists(select 1 from public.production_jobs
      where (company_id,id,machine_id)=(device.company_id,p_subject,device.machine_id)) then
      raise exception 'Press data must match its job and machine' using errcode = '23514';
    end if;
    perform private.instrument_number(p_values,'cycle_seconds',0,86400);
    perform private.instrument_number(p_values,'pressure_bar',0,20000);
    perform private.instrument_number(p_values,'ram_mm_s',0,10000);
  elsif device.kind='energy_meter' and p_subject_kind='machine' and p_subject=device.machine_id then
    perform private.instrument_number(p_values,'kwh',0,999999999);
  elsif device.kind in ('tensile_tester','hardness_tester','digital_caliper') and p_subject_kind='production_job' then
    if not exists(select 1 from public.production_jobs where (company_id,id)=(device.company_id,p_subject)) then
      raise exception 'Test reading must match a production job in this company' using errcode = '23514';
    end if;
    if device.kind='tensile_tester' then
      perform private.instrument_number(p_values,'uts_mpa',0,1000);
      perform private.instrument_number(p_values,'yield_mpa',0,1000);
      perform private.instrument_number(p_values,'elongation_percent',0,100);
      if (p_values->>'yield_mpa')::numeric > (p_values->>'uts_mpa')::numeric then
        raise exception 'Yield strength cannot exceed tensile strength' using errcode = '23514';
      end if;
    elsif device.kind='hardness_tester' then
      perform private.instrument_number(p_values,'value',0,1000);
      if coalesce(p_values->>'scale','') not in ('webster','HB','HV','HRB') then
        raise exception 'State the hardness scale: webster, HB, HV or HRB' using errcode = '23514';
      end if;
    else
      perform private.instrument_number(p_values,'dimension_mm',0,5000);
      if coalesce(length(btrim(p_values->>'feature')),0) not between 1 and 60 then
        raise exception 'Name the measured feature' using errcode = '23514';
      end if;
    end if;
  elsif device.kind in ('billet_furnace','die_oven') and (
      (p_subject_kind='production_job' and exists(select 1 from public.production_jobs where (company_id,id)=(device.company_id,p_subject)))
      or (device.kind='die_oven' and p_subject_kind='die' and exists(select 1 from public.dies where (company_id,id)=(device.company_id,p_subject)))) then
    perform private.instrument_number(p_values,'temperature_c',0,800);
  elsif device.kind='packaging_scale' and p_subject_kind='packaging_job'
      and exists(select 1 from public.packaging_jobs where (company_id,id)=(device.company_id,p_subject)) then
    perform private.instrument_number(p_values,'weight_kg',0,100000);
    if p_values->'stable' is distinct from 'true'::jsonb then
      raise exception 'Packaging weight must be stable' using errcode = '23514';
    end if;
  else
    raise exception 'Instrument type does not support this record' using errcode = '23514';
  end if;
  insert into public.foundry_instrument_events(company_id,instrument_id,instrument_code,kind,subject_kind,subject_id,packet_id,measured_at,readings,simulated)
  values(device.company_id,device.id,device.code,device.kind,p_subject_kind,p_subject,p_packet,p_time,p_values,device.mode='simulated')
  returning id into event_id;
  perform private.p7_device_health(device.company_id, device.id, 'accepted');
  -- A simulated device's packets are kept as events only; they never become weighing or process evidence.
  if device.mode='simulated' then
    null;
  elsif device.kind='weighbridge' then
    insert into public.weighing_readings(id,company_id,session_id,kind,weight_value,unit,weight_kg,read_at,source,provider_ref,slip_ref,
      stable,vehicle_registration_read,recorded_by,instrument_event_id)
    values(gen_random_uuid(),device.company_id,session.id,p_values->>'reading',value,unit,weight,p_time,'device',event_id::text,p_values->>'slip',
      true,session.vehicle_registration,device.configured_by,event_id);
  elsif device.kind='oven' and p_subject_kind='homogenising' then
    insert into public.foundry_homogenising_observations(company_id,run_id,observed_at,temperature_c,reference,recorded_by,source,instrument_event_id)
    values(device.company_id,p_subject,p_time,value,device.code||' / '||p_packet,device.configured_by,'device',event_id);
  elsif device.kind='oven' and p_subject_kind='treatment' then
    insert into public.treatment_observations(company_id,batch_id,observed_at,temperature_c,instrument_ref,recorded_by,instrument_event_id)
    values(device.company_id,p_subject,p_time,value,device.code,device.configured_by,event_id);
  end if;
  return event_id;
end;
$$;
revoke all on function public.ingest_foundry_instrument_packet(uuid,text,text,timestamptz,text,uuid,jsonb) from public,authenticated;
grant execute on function public.ingest_foundry_instrument_packet(uuid,text,text,timestamptz,text,uuid,jsonb) to anon;


-- ---------------------------------------------------------------- §21 job execution record, §22 scope/deviations, §23 devices
create function private.p7_job_record(p_company uuid, p_job uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare j public.production_jobs; run public.press_recipe_runs; rev public.press_recipe_revisions; prof public.aluminium_profiles;
  billet_diameters numeric[]; mismatches text[] := '{}';
begin
  select * into j from public.production_jobs where (company_id, id) = (p_company, p_job);
  if not found then raise exception 'Production job is unavailable for this company' using errcode = '42501'; end if;
  select * into prof from public.aluminium_profiles where (company_id, id) = (p_company, j.profile_id);
  select * into run from public.press_recipe_runs where company_id = p_company and job_id = j.id;
  select * into rev from public.press_recipe_revisions where id = run.revision_id;
  select array_agg(distinct e.billet_diameter_mm) filter (where e.billet_diameter_mm is not null) into billet_diameters
    from public.production_push_events e where e.company_id = p_company and e.production_job_id = j.id and e.kind = 'push';
  if rev.id is not null then
    if rev.applies_die_id is not null and rev.applies_die_id is distinct from j.die_id then mismatches := array_append(mismatches, 'die'::text); end if;
    if rev.applies_alloy is not null and upper(rev.applies_alloy) is distinct from upper(prof.alloy) then mismatches := array_append(mismatches, 'alloy'::text); end if;
    if rev.applies_temper is not null and upper(rev.applies_temper) is distinct from upper(prof.temper) then mismatches := array_append(mismatches, 'temper'::text); end if;
    if rev.applies_billet_diameter_mm is not null and exists (select 1 from unnest(coalesce(billet_diameters, '{}')) d
         where abs(d - rev.applies_billet_diameter_mm) > 0.5) then mismatches := array_append(mismatches, 'billet diameter'::text); end if;
  end if;
  return jsonb_build_object(
    'job', jsonb_build_object('id', j.id, 'job_number', j.job_number, 'status', j.status, 'planned_date', j.planned_date, 'shift', j.shift,
      'operator_name', j.operator_name, 'completed_at', j.completed_at, 'drawing_revision', j.drawing_revision,
      'approved_drawing_revision_id', j.approved_drawing_revision_id),
    'order', (select jsonb_build_object('id', o.id, 'order_number', o.order_number) from public.orders o where (o.company_id, o.id) = (p_company, j.order_id)),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('order_item_id', l.order_item_id, 'planned_kg', l.planned_quantity_kg,
        'actual_kg', l.actual_quantity_kg, 'actual_pieces', l.actual_pieces) order by l.linked_at)
      from public.production_job_lines l where l.company_id = p_company and l.production_job_id = j.id), '[]'::jsonb),
    'profile', case when prof.id is not null then jsonb_build_object('id', prof.id, 'code', prof.profile_code, 'name', prof.profile_name,
      'alloy', prof.alloy, 'temper', prof.temper) end,
    'machine', (select jsonb_build_object('id', m.id, 'name', m.machine_name) from public.machines m where (m.company_id, m.id) = (p_company, j.machine_id)),
    'die', (select jsonb_build_object('id', d.id, 'die_number', d.die_number) from public.dies d where (d.company_id, d.id) = (p_company, j.die_id)),
    'billets', (select jsonb_build_object('issued', count(*), 'kg', sum(coalesce(b.measured_weight_kg, b.weight_kg)),
        'heats', coalesce(jsonb_agg(distinct fb.batch_number) filter (where fb.batch_number is not null), '[]'::jsonb),
        'outsourced', count(*) filter (where b.outsourced_batch_id is not null))
      from public.production_billet_issues i left join public.foundry_billets b on (b.company_id, b.id) = (i.company_id, i.billet_id)
      left join public.foundry_batches fb on (fb.company_id, fb.id) = (b.company_id, b.foundry_batch_id)
      where i.company_id = p_company and i.production_job_id = j.id),
    'pushes', (select jsonb_build_object('count', count(*) filter (where e.kind = 'push' and not exists (select 1 from public.production_push_events v
          where v.company_id = e.company_id and v.voids_event_id = e.id)),
        'voided', count(*) filter (where e.kind = 'void'), 'first_at', min(e.event_at) filter (where e.kind = 'push'),
        'last_at', max(e.event_at) filter (where e.kind = 'push'), 'operators', count(distinct e.operator_id),
        'billet_diameters_mm', coalesce(to_jsonb(billet_diameters), '[]'::jsonb))
      from public.production_push_events e where e.company_id = p_company and e.production_job_id = j.id),
    'measurements', (select jsonb_build_object('count', count(*), 'breakthrough_bar_avg', round(avg(m.breakthrough_bar), 1),
        'ram_speed_mm_s_avg', round(avg(m.ram_speed_mm_s), 2), 'butt_kg', sum(m.butt_kg), 'runout_m', sum(m.runout_length_m))
      from public.press_push_measurements m join public.production_push_events e on e.id = m.push_id
      where m.company_id = p_company and e.production_job_id = j.id),
    'segments', (select jsonb_build_object('count', count(*), 'started_at', min(s.starts_at), 'ended_at', max(s.ends_at), 'open', count(*) filter (where s.ends_at is null))
      from public.press_run_segments s where s.company_id = p_company and s.production_job_id = j.id),
    'recipe', jsonb_build_object('revision', case when rev.id is not null then jsonb_build_object('id', rev.id, 'revision', rev.revision,
        'settings', rev.settings, 'limits', rev.limits, 'quench_requirement', rev.quench_requirement) end,
      'actuals', run.actuals, 'scope_mismatches', to_jsonb(mismatches)),
    'downtime', (select jsonb_build_object('minutes', coalesce(round(sum(extract(epoch from (s.ends_at - s.starts_at)) / 60)), 0),
        'open', count(*) filter (where s.ends_at is null),
        'by_reason', coalesce((select jsonb_object_agg(x.reason, x.minutes) from (select s2.reason, round(sum(extract(epoch from (s2.ends_at - s2.starts_at)) / 60)) minutes
          from public.press_stops s2 where s2.company_id = p_company and s2.production_job_id = j.id and s2.ends_at is not null group by s2.reason) x), '{}'::jsonb))
      from public.press_stops s where s.company_id = p_company and s.production_job_id = j.id),
    'output', jsonb_build_object('input_billet_kg', j.input_billet_weight, 'actual_kg', j.actual_quantity_kg, 'good_kg', j.output_good_weight,
      'rejected_kg', j.rejected_weight, 'rework_kg', j.rework_weight, 'pieces', coalesce(j.actual_pieces, j.pieces), 'meters', j.actual_meters),
    'scrap', (select jsonb_build_object('recoverable_kg', coalesce(sum(l.weight_kg) filter (where l.recoverable), 0),
        'irrecoverable_kg', coalesce(sum(l.weight_kg) filter (where not l.recoverable), 0), 'lines', count(*))
      from public.production_scrap_lines l where l.company_id = p_company and l.production_job_id = j.id),
    'corrections', coalesce((select jsonb_agg(jsonb_build_object('at', c.created_at, 'reason', c.reason, 'prior_kg', c.prior_weight_kg,
        'corrected_kg', c.corrected_weight_kg) order by c.created_at) from public.production_output_corrections c
      where c.company_id = p_company and c.production_job_id = j.id), '[]'::jsonb),
    'rework', (select jsonb_build_object('count', count(*), 'approved_kg', sum(r.approved_weight_kg), 'rejected_kg', sum(r.rejected_weight_kg))
      from public.quality_rework_resolutions r where r.company_id = p_company and r.production_job_id = j.id),
    'quality', jsonb_build_object(
      'inspections', (select count(*) from public.quality_inspections q where q.company_id = p_company and q.production_job_id = j.id),
      'statuses', coalesce((select jsonb_object_agg(x.status, x.n) from (select q.status, count(*) n from public.quality_inspections q
        where q.company_id = p_company and q.production_job_id = j.id group by q.status) x), '{}'::jsonb),
      'final_qc', (select jsonb_build_object('records', count(*), 'accepted_kg', sum(f.accepted_kg), 'rejected_kg', sum(f.rejected_kg))
        from public.final_qc_records f where f.company_id = p_company and f.production_job_id = j.id),
      'device_tests', (select count(*) from public.foundry_instrument_events ev where ev.company_id = p_company and ev.subject_kind = 'production_job'
        and ev.subject_id = j.id and ev.kind in ('tensile_tester','hardness_tester','digital_caliper') and not ev.simulated)),
    'handoffs', jsonb_build_object(
      'finishing', (select count(*) from public.finishing_jobs x where x.company_id = p_company and x.production_job_id = j.id),
      'packaging', (select count(*) from public.packaging_jobs x where x.company_id = p_company and x.production_job_id = j.id),
      'stock_batches', (select count(*) from public.profile_stock_batches x where x.company_id = p_company and x.production_job_id = j.id)),
    'status_history', coalesce((select jsonb_agg(jsonb_build_object('at', h.created_at, 'from', h.previous_status, 'to', h.new_status, 'reason', h.reason) order by h.created_at)
      from (select * from public.production_job_status_history h where h.company_id = p_company and h.production_job_id = j.id order by h.created_at desc limit 30) h), '[]'::jsonb));
end $$;
revoke all on function private.p7_job_record(uuid, uuid) from public, anon, authenticated;

create function public.mes_command(p_command text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; company uuid; actor uuid; p jsonb := coalesce(p_payload, '{}'::jsonb); rev public.press_recipe_revisions;
  problem text; device private.foundry_edge_devices; prof public.aluminium_profiles;
begin
  if jsonb_typeof(p) <> 'object' then raise exception 'Payload must be an object' using errcode = '22023'; end if;
  case p_command
  when 'job.record' then
    a := private.olo_actor(private.olo_reader_roles()); company := (a->>'company')::uuid;
    return private.p7_job_record(company, (p->>'job_id')::uuid);

  when 'recipe.scope' then
    a := private.olo_actor(private.fs_press_managers()); company := (a->>'company')::uuid; actor := (a->>'actor')::uuid;
    select * into rev from public.press_recipe_revisions where (company_id, id) = (company, (p->>'revision_id')::uuid) for update;
    if not found then raise exception 'Recipe revision is unavailable for this company' using errcode = '42501'; end if;
    if rev.status <> 'draft' then raise exception 'Only a draft revision can take a scope and limits; draft a new revision' using errcode = '23514'; end if;
    problem := private.p7_valid_limits(p->'limits', rev.settings);
    if problem is not null then raise exception '%', problem using errcode = '23514'; end if;
    if (p->>'applies_die_id') is not null and not exists (select 1 from public.dies d where (d.company_id, d.id) = (company, (p->>'applies_die_id')::uuid)) then
      raise exception 'Choose a die from this company' using errcode = '23514';
    end if;
    update public.press_recipe_revisions set applies_die_id = (p->>'applies_die_id')::uuid, applies_alloy = nullif(btrim(p->>'applies_alloy'), ''),
      applies_temper = nullif(btrim(p->>'applies_temper'), ''), applies_billet_diameter_mm = (p->>'applies_billet_diameter_mm')::numeric,
      quench_requirement = nullif(btrim(p->>'quench_requirement'), ''), heat_treatment_requirement = nullif(btrim(p->>'heat_treatment_requirement'), ''),
      limits = nullif(p->'limits', '{}'::jsonb), limits_source = nullif(btrim(p->>'limits_source'), ''), scope_set_by = actor, scope_set_at = clock_timestamp()
    where id = rev.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'press_recipe.scope_set', 'press_recipe_revision', rev.id, jsonb_build_object('limits', p->'limits', 'limits_source', p->>'limits_source'));
    return jsonb_build_object('id', rev.id);

  when 'recipe.deviations' then
    a := private.olo_actor(private.fs_press_readers()); company := (a->>'company')::uuid;
    select * into prof from public.aluminium_profiles where (company_id, id) = (company, (p->>'profile_id')::uuid);
    if not found or not exists (select 1 from public.machines m where (m.company_id, m.id) = (company, (p->>'machine_id')::uuid)) then
      raise exception 'Choose a profile and press from this company' using errcode = '42501';
    end if;
    return jsonb_build_object(
      'revisions', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'revision', r.revision, 'status', r.status, 'settings', r.settings,
          'limits', r.limits, 'limits_source', r.limits_source, 'standard_recovery_percent', r.standard_recovery_percent,
          'standard_kg_per_hour', r.standard_kg_per_hour, 'applies_die_id', r.applies_die_id, 'applies_alloy', r.applies_alloy,
          'applies_temper', r.applies_temper, 'applies_billet_diameter_mm', r.applies_billet_diameter_mm,
          'quench_requirement', r.quench_requirement, 'heat_treatment_requirement', r.heat_treatment_requirement) order by r.revision desc)
        from public.press_recipe_revisions r where r.company_id = company and r.profile_id = prof.id and r.machine_id = (p->>'machine_id')::uuid), '[]'::jsonb),
      'runs', coalesce((select jsonb_agg(x order by x->>'recorded_at' desc) from (
          select jsonb_build_object('job_id', j.id, 'job_number', j.job_number, 'revision_id', e.revision_id, 'actuals', e.actuals,
            'recorded_at', e.recorded_at, 'die_id', j.die_id,
            'recovery_percent', case when j.input_billet_weight > 0 and j.actual_quantity_kg > 0 and j.actual_quantity_kg <= j.input_billet_weight
              then round(j.actual_quantity_kg * 100 / j.input_billet_weight, 2) end,
            'kg_per_hour', case when e.started_at is not null and j.completed_at > e.started_at and j.actual_quantity_kg > 0
              then round(j.actual_quantity_kg / (extract(epoch from (j.completed_at - e.started_at)) / 3600), 2) end) x
          from public.press_recipe_runs e join public.production_jobs j on (j.company_id, j.id) = (e.company_id, e.job_id)
          where e.company_id = company and e.profile_id = prof.id and e.machine_id = (p->>'machine_id')::uuid and e.actuals is not null
          order by e.recorded_at desc limit 200) q), '[]'::jsonb));

  when 'devices.list' then
    a := private.olo_actor(array['owner','admin','factory_manager','production_manager','production','quality','inventory_manager','dispatch_manager','dispatch']);
    company := (a->>'company')::uuid;
    return jsonb_build_object('can_manage', a->>'role' = any(array['owner','admin','factory_manager']),
      'devices', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'code', d.code, 'label', d.label, 'kind', d.kind, 'enabled', d.enabled,
          'mode', d.mode, 'mode_reference', d.mode_reference, 'calibration_until', d.calibration_until,
          'calibration_current', d.calibration_until is null or d.calibration_until >= private.business_today(),
          'last_packet_at', h.last_packet_at, 'last_accepted_at', h.last_accepted_at,
          'seconds_since_accepted', floor(extract(epoch from (clock_timestamp() - h.last_accepted_at)))::bigint, 'accepted_count', coalesce(h.accepted_count, 0),
          'duplicate_count', coalesce(h.duplicate_count, 0), 'rejected_count', coalesce(h.rejected_count, 0),
          'last_rejected_at', h.last_rejected_at, 'last_rejection', h.last_rejection) order by d.code)
        from private.foundry_edge_devices d left join public.edge_device_health h on h.device_id = d.id
        where d.company_id = company), '[]'::jsonb));

  when 'device.mode' then
    a := private.olo_actor(array['owner','admin','factory_manager']); company := (a->>'company')::uuid; actor := (a->>'actor')::uuid;
    if coalesce(p->>'mode', '') not in ('simulated','commissioned') then raise exception 'Choose simulated or commissioned' using errcode = '22023'; end if;
    if coalesce(length(btrim(p->>'reference')), 0) not between 5 and 200 then
      raise exception 'Give the commissioning record or the reason the device is simulated' using errcode = '22023';
    end if;
    update private.foundry_edge_devices set mode = p->>'mode', mode_reference = btrim(p->>'reference'), mode_set_by = actor, mode_set_at = clock_timestamp()
      where (company_id, id) = (company, (p->>'device_id')::uuid) returning * into device;
    if device.id is null then raise exception 'Device is unavailable for this company' using errcode = '42501'; end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'edge_device.mode_set', 'edge_device', device.id, jsonb_build_object('mode', device.mode, 'reference', device.mode_reference));
    return jsonb_build_object('id', device.id, 'mode', device.mode);

  else
    raise exception 'Unsupported MES command' using errcode = '22023';
  end case;
end $$;
revoke all on function public.mes_command(text, jsonb) from public, anon;
grant execute on function public.mes_command(text, jsonb) to authenticated;
