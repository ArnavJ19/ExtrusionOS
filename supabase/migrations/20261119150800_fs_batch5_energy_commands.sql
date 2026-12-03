begin;
set local lock_timeout = '5s';

create table private.energy_command_requests (
  company_id uuid not null references public.companies(id) on delete restrict,
  request_id uuid not null,
  actor_id uuid not null references public.app_users(id) on delete restrict,
  command text not null,
  payload_hash text not null,
  result jsonb not null,
  primary key (company_id, request_id)
);
revoke all on private.energy_command_requests from public,anon,authenticated;

create function private.energy_decimal(p_value jsonb,p_max numeric) returns numeric
language plpgsql immutable set search_path=pg_catalog as $$
declare amount numeric;
begin
  if jsonb_typeof(p_value) is distinct from 'number' then
    raise exception 'Enter a nonnegative decimal with at most two decimal places' using errcode='22023';
  end if;
  amount := (p_value #>> '{}')::numeric;
  if amount < 0 or amount > p_max or amount <> round(amount,2) then
    raise exception 'Enter a nonnegative decimal within range and with at most two decimal places' using errcode='22023';
  end if;
  return amount;
end $$;
revoke all on function private.energy_decimal(jsonb,numeric) from public,anon,authenticated;

create function private.energy_reading_cost(p_consumption numeric,p_rate numeric,p_production numeric)
returns table(total numeric,per_kg numeric)
language plpgsql immutable set search_path=pg_catalog as $$
begin
  if p_consumption is null or p_consumption < 0 or p_production < 0 then
    raise exception 'Review the recorded consumption and production before changing the rate' using errcode='23514';
  end if;
  total := round(p_consumption * p_rate,2);
  per_kg := case when p_production > 0 then round(total / p_production,4) end;
  if total > 9999999999.99 or per_kg > 9999.9999 then
    raise exception 'Calculated energy amount exceeds the supported range' using errcode='22023';
  end if;
  return next;
end $$;
revoke all on function private.energy_reading_cost(numeric,numeric,numeric) from public,anon,authenticated;

create function public.apply_energy_command(p_request uuid,p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  actor uuid := auth.uid();
  prior private.energy_command_requests;
  request_hash text;
  source_request jsonb;
  source public.energy_sources%rowtype;
  reading public.energy_readings%rowtype;
  new_source_name text;
  rate numeric;
  expected_rate numeric;
  opening numeric;
  closing numeric;
  production numeric;
  meter_date date;
  machine text;
  cost record;
  result jsonb;
begin
  if company is null or actor is null or private.get_current_user_dealer_id() is not null or
    coalesce(private.get_current_user_role(),'') not in ('owner','admin','production_manager') then
    raise exception 'Permission denied to change energy records' using errcode='42501';
  end if;
  if p_request is null or p_command is null or p_command not in ('save_source','source_rate','record_reading','reading_rate')
    or jsonb_typeof(p_payload) is distinct from 'object' or octet_length(p_payload::text) > 4000 then
    raise exception 'Invalid energy command' using errcode='22023';
  end if;
  if p_payload - (case p_command
    when 'save_source' then array['name','energy_type','unit','rate']
    when 'record_reading' then array['source','machine','reading_date','opening','closing','production_kg','rate']
    else array['id','expected_rate','rate'] end) <> '{}'::jsonb then
    raise exception 'Invalid energy fields' using errcode='22023';
  end if;

  request_hash := encode(extensions.digest(convert_to(p_payload::text,'UTF8'),'sha256'),'hex');
  perform pg_advisory_xact_lock(hashtextextended('energy:' || company::text || ':' || p_request::text,0));
  select * into prior from private.energy_command_requests where company_id=company and request_id=p_request;
  if found then
    if prior.actor_id <> actor or prior.command <> p_command or prior.payload_hash <> request_hash then
      raise exception 'This energy request was already used with different details' using errcode='23514';
    end if;
    return prior.result;
  end if;

  rate := private.energy_decimal(p_payload->'rate',99999999.99);
  if p_command='record_reading' then
    opening := private.energy_decimal(p_payload->'opening',9999999999.99);
    closing := private.energy_decimal(p_payload->'closing',9999999999.99);
    production := private.energy_decimal(p_payload->'production_kg',9999999999.99);
    machine := nullif(btrim(p_payload->>'machine'),'');
    if machine is null or length(machine)>160 or jsonb_typeof(p_payload->'machine') is distinct from 'string'
      or coalesce(p_payload->>'reading_date','') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Enter the machine and meter reading date' using errcode='22023';
    end if;
    if closing < opening then raise exception 'Closing reading cannot be less than opening reading' using errcode='23514'; end if;
    meter_date := (p_payload->>'reading_date')::date;
    select * into cost from private.energy_reading_cost(closing - opening,rate,production);
  end if;

  if p_command in ('save_source','record_reading') then
    source_request := case when p_command='save_source' then (p_payload - 'rate') || '{"kind":"new"}'::jsonb
      else p_payload->'source' end;
    if jsonb_typeof(source_request) is distinct from 'object' then
      raise exception 'Choose an energy source' using errcode='22023';
    end if;
    if source_request->>'kind'='existing' then
      if source_request - array['kind','id'] <> '{}'::jsonb then raise exception 'Invalid energy fields' using errcode='22023'; end if;
      select * into source from public.energy_sources where company_id=company and id=(source_request->>'id')::uuid and is_active for share;
      if not found then raise exception 'The energy source is unavailable' using errcode='23503'; end if;
    elsif source_request->>'kind'='new' then
      if source_request - array['kind','name','energy_type','unit'] <> '{}'::jsonb then
        raise exception 'Invalid energy fields' using errcode='22023';
      end if;
      new_source_name := nullif(btrim(source_request->>'name'),'');
      if new_source_name is null or length(new_source_name)>160 or jsonb_typeof(source_request->'name') is distinct from 'string'
        or coalesce(source_request->>'energy_type','') not in (
          'electricity','grid_electricity','solar','dg_electricity','natural_gas','diesel','furnace_oil','lpg','compressed_air','other')
        or coalesce(source_request->>'unit','') not in ('kWh','litres','kg','cubic_m','units') then
        raise exception 'Enter a valid energy source name, type and unit' using errcode='22023';
      end if;
      insert into public.energy_sources(company_id,source_name,energy_type,unit,default_rate_per_unit)
      values(company,new_source_name,source_request->>'energy_type',source_request->>'unit',rate)
      on conflict on constraint energy_sources_company_name_unique do nothing;
      select * into source from public.energy_sources s where s.company_id=company and s.source_name=new_source_name for share;
      if not found or not source.is_active or source.energy_type <> source_request->>'energy_type' or source.unit <> source_request->>'unit'
        or (p_command='save_source' and source.default_rate_per_unit <> rate) then
        raise exception 'A source with this name already exists. Select it or use its rate control.' using errcode='23505';
      end if;
    else
      raise exception 'Choose an energy source' using errcode='22023';
    end if;
  else
    expected_rate := private.energy_decimal(p_payload->'expected_rate',99999999.99);
  end if;

  if p_command='source_rate' then
    select * into source from public.energy_sources where company_id=company and id=(p_payload->>'id')::uuid for update;
    if not found then raise exception 'The energy source is unavailable' using errcode='23503'; end if;
    if source.default_rate_per_unit <> expected_rate then
      raise exception 'The default rate changed since you opened the source. Refresh and review it.' using errcode='40001';
    end if;
    if source.default_rate_per_unit <> rate then
      update public.energy_sources set default_rate_per_unit=rate, updated_at=clock_timestamp()
      where company_id=company and id=source.id returning * into source;
    end if;
  elsif p_command='record_reading' then
    insert into public.energy_readings(company_id,machine_id,reading_date,energy_type,opening_reading,closing_reading,
      consumption,unit,rate_per_unit,total_cost,production_kg,cost_per_kg,energy_source_id,source_name,recorded_by,rate_locked_at)
    values(company,machine,meter_date,source.energy_type,opening,closing,closing-opening,source.unit,rate,cost.total,
      production,cost.per_kg,source.id,source.source_name,actor,clock_timestamp()) returning * into reading;
  elsif p_command='reading_rate' then
    select * into reading from public.energy_readings where company_id=company and id=(p_payload->>'id')::uuid for update;
    if not found then raise exception 'The energy reading is unavailable' using errcode='23503'; end if;
    if reading.rate_per_unit <> expected_rate then
      raise exception 'The rate changed since you opened the reading. Refresh and review it.' using errcode='40001';
    end if;
    if reading.rate_per_unit <> rate then
      select * into cost from private.energy_reading_cost(reading.consumption,rate,reading.production_kg);
      update public.energy_readings set rate_per_unit=rate,total_cost=cost.total,cost_per_kg=cost.per_kg,rate_locked_at=clock_timestamp()
      where company_id=company and id=reading.id returning * into reading;
    end if;
  end if;

  result := case when p_command in ('save_source','source_rate') then
    jsonb_build_object('id',source.id,'default_rate_per_unit',source.default_rate_per_unit)
    else to_jsonb(reading) - array['company_id','branch_id','expense_ledger_id','recorded_by','created_at','rate_locked_at'] end;
  insert into private.energy_command_requests(company_id,request_id,actor_id,command,payload_hash,result)
  values(company,p_request,actor,p_command,request_hash,result);
  return result;
end $$;

create trigger audit_row_energy_sources after insert or update on public.energy_sources
for each row execute function private.audit_row_change('energy','source_name');
revoke insert,update,delete,truncate on public.energy_sources,public.energy_readings from public,anon,authenticated;
revoke all on function public.apply_energy_command(uuid,text,jsonb) from public,anon;
grant execute on function public.apply_energy_command(uuid,text,jsonb) to authenticated;

commit;
