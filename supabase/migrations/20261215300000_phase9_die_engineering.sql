-- Phase 9: die engineering and asset intelligence (directive §27–28).
--   §27  The die engineering passport: one read (die_engineering_command 'passport') over what the system already
--        records (dies, die health metrics, trials, corrections, nitriding, section-weight drift, production jobs,
--        quotations, NCRs) plus four records it did not have: structured press / alloy / billet approvals,
--        dimensional observations, die failures and maintenance work orders on a die. Life, development cost,
--        amortization and cost per manufactured tonne are derived from recorded facts and returned only to owner,
--        admin and accounts. A fitness check (blocking reasons and advisories) connects die condition to planning
--        (planned jobs at risk), quotations (open quotes priced on an unfit die), maintenance and quality.
--   §28  Maintenance work orders for machines and dies from any source (manual, preventive schedule, usage plan,
--        approved condition rule, breakdown, die service booking, die failure) with technician assignment,
--        spare-part requirements against stock, labour and external cost. Condition rules need a second person's
--        approval. Reliability reads (MTBF, MTTR, recurring faults, die recovery trends) carry sample-size flags;
--        nitriding interval recommendations state their evidence and limits and go to the existing two-person die
--        service threshold approval.
--   Nothing here changes a die status, moves spare stock or refuses scheduling or quoting: enforcement, the
--   amortization basis and issuing spares to non-breakdown work orders are owner decisions D-21 and D-22.
-- Additive only.

-- ---------------------------------------------------------------- §27 passport records
create table public.die_engineering_approvals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  die_id uuid not null references public.dies(id),
  approval_kind text not null check (approval_kind in ('press','alloy','billet')),
  machine_id uuid references public.machines(id),
  alloy text check (alloy is null or alloy ~ '^[0-9A-Z.-]{2,20}$'),
  billet_diameter_mm numeric(7,2) check (billet_diameter_mm is null or billet_diameter_mm between 50 and 600),
  billet_length_min_mm numeric(7,1) check (billet_length_min_mm is null or billet_length_min_mm between 100 and 2000),
  billet_length_max_mm numeric(7,1) check (billet_length_max_mm is null or billet_length_max_mm between 100 and 2000),
  evidence_trial_id uuid references public.die_trials(id),
  note text not null check (length(btrim(note)) between 5 and 500),
  approved_by uuid not null,
  approved_at timestamptz not null default clock_timestamp(),
  revoked_by uuid,
  revoked_at timestamptz,
  revoke_reason text check (revoke_reason is null or length(btrim(revoke_reason)) between 5 and 500),
  foreign key (company_id, approved_by) references public.app_users(company_id, id),
  foreign key (company_id, revoked_by) references public.app_users(company_id, id),
  check ((approval_kind = 'press') = (machine_id is not null)),
  check ((approval_kind = 'alloy') = (alloy is not null)),
  check ((approval_kind = 'billet') = (billet_diameter_mm is not null)),
  check (approval_kind = 'billet' or (billet_length_min_mm is null and billet_length_max_mm is null)),
  check (billet_length_min_mm is null or billet_length_max_mm is null or billet_length_max_mm >= billet_length_min_mm),
  check (num_nonnulls(revoked_by, revoked_at, revoke_reason) in (0, 3))
);
create unique index p9_approval_active on public.die_engineering_approvals(company_id, die_id, approval_kind,
  coalesce(machine_id::text, alloy, billet_diameter_mm::text)) where revoked_at is null;
create index p9_approval_die on public.die_engineering_approvals(company_id, die_id, approved_at desc);

create table public.die_dimensional_observations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  die_id uuid not null references public.dies(id),
  production_job_id uuid references public.production_jobs(id),
  trial_id uuid references public.die_trials(id),
  characteristic text not null check (length(btrim(characteristic)) between 2 and 80),
  nominal_mm numeric(10,3) not null check (nominal_mm > 0 and nominal_mm < 10000),
  lower_tolerance_mm numeric(8,3) not null check (lower_tolerance_mm >= 0 and lower_tolerance_mm < 100),
  upper_tolerance_mm numeric(8,3) not null check (upper_tolerance_mm >= 0 and upper_tolerance_mm < 100),
  observed_mm numeric(10,3) not null check (observed_mm > 0 and observed_mm < 10000),
  within_tolerance boolean generated always as
    (observed_mm >= nominal_mm - lower_tolerance_mm and observed_mm <= nominal_mm + upper_tolerance_mm) stored,
  note text check (note is null or length(btrim(note)) between 3 and 500),
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, recorded_by) references public.app_users(company_id, id),
  check (num_nonnulls(production_job_id, trial_id) <= 1)
);
create index p9_observation_die on public.die_dimensional_observations(company_id, die_id, recorded_at desc);

create table public.die_failures (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  die_id uuid not null references public.dies(id),
  occurred_at timestamptz not null,
  failure_mode text not null check (failure_mode in ('crack','bearing_wear','washout','mandrel_break','bridge_failure','deflection',
    'pickup_surface','dimensional_drift','other')),
  machine_id uuid references public.machines(id),
  production_job_id uuid references public.production_jobs(id),
  description text not null check (length(btrim(description)) between 8 and 1000),
  pushes_at_failure bigint check (pushes_at_failure is null or pushes_at_failure >= 0),
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  closed_by uuid,
  closed_at timestamptz,
  outcome text check (outcome is null or outcome in ('corrected','returned_to_service','retired')),
  close_note text check (close_note is null or length(btrim(close_note)) between 5 and 1000),
  repair_cost numeric(14,2) check (repair_cost is null or repair_cost >= 0),
  foreign key (company_id, recorded_by) references public.app_users(company_id, id),
  foreign key (company_id, closed_by) references public.app_users(company_id, id),
  check (num_nonnulls(closed_by, closed_at, outcome, close_note) in (0, 4)),
  check (closed_at is null or closed_at >= occurred_at)
);
create index p9_failure_die on public.die_failures(company_id, die_id, occurred_at desc);
create index p9_failure_open on public.die_failures(company_id, die_id) where closed_at is null;

-- ---------------------------------------------------------------- §28 work orders, condition rules, labour rate
create table public.maintenance_cost_settings (
  company_id uuid primary key references public.companies(id),
  labour_rate_per_hour numeric(10,2) not null check (labour_rate_per_hour >= 0 and labour_rate_per_hour <= 100000),
  reason text not null check (length(btrim(reason)) between 5 and 300),
  updated_by uuid not null,
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, updated_by) references public.app_users(company_id, id)
);

create table public.maintenance_condition_rules (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  metric text not null check (metric in ('die_recovery_drop_points','die_life_used_percent','die_open_failures',
    'machine_breakdowns_90d','machine_repeat_faults_90d')),
  threshold numeric(12,2) not null check (threshold > 0 and threshold <= 1000000),
  rationale text not null check (length(btrim(rationale)) between 8 and 500),
  status text not null default 'proposed' check (status in ('proposed','approved','retired')),
  proposed_by uuid not null,
  proposed_at timestamptz not null default clock_timestamp(),
  approved_by uuid,
  approved_at timestamptz,
  retired_by uuid,
  retired_at timestamptz,
  foreign key (company_id, proposed_by) references public.app_users(company_id, id),
  foreign key (company_id, approved_by) references public.app_users(company_id, id),
  foreign key (company_id, retired_by) references public.app_users(company_id, id),
  check (approved_by is null or approved_by <> proposed_by),
  check ((approved_by is null) = (approved_at is null)),
  check (status <> 'approved' or approved_at is not null),
  check ((status = 'retired') = (retired_at is not null)),
  check ((retired_by is null) = (retired_at is null))
);
create unique index p9_condition_rule_approved on public.maintenance_condition_rules(company_id, metric) where status = 'approved';

create table public.maintenance_work_orders (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  work_order_number text not null,
  asset_kind text not null check (asset_kind in ('machine','die')),
  machine_id uuid references public.machines(id),
  die_id uuid references public.dies(id),
  source_kind text not null check (source_kind in ('manual','preventive','usage','condition','breakdown','die_service','die_failure')),
  source_id uuid,
  title text not null check (length(btrim(title)) between 5 and 160),
  priority text not null default 'normal' check (priority in ('normal','high','critical')),
  status text not null default 'open' check (status in ('open','assigned','in_progress','done','cancelled')),
  technician_id uuid,
  assigned_by uuid,
  assigned_at timestamptz,
  due_on date,
  started_at timestamptz,
  completed_at timestamptz,
  completed_by uuid,
  labour_hours numeric(8,2) check (labour_hours is null or (labour_hours >= 0 and labour_hours <= 1000)),
  labour_rate_per_hour numeric(10,2) check (labour_rate_per_hour is null or labour_rate_per_hour >= 0),
  external_cost numeric(14,2) check (external_cost is null or external_cost >= 0),
  outcome_note text check (outcome_note is null or length(btrim(outcome_note)) between 5 and 1000),
  cancel_reason text check (cancel_reason is null or length(btrim(cancel_reason)) between 5 and 500),
  created_by uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  unique (company_id, work_order_number),
  foreign key (company_id, technician_id) references public.app_users(company_id, id),
  foreign key (company_id, assigned_by) references public.app_users(company_id, id),
  foreign key (company_id, completed_by) references public.app_users(company_id, id),
  foreign key (company_id, created_by) references public.app_users(company_id, id),
  check ((asset_kind = 'machine') = (machine_id is not null)),
  check ((asset_kind = 'die') = (die_id is not null)),
  check ((source_kind = 'manual') = (source_id is null)),
  check (status not in ('assigned','in_progress','done') or technician_id is not null),
  check ((technician_id is null) = (assigned_at is null)),
  check (status not in ('in_progress','done') or started_at is not null),
  check ((status = 'done') = (completed_at is not null)),
  check (status <> 'done' or (labour_hours is not null and outcome_note is not null and completed_by is not null)),
  check ((status = 'cancelled') = (cancel_reason is not null)),
  check (completed_at is null or completed_at >= started_at)
);
create unique index p9_work_order_open_source on public.maintenance_work_orders(company_id, source_kind, source_id, coalesce(machine_id, die_id))
  where source_id is not null and status not in ('done','cancelled');
