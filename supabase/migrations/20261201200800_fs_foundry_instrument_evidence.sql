begin;
set local lock_timeout = '5s';

create table private.foundry_edge_devices (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  code text not null check(code ~ '^[A-Za-z0-9_-]{2,40}$'),
  label text not null check(length(btrim(label)) between 2 and 80),
  kind text not null check(kind in ('weighbridge','platform_scale','spectrometer','press_plc','oven','energy_meter')),
  machine_id uuid,
  calibration_until date,
  token_digest bytea not null,
  enabled boolean not null default true,
  configured_by uuid not null references auth.users(id),
  configured_at timestamptz not null default clock_timestamp(),
  unique(company_id,code), unique(company_id,id),
  foreign key(company_id,machine_id) references public.machines(company_id,id),
  check ((kind in ('press_plc','oven','energy_meter'))=(machine_id is not null)),
  check (kind not in ('weighbridge','platform_scale','spectrometer','oven') or calibration_until is not null)
);
create index foundry_edge_devices_machine on private.foundry_edge_devices(company_id,machine_id) where machine_id is not null;
alter table private.foundry_edge_devices enable row level security;
revoke all on private.foundry_edge_devices from public,anon,authenticated;

create function public.configure_foundry_instrument(p_code text,p_label text,p_kind text,p_machine uuid,p_calibration date)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager']);
  device_id uuid;
  token text := encode(extensions.gen_random_bytes(32),'hex');
begin
  if p_machine is not null and not exists(select 1 from public.machines
    where (company_id,id)=(company,p_machine) and is_active and (p_kind<>'oven' or machine_type='aging_oven')) then
    raise exception 'Select an active same-company machine of the correct type' using errcode = '23514';
  end if;
  insert into private.foundry_edge_devices as d(company_id,code,label,kind,machine_id,calibration_until,token_digest,configured_by)
  values(company,p_code,btrim(p_label),p_kind,p_machine,p_calibration,extensions.digest(token,'sha256'),auth.uid())
  on conflict(company_id,code) do update set label=excluded.label,calibration_until=excluded.calibration_until,
    token_digest=excluded.token_digest,enabled=true,configured_by=excluded.configured_by,configured_at=clock_timestamp()
  where (d.kind,d.machine_id) is not distinct from (excluded.kind,excluded.machine_id)
  returning id into device_id;
  if device_id is null then raise exception 'Use a new code for a different instrument or machine' using errcode = '23514'; end if;
  return jsonb_build_object('id',device_id,'token',token);
end;
$$;
revoke all on function public.configure_foundry_instrument(text,text,text,uuid,date) from public,anon;
grant execute on function public.configure_foundry_instrument(text,text,text,uuid,date) to authenticated;

create function public.disable_foundry_instrument(p_device uuid) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare company uuid := private.foundry_actor(array['owner','admin','factory_manager']);
begin
  update private.foundry_edge_devices set enabled=false where (company_id,id)=(company,p_device);
  if not found then raise exception 'Instrument is unavailable for this company' using errcode = '42501'; end if;
end;
$$;
revoke all on function public.disable_foundry_instrument(uuid) from public,anon;
grant execute on function public.disable_foundry_instrument(uuid) to authenticated;

create function public.list_foundry_instruments(p_page integer default 1) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare company uuid := private.foundry_actor(array['owner','admin','factory_manager','production_manager','production','quality','inventory_manager','dispatch_manager','dispatch']);
begin
  if p_page is null or p_page not between 1 and 10000 then raise exception 'Invalid page'; end if;
  return (select jsonb_build_object('total',(select count(*) from private.foundry_edge_devices where company_id=company),
    'devices',coalesce(jsonb_agg(to_jsonb(x) order by x.code),'[]'))
    from (select id,code,label,kind,machine_id,calibration_until,enabled,configured_at
      from private.foundry_edge_devices where company_id=company order by code limit 10 offset 10*(p_page-1)) x);
end;
$$;
revoke all on function public.list_foundry_instruments(integer) from public,anon;
grant execute on function public.list_foundry_instruments(integer) to authenticated;

