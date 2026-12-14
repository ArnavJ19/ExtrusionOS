-- Phase 6: foundry and billet intelligence (directive §17–20).
--   §18  charge-mix advisor inputs: charge materials (primary aluminium, master alloys, alloying metals) with
--        recorded composition, element recoveries with assay uncertainty, and an input read that never shows
--        prices to roles outside accounts. The optimisation itself runs in lib/foundry/charge-advisor.ts.
--   §19  actual heat costing: metal from the posted weighed charge sheet at landed purchase value, master
--        alloy additions, conversion costs, reject and dross credits, irrecoverable loss, accepted billet kg,
--        actual cost per kg, and variance against an approved standard (maker-checker).
--        A credited reject or dross lot carries its value once; a later heat that remelts it is charged that
--        value, so neither inventory value nor scrap credit is counted twice.
--   §20  no change: cast-loss review and count-sheet approval already need a person other than the recorder.
-- Additive only. Price-bearing tables are readable only by owner, admin and accounts.

create function private.p6_cost_roles() returns text[] language sql immutable as $$ select array['owner','admin','accounts'] $$;
create function private.p6_foundry_roles() returns text[] language sql immutable as $$
  select array['owner','admin','factory_manager','production_manager','production','quality'] $$;
create function private.p6_metallurgy_roles() returns text[] language sql immutable as $$
  select array['owner','admin','factory_manager','quality'] $$;
create function private.p6_cost_readable(p_company uuid) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select p_company = private.get_current_user_company_id()
    and coalesce(private.get_current_user_role() = any(private.p6_cost_roles()), false) $$;
revoke all on function private.p6_cost_roles(), private.p6_foundry_roles(), private.p6_metallurgy_roles(),
  private.p6_cost_readable(uuid) from public, anon;
grant execute on function private.p6_cost_readable(uuid) to authenticated;