create index p9_work_order_status on public.maintenance_work_orders(company_id, status, created_at desc);
create index p9_work_order_die on public.maintenance_work_orders(company_id, die_id) where die_id is not null;
create index p9_work_order_machine on public.maintenance_work_orders(company_id, machine_id) where machine_id is not null;
create index p9_work_order_technician on public.maintenance_work_orders(company_id, technician_id) where technician_id is not null;

create table public.maintenance_work_order_parts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  work_order_id uuid not null references public.maintenance_work_orders(id),
  spare_part_id uuid not null references public.maintenance_spare_parts(id),
  quantity_required numeric(12,3) not null check (quantity_required > 0 and quantity_required <= 100000),
  note text check (note is null or length(btrim(note)) between 3 and 300),
  added_by uuid not null,
  added_at timestamptz not null default clock_timestamp(),
  unique (company_id, work_order_id, spare_part_id),
  foreign key (company_id, added_by) references public.app_users(company_id, id)
);

do $p9$
declare t text;
begin
  foreach t in array array['die_engineering_approvals','die_dimensional_observations','die_failures','maintenance_cost_settings',
      'maintenance_condition_rules','maintenance_work_orders','maintenance_work_order_parts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
  end loop;
end
$p9$;

-- ---------------------------------------------------------------- shared reads
-- Usage and life from the die health metrics, falling back to the die record before the metrics are computed.
create function private.p9_die_life(p_company uuid, p_die uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare d public.dies; h public.die_health_metrics; output numeric; rated numeric;
begin
  select * into d from public.dies where id = p_die and company_id = p_company;
  select * into h from public.die_health_metrics where die_id = p_die and company_id = p_company;
  output := coalesce(h.total_output_kg, d.total_production_kg, 0);
  rated := coalesce(nullif(h.rated_life_kg, 0), nullif(d.die_life_tons, 0) * 1000);
  return jsonb_build_object('pushes', coalesce(h.billets_since_new, d.total_billets_used), 'runs', d.total_runs, 'output_kg', output,
    'rated_life_kg', rated, 'remaining_life_kg', case when rated > 0 then greatest(rated - output, 0) end,
    'life_used_percent', case when rated > 0 then round(output / rated * 100, 2) end,
    'kg_since_nitriding', h.kg_since_nitriding, 'last_nitriding_date', h.last_nitriding_date, 'next_nitriding_due_date', h.next_nitriding_due_date,
    'average_recovery_percent', coalesce(h.average_recovery_percent, d.average_recovery_percent),
    'recent_recovery_percent', h.recent_recovery_percent, 'previous_recovery_percent', h.previous_recovery_percent,
    'recovery_trend', h.recovery_trend, 'average_extrusion_speed', d.average_extrusion_speed,
    'basis', case when h.die_id is null then 'Die record totals: the die health metrics have not been computed for this die yet.'
      else 'Die health metrics, refreshed from completed jobs, trials, corrections and nitriding.' end);
end $$;

-- Blocking reasons and advisories for using a die, optionally on a press, alloy and billet diameter.
create function private.p9_die_fitness(p_company uuid, p_die uuid, p_machine uuid default null, p_alloy text default null,
  p_billet_mm numeric default null) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare d public.dies; blocking jsonb := '[]'; advisory jsonb := '[]'; life jsonb; drift jsonb; r record; n integer; v_alloy text := upper(btrim(p_alloy));
begin
  select * into d from public.dies where id = p_die and company_id = p_company and deleted_at is null;
  if not found then raise exception 'Choose a die from this company' using errcode = '42501'; end if;
  if d.die_status in ('blocked','retired','scrapped','under_correction','correction','under_maintenance','nitriding') then
    blocking := blocking || jsonb_build_object('code', 'die_status', 'reason', 'The die is ' || replace(d.die_status, '_', ' ')
      || coalesce(': ' || nullif(btrim(d.die_blocked_reason), ''), '') || '.');
  elsif d.die_status in ('design','ordered','received','under_trial','trial') then
    advisory := advisory || jsonb_build_object('code', 'die_status', 'reason', 'The die is not yet approved for production ('
      || replace(d.die_status, '_', ' ') || ').');
  end if;
  for r in select f.failure_mode, f.occurred_at from public.die_failures f
      where f.company_id = p_company and f.die_id = p_die and f.closed_at is null order by f.occurred_at loop
    blocking := blocking || jsonb_build_object('code', 'die_failure', 'reason', 'Open die failure: ' || replace(r.failure_mode, '_', ' ')
      || ' on ' || to_char(r.occurred_at at time zone 'Asia/Kolkata', 'DD Mon YYYY') || '.');
  end loop;
  for r in select w.work_order_number, w.priority, w.title from public.maintenance_work_orders w
      where w.company_id = p_company and w.die_id = p_die and w.status not in ('done','cancelled') order by w.created_at loop
    if r.priority = 'critical' then
      blocking := blocking || jsonb_build_object('code', 'work_order', 'reason', 'Critical work order ' || r.work_order_number || ' is open: ' || r.title || '.');
    else
      advisory := advisory || jsonb_build_object('code', 'work_order', 'reason', 'Work order ' || r.work_order_number || ' is open: ' || r.title || '.');
    end if;
  end loop;
  if p_machine is not null then
    if exists (select 1 from public.die_engineering_approvals a where a.company_id = p_company and a.die_id = p_die
        and a.approval_kind = 'press' and a.revoked_at is null) then
      if not exists (select 1 from public.die_engineering_approvals a where a.company_id = p_company and a.die_id = p_die
          and a.approval_kind = 'press' and a.revoked_at is null and a.machine_id = p_machine) then
        blocking := blocking || jsonb_build_object('code', 'press_not_approved', 'reason', 'The die is approved on other presses, not on '
          || coalesce((select m.machine_name from public.machines m where m.id = p_machine and m.company_id = p_company), 'this press') || '.');
      end if;
    else
      advisory := advisory || jsonb_build_object('code', 'press_unrecorded', 'reason', 'No press approval is recorded for this die.');
    end if;
  end if;
  if v_alloy is not null and v_alloy <> '' then
    if exists (select 1 from public.die_engineering_approvals a where a.company_id = p_company and a.die_id = p_die
        and a.approval_kind = 'alloy' and a.revoked_at is null) then
      if not exists (select 1 from public.die_engineering_approvals a where a.company_id = p_company and a.die_id = p_die
          and a.approval_kind = 'alloy' and a.revoked_at is null and a.alloy = v_alloy) then
        blocking := blocking || jsonb_build_object('code', 'alloy_not_approved', 'reason', 'Alloy ' || v_alloy || ' is not approved on this die.');
      end if;
    else
      advisory := advisory || jsonb_build_object('code', 'alloy_unrecorded', 'reason', 'No alloy approval is recorded for this die.');
    end if;
  end if;
  if p_billet_mm is not null then
    if exists (select 1 from public.die_engineering_approvals a where a.company_id = p_company and a.die_id = p_die
        and a.approval_kind = 'billet' and a.revoked_at is null) then
      if not exists (select 1 from public.die_engineering_approvals a where a.company_id = p_company and a.die_id = p_die
          and a.approval_kind = 'billet' and a.revoked_at is null and abs(a.billet_diameter_mm - p_billet_mm) <= 0.5) then
        blocking := blocking || jsonb_build_object('code', 'billet_not_approved', 'reason', 'A ' || p_billet_mm || ' mm billet is not approved on this die.');
      end if;
    else
      advisory := advisory || jsonb_build_object('code', 'billet_unrecorded', 'reason', 'No billet approval is recorded for this die.');
    end if;
  end if;
  life := private.p9_die_life(p_company, p_die);
  if (life->>'life_used_percent')::numeric >= 100 then
    advisory := advisory || jsonb_build_object('code', 'life_exceeded', 'reason', 'The die has produced ' || (life->>'life_used_percent') || '% of its rated life.');
  elsif (life->>'life_used_percent')::numeric >= 90 then
    advisory := advisory || jsonb_build_object('code', 'life_near', 'reason', 'The die has used ' || (life->>'life_used_percent') || '% of its rated life.');
  end if;
  if (life->>'next_nitriding_due_date')::date < private.ist_today() then
    advisory := advisory || jsonb_build_object('code', 'nitriding_due', 'reason', 'Nitriding was due on ' || (life->>'next_nitriding_due_date') || '.');
  end if;
  drift := private.ap6_die_drift(p_company, p_die, 1);
  if drift->>'state' in ('heavy','light') then
    advisory := advisory || jsonb_build_object('code', 'weight_drift', 'reason', 'Section weight is ' || (drift->>'state') || ' by '
      || (drift->>'drift_percent') || '% against a ' || (drift->>'tolerance_percent') || '% tolerance.');
  end if;
  select count(*) filter (where not x.within_tolerance) into n from (select o.within_tolerance from public.die_dimensional_observations o
    where o.company_id = p_company and o.die_id = p_die order by o.recorded_at desc limit 5) x;
  if n > 0 then
    advisory := advisory || jsonb_build_object('code', 'dimensional', 'reason', n || ' of the last 5 dimensional observations are out of tolerance.');
  end if;
  select count(*) into n from public.quality_ncrs q where q.company_id = p_company and q.status in ('draft','open')
    and (q.die_id = p_die or q.production_job_id in (select j.id from public.production_jobs j where j.company_id = p_company and j.die_id = p_die));
  if n > 0 then
    advisory := advisory || jsonb_build_object('code', 'ncr', 'reason', n || ' NCR' || case when n = 1 then ' is' else 's are' end || ' open on this die''s work.');
  end if;
  return jsonb_build_object('die_id', d.id, 'die_number', d.die_number, 'fit', jsonb_array_length(blocking) = 0, 'blocking', blocking,
    'advisories', advisory, 'evaluated_at', clock_timestamp(), 'enforced', false,
    'policy', 'Shown to planners, sales and maintenance. No scheduling or quotation step refuses on it yet (owner decision D-21).');
end $$;

create function private.p9_passport(p_company uuid, p_die uuid, p_sees_cost boolean) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare d public.dies; v_identity jsonb; approvals jsonb; trials jsonb; observations jsonb; corrections jsonb; nitriding jsonb; failures jsonb;
  work jsonb; life jsonb; cost jsonb; connections jsonb; drift jsonb; first_pass date; corr numeric; dev numeric; fail numeric; wo numeric;
  total numeric; output numeric; rated numeric;
begin
  select * into d from public.dies where id = p_die and company_id = p_company and deleted_at is null;
  if not found then raise exception 'Choose a die from this company' using errcode = '42501'; end if;
  v_identity := jsonb_build_object('id', d.id, 'die_number', d.die_number, 'die_code', d.die_code, 'internal_reference', d.internal_die_reference,
    'customer_reference', d.customer_die_reference, 'status', d.die_status, 'die_type', d.die_type, 'die_class', d.die_class,
    'cavities', d.number_of_cavities, 'holes', d.number_of_holes, 'ownership', d.ownership_type,
    'profile', (select jsonb_build_object('id', p.id, 'code', p.profile_code, 'name', p.profile_name) from public.aluminium_profiles p
      where p.id = d.profile_id and p.company_id = p_company),
    'customer', (select jsonb_build_object('id', c.id, 'name', coalesce(c.company_name, c.customer_name)) from public.customers c
      where c.id = d.customer_id and c.company_id = p_company),
    'drawing', jsonb_build_object('revision', d.drawing_revision, 'approval_status', d.drawing_approval_status, 'url', d.drawing_url),
    'supplier', coalesce((select v.vendor_name from public.vendors v where v.id = d.die_vendor_id and v.company_id = p_company), d.die_manufacturer),
    'manufacturing_date', d.manufacturing_date, 'receipt_date', d.receipt_date, 'purchase_date', d.purchase_date, 'steel_grade', d.die_steel_grade,
    'heat_treatment_status', d.heat_treatment_status, 'hardness_before_nitriding', d.hardness_before_nitriding,
    'hardness_after_nitriding', d.hardness_after_nitriding,
    'construction', jsonb_build_object('die_diameter_mm', d.die_diameter_mm, 'die_thickness_mm', d.die_thickness_mm, 'stack_height_mm', d.die_stack_height_mm,
      'bearing_length_mm', d.bearing_length_mm, 'ccd_mm', d.ccd_mm, 'extrusion_ratio', d.extrusion_ratio, 'porthole', d.porthole_details,
      'bridge', d.bridge_details, 'mandrel', d.mandrel_details, 'feeder_plate', d.feeder_plate_details),
    'legacy_press_compatibility', d.press_compatibility, 'billet_diameter_required_inch', d.billet_diameter_required_inch,
    'rack_location', d.rack_location);

  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'kind', a.approval_kind, 'machine_id', a.machine_id, 'machine', m.machine_name, 'alloy', a.alloy,
      'billet_diameter_mm', a.billet_diameter_mm, 'billet_length_min_mm', a.billet_length_min_mm, 'billet_length_max_mm', a.billet_length_max_mm,
      'trial_id', a.evidence_trial_id, 'trial_date', t.trial_date, 'trial_result', t.trial_result, 'note', a.note, 'approved_by', u.full_name,
      'approved_at', a.approved_at) order by a.approval_kind, a.approved_at), '[]')
    into approvals
    from public.die_engineering_approvals a left join public.machines m on m.id = a.machine_id
    left join public.die_trials t on t.id = a.evidence_trial_id left join public.app_users u on u.id = a.approved_by
    where a.company_id = p_company and a.die_id = p_die and a.revoked_at is null;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.trial_date desc nulls last, x.id), '[]') into trials from (
    select t.id, t.trial_date, t.trial_result, t.trial_press, t.trial_billet_alloy, t.trial_billet_diameter_mm, t.ram_speed_mm_per_sec,
      t.pressure_tons, t.exit_temperature_c, t.trial_recovery_percent, t.dimensional_status, t.surface_status, t.correction_required, t.remarks
    from public.die_trials t where t.company_id = p_company and t.die_id = p_die order by t.trial_date desc nulls last, t.created_at desc limit 10) x;

  select jsonb_build_object('total', count(*), 'out_of_tolerance', count(*) filter (where not o.within_tolerance),
      'rows', coalesce((select jsonb_agg(to_jsonb(y) order by y.recorded_at desc, y.id) from (
        select o2.id, o2.characteristic, o2.nominal_mm, o2.lower_tolerance_mm, o2.upper_tolerance_mm, o2.observed_mm, o2.within_tolerance,
          o2.production_job_id, j.job_number, o2.trial_id, o2.note, o2.recorded_at, u.full_name recorded_by
        from public.die_dimensional_observations o2 left join public.production_jobs j on j.id = o2.production_job_id
        left join public.app_users u on u.id = o2.recorded_by
        where o2.company_id = p_company and o2.die_id = p_die order by o2.recorded_at desc, o2.id limit 20) y), '[]'))
    into observations from public.die_dimensional_observations o where o.company_id = p_company and o.die_id = p_die;

  select jsonb_build_object('total', (select count(*) from public.die_corrections c where c.company_id = p_company and c.die_id = p_die),
      'rows', coalesce(jsonb_agg(case when p_sees_cost then to_jsonb(x) else to_jsonb(x) - 'cost' end order by x.correction_date desc nulls last, x.id), '[]'))
    into corrections from (
      select c.id, c.correction_date, c.correction_type, c.correction_reason, c.result_status, c.correction_vendor, c.correction_technician,
        c.polishing_details, c.bearing_correction_details, c.before_issue, c.after_result, c.cost
      from public.die_corrections c where c.company_id = p_company and c.die_id = p_die order by c.correction_date desc nulls last, c.created_at desc limit 10) x;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.nitriding_date desc nulls last, x.id), '[]') into nitriding from (
    select n.id, n.nitriding_cycle_number, n.nitriding_date, n.nitriding_vendor, n.nitriding_process_type, n.surface_hardness, n.core_hardness,
      n.case_depth_mm, n.tons_since_last_nitriding, n.runs_since_last_nitriding, n.next_nitriding_due_date, n.status
    from public.die_nitriding_history n where n.company_id = p_company and n.die_id = p_die order by n.nitriding_date desc nulls last, n.created_at desc limit 10) x;

  select coalesce(jsonb_agg(case when p_sees_cost then to_jsonb(x) else to_jsonb(x) - 'repair_cost' end order by x.occurred_at desc, x.id), '[]')
    into failures from (
      select f.id, f.occurred_at, f.failure_mode, f.description, f.pushes_at_failure, f.machine_id, m.machine_name machine, f.production_job_id,
        j.job_number, f.closed_at, f.outcome, f.close_note, f.repair_cost, u.full_name recorded_by
      from public.die_failures f left join public.machines m on m.id = f.machine_id left join public.production_jobs j on j.id = f.production_job_id
      left join public.app_users u on u.id = f.recorded_by
      where f.company_id = p_company and f.die_id = p_die order by f.occurred_at desc limit 20) x;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.open desc, x.created_at desc), '[]') into work from (
    select w.id, w.work_order_number, w.title, w.status, w.priority, w.source_kind, w.due_on, w.completed_at, w.created_at, t.full_name technician,
      w.status not in ('done','cancelled') open
    from public.maintenance_work_orders w left join public.app_users t on t.id = w.technician_id
    where w.company_id = p_company and w.die_id = p_die order by (w.status not in ('done','cancelled')) desc, w.created_at desc limit 15) x;

  life := private.p9_die_life(p_company, p_die);
  drift := private.ap6_die_drift(p_company, p_die, 30) - 'points';

  if p_sees_cost then
    select min(t.trial_date) into first_pass from public.die_trials t where t.company_id = p_company and t.die_id = p_die and t.trial_result = 'pass';
    select coalesce(sum(c.cost), 0), coalesce(sum(c.cost) filter (where first_pass is null or c.correction_date <= first_pass), 0)
      into corr, dev from public.die_corrections c where c.company_id = p_company and c.die_id = p_die;
    select coalesce(sum(f.repair_cost), 0) into fail from public.die_failures f where f.company_id = p_company and f.die_id = p_die;
    select coalesce(sum(coalesce(w.labour_hours * w.labour_rate_per_hour, 0) + coalesce(w.external_cost, 0)), 0) into wo
      from public.maintenance_work_orders w where w.company_id = p_company and w.die_id = p_die and w.status = 'done';
    total := coalesce(d.die_cost, 0) + corr + fail + wo;
    output := (life->>'output_kg')::numeric; rated := (life->>'rated_life_kg')::numeric;
    cost := jsonb_build_object('die_cost', d.die_cost, 'development_cost', coalesce(d.die_cost, 0) + dev, 'corrections_cost', corr,
      'failure_repair_cost', fail, 'maintenance_cost', wo, 'total_cost', total,
      'cost_per_tonne', case when output > 0 then round(total / (output / 1000), 2) end,
      'amortization', case
        when d.ownership_type = 'customer_owned' then jsonb_build_object('status', 'not_applicable')
        when coalesce(d.die_cost, 0) = 0 then jsonb_build_object('status', 'no_cost_recorded')
        when coalesce(rated, 0) = 0 then jsonb_build_object('status', 'no_rated_life')
        else jsonb_build_object('status', case when output >= rated then 'fully_amortized' else 'amortizing' end,
          'amortized_amount', round(d.die_cost * least(output / rated, 1), 2),
          'remaining_amount', round(d.die_cost * (1 - least(output / rated, 1)), 2)) end,
      'basis', 'Development cost is the die cost plus corrections up to the first passed trial. Amortization is straight line on rated-life output. '
        || 'Cost per tonne divides die, correction, failure-repair and completed work-order cost by good output (owner decision D-21).');
  end if;

  connections := jsonb_build_object(
    'planned_jobs', coalesce((select jsonb_agg(to_jsonb(x) order by x.planned_date nulls last, x.job_number) from (
      select j.id, j.job_number, j.status, j.planned_date, m.machine_name machine from public.production_jobs j
      left join public.machines m on m.id = j.machine_id
      where j.company_id = p_company and j.die_id = p_die and j.status in ('planned','ready','on_hold','in_progress')
      order by j.planned_date nulls last, j.job_number limit 10) x), '[]'),
    'open_quotes', coalesce((select jsonb_agg(to_jsonb(x) order by x.quote_number) from (
      select distinct q.id, q.quote_number, q.status, q.valid_until from public.quotes q
      join public.quote_items qi on qi.quote_id = q.id and qi.company_id = q.company_id
      where q.company_id = p_company and q.status in ('draft','internal_review','approved_for_sending','sent','customer_approved')
        and (qi.die_id = p_die or (qi.die_id is null and d.profile_id is not null and qi.profile_id = d.profile_id))
      order by q.quote_number limit 10) x), '[]'),
    'open_ncrs', coalesce((select jsonb_agg(to_jsonb(x) order by x.ncr_number) from (
      select q.id, q.ncr_number, q.status from public.quality_ncrs q where q.company_id = p_company and q.status in ('draft','open')
        and (q.die_id = p_die or q.production_job_id in (select j.id from public.production_jobs j where j.company_id = p_company and j.die_id = p_die))
      order by q.ncr_number limit 10) x), '[]'),
    'fitness', private.p9_die_fitness(p_company, p_die));

  return jsonb_build_object('identity', v_identity, 'approvals', approvals, 'trials', trials, 'observations', observations,
    'performance', life || jsonb_build_object('weight', drift), 'corrections', corrections, 'nitriding', nitriding, 'failures', failures,
    'work_orders', work, 'cost', cost, 'can_see_cost', p_sees_cost, 'connections', connections);