create table public.foundry_instrument_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  instrument_id uuid not null,
  instrument_code text not null,
  kind text not null,
  subject_kind text not null,
  subject_id uuid not null,
  packet_id text not null,
  measured_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  readings jsonb not null,
  unique(company_id,id), unique(instrument_id,packet_id),
  foreign key(company_id,instrument_id) references private.foundry_edge_devices(company_id,id)
);
create index foundry_instrument_events_time on public.foundry_instrument_events(company_id,measured_at desc,id);
create index foundry_instrument_events_subject on public.foundry_instrument_events(company_id,subject_kind,subject_id,measured_at desc);
create index foundry_instrument_events_instrument on public.foundry_instrument_events(company_id,instrument_id);
alter table public.foundry_instrument_events enable row level security;
revoke all on public.foundry_instrument_events from public,anon,authenticated;
grant select on public.foundry_instrument_events to authenticated;
create policy foundry_instrument_events_read on public.foundry_instrument_events for select to authenticated
  using(company_id=private.get_current_user_company_id() and private.get_current_user_role() in
    ('owner','admin','factory_manager','production_manager','production','quality','inventory_manager','dispatch_manager','dispatch'));
create trigger foundry_instrument_events_history before update or delete on public.foundry_instrument_events
  for each row execute function private.foundry_keep_history();

alter table public.weighing_readings add column instrument_event_id uuid,
  add constraint weighing_readings_instrument_event_fk foreign key(company_id,instrument_event_id)
    references public.foundry_instrument_events(company_id,id);
alter table public.foundry_charge_lines add column instrument_event_id uuid,
  add constraint foundry_charge_instrument_event_fk foreign key(company_id,instrument_event_id)
    references public.foundry_instrument_events(company_id,id);
alter table public.foundry_chemistry_tests add column instrument_event_id uuid,
  add constraint chemistry_instrument_event_fk foreign key(company_id,instrument_event_id)
    references public.foundry_instrument_events(company_id,id);
alter table public.scrap_yard_weighings add column instrument_event_id uuid,
  add constraint scrap_yard_instrument_event_fk foreign key(company_id,instrument_event_id)
    references public.foundry_instrument_events(company_id,id);
alter table public.foundry_homogenising_observations add column instrument_event_id uuid,
  add constraint homogenising_instrument_event_fk foreign key(company_id,instrument_event_id)
    references public.foundry_instrument_events(company_id,id);
alter table public.treatment_observations add column instrument_event_id uuid,
  add constraint treatment_instrument_event_fk foreign key(company_id,instrument_event_id)
    references public.foundry_instrument_events(company_id,id);
create unique index instrument_event_weighing_once on public.weighing_readings(instrument_event_id) where instrument_event_id is not null;
create unique index instrument_event_charge_once on public.foundry_charge_lines(instrument_event_id) where instrument_event_id is not null;
create unique index instrument_event_chemistry_once on public.foundry_chemistry_tests(instrument_event_id) where instrument_event_id is not null;
create unique index instrument_event_bin_count_once on public.scrap_yard_weighings(instrument_event_id) where instrument_event_id is not null;
create unique index instrument_event_homogenising_once on public.foundry_homogenising_observations(instrument_event_id) where instrument_event_id is not null;
create unique index instrument_event_treatment_once on public.treatment_observations(instrument_event_id) where instrument_event_id is not null;

create function private.require_weighing_device_evidence() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if (new.source='device')<>(new.instrument_event_id is not null) then
    raise exception 'Device weight requires a verified edge reading. Enter other slips as manual.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.require_weighing_device_evidence() from public,anon,authenticated;
create trigger zz_require_weighing_provenance before insert on public.weighing_readings
  for each row execute function private.require_weighing_device_evidence();
create trigger zz_weighing_readings_immutable before update or delete on public.weighing_readings
  for each row execute function private.foundry_keep_history();

create function private.attach_charge_scale_reading() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  sheet public.foundry_charge_sheets;
  packet uuid;
  event public.foundry_instrument_events;
begin
  select * into sheet from public.foundry_charge_sheets where (company_id,id)=(new.company_id,new.sheet_id);
  select (x->>'reading_id')::uuid into packet from jsonb_array_elements(sheet.weighed_lots) x
    where (x->>'lot_id')::uuid=coalesce(new.scrap_lot_id,new.external_lot_id)
      and x->>'kind'=case when new.scrap_lot_id is not null then 'scrap' else 'external' end;
  if packet is null then return new; end if;
  select * into event from public.foundry_instrument_events
    where (company_id,id,kind,subject_kind,subject_id)=(new.company_id,packet,'platform_scale','heat',sheet.heat_id);
  if not found or (event.readings->>'weight_kg')::numeric is distinct from new.charge_kg then
    raise exception 'Scale packet must match the measured weight and the same heat' using errcode = '23514';
  end if;
  new.instrument_event_id := event.id;
  new.weight_reference := event.instrument_code||' / '||event.packet_id;
  return new;