-- A composition is element -> percent, as recorded by an assay or a supplier certificate.
create function private.p6_valid_composition(p jsonb) returns boolean language plpgsql immutable as $$
declare e record; total numeric := 0;
begin
  if p is null or jsonb_typeof(p) <> 'object' or p = '{}' or (select count(*) from jsonb_object_keys(p)) > 40 then return false; end if;
  for e in select * from jsonb_each(p) loop
    if e.key !~ '^[A-Z][a-z]?$' or jsonb_typeof(e.value) <> 'number'
       or (e.value #>> '{}')::numeric < 0 or (e.value #>> '{}')::numeric > 100 then return false; end if;
    total := total + (e.value #>> '{}')::numeric;
  end loop;
  return total <= 100.5;
end $$;

create table public.foundry_charge_materials (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  name text not null check (length(btrim(name)) between 2 and 80),
  kind text not null check (kind in ('primary_aluminium','master_alloy','alloying_metal')),
  composition jsonb not null check (private.p6_valid_composition(composition)),
  certificate_reference text not null check (length(btrim(certificate_reference)) between 2 and 120),
  active boolean not null default true,
  recorded_by uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (company_id, id)
);
create unique index foundry_charge_materials_name on public.foundry_charge_materials(company_id, lower(btrim(name)));

create table public.foundry_charge_material_prices (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  material_id uuid not null,
  cost_per_kg numeric(14,4) not null check (cost_per_kg > 0 and cost_per_kg < 100000),
  effective_from date not null,
  reference text not null check (length(btrim(reference)) between 2 and 120),
  recorded_by uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (company_id, material_id, effective_from),
  foreign key (company_id, material_id) references public.foundry_charge_materials(company_id, id)
);

create table public.foundry_element_recoveries (
  company_id uuid not null references public.companies(id),
  element text not null check (element ~ '^[A-Z][a-z]?$'),
  recovery_percent numeric(6,2) not null check (recovery_percent > 0 and recovery_percent <= 100),
  assay_uncertainty_percent numeric(8,4) not null check (assay_uncertainty_percent >= 0 and assay_uncertainty_percent <= 5),
  source_reference text not null check (length(btrim(source_reference)) between 2 and 160),
  set_by uuid not null references auth.users(id),
  set_at timestamptz not null default clock_timestamp(),
  primary key (company_id, element)
);

create table public.foundry_cost_standards (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  alloy text not null check (length(btrim(alloy)) between 2 and 40),
  effective_from date not null,
  metal_per_kg numeric(14,4) not null check (metal_per_kg >= 0),
  additions_per_kg numeric(14,4) not null check (additions_per_kg >= 0),
  conversion_per_kg numeric(14,4) not null check (conversion_per_kg >= 0),
  credits_per_kg numeric(14,4) not null check (credits_per_kg >= 0),
  basis text not null check (length(btrim(basis)) between 5 and 500),
  status text not null default 'proposed' check (status in ('proposed','approved','rejected')),
  proposed_by uuid not null references auth.users(id),
  proposed_at timestamptz not null default clock_timestamp(),
  decided_by uuid references auth.users(id),
  decided_at timestamptz,
  check ((status = 'proposed') = (decided_by is null)),
  check (decided_by is null or decided_by <> proposed_by),
  check (metal_per_kg + additions_per_kg + conversion_per_kg - credits_per_kg > 0)
);
create unique index foundry_cost_standards_one_approved on public.foundry_cost_standards(company_id, upper(alloy), effective_from) where status = 'approved';

create table public.foundry_heat_costs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  heat_id uuid not null,
  alloy text not null,
  charged_kg numeric(14,3) not null,
  additions_kg numeric(14,3) not null,
  accepted_kg numeric(14,3) not null check (accepted_kg > 0),
  reject_kg numeric(14,3) not null,
  dross_kg numeric(14,3) not null,
  irrecoverable_kg numeric(14,3) not null,
  metal_cost numeric(16,2) not null,
  additions_cost numeric(16,2) not null,
  conversion_cost numeric(16,2) not null,
  melt_value_per_kg numeric(14,4) not null,
  reject_credit numeric(16,2) not null,
  dross_credit_per_kg numeric(14,4) not null,
  dross_credit numeric(16,2) not null,
  net_cost numeric(16,2) not null,
  actual_per_kg numeric(14,4) not null,
  standard_id uuid references public.foundry_cost_standards(id),
  breakdown jsonb not null,
  finalized_by uuid not null references auth.users(id),
  finalized_at timestamptz not null default clock_timestamp(),
  unique (company_id, heat_id), unique (company_id, id),
  foreign key (company_id, heat_id) references public.foundry_batches(company_id, id)
);

-- One value per in-house lot: a credit from the heat that made it, or a value accounts recorded once.
create table public.foundry_metal_values (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  scrap_lot_id uuid not null,
  value_per_kg numeric(14,4) not null check (value_per_kg >= 0 and value_per_kg < 100000),
  basis text not null check (basis in ('heat_reject','heat_dross','recorded')),
  heat_cost_id uuid,
  reference text not null check (length(btrim(reference)) between 2 and 160),
  recorded_by uuid not null references auth.users(id),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (company_id, scrap_lot_id),
  check ((basis = 'recorded') = (heat_cost_id is null)),
  foreign key (company_id, scrap_lot_id) references public.foundry_aluminium_scrap(company_id, id),
  foreign key (company_id, heat_cost_id) references public.foundry_heat_costs(company_id, id)
);

alter table public.foundry_charge_materials enable row level security;
alter table public.foundry_charge_material_prices enable row level security;
alter table public.foundry_element_recoveries enable row level security;
alter table public.foundry_cost_standards enable row level security;
alter table public.foundry_heat_costs enable row level security;
alter table public.foundry_metal_values enable row level security;
revoke all on public.foundry_charge_materials, public.foundry_charge_material_prices, public.foundry_element_recoveries,
  public.foundry_cost_standards, public.foundry_heat_costs, public.foundry_metal_values from public, anon, authenticated;
grant select on public.foundry_charge_materials, public.foundry_charge_material_prices, public.foundry_element_recoveries,
  public.foundry_cost_standards, public.foundry_heat_costs, public.foundry_metal_values to authenticated;
create policy foundry_charge_materials_read on public.foundry_charge_materials for select to authenticated using (private.foundry_readable(company_id));
create policy foundry_element_recoveries_read on public.foundry_element_recoveries for select to authenticated using (private.foundry_readable(company_id));
create policy foundry_charge_material_prices_read on public.foundry_charge_material_prices for select to authenticated using (private.p6_cost_readable(company_id));
create policy foundry_cost_standards_read on public.foundry_cost_standards for select to authenticated using (private.p6_cost_readable(company_id));
create policy foundry_heat_costs_read on public.foundry_heat_costs for select to authenticated using (private.p6_cost_readable(company_id));
create policy foundry_metal_values_read on public.foundry_metal_values for select to authenticated using (private.p6_cost_readable(company_id));

create trigger foundry_charge_material_prices_history before update or delete on public.foundry_charge_material_prices
  for each row execute function private.foundry_keep_history();
create trigger foundry_heat_costs_history before update or delete on public.foundry_heat_costs
  for each row execute function private.foundry_keep_history();
create trigger foundry_metal_values_history before update or delete on public.foundry_metal_values
  for each row execute function private.foundry_keep_history();

create function private.p6_standard_decision_only() returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' or old.status <> 'proposed'
     or (to_jsonb(new) - array['status','decided_by','decided_at']) <> (to_jsonb(old) - array['status','decided_by','decided_at']) then
    raise exception 'A cost standard is fixed once proposed; propose a new one' using errcode = '23514';
  end if;
  return coalesce(new, old);
end $$;
create trigger foundry_cost_standards_decision before update or delete on public.foundry_cost_standards
  for each row execute function private.p6_standard_decision_only();

-- Landed value per kg of a charge lot, excluding GST (input credit). Null when the value is not on record.
create function private.p6_lot_value(p_company uuid, p_kind text, p_lot uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare v public.foundry_metal_values; s public.foundry_aluminium_scrap; x public.foundry_external_aluminium_sources; receipt numeric;
begin
  if p_kind = 'scrap' then
    select * into v from public.foundry_metal_values where (company_id, scrap_lot_id) = (p_company, p_lot);
    if found then return jsonb_build_object('value_per_kg', v.value_per_kg, 'basis', v.basis); end if;
    select * into s from public.foundry_aluminium_scrap where (company_id, id) = (p_company, p_lot);
    if s.scrap_source = 'incoming' then
      if s.base_amount is not null and s.weight_kg > 0 then
        return jsonb_build_object('value_per_kg', round((s.base_amount + coalesce(s.freight_amount,0) - coalesce(s.discount_amount,0)) / s.weight_kg, 4), 'basis', 'purchase_bill');
      end if;
      select r.rate_per_kg into receipt from public.foundry_scrap_receipts r
        where r.company_id = p_company and r.accepted_scrap_id = p_lot and r.rate_per_kg is not null;
      if receipt is not null then return jsonb_build_object('value_per_kg', receipt, 'basis', 'receipt_rate'); end if;
      return jsonb_build_object('value_per_kg', null, 'basis', 'purchase bill not entered');
    end if;
    return jsonb_build_object('value_per_kg', null, 'basis', 'in-house lot has no recorded metal value');
  end if;
  select * into x from public.foundry_external_aluminium_sources where (company_id, id) = (p_company, p_lot);
  if x.base_amount is not null and x.weight_kg > 0 then
    return jsonb_build_object('value_per_kg', round((x.base_amount + coalesce(x.freight_amount,0) - coalesce(x.discount_amount,0)) / x.weight_kg, 4), 'basis', 'purchase_bill');
  end if;
  return jsonb_build_object('value_per_kg', null, 'basis', 'purchase bill not entered');
end $$;
revoke all on function private.p6_lot_value(uuid, text, uuid), private.p6_valid_composition(jsonb) from public, anon, authenticated;

create function private.p6_material_price(p_company uuid, p_material uuid, p_on date) returns numeric
language sql stable security definer set search_path = pg_catalog as $$
  select cost_per_kg from public.foundry_charge_material_prices
  where (company_id, material_id) = (p_company, p_material) and effective_from <= p_on
  order by effective_from desc limit 1 $$;
revoke all on function private.p6_material_price(uuid, uuid, date) from public, anon, authenticated;

-- Computes a heat's actual cost from recorded evidence. Never writes.
create function private.p6_heat_cost(p_company uuid, p_heat uuid, p jsonb) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  heat public.foundry_batches; sheet public.foundry_charge_sheets; cast_row public.foundry_cast_results;
  missing text[] := '{}'; warnings text[] := '{}';
  lines jsonb := '[]'::jsonb; adds jsonb := '[]'::jsonb; conv jsonb := '[]'::jsonb;
  l record; a record; k text; val jsonb; price numeric; mat public.foundry_charge_materials;
  metal numeric := 0; additions numeric := 0; additions_kg numeric := 0; conversion numeric := 0;
  metal_known boolean := true; adds_known boolean := true;
  melt_value numeric; reject_credit numeric; dross_rate numeric; dross_credit numeric; net numeric; actual numeric;
  irrecoverable numeric; std public.foundry_cost_standards; variance jsonb := null;
begin
  select * into heat from public.foundry_batches where (company_id, id) = (p_company, p_heat);
  if not found then raise exception 'Heat is unavailable for this company' using errcode = '42501'; end if;
  select * into sheet from public.foundry_charge_sheets where (company_id, heat_id) = (p_company, p_heat);
  if not found then missing := array_append(missing, 'Post the weighed charge sheet for this heat first'::text); end if;
  select * into cast_row from public.foundry_cast_results where company_id = p_company and foundry_batch_id = p_heat;
  if not found or cast_row.measured_good_weight_kg is null or cast_row.measured_good_weight_kg <= 0 or cast_row.measured_reject_kg is null then
    missing := array_append(missing, 'Record the weighed cast result (good and rejected billet weight) first'::text);
  end if;

  for l in select cl.*, case when cl.scrap_lot_id is not null then 'scrap' else 'external' end kind
    from public.foundry_charge_lines cl where (cl.company_id, cl.sheet_id) = (p_company, sheet.id) order by cl.source_label
  loop
    val := private.p6_lot_value(p_company, l.kind, coalesce(l.scrap_lot_id, l.external_lot_id));
    if val->>'value_per_kg' is null then
      metal_known := false;
      missing := missing || format('%s: %s', l.source_label, val->>'basis');
    else
      metal := metal + l.charge_kg * (val->>'value_per_kg')::numeric;
    end if;
    lines := lines || jsonb_build_array(jsonb_build_object('label', l.source_label, 'kind', l.kind,
      'lot_id', coalesce(l.scrap_lot_id, l.external_lot_id), 'kg', l.charge_kg,
      'value_per_kg', val->'value_per_kg', 'basis', val->>'basis'));
  end loop;

  if jsonb_typeof(coalesce(p->'additions', '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p->'additions','[]'::jsonb)) > 30 then
    raise exception 'Master alloy additions must be a list of up to 30 lines' using errcode = '22023';
  end if;
  for a in select * from jsonb_to_recordset(coalesce(p->'additions','[]'::jsonb)) as x(material_id uuid, kg numeric) loop
    if a.material_id is null or a.kg is null or a.kg <= 0 or a.kg > 100000 or a.kg <> round(a.kg, 3) then
      raise exception 'Every addition needs a charge material and a weighed kg' using errcode = '22023';
    end if;
    select * into mat from public.foundry_charge_materials where (company_id, id) = (p_company, a.material_id);
    if not found then raise exception 'Charge material is unavailable for this company' using errcode = '42501'; end if;
    price := private.p6_material_price(p_company, a.material_id, heat.production_date);
    if price is null then adds_known := false; missing := missing || format('%s: no price on or before the heat date', mat.name);
    else additions := additions + a.kg * price; end if;
    additions_kg := additions_kg + a.kg;
    adds := adds || jsonb_build_array(jsonb_build_object('material_id', mat.id, 'name', mat.name, 'kg', a.kg, 'cost_per_kg', price));
  end loop;

  if jsonb_typeof(p->'conversion') is distinct from 'object' then
    missing := array_append(missing, 'Enter every conversion cost (energy, fuel, consumables, labour, casting, homogenising, other); enter 0 where none'::text);
  else
    if exists (select 1 from jsonb_object_keys(p->'conversion') key
               where key not in ('energy','fuel','consumables','labour','casting','homogenizing','other')) then
      raise exception 'Unknown conversion cost' using errcode = '22023';
    end if;
    foreach k in array array['energy','fuel','consumables','labour','casting','homogenizing','other'] loop
      if jsonb_typeof(p->'conversion'->k->'amount') is distinct from 'number' then
        missing := missing || format('Conversion cost %s is not entered', k);
      elsif (p->'conversion'->k->>'amount')::numeric < 0 or (p->'conversion'->k->>'amount')::numeric > 100000000
            or coalesce(length(btrim(p->'conversion'->k->>'reference')), 0) not between 2 and 160 then
        raise exception 'Conversion cost % needs an amount of zero or more and a reference', k using errcode = '22023';
      else
        conversion := conversion + (p->'conversion'->k->>'amount')::numeric;
        conv := conv || jsonb_build_array(jsonb_build_object('component', k, 'amount', (p->'conversion'->k->>'amount')::numeric,
          'reference', btrim(p->'conversion'->k->>'reference')));
      end if;
    end loop;
  end if;

  if jsonb_typeof(p->'dross_credit_per_kg') is distinct from 'number' then
    missing := array_append(missing, 'Enter the dross credit per kg (0 when dross has no recovery value)'::text);
  else
    dross_rate := (p->>'dross_credit_per_kg')::numeric;
    if dross_rate < 0 or dross_rate > 100000 then raise exception 'Dross credit per kg is out of range' using errcode = '22023'; end if;
  end if;

  if sheet.id is not null and cast_row.id is not null and cast_row.charged_kg is not null
     and abs(cast_row.charged_kg - (sheet.charged_kg + additions_kg)) > 0.5 then
    warnings := warnings || format('The cast result records %s kg charged; the charge sheet plus additions is %s kg',
      cast_row.charged_kg, sheet.charged_kg + additions_kg);
  end if;
  if cast_row.id is not null and cast_row.measured_good_weight_kg is not null and cast_row.measured_reject_kg is not null then
    irrecoverable := coalesce(sheet.charged_kg, 0) + additions_kg - cast_row.measured_good_weight_kg - cast_row.measured_reject_kg - coalesce(cast_row.dross_kg, 0);
    if irrecoverable < 0 then
      warnings := warnings || format('Output exceeds the charge by %s kg; check the weights before trusting this cost', -irrecoverable);
    end if;
  end if;
  if coalesce(cast_row.measured_reject_kg, 0) > 0 and cast_row.reject_scrap_lot_id is null then
    warnings := array_append(warnings, 'Rejected billets are not yet in a scrap lot; their credit will not travel with the metal'::text);
  end if;

  if metal_known and adds_known and sheet.id is not null and coalesce(sheet.charged_kg,0) + additions_kg > 0 then
    melt_value := round((metal + additions) / (sheet.charged_kg + additions_kg), 4);
  end if;
  if melt_value is not null and cast_row.measured_reject_kg is not null and dross_rate is not null
     and conversion is not null and cardinality(missing) = 0 then
    reject_credit := round(cast_row.measured_reject_kg * melt_value, 2);
    dross_credit := round(coalesce(cast_row.dross_kg, 0) * dross_rate, 2);
    net := round(metal + additions + conversion - reject_credit - dross_credit, 2);
    actual := round(net / cast_row.measured_good_weight_kg, 4);
    if net <= 0 then missing := array_append(missing, 'Credits exceed the heat cost; check the dross credit and conversion costs'::text); end if;
    select * into std from public.foundry_cost_standards
      where company_id = p_company and upper(alloy) = upper(heat.alloy) and status = 'approved' and effective_from <= heat.production_date
      order by effective_from desc limit 1;
    if std.id is not null then
      variance := jsonb_build_object(
        'metal_per_kg', round(metal / cast_row.measured_good_weight_kg - std.metal_per_kg, 4),
        'additions_per_kg', round(additions / cast_row.measured_good_weight_kg - std.additions_per_kg, 4),
        'conversion_per_kg', round(conversion / cast_row.measured_good_weight_kg - std.conversion_per_kg, 4),
        'credits_per_kg', round(std.credits_per_kg - (reject_credit + dross_credit) / cast_row.measured_good_weight_kg, 4),
        'total_per_kg', round(actual - (std.metal_per_kg + std.additions_per_kg + std.conversion_per_kg - std.credits_per_kg), 4),
        'total', round(net - (std.metal_per_kg + std.additions_per_kg + std.conversion_per_kg - std.credits_per_kg) * cast_row.measured_good_weight_kg, 2));
    end if;
  end if;

  return jsonb_build_object(
    'heat_id', heat.id, 'heat_number', coalesce(heat.heat_number, heat.batch_number), 'alloy', heat.alloy, 'production_date', heat.production_date,
    'charged_kg', sheet.charged_kg, 'additions_kg', additions_kg,
    'accepted_kg', cast_row.measured_good_weight_kg, 'reject_kg', cast_row.measured_reject_kg, 'dross_kg', coalesce(cast_row.dross_kg, 0),
    'irrecoverable_kg', irrecoverable,
    'reject_lot_id', cast_row.reject_scrap_lot_id, 'dross_lot_id', cast_row.dross_lot_id,
    'metal_cost', case when metal_known and sheet.id is not null then round(metal, 2) end,
    'additions_cost', case when adds_known then round(additions, 2) end,
    'conversion_cost', round(conversion, 2), 'melt_value_per_kg', melt_value,
    'reject_credit', reject_credit, 'dross_credit_per_kg', dross_rate, 'dross_credit', dross_credit,
    'irrecoverable_value', case when melt_value is not null and irrecoverable is not null then round(greatest(irrecoverable, 0) * melt_value, 2) end,
    'net_cost', net, 'actual_per_kg', actual,
    'standard', case when std.id is not null then jsonb_build_object('id', std.id, 'effective_from', std.effective_from,
      'metal_per_kg', std.metal_per_kg, 'additions_per_kg', std.additions_per_kg, 'conversion_per_kg', std.conversion_per_kg,
      'credits_per_kg', std.credits_per_kg,
      'total_per_kg', std.metal_per_kg + std.additions_per_kg + std.conversion_per_kg - std.credits_per_kg) end,
    'variance', variance, 'lines', lines, 'additions', adds, 'conversion', conv,
    'missing', to_jsonb(missing), 'warnings', to_jsonb(warnings),
    'finalizable', cardinality(missing) = 0 and net is not null and net > 0);
end $$;
revoke all on function private.p6_heat_cost(uuid, uuid, jsonb) from public, anon, authenticated;

create function public.foundry_intel_command(p_command text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid; actor uuid := auth.uid(); role text := private.get_current_user_role();
  p jsonb := coalesce(p_payload, '{}'::jsonb);
  r jsonb; heat public.foundry_batches; saved public.foundry_heat_costs; std public.foundry_cost_standards;
  id_out uuid; lot public.foundry_aluminium_scrap; sees_cost boolean;
begin
  if jsonb_typeof(p) <> 'object' then raise exception 'Payload must be an object' using errcode = '22023'; end if;
  case p_command
  when 'advisor.inputs' then
    company := private.foundry_actor(private.p6_foundry_roles() || array['accounts']);
    sees_cost := role = any(private.p6_cost_roles());
    if coalesce(length(btrim(p->>'alloy')), 0) not between 2 and 40 then raise exception 'Choose an alloy' using errcode = '22023'; end if;
    return jsonb_build_object(
      'alloy', btrim(p->>'alloy'), 'can_see_cost', sees_cost,
      'specification', (select jsonb_build_object('revision', s.revision, 'limits', s.limits, 'reference', s.standard_reference)
         from public.alloy_specifications s where s.company_id = company and upper(s.alloy) = upper(btrim(p->>'alloy')) and s.status = 'approved'
         order by s.revision desc limit 1),
      'lots', coalesce((select jsonb_agg(x order by x->>'label') from (
          select jsonb_build_object('kind', 'scrap', 'lot_id', s.id, 'label', s.scrap_number, 'alloy', s.alloy,
            'available_kg', coalesce(s.available_weight_kg, s.weight_kg), 'category', s.scrap_category, 'quality', s.scrap_quality,
            'composition', (select fa.composition from public.foundry_lot_assays fa where fa.company_id = company and fa.scrap_lot_id = s.id order by fa.recorded_at desc, fa.id desc limit 1),
            'cost_per_kg', case when sees_cost then private.p6_lot_value(company, 'scrap', s.id)->'value_per_kg' end) x
          from public.foundry_aluminium_scrap s
          where s.company_id = company and s.status in ('available','reserved') and coalesce(s.available_weight_kg, s.weight_kg) > 0
            and coalesce(s.scrap_category, '') <> 'dross'
            and private.foundry_source_alloy_compatible(company, 'foundry_aluminium_scrap', s.id, btrim(p->>'alloy'))
          union all
          select jsonb_build_object('kind', 'external', 'lot_id', e.id, 'label', e.source_number, 'alloy', e.alloy,
            'available_kg', coalesce(e.available_weight_kg, e.weight_kg), 'category', e.item_type, 'quality', e.quality_grade,
            'composition', (select fa.composition from public.foundry_lot_assays fa where fa.company_id = company and fa.external_lot_id = e.id order by fa.recorded_at desc, fa.id desc limit 1),
            'cost_per_kg', case when sees_cost then private.p6_lot_value(company, 'external', e.id)->'value_per_kg' end)
          from public.foundry_external_aluminium_sources e
          where e.company_id = company and e.status in ('available','reserved') and coalesce(e.available_weight_kg, e.weight_kg) > 0
            and private.foundry_source_alloy_compatible(company, 'foundry_external_aluminium_sources', e.id, btrim(p->>'alloy'))
          limit 200) q), '[]'::jsonb),
      'materials', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'kind', m.kind, 'composition', m.composition,
          'cost_per_kg', case when sees_cost then private.p6_material_price(company, m.id, private.business_today()) end) order by m.kind, m.name)
        from public.foundry_charge_materials m where m.company_id = company and m.active), '[]'::jsonb),
      'recoveries', coalesce((select jsonb_object_agg(element, jsonb_build_object('recovery_percent', recovery_percent,
          'assay_uncertainty_percent', assay_uncertainty_percent)) from public.foundry_element_recoveries where company_id = company), '{}'::jsonb),
      'melt_loss', (select jsonb_build_object('heats', count(*), 'mean_percent',
          case when count(*) > 0 then round(100 * avg((c.charged_kg - c.measured_good_weight_kg - c.measured_reject_kg - coalesce(c.dross_kg,0)) / c.charged_kg), 3) end)
        from (select c.* from public.foundry_cast_results c join public.foundry_batches b on (b.company_id, b.id) = (c.company_id, c.foundry_batch_id)
              where c.company_id = company and upper(b.alloy) = upper(btrim(p->>'alloy')) and c.charged_kg > 0
                and c.measured_good_weight_kg is not null and c.measured_reject_kg is not null
              order by c.recorded_at desc limit 20) c));

  when 'setup.list' then
    company := private.foundry_actor(private.p6_foundry_roles() || array['accounts']);
    sees_cost := role = any(private.p6_cost_roles());
    return jsonb_build_object('can_manage_metallurgy', role = any(private.p6_metallurgy_roles()), 'can_see_cost', sees_cost,
      'materials', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'kind', m.kind, 'composition', m.composition,
          'certificate_reference', m.certificate_reference, 'active', m.active,
          'cost_per_kg', case when sees_cost then private.p6_material_price(company, m.id, private.business_today()) end) order by m.kind, m.name)
        from public.foundry_charge_materials m where m.company_id = company), '[]'::jsonb),
      'recoveries', coalesce((select jsonb_agg(jsonb_build_object('element', element, 'recovery_percent', recovery_percent,
          'assay_uncertainty_percent', assay_uncertainty_percent, 'source_reference', source_reference, 'set_at', set_at) order by element)
        from public.foundry_element_recoveries where company_id = company), '[]'::jsonb));

  when 'material.save' then
    company := private.foundry_actor(private.p6_metallurgy_roles());
    if not private.p6_valid_composition(p->'composition') then
      raise exception 'Enter the composition as element percentages that total no more than 100' using errcode = '22023';
    end if;
    if coalesce(p->>'kind', '') not in ('primary_aluminium','master_alloy','alloying_metal') then raise exception 'Choose the material kind' using errcode = '22023'; end if;
    if p ? 'id' then
      update public.foundry_charge_materials set name = btrim(p->>'name'), kind = p->>'kind', composition = p->'composition',
        certificate_reference = btrim(p->>'certificate_reference'), active = coalesce((p->>'active')::boolean, true),
        recorded_by = actor, recorded_at = clock_timestamp()
      where (company_id, id) = (company, (p->>'id')::uuid) returning id into id_out;
      if id_out is null then raise exception 'Charge material is unavailable for this company' using errcode = '42501'; end if;
    else
      insert into public.foundry_charge_materials(company_id, name, kind, composition, certificate_reference, recorded_by)
      values (company, btrim(p->>'name'), p->>'kind', p->'composition', btrim(p->>'certificate_reference'), actor) returning id into id_out;
    end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'foundry_charge_material.saved', 'foundry_charge_material', id_out, jsonb_build_object('composition', p->'composition'));
    return jsonb_build_object('id', id_out);

  when 'material.price' then
    company := private.foundry_actor(private.p6_cost_roles());
    perform 1 from public.foundry_charge_materials where (company_id, id) = (company, (p->>'material_id')::uuid);
    if not found then raise exception 'Charge material is unavailable for this company' using errcode = '42501'; end if;
    insert into public.foundry_charge_material_prices(company_id, material_id, cost_per_kg, effective_from, reference, recorded_by)
    values (company, (p->>'material_id')::uuid, (p->>'cost_per_kg')::numeric, (p->>'effective_from')::date, btrim(p->>'reference'), actor)
    returning id into id_out;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'foundry_charge_material.priced', 'foundry_charge_material', (p->>'material_id')::uuid,
      jsonb_build_object('effective_from', p->>'effective_from'));
    return jsonb_build_object('id', id_out);

  when 'recovery.set' then
    company := private.foundry_actor(private.p6_metallurgy_roles());
    insert into public.foundry_element_recoveries(company_id, element, recovery_percent, assay_uncertainty_percent, source_reference, set_by)
    values (company, p->>'element', (p->>'recovery_percent')::numeric, (p->>'assay_uncertainty_percent')::numeric, btrim(p->>'source_reference'), actor)
    on conflict (company_id, element) do update set recovery_percent = excluded.recovery_percent,
      assay_uncertainty_percent = excluded.assay_uncertainty_percent, source_reference = excluded.source_reference,
      set_by = excluded.set_by, set_at = clock_timestamp();
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'foundry_element_recovery.set', 'foundry_element_recovery', null,
      jsonb_build_object('element', p->>'element', 'recovery_percent', p->'recovery_percent', 'assay_uncertainty_percent', p->'assay_uncertainty_percent'));
    return jsonb_build_object('element', p->>'element');

  when 'cost.preview' then
    company := private.foundry_actor(private.p6_cost_roles());
    select * into saved from public.foundry_heat_costs where (company_id, heat_id) = (company, (p->>'heat_id')::uuid);
    if found then return jsonb_build_object('final', true, 'sheet', saved.breakdown); end if;
    return jsonb_build_object('final', false, 'sheet', private.p6_heat_cost(company, (p->>'heat_id')::uuid, p));

  when 'cost.finalize' then
    company := private.foundry_actor(private.p6_cost_roles());
    select * into heat from public.foundry_batches where (company_id, id) = (company, (p->>'heat_id')::uuid) for update;
    if not found then raise exception 'Heat is unavailable for this company' using errcode = '42501'; end if;
    if exists (select 1 from public.foundry_heat_costs where (company_id, heat_id) = (company, heat.id)) then
      raise exception 'This heat is already costed; costed heats are fixed' using errcode = '23514';
    end if;
    r := private.p6_heat_cost(company, heat.id, p);
    if not (r->>'finalizable')::boolean then
      raise exception 'Heat cost is incomplete: %', array_to_string(array(select jsonb_array_elements_text(r->'missing')), '; ') using errcode = '23514';
    end if;
    if (r->>'reject_lot_id') is not null and exists (select 1 from public.foundry_metal_values where (company_id, scrap_lot_id) = (company, (r->>'reject_lot_id')::uuid))
       or (r->>'dross_lot_id') is not null and exists (select 1 from public.foundry_metal_values where (company_id, scrap_lot_id) = (company, (r->>'dross_lot_id')::uuid)) then
      raise exception 'A credited lot already carries a value; a credit is given only once' using errcode = '23514';
    end if;
    insert into public.foundry_heat_costs(company_id, heat_id, alloy, charged_kg, additions_kg, accepted_kg, reject_kg, dross_kg,
      irrecoverable_kg, metal_cost, additions_cost, conversion_cost, melt_value_per_kg, reject_credit, dross_credit_per_kg, dross_credit,
      net_cost, actual_per_kg, standard_id, breakdown, finalized_by)
    values (company, heat.id, heat.alloy, (r->>'charged_kg')::numeric, (r->>'additions_kg')::numeric, (r->>'accepted_kg')::numeric,
      (r->>'reject_kg')::numeric, (r->>'dross_kg')::numeric, (r->>'irrecoverable_kg')::numeric, (r->>'metal_cost')::numeric,
      (r->>'additions_cost')::numeric, (r->>'conversion_cost')::numeric, (r->>'melt_value_per_kg')::numeric, (r->>'reject_credit')::numeric,
      (r->>'dross_credit_per_kg')::numeric, (r->>'dross_credit')::numeric, (r->>'net_cost')::numeric, (r->>'actual_per_kg')::numeric,
      (r->'standard'->>'id')::uuid, r, actor)
    returning * into saved;
    if (r->>'reject_lot_id') is not null and (r->>'reject_kg')::numeric > 0 then
      insert into public.foundry_metal_values(company_id, scrap_lot_id, value_per_kg, basis, heat_cost_id, reference, recorded_by)
      values (company, (r->>'reject_lot_id')::uuid, saved.melt_value_per_kg, 'heat_reject', saved.id, 'Heat ' || (r->>'heat_number'), actor);
    end if;
    if (r->>'dross_lot_id') is not null and (r->>'dross_kg')::numeric > 0 then
      insert into public.foundry_metal_values(company_id, scrap_lot_id, value_per_kg, basis, heat_cost_id, reference, recorded_by)
      values (company, (r->>'dross_lot_id')::uuid, saved.dross_credit_per_kg, 'heat_dross', saved.id, 'Heat ' || (r->>'heat_number'), actor);
    end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'foundry_heat_cost.finalized', 'foundry_batch', heat.id,
      jsonb_build_object('actual_per_kg', saved.actual_per_kg, 'net_cost', saved.net_cost, 'standard_id', saved.standard_id));
    return jsonb_build_object('id', saved.id, 'sheet', r);

  when 'cost.list' then
    company := private.foundry_actor(private.p6_cost_roles());
    return jsonb_build_object(
      'costed', coalesce((select jsonb_agg(jsonb_build_object('heat_id', c.heat_id, 'heat_number', c.breakdown->>'heat_number', 'alloy', c.alloy,
          'accepted_kg', c.accepted_kg, 'actual_per_kg', c.actual_per_kg, 'standard_per_kg', c.breakdown->'standard'->'total_per_kg',
          'variance_per_kg', c.breakdown->'variance'->'total_per_kg', 'finalized_at', c.finalized_at) order by c.finalized_at desc)
        from (select * from public.foundry_heat_costs where company_id = company order by finalized_at desc limit 30) c), '[]'::jsonb),
      'awaiting', coalesce((select jsonb_agg(jsonb_build_object('heat_id', b.id, 'heat_number', coalesce(b.heat_number, b.batch_number),
          'alloy', b.alloy, 'production_date', b.production_date, 'status', b.status) order by b.production_date desc)
        from (select b.* from public.foundry_batches b
              where b.company_id = company and b.status in ('cast','homogenizing','ready','issued')
                and exists (select 1 from public.foundry_cast_results c where c.company_id = company and c.foundry_batch_id = b.id)
                and not exists (select 1 from public.foundry_heat_costs h where (h.company_id, h.heat_id) = (company, b.id))
              order by b.production_date desc limit 30) b), '[]'::jsonb),
      'standards', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'alloy', s.alloy, 'effective_from', s.effective_from,
          'metal_per_kg', s.metal_per_kg, 'additions_per_kg', s.additions_per_kg, 'conversion_per_kg', s.conversion_per_kg,
          'credits_per_kg', s.credits_per_kg, 'basis', s.basis, 'status', s.status, 'proposed_by_me', s.proposed_by = actor,
          'proposed_at', s.proposed_at) order by s.status = 'proposed' desc, s.effective_from desc)
        from (select * from public.foundry_cost_standards where company_id = company order by proposed_at desc limit 40) s), '[]'::jsonb));

  when 'lot.value' then
    company := private.foundry_actor(private.p6_cost_roles());
    select * into lot from public.foundry_aluminium_scrap where (company_id, id) = (company, (p->>'lot_id')::uuid) for update;
    if not found then raise exception 'Scrap lot is unavailable for this company' using errcode = '42501'; end if;
    if lot.scrap_source <> 'in_house' then raise exception 'Purchased lots take their value from the purchase bill' using errcode = '23514'; end if;
    if exists (select 1 from public.foundry_metal_values where (company_id, scrap_lot_id) = (company, lot.id)) then
      raise exception 'This lot already carries a metal value' using errcode = '23514';
    end if;
    insert into public.foundry_metal_values(company_id, scrap_lot_id, value_per_kg, basis, reference, recorded_by)
    values (company, lot.id, (p->>'value_per_kg')::numeric, 'recorded', btrim(p->>'reference'), actor) returning id into id_out;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'foundry_metal_value.recorded', 'foundry_aluminium_scrap', lot.id, jsonb_build_object('value_per_kg', p->'value_per_kg'));
    return jsonb_build_object('id', id_out);

  when 'standard.propose' then
    company := private.foundry_actor(private.p6_cost_roles());
    insert into public.foundry_cost_standards(company_id, alloy, effective_from, metal_per_kg, additions_per_kg, conversion_per_kg,
      credits_per_kg, basis, proposed_by)
    values (company, btrim(p->>'alloy'), (p->>'effective_from')::date, (p->>'metal_per_kg')::numeric, (p->>'additions_per_kg')::numeric,
      (p->>'conversion_per_kg')::numeric, (p->>'credits_per_kg')::numeric, btrim(p->>'basis'), actor) returning id into id_out;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'foundry_cost_standard.proposed', 'foundry_cost_standard', id_out, jsonb_build_object('alloy', p->>'alloy'));
    return jsonb_build_object('id', id_out);

  when 'standard.approve', 'standard.reject' then
    company := private.foundry_actor(private.p6_cost_roles());
    select * into std from public.foundry_cost_standards where (company_id, id) = (company, (p->>'id')::uuid) for update;
    if not found or std.status <> 'proposed' then raise exception 'This standard is no longer awaiting a decision' using errcode = '23514'; end if;
    if std.proposed_by = actor then raise exception 'A different person must decide a cost standard' using errcode = '42501'; end if;
    update public.foundry_cost_standards set status = case when p_command = 'standard.approve' then 'approved' else 'rejected' end,
      decided_by = actor, decided_at = clock_timestamp() where id = std.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'foundry_cost_standard.' || case when p_command = 'standard.approve' then 'approved' else 'rejected' end,
      'foundry_cost_standard', std.id, jsonb_build_object('alloy', std.alloy, 'effective_from', std.effective_from));
    return jsonb_build_object('id', std.id);

  else
    raise exception 'Unsupported foundry command' using errcode = '22023';
  end case;
end $$;
revoke all on function public.foundry_intel_command(text, jsonb) from public, anon;
grant execute on function public.foundry_intel_command(text, jsonb) to authenticated;