end $$;

-- Planned jobs and open quotes that depend on a die with a blocking reason.
create function private.p9_risks(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare jobs jsonb := '[]'; quotes jsonb := '[]'; r record; fit jsonb;
begin
  for r in select j.id, j.job_number, j.status, j.planned_date, j.die_id, j.machine_id, d.die_number, m.machine_name, p.alloy
      from public.production_jobs j join public.dies d on d.id = j.die_id and d.company_id = j.company_id and d.deleted_at is null
      left join public.machines m on m.id = j.machine_id left join public.aluminium_profiles p on p.id = j.profile_id
      where j.company_id = p_company and j.status in ('planned','ready','on_hold')
        and (j.planned_date is null or j.planned_date <= private.ist_today() + 30)
      order by j.planned_date nulls last, j.job_number limit 200 loop
    fit := private.p9_die_fitness(p_company, r.die_id, r.machine_id, r.alloy, null);
    if not (fit->>'fit')::boolean then
      jobs := jobs || jsonb_build_object('job_id', r.id, 'job_number', r.job_number, 'status', r.status, 'planned_date', r.planned_date,
        'die_id', r.die_id, 'die_number', r.die_number, 'machine', r.machine_name, 'blocking', fit->'blocking');
    end if;
    exit when jsonb_array_length(jobs) >= 20;
  end loop;
  for r in select distinct q.id, q.quote_number, q.status, qi.die_id, d.die_number from public.quotes q
      join public.quote_items qi on qi.quote_id = q.id and qi.company_id = q.company_id
      join public.dies d on d.id = qi.die_id and d.company_id = q.company_id and d.deleted_at is null
      where q.company_id = p_company and q.status in ('draft','internal_review','approved_for_sending','sent','customer_approved')
      order by q.quote_number limit 200 loop
    fit := private.p9_die_fitness(p_company, r.die_id);
    if not (fit->>'fit')::boolean then
      quotes := quotes || jsonb_build_object('quote_id', r.id, 'quote_number', r.quote_number, 'status', r.status, 'die_id', r.die_id,
        'die_number', r.die_number, 'blocking', fit->'blocking');
    end if;
    exit when jsonb_array_length(quotes) >= 20;
  end loop;
  return jsonb_build_object('jobs', jobs, 'quotes', quotes, 'enforced', false,
    'policy', 'Listed for planners and sales to act on. No scheduling or quotation step refuses on it yet (owner decision D-21).');
end $$;

create function private.p9_reliability(p_company uuid, p_days integer, p_sees_cost boolean) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare since timestamptz := clock_timestamp() - make_interval(days => p_days); hours numeric := p_days * 24;
  machines jsonb; dies jsonb; recurring jsonb; trends jsonb; intervals jsonb;
begin
  with b as (
    select l.machine_ref_id machine_id, coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata') started,
      coalesce(l.end_time, l.resolved_at) ended, l.cost,
      coalesce(l.downtime_minutes::numeric, extract(epoch from (coalesce(l.end_time, l.resolved_at, clock_timestamp())
        - coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata'))) / 60) minutes
    from public.breakdown_logs l where l.company_id = p_company and l.machine_ref_id is not null
      and coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata') >= since),
  w as (select w.machine_id, sum(coalesce(w.labour_hours * w.labour_rate_per_hour, 0) + coalesce(w.external_cost, 0)) cost
    from public.maintenance_work_orders w where w.company_id = p_company and w.machine_id is not null and w.status = 'done'
      and w.completed_at >= since group by w.machine_id),
  agg as (select b.machine_id, count(*) incidents, count(b.ended) repaired,
      round(avg(extract(epoch from (b.ended - b.started)) / 3600) filter (where b.ended is not null), 2) mttr_hours,
      round(sum(b.minutes) / 60, 2) downtime_hours, sum(coalesce(b.cost, 0)) breakdown_cost from b group by b.machine_id)
  select coalesce(jsonb_agg(jsonb_build_object('machine_id', a.machine_id, 'machine', m.machine_name, 'incidents', a.incidents,
      'repaired', a.repaired, 'mttr_hours', a.mttr_hours, 'downtime_hours', a.downtime_hours,
      'mtbf_hours', round(greatest(hours - a.downtime_hours, 0) / a.incidents, 1),
      'confidence', case when a.incidents < 3 then 'insufficient' when a.incidents < 6 then 'low' else 'moderate' end,
      'maintenance_cost', case when p_sees_cost then a.breakdown_cost + coalesce(w.cost, 0) end) order by a.incidents desc, m.machine_name), '[]')
    into machines from agg a left join public.machines m on m.id = a.machine_id left join w on w.machine_id = a.machine_id;

  with f as (select f.die_id, count(*) filter (where f.occurred_at >= since) in_period, count(*) since_new,
      round(avg(extract(epoch from (f.closed_at - f.occurred_at)) / 3600) filter (where f.closed_at is not null), 2) mttr_hours
    from public.die_failures f where f.company_id = p_company group by f.die_id having count(*) filter (where f.occurred_at >= since) > 0)
  select coalesce(jsonb_agg(jsonb_build_object('die_id', f.die_id, 'die_number', d.die_number, 'failures', f.in_period,
      'failures_since_new', f.since_new, 'mttr_hours', f.mttr_hours,
      'pushes_per_failure', round(((private.p9_die_life(p_company, f.die_id))->>'pushes')::numeric / f.since_new),
      'confidence', case when f.since_new < 3 then 'insufficient' when f.since_new < 6 then 'low' else 'moderate' end)
      order by f.in_period desc, d.die_number), '[]')
    into dies from f join public.dies d on d.id = f.die_id;

  recurring := jsonb_build_object(
    'machines', coalesce((select jsonb_agg(to_jsonb(x) order by x.occurrences desc, x.machine) from (
      select l.machine_ref_id machine_id, m.machine_name machine, coalesce(l.failure_category, 'unspecified') category, count(*) occurrences,
        (array_agg(distinct left(btrim(l.root_cause), 120)) filter (where nullif(btrim(l.root_cause), '') is not null))[1:3] root_causes
      from public.breakdown_logs l left join public.machines m on m.id = l.machine_ref_id
      where l.company_id = p_company and l.machine_ref_id is not null
        and coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata') >= since
      group by l.machine_ref_id, m.machine_name, coalesce(l.failure_category, 'unspecified') having count(*) >= 3) x), '[]'),
    'dies', coalesce((select jsonb_agg(to_jsonb(x) order by x.occurrences desc, x.die_number) from (
      select f.die_id, d.die_number, f.failure_mode, count(*) occurrences from public.die_failures f join public.dies d on d.id = f.die_id
      where f.company_id = p_company and f.occurred_at >= since group by f.die_id, d.die_number, f.failure_mode having count(*) >= 2) x), '[]'));

  select coalesce(jsonb_agg(to_jsonb(x) order by x.change, x.die_number), '[]') into trends from (
    select h.die_id, d.die_number, h.recent_recovery_percent recent, h.previous_recovery_percent previous,
      round(h.recent_recovery_percent - h.previous_recovery_percent, 2) change, h.recovery_trend trend
    from public.die_health_metrics h join public.dies d on d.id = h.die_id and d.company_id = h.company_id
    where h.company_id = p_company and d.deleted_at is null and h.recent_recovery_percent is not null and h.previous_recovery_percent is not null
    order by h.recent_recovery_percent - h.previous_recovery_percent, d.die_number limit 10) x;

  select coalesce(jsonb_agg(to_jsonb(x) order by x.die_type nulls first), '[]') into intervals from (
    select s.die_type, s.n observations, s.median_kg, s.p25_kg,
      case when s.n >= 5 then round(s.p25_kg / 100) * 100 end recommended_warn_at_kg,
      case when s.n < 5 then 'insufficient' when s.n < 10 then 'low' else 'moderate' end confidence,
      (select t.warn_at from public.die_service_thresholds t where t.company_id = p_company and t.status = 'approved'
        and t.basis = 'kg_since_service' and t.service_event = 'nitriding' and t.die_type is not distinct from s.die_type) current_warn_at_kg
    from (select d.die_type, count(*) n,
        round((percentile_cont(0.5) within group (order by n.tons_since_last_nitriding * 1000))::numeric, 0) median_kg,
        round((percentile_cont(0.25) within group (order by n.tons_since_last_nitriding * 1000))::numeric, 0) p25_kg
      from public.die_nitriding_history n join public.dies d on d.id = n.die_id and d.company_id = n.company_id
      where n.company_id = p_company and n.tons_since_last_nitriding > 0 group by d.die_type) s) x;

  return jsonb_build_object('days', p_days, 'since', since, 'machines', machines, 'dies', dies, 'recurring', recurring,
    'recovery_trends', trends, 'intervals', intervals, 'can_see_cost', p_sees_cost,
    'mtbf_basis', 'Machines: calendar hours in the period less recorded downtime, divided by breakdowns. Dies: pushes since new divided by failures since new. Running-hour MTBF for presses is on the asset performance page.',
    'trend_basis', 'Average recovery of the last five completed jobs with billet input against the five before.',
    'interval_limitations', 'Based on how much each die had produced when it was nitrided, not on measured wear, hardness or recovery after the service. Services done early or late move it. Fewer than five services give no recommendation.',
    'interval_approval', 'A recommendation is only a proposal: a second person approves it as a die service threshold before planners see warnings.');
end $$;

create function private.p9_breach(p_company uuid, p_rule public.maintenance_condition_rules, p_kind text, p_asset uuid, p_label text,
  p_observed numeric, p_evidence text) returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object('rule_id', p_rule.id, 'metric', p_rule.metric, 'threshold', p_rule.threshold, 'asset_kind', p_kind, 'asset_id', p_asset,
    'asset_label', p_label, 'observed', p_observed, 'evidence', p_evidence, 'rationale', p_rule.rationale,
    'open_work_order', (select jsonb_build_object('id', w.id, 'number', w.work_order_number, 'status', w.status) from public.maintenance_work_orders w
      where w.company_id = p_company and w.source_kind = 'condition' and w.source_id = p_rule.id and coalesce(w.machine_id, w.die_id) = p_asset
        and w.status not in ('done','cancelled') limit 1))
$$;

create function private.p9_conditions(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare r public.maintenance_condition_rules; result jsonb := '[]'; x record;
begin
  for r in select * from public.maintenance_condition_rules where company_id = p_company and status = 'approved' order by metric loop
    if r.metric = 'die_recovery_drop_points' then
      for x in select d.id asset, d.die_number label, round(h.previous_recovery_percent - h.recent_recovery_percent, 2) observed,
          'Recovery fell from ' || h.previous_recovery_percent || '% to ' || h.recent_recovery_percent || '% (last five jobs against the five before).' evidence
        from public.die_health_metrics h join public.dies d on d.id = h.die_id and d.company_id = h.company_id
        where h.company_id = p_company and d.deleted_at is null and h.previous_recovery_percent - h.recent_recovery_percent >= r.threshold
        order by 3 desc, 2 limit 25 loop
        result := result || private.p9_breach(p_company, r, 'die', x.asset, x.label, x.observed, x.evidence);
      end loop;
    elsif r.metric = 'die_life_used_percent' then
      for x in select d.id asset, d.die_number label, ((private.p9_die_life(p_company, d.id))->>'life_used_percent')::numeric observed
        from public.dies d where d.company_id = p_company and d.deleted_at is null and d.die_status in ('active','approved')
        order by 2 limit 500 loop
        if x.observed >= r.threshold then
          result := result || private.p9_breach(p_company, r, 'die', x.asset, x.label, x.observed,
            'The die has produced ' || x.observed || '% of its rated life.');
        end if;
      end loop;
    elsif r.metric = 'die_open_failures' then
      for x in select d.id asset, d.die_number label, count(*)::numeric observed from public.die_failures f join public.dies d on d.id = f.die_id
        where f.company_id = p_company and f.closed_at is null group by d.id, d.die_number having count(*) >= r.threshold order by 3 desc, 2 limit 25 loop
        result := result || private.p9_breach(p_company, r, 'die', x.asset, x.label, x.observed, x.observed || ' open die failure(s).');
      end loop;
    elsif r.metric = 'machine_breakdowns_90d' then
      for x in select m.id asset, m.machine_name label, count(*)::numeric observed from public.breakdown_logs l join public.machines m on m.id = l.machine_ref_id
        where l.company_id = p_company and coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata') >= clock_timestamp() - interval '90 days'
        group by m.id, m.machine_name having count(*) >= r.threshold order by 3 desc, 2 limit 25 loop
        result := result || private.p9_breach(p_company, r, 'machine', x.asset, x.label, x.observed, x.observed || ' breakdowns in the last 90 days.');
      end loop;
    elsif r.metric = 'machine_repeat_faults_90d' then
      for x in select m.id asset, m.machine_name || ' · ' || coalesce(l.failure_category, 'unspecified') label, count(*)::numeric observed,
          coalesce(l.failure_category, 'unspecified') category
        from public.breakdown_logs l join public.machines m on m.id = l.machine_ref_id
        where l.company_id = p_company and coalesce(l.start_time, l.breakdown_date::timestamp at time zone 'Asia/Kolkata') >= clock_timestamp() - interval '90 days'
        group by m.id, m.machine_name, coalesce(l.failure_category, 'unspecified') having count(*) >= r.threshold order by 3 desc, 2 limit 25 loop
        result := result || private.p9_breach(p_company, r, 'machine', x.asset, x.label, x.observed,
          x.observed || ' ' || x.category || ' breakdowns in the last 90 days.');
      end loop;
    end if;
  end loop;
  return result;
end $$;

create function private.p9_next_work_order_number(p_company uuid) returns text
language plpgsql security definer set search_path = pg_catalog as $$
declare n integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text || ':p9-work-order', 0));
  select count(*) + 1 into n from public.maintenance_work_orders where company_id = p_company;
  return 'MWO-' || lpad(n::text, 5, '0');
end $$;

create function private.p9_work_order_view(p_company uuid, p_id uuid, p_sees_cost boolean, p_actor uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare w public.maintenance_work_orders; parts jsonb; spare numeric; source jsonb;
begin
  select * into w from public.maintenance_work_orders where id = p_id and company_id = p_company;
  if not found then raise exception 'Work order not found' using errcode = 'P0002'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'spare_part_id', s.id, 'part_code', s.part_code, 'part_name', s.part_name, 'unit', s.unit,
      'quantity_required', x.quantity_required, 'current_stock', s.current_stock, 'shortage', greatest(x.quantity_required - coalesce(s.current_stock, 0), 0),
      'critical', s.is_critical, 'note', x.note) order by s.part_code), '[]')
    into parts from public.maintenance_work_order_parts x join public.maintenance_spare_parts s on s.id = x.spare_part_id
    where x.company_id = p_company and x.work_order_id = w.id;
  if w.source_kind = 'breakdown' then
    select coalesce(sum(u.amount), 0) into spare from public.breakdown_spare_part_usage u where u.company_id = p_company and u.breakdown_id = w.source_id;
  end if;
  source := case w.source_kind
    when 'breakdown' then (select jsonb_build_object('label', 'Breakdown on ' || coalesce(l.breakdown_date::text, ''), 'detail', l.issue_description, 'status', l.status)
      from public.breakdown_logs l where l.id = w.source_id)
    when 'preventive' then (select jsonb_build_object('label', 'Preventive schedule: ' || coalesce(s.maintenance_type, ''), 'detail', s.description, 'status', s.status)
      from public.maintenance_schedules s where s.id = w.source_id)
    when 'usage' then (select jsonb_build_object('label', 'Usage plan: ' || pl.task, 'detail', pl.basis || ' every ' || pl.interval_value, 'status', o.status)
      from public.pm_work_orders o join public.pm_plans pl on pl.id = o.plan_id where o.id = w.source_id)
    when 'condition' then (select jsonb_build_object('label', 'Condition rule: ' || replace(r.metric, '_', ' ') || ' ≥ ' || r.threshold, 'detail', r.rationale, 'status', r.status)
      from public.maintenance_condition_rules r where r.id = w.source_id)
    when 'die_service' then (select jsonb_build_object('label', 'Die service booking: ' || b.service_event, 'detail', 'Scheduled for ' || b.scheduled_for, 'status', b.status)
      from public.die_service_bookings b where b.id = w.source_id)
    when 'die_failure' then (select jsonb_build_object('label', 'Die failure: ' || replace(f.failure_mode, '_', ' '), 'detail', f.description,
      'status', case when f.closed_at is null then 'open' else 'closed' end) from public.die_failures f where f.id = w.source_id)
    else null end;
  return jsonb_build_object('id', w.id, 'work_order_number', w.work_order_number, 'asset_kind', w.asset_kind, 'machine_id', w.machine_id, 'die_id', w.die_id,
    'asset_label', coalesce((select m.machine_name from public.machines m where m.id = w.machine_id), (select d.die_number from public.dies d where d.id = w.die_id)),
    'source_kind', w.source_kind, 'source_id', w.source_id, 'source', source, 'title', w.title, 'priority', w.priority, 'status', w.status,
    'technician_id', w.technician_id, 'technician', (select u.full_name from public.app_users u where u.id = w.technician_id),
    'assigned_at', w.assigned_at, 'due_on', w.due_on, 'started_at', w.started_at, 'completed_at', w.completed_at,
    'completed_by', (select u.full_name from public.app_users u where u.id = w.completed_by), 'labour_hours', w.labour_hours,
    'outcome_note', w.outcome_note, 'cancel_reason', w.cancel_reason, 'created_at', w.created_at,
    'created_by', (select u.full_name from public.app_users u where u.id = w.created_by),
    'repair_hours', case when w.completed_at is not null then round(extract(epoch from (w.completed_at - w.started_at)) / 3600, 2) end,
    'parts', parts, 'is_technician', w.technician_id = p_actor,
    'cost', case when p_sees_cost then jsonb_build_object('labour_rate_per_hour', w.labour_rate_per_hour,
      'labour_cost', round(coalesce(w.labour_hours * w.labour_rate_per_hour, 0), 2), 'external_cost', coalesce(w.external_cost, 0),
      'breakdown_spares_cost', spare,
      'total', round(coalesce(w.labour_hours * w.labour_rate_per_hour, 0) + coalesce(w.external_cost, 0) + coalesce(spare, 0), 2),
      'labour_rate_set', w.status <> 'done' or w.labour_rate_per_hour is not null) end);
end $$;

-- ---------------------------------------------------------------- the command
create function public.die_engineering_command(p_command text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; company uuid; actor uuid; v_role text; p jsonb := coalesce(p_payload, '{}'::jsonb);
  readers text[] := array['owner','admin','factory_manager','production_manager','production','quality','sales_manager','sales','accounts','viewer','inventory_manager'];
  maintenance_readers text[] := array['owner','admin','factory_manager','production_manager','production','quality','accounts','viewer','inventory_manager'];
  engineers text[] := array['owner','admin','factory_manager','production_manager','quality'];
  planners text[] := array['owner','admin','factory_manager','production_manager','quality'];
  d public.dies; w public.maintenance_work_orders; v_rule public.maintenance_condition_rules; ap public.die_engineering_approvals;
  f public.die_failures; o public.die_dimensional_observations; v_machine uuid; v_die uuid; v_source uuid; v_kind text; v_page integer;
  v_total bigint; v_rows jsonb; v_number text; v_state text; sees_cost boolean; maintenance_cost boolean; ok boolean;
begin
  if jsonb_typeof(p) <> 'object' then raise exception 'Payload must be an object' using errcode = '22023'; end if;
  if p_command in ('passport','fitness','risks') then a := private.olo_actor(readers);
  elsif p_command in ('reliability','conditions','rule.list','work_order.list','work_order.get','technicians') then a := private.olo_actor(maintenance_readers);
  elsif p_command in ('observation.add','failure.record') then a := private.olo_actor(engineers || array['production']);
  elsif p_command in ('approval.add','approval.revoke','failure.close','rule.propose','rule.approve','rule.retire') then a := private.olo_actor(engineers);
  elsif p_command in ('work_order.create','work_order.assign','work_order.cancel') then a := private.olo_actor(planners);
  elsif p_command in ('work_order.start','work_order.part','work_order.complete') then a := private.olo_actor(private.olo_reader_roles());
  elsif p_command = 'settings.labour_rate' then a := private.olo_actor(array['owner','admin']);
  else raise exception 'Unknown die engineering command' using errcode = '22023'; end if;
  company := (a->>'company')::uuid; actor := (a->>'actor')::uuid; v_role := a->>'role';
  sees_cost := v_role = any(private.p6_cost_roles());
  maintenance_cost := sees_cost or v_role = 'factory_manager';
  v_page := greatest(least(coalesce((p->>'page')::integer, 1), 1000), 1);

  if p_command in ('passport','fitness','approval.add','observation.add','failure.record') then
    select * into d from public.dies where id = (p->>'die_id')::uuid and company_id = company and deleted_at is null;
    if not found then raise exception 'Choose a die from this company' using errcode = '42501'; end if;
  end if;

  case p_command
  when 'passport' then
    return private.p9_passport(company, d.id, sees_cost);

  when 'fitness' then
    v_machine := nullif(p->>'machine_id', '')::uuid;
    if v_machine is not null and not exists (select 1 from public.machines m where m.id = v_machine and m.company_id = company) then
      raise exception 'Choose a press from this company' using errcode = '42501';
    end if;
    return private.p9_die_fitness(company, d.id, v_machine, nullif(btrim(p->>'alloy'), ''), nullif(p->>'billet_diameter_mm', '')::numeric);

  when 'risks' then
    return private.p9_risks(company);

  when 'reliability' then
    return private.p9_reliability(company, greatest(least(coalesce((p->>'days')::integer, 180), 730), 30), maintenance_cost);

  when 'conditions' then
    return jsonb_build_object('breaches', private.p9_conditions(company));

  when 'rule.list' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.status_rank, x.proposed_at desc), '[]') into v_rows from (
      select r.id, r.metric, r.threshold, r.rationale, r.status, r.proposed_at, pu.full_name proposed_by, r.proposed_by proposed_by_id,
        r.approved_at, au.full_name approved_by, r.retired_at, case r.status when 'proposed' then 0 when 'approved' then 1 else 2 end status_rank
      from public.maintenance_condition_rules r left join public.app_users pu on pu.id = r.proposed_by left join public.app_users au on au.id = r.approved_by
      where r.company_id = company order by case r.status when 'proposed' then 0 when 'approved' then 1 else 2 end, r.proposed_at desc limit 50) x;
    return v_rows;

  when 'technicians' then
    select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', coalesce(nullif(u.full_name, ''), 'Employee'), 'role', u.role)
      order by u.full_name, u.id), '[]') into v_rows
      from public.app_users u where u.company_id = company and u.is_active and u.dealer_id is null and u.role <> 'viewer';
    return v_rows;

  when 'approval.add' then
    v_kind := p->>'approval_kind';
    if v_kind not in ('press','alloy','billet') then raise exception 'Choose press, alloy or billet' using errcode = '22023'; end if;
    v_machine := nullif(p->>'machine_id', '')::uuid;
    if v_kind = 'press' and not exists (select 1 from public.machines m where m.id = v_machine and m.company_id = company) then
      raise exception 'Choose a press from this company' using errcode = '42501';
    end if;
    if nullif(p->>'evidence_trial_id', '') is not null and not exists (select 1 from public.die_trials t where t.id = (p->>'evidence_trial_id')::uuid
        and t.company_id = company and t.die_id = d.id and t.trial_result in ('pass','conditional')) then
      raise exception 'The evidence must be a passed or conditionally passed trial of this die' using errcode = '23514';
    end if;
    insert into public.die_engineering_approvals(company_id, die_id, approval_kind, machine_id, alloy, billet_diameter_mm, billet_length_min_mm,
      billet_length_max_mm, evidence_trial_id, note, approved_by)
    values (company, d.id, v_kind, case when v_kind = 'press' then v_machine end,
      case when v_kind = 'alloy' then upper(btrim(p->>'alloy')) end,
      case when v_kind = 'billet' then (p->>'billet_diameter_mm')::numeric end,
      case when v_kind = 'billet' then nullif(p->>'billet_length_min_mm', '')::numeric end,
      case when v_kind = 'billet' then nullif(p->>'billet_length_max_mm', '')::numeric end,
      nullif(p->>'evidence_trial_id', '')::uuid, btrim(p->>'note'), actor)
    returning * into ap;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'die_engineering.approval_added', 'die', d.id, jsonb_build_object('approval_id', ap.id, 'kind', v_kind,
      'machine_id', ap.machine_id, 'alloy', ap.alloy, 'billet_diameter_mm', ap.billet_diameter_mm, 'trial_id', ap.evidence_trial_id));
    return to_jsonb(ap);

  when 'approval.revoke' then
    update public.die_engineering_approvals set revoked_by = actor, revoked_at = clock_timestamp(), revoke_reason = btrim(p->>'reason')
      where id = (p->>'id')::uuid and company_id = company and revoked_at is null returning * into ap;
    if not found then raise exception 'That approval is not active' using errcode = 'P0002'; end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'die_engineering.approval_revoked', 'die', ap.die_id, jsonb_build_object('approval_id', ap.id, 'reason', ap.revoke_reason));
    return to_jsonb(ap);

  when 'observation.add' then
    if nullif(p->>'production_job_id', '') is not null and not exists (select 1 from public.production_jobs j
        where j.id = (p->>'production_job_id')::uuid and j.company_id = company and j.die_id = d.id) then
      raise exception 'Choose a production job run on this die' using errcode = '23514';
    end if;
    if nullif(p->>'trial_id', '') is not null and not exists (select 1 from public.die_trials t
        where t.id = (p->>'trial_id')::uuid and t.company_id = company and t.die_id = d.id) then
      raise exception 'Choose a trial of this die' using errcode = '23514';
    end if;
    insert into public.die_dimensional_observations(company_id, die_id, production_job_id, trial_id, characteristic, nominal_mm,
      lower_tolerance_mm, upper_tolerance_mm, observed_mm, note, recorded_by)
    values (company, d.id, nullif(p->>'production_job_id', '')::uuid, nullif(p->>'trial_id', '')::uuid, btrim(p->>'characteristic'),
      (p->>'nominal_mm')::numeric, (p->>'lower_tolerance_mm')::numeric, (p->>'upper_tolerance_mm')::numeric, (p->>'observed_mm')::numeric,
      nullif(btrim(p->>'note'), ''), actor)
    returning * into o;
    return to_jsonb(o);

  when 'failure.record' then
    if (p->>'occurred_at')::timestamptz > clock_timestamp() + interval '5 minutes'
        or (p->>'occurred_at')::timestamptz < clock_timestamp() - interval '365 days' then
      raise exception 'The failure time must be within the last year and not in the future' using errcode = '23514';
    end if;
    v_machine := nullif(p->>'machine_id', '')::uuid;
    if v_machine is not null and not exists (select 1 from public.machines m where m.id = v_machine and m.company_id = company) then
      raise exception 'Choose a press from this company' using errcode = '42501';
    end if;
    if nullif(p->>'production_job_id', '') is not null and not exists (select 1 from public.production_jobs j
        where j.id = (p->>'production_job_id')::uuid and j.company_id = company and j.die_id = d.id) then
      raise exception 'Choose a production job run on this die' using errcode = '23514';
    end if;
    insert into public.die_failures(company_id, die_id, occurred_at, failure_mode, machine_id, production_job_id, description, pushes_at_failure, recorded_by)
    values (company, d.id, (p->>'occurred_at')::timestamptz, p->>'failure_mode', v_machine, nullif(p->>'production_job_id', '')::uuid,
      btrim(p->>'description'), ((private.p9_die_life(company, d.id))->>'pushes')::bigint, actor)
    returning * into f;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'die_engineering.failure_recorded', 'die', d.id, jsonb_build_object('failure_id', f.id, 'mode', f.failure_mode,
      'occurred_at', f.occurred_at, 'pushes_at_failure', f.pushes_at_failure));
    return to_jsonb(f);

  when 'failure.close' then
    select * into f from public.die_failures where id = (p->>'id')::uuid and company_id = company for update;
    if not found then raise exception 'Die failure not found' using errcode = 'P0002'; end if;
    if f.closed_at is not null then raise exception 'This failure is already closed' using errcode = '23514'; end if;
    if p->>'outcome' not in ('corrected','returned_to_service','retired') then raise exception 'Choose the outcome' using errcode = '22023'; end if;
    update public.die_failures set closed_by = actor, closed_at = greatest(clock_timestamp(), f.occurred_at), outcome = p->>'outcome',
      close_note = btrim(p->>'note'), repair_cost = nullif(p->>'repair_cost', '')::numeric
      where id = f.id returning * into f;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'die_engineering.failure_closed', 'die', f.die_id, jsonb_build_object('failure_id', f.id, 'outcome', f.outcome));
    return case when sees_cost then to_jsonb(f) else to_jsonb(f) - 'repair_cost' end;

  when 'work_order.create' then
    v_kind := p->>'asset_kind'; v_source := nullif(p->>'source_id', '')::uuid;
    if v_kind = 'machine' then
      v_machine := (p->>'machine_id')::uuid;
      if not exists (select 1 from public.machines m where m.id = v_machine and m.company_id = company) then
        raise exception 'Choose a machine from this company' using errcode = '42501';
      end if;
    elsif v_kind = 'die' then
      v_die := (p->>'die_id')::uuid;
      if not exists (select 1 from public.dies x where x.id = v_die and x.company_id = company and x.deleted_at is null) then
        raise exception 'Choose a die from this company' using errcode = '42501';
      end if;
    else raise exception 'Choose a machine or a die' using errcode = '22023'; end if;
    ok := case p->>'source_kind'
      when 'manual' then v_source is null
      when 'breakdown' then exists (select 1 from public.breakdown_logs l where l.id = v_source and l.company_id = company and l.machine_ref_id = v_machine)
      when 'preventive' then exists (select 1 from public.maintenance_schedules s where s.id = v_source and s.company_id = company and s.machine_ref_id = v_machine)
      when 'usage' then exists (select 1 from public.pm_work_orders x join public.pm_plans pl on pl.id = x.plan_id
        where x.id = v_source and x.company_id = company and pl.machine_id = v_machine)
      when 'die_service' then exists (select 1 from public.die_service_bookings b where b.id = v_source and b.company_id = company and b.die_id = v_die)
      when 'die_failure' then exists (select 1 from public.die_failures x where x.id = v_source and x.company_id = company and x.die_id = v_die)
      when 'condition' then exists (select 1 from public.maintenance_condition_rules r where r.id = v_source and r.company_id = company
        and r.status = 'approved' and (r.metric like 'die\_%') = (v_kind = 'die'))
      else false end;
    if not coalesce(ok, false) then raise exception 'The source record does not belong to this asset' using errcode = '23514'; end if;
    v_number := private.p9_next_work_order_number(company);
    insert into public.maintenance_work_orders(company_id, work_order_number, asset_kind, machine_id, die_id, source_kind, source_id, title, priority,
      due_on, created_by)
    values (company, v_number, v_kind, v_machine, v_die, p->>'source_kind', v_source, btrim(p->>'title'), coalesce(p->>'priority', 'normal'),
      nullif(p->>'due_on', '')::date, actor)
    returning * into w;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'maintenance_work_order.created', 'maintenance_work_order', w.id, jsonb_build_object('number', w.work_order_number,
      'asset_kind', w.asset_kind, 'source_kind', w.source_kind, 'source_id', w.source_id, 'priority', w.priority));
    return private.p9_work_order_view(company, w.id, maintenance_cost, actor);

  when 'work_order.assign' then
    select * into w from public.maintenance_work_orders where id = (p->>'id')::uuid and company_id = company for update;
    if not found then raise exception 'Work order not found' using errcode = 'P0002'; end if;
    if w.status not in ('open','assigned') then raise exception 'Only an open or assigned work order can be assigned' using errcode = '23514'; end if;
    if not exists (select 1 from public.app_users u where u.id = (p->>'technician_id')::uuid and u.company_id = company and u.is_active
        and u.dealer_id is null and u.role <> 'viewer') then
      raise exception 'Choose an active employee as the technician' using errcode = '42501';
    end if;
    update public.maintenance_work_orders set status = 'assigned', technician_id = (p->>'technician_id')::uuid, assigned_by = actor,
      assigned_at = clock_timestamp(), due_on = coalesce(nullif(p->>'due_on', '')::date, due_on) where id = w.id returning * into w;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'maintenance_work_order.assigned', 'maintenance_work_order', w.id, jsonb_build_object('technician_id', w.technician_id));
    return private.p9_work_order_view(company, w.id, maintenance_cost, actor);

  when 'work_order.start', 'work_order.part', 'work_order.complete' then
    select * into w from public.maintenance_work_orders where id = (p->>'id')::uuid and company_id = company for update;
    if not found then raise exception 'Work order not found' using errcode = 'P0002'; end if;
    if not (v_role = any(planners) or w.technician_id = actor) then
      raise exception 'Only the assigned technician or maintenance management can do this' using errcode = '42501';
    end if;
    if p_command = 'work_order.start' then
      if w.status <> 'assigned' then raise exception 'Assign a technician before starting' using errcode = '23514'; end if;
      update public.maintenance_work_orders set status = 'in_progress', started_at = clock_timestamp() where id = w.id;
    elsif p_command = 'work_order.part' then
      if w.status in ('done','cancelled') then raise exception 'The work order is closed' using errcode = '23514'; end if;
      if not exists (select 1 from public.maintenance_spare_parts s where s.id = (p->>'spare_part_id')::uuid and s.company_id = company and s.is_active) then
        raise exception 'Choose an active spare part from this company' using errcode = '42501';
      end if;
      insert into public.maintenance_work_order_parts(company_id, work_order_id, spare_part_id, quantity_required, note, added_by)
      values (company, w.id, (p->>'spare_part_id')::uuid, (p->>'quantity_required')::numeric, nullif(btrim(p->>'note'), ''), actor)
      on conflict (company_id, work_order_id, spare_part_id) do update set quantity_required = excluded.quantity_required, note = excluded.note;
    else
      if w.status <> 'in_progress' then raise exception 'Start the work order before completing it' using errcode = '23514'; end if;
      update public.maintenance_work_orders set status = 'done', completed_at = clock_timestamp(), completed_by = actor,
        labour_hours = (p->>'labour_hours')::numeric, external_cost = nullif(p->>'external_cost', '')::numeric, outcome_note = btrim(p->>'note'),
        labour_rate_per_hour = (select s.labour_rate_per_hour from public.maintenance_cost_settings s where s.company_id = company)
        where id = w.id;
      insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (company, actor, 'maintenance_work_order.completed', 'maintenance_work_order', w.id,
        jsonb_build_object('labour_hours', (p->>'labour_hours')::numeric));
    end if;
    return private.p9_work_order_view(company, w.id, maintenance_cost, actor);

  when 'work_order.cancel' then
    update public.maintenance_work_orders set status = 'cancelled', cancel_reason = btrim(p->>'reason')
      where id = (p->>'id')::uuid and company_id = company and status not in ('done','cancelled') returning * into w;
    if not found then raise exception 'Only an open work order can be cancelled' using errcode = '23514'; end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'maintenance_work_order.cancelled', 'maintenance_work_order', w.id, jsonb_build_object('reason', w.cancel_reason));
    return private.p9_work_order_view(company, w.id, maintenance_cost, actor);

  when 'work_order.get' then
    return private.p9_work_order_view(company, (p->>'id')::uuid, maintenance_cost, actor);

  when 'work_order.list' then
    v_state := coalesce(p->>'state', 'open');
    select count(*) into v_total from public.maintenance_work_orders x where x.company_id = company
      and (v_state = 'all' or (v_state = 'open' and x.status not in ('done','cancelled')) or (v_state = 'mine' and x.technician_id = actor
        and x.status not in ('done','cancelled')) or (v_state = 'done' and x.status in ('done','cancelled')))
      and (nullif(p->>'asset_kind', '') is null or x.asset_kind = p->>'asset_kind')
      and (nullif(p->>'die_id', '') is null or x.die_id = (p->>'die_id')::uuid);
    select coalesce(jsonb_agg(to_jsonb(y) order by y.rank, y.created_at desc, y.id), '[]') into v_rows from (
      select x.id, x.work_order_number, x.title, x.asset_kind, coalesce(m.machine_name, dd.die_number) asset_label, x.source_kind, x.priority,
        x.status, t.full_name technician, x.due_on, x.created_at,
        case x.priority when 'critical' then 0 when 'high' then 1 else 2 end rank
      from public.maintenance_work_orders x left join public.machines m on m.id = x.machine_id left join public.dies dd on dd.id = x.die_id
      left join public.app_users t on t.id = x.technician_id
      where x.company_id = company
        and (v_state = 'all' or (v_state = 'open' and x.status not in ('done','cancelled')) or (v_state = 'mine' and x.technician_id = actor
          and x.status not in ('done','cancelled')) or (v_state = 'done' and x.status in ('done','cancelled')))
        and (nullif(p->>'asset_kind', '') is null or x.asset_kind = p->>'asset_kind')
        and (nullif(p->>'die_id', '') is null or x.die_id = (p->>'die_id')::uuid)
      order by case x.priority when 'critical' then 0 when 'high' then 1 else 2 end, x.created_at desc, x.id
      limit 10 offset (v_page - 1) * 10) y;
    return jsonb_build_object('total', v_total, 'page', v_page, 'rows', v_rows);

  when 'rule.propose' then
    insert into public.maintenance_condition_rules(company_id, metric, threshold, rationale, proposed_by)
    values (company, p->>'metric', (p->>'threshold')::numeric, btrim(p->>'rationale'), actor) returning * into v_rule;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'maintenance_condition_rule.proposed', 'maintenance_condition_rule', v_rule.id,
      jsonb_build_object('metric', v_rule.metric, 'threshold', v_rule.threshold));
    return to_jsonb(v_rule);

  when 'rule.approve' then
    select * into v_rule from public.maintenance_condition_rules where id = (p->>'id')::uuid and company_id = company for update;
    if not found or v_rule.status <> 'proposed' then raise exception 'Only a proposed rule can be approved' using errcode = '23514'; end if;
    if v_rule.proposed_by = actor then raise exception 'A different person must approve a condition rule' using errcode = '42501'; end if;
    update public.maintenance_condition_rules set status = 'retired', retired_by = actor, retired_at = clock_timestamp()
      where company_id = company and metric = v_rule.metric and status = 'approved';
    update public.maintenance_condition_rules set status = 'approved', approved_by = actor, approved_at = clock_timestamp()
      where id = v_rule.id returning * into v_rule;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'maintenance_condition_rule.approved', 'maintenance_condition_rule', v_rule.id,
      jsonb_build_object('metric', v_rule.metric, 'threshold', v_rule.threshold, 'note', btrim(p->>'note')));
    return to_jsonb(v_rule);

  when 'rule.retire' then
    update public.maintenance_condition_rules set status = 'retired', retired_by = actor, retired_at = clock_timestamp()
      where id = (p->>'id')::uuid and company_id = company and status <> 'retired' returning * into v_rule;
    if not found then raise exception 'That rule is already retired' using errcode = '23514'; end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'maintenance_condition_rule.retired', 'maintenance_condition_rule', v_rule.id, jsonb_build_object('reason', btrim(p->>'reason')));
    return to_jsonb(v_rule);

  when 'settings.labour_rate' then
    insert into public.maintenance_cost_settings(company_id, labour_rate_per_hour, reason, updated_by)
    values (company, (p->>'labour_rate_per_hour')::numeric, btrim(p->>'reason'), actor)
    on conflict (company_id) do update set labour_rate_per_hour = excluded.labour_rate_per_hour, reason = excluded.reason,
      updated_by = excluded.updated_by, updated_at = clock_timestamp();
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'maintenance_cost_settings.updated', 'maintenance_cost_settings', company,
      jsonb_build_object('labour_rate_per_hour', (p->>'labour_rate_per_hour')::numeric, 'reason', btrim(p->>'reason')));
    return (select to_jsonb(s) from public.maintenance_cost_settings s where s.company_id = company);
  end case;
end $$;

revoke all on function private.p9_die_life(uuid, uuid), private.p9_die_fitness(uuid, uuid, uuid, text, numeric),
  private.p9_passport(uuid, uuid, boolean), private.p9_risks(uuid), private.p9_reliability(uuid, integer, boolean),
  private.p9_breach(uuid, public.maintenance_condition_rules, text, uuid, text, numeric, text), private.p9_conditions(uuid),
  private.p9_next_work_order_number(uuid), private.p9_work_order_view(uuid, uuid, boolean, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.die_engineering_command(text, jsonb) from public, anon;
grant execute on function public.die_engineering_command(text, jsonb) to authenticated;