end;
$$;
revoke all on function private.attach_charge_scale_reading() from public,anon,authenticated;
create trigger foundry_charge_scale_reading before insert on public.foundry_charge_lines
  for each row execute function private.attach_charge_scale_reading();

create function public.record_instrument_scrap_count(p_lot uuid,p_label text,p_event uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','factory_manager','inventory_manager','production_manager','production']);
  event public.foundry_instrument_events;
  count_id uuid;
begin
  select * into event from public.foundry_instrument_events
    where (company_id,id,kind,subject_kind,subject_id)=(company,p_event,'platform_scale','scrap_bin',p_lot) for update;
  if not found then raise exception 'Scale packet is unavailable for this bin' using errcode = '23514'; end if;
  select id into count_id from public.scrap_yard_weighings where company_id=company and instrument_event_id=p_event;
  if found then return count_id; end if;
  count_id := public.record_scrap_bin_count(p_lot,p_label,(event.readings->>'weight_kg')::numeric,left(event.instrument_code||' / '||event.packet_id,80));
  update public.scrap_yard_weighings set instrument_event_id=p_event,recorded_at=event.measured_at
    where (company_id,id)=(company,count_id);
  return count_id;
end;
$$;
revoke all on function public.record_instrument_scrap_count(uuid,text,uuid) from public,anon;
grant execute on function public.record_instrument_scrap_count(uuid,text,uuid) to authenticated;

create function public.record_instrument_foundry_sample(p_heat uuid,p_spec uuid,p_stage text,p_event uuid,p_notes text)
returns uuid language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.foundry_actor(array['owner','admin','quality','factory_manager','production_manager']);
  event public.foundry_instrument_events;
  sample uuid;
begin
  select * into event from public.foundry_instrument_events
    where (company_id,id,kind,subject_kind,subject_id)=(company,p_event,'spectrometer','heat',p_heat) for update;
  if not found then raise exception 'Spectrometer packet is unavailable for this heat' using errcode = '23514'; end if;
  select id into sample from public.foundry_chemistry_tests where company_id=company and instrument_event_id=p_event;
  if found then return sample; end if;
  sample := private.write_foundry_chemistry(p_heat,p_spec,p_stage,event.readings->'composition',
    event.instrument_code||' / '||event.packet_id,p_notes,'device');
  update public.foundry_chemistry_tests set instrument_event_id=p_event where (company_id,id)=(company,sample);
  return sample;
end;
$$;
revoke all on function public.record_instrument_foundry_sample(uuid,uuid,text,uuid,text) from public,anon;
grant execute on function public.record_instrument_foundry_sample(uuid,uuid,text,uuid,text) to authenticated;

create function private.instrument_number(p_values jsonb,p_key text,p_min numeric,p_max numeric) returns numeric
language plpgsql immutable set search_path = pg_catalog as $$
declare value numeric;
begin
  if jsonb_typeof(p_values->p_key) is distinct from 'number' then
    raise exception 'Missing numeric instrument reading %',p_key using errcode = '23514';
  end if;
  value := (p_values->>p_key)::numeric;
  if value not between p_min and p_max or value<>round(value,3) then
    raise exception 'Instrument reading is out of range: %',p_key using errcode = '23514';
  end if;
  return value;
end;
$$;
revoke all on function private.instrument_number(jsonb,text,numeric,numeric) from public,anon,authenticated;

create function public.ingest_foundry_instrument_packet(p_device uuid,p_token text,p_packet text,p_time timestamptz,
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
  else
    raise exception 'Instrument type does not support this record' using errcode = '23514';
  end if;
  insert into public.foundry_instrument_events(company_id,instrument_id,instrument_code,kind,subject_kind,subject_id,packet_id,measured_at,readings)
  values(device.company_id,device.id,device.code,device.kind,p_subject_kind,p_subject,p_packet,p_time,p_values)
  returning id into event_id;
  if device.kind='weighbridge' then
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

commit;
