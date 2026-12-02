-- FABLE_SUGGESTIONS workstream "Cost, KPIs and management reporting": FS-12, FS-38, FS-74, FS-77, FS-123, FS-132, FS-133.
--
-- FS-12  A costing spine. private.fs12_job_costs gives the actual cost of every completed job, line by line, each with
--        its basis: metal at the cost of the billet lots issued (standard billet rate where a lot has no cost), press
--        hours x a rate per press (standard conversion rate per kg where press time was not captured), energy (FS-123),
--        die cost / rated life, finishing from the vendor bill or the standard finishing rate, packing material issued,
--        freight shared by kg, other costs booked to the job, less a recoverable-scrap credit. A line that cannot be
--        costed is named in `missing`, never costed at zero; only complete jobs enter cost, profit and margin totals.
--        Management accounting only: the statutory books stay in Tally (FS-25).
-- FS-123 Energy readings reach job cost. Each electricity reading's cost is shared between the jobs pressed on that press
--        that day by press time (by completed kg when no push was recorded); shift meter kWh (AP-010) is used for
--        press-days without a reading. The reading's production kg and cost/kg are computed from completed jobs.
-- FS-77  conversion cost per tonne becomes measurable; net invoicing is added; the analytics and dashboard snapshots now
--        read the overlapping figures from private.kpi_values instead of computing them a second time (FS-132).
-- FS-38  The morning digest takes yesterday's figures from private.kpi_values, so the brief, the cockpit, Command Center
--        and analytics show one number each; the brief opens with a short line that fits the WhatsApp template.
-- FS-74  Monthly budgets and an immutable monthly MIS pack, generated on the first working day and on request.
--
-- Additive only: new tables, new functions, and wrappers that keep the old functions under new names. Every new table
-- carries company_id with RLS; people read and write only through the gateways public.fs_costing and public.fs_mis,
-- which take the company, actor and role from the session. Messages meant for people start with 'AP: '.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '180s';

-- ---------------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.job_cost_rates (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  kind text not null check (kind in ('press_hour', 'electricity_kwh', 'scrap_credit_kg')),
  machine_id uuid references public.machines(id),
  rate numeric(14,4) not null check (rate >= 0 and rate <= 10000000),
  effective_from date not null,
  effective_to date,
  note text check (note is null or length(btrim(note)) between 3 and 300),
  created_by uuid not null references public.app_users(id),
  created_at timestamptz not null default clock_timestamp(),
  check ((kind = 'press_hour') = (machine_id is not null)),
  check (effective_to is null or effective_to >= effective_from)
);
create index if not exists job_cost_rates_lookup_idx on public.job_cost_rates(company_id, kind, machine_id, effective_from desc);
create unique index if not exists job_cost_rates_start_uq on public.job_cost_rates(company_id, kind, coalesce(machine_id, '00000000-0000-0000-0000-000000000000'::uuid), effective_from);

create table if not exists public.recovery_standard_decisions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  profile_id uuid not null references public.aluminium_profiles(id),
  decision text not null check (decision in ('applied', 'dismissed')),
  previous_percent numeric(6,2),
  suggested_percent numeric(6,2) not null,
  applied_percent numeric(6,2),
  runs integer not null check (runs >= 10),
  last_job_completed_at timestamptz not null,
  note text check (note is null or length(btrim(note)) between 3 and 300),
  decided_by uuid not null references public.app_users(id),
  decided_at timestamptz not null default clock_timestamp(),
  check ((decision = 'applied') = (applied_percent is not null))
);
create index if not exists recovery_standard_decisions_profile_idx on public.recovery_standard_decisions(company_id, profile_id, decided_at desc);

create table if not exists public.budget_targets (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  metric text not null check (metric in ('production_tonnes', 'recovery_percent', 'conversion_cost_per_tonne', 'sales_value', 'collections')),
  target numeric(16,2) not null check (target >= 0),
  updated_by uuid not null references public.app_users(id),
  updated_at timestamptz not null default clock_timestamp(),
  unique (company_id, month, metric)
);
create table if not exists public.budget_target_changes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  month date not null,
  metric text not null,
  previous_target numeric(16,2),
  new_target numeric(16,2),
  reason text not null check (length(btrim(reason)) between 5 and 300),
  changed_by uuid not null references public.app_users(id),
  changed_at timestamptz not null default clock_timestamp()
);
create index if not exists budget_target_changes_month_idx on public.budget_target_changes(company_id, month, changed_at desc);

create table if not exists public.mis_packs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  version integer not null default 1 check (version >= 1),
  source text not null check (source in ('scheduled', 'manual')),
  data jsonb not null,
  generated_by uuid references public.app_users(id),
  generated_at timestamptz not null default clock_timestamp(),
  unique (company_id, month, version)
);
create index if not exists mis_packs_month_idx on public.mis_packs(company_id, month desc, version desc);

create or replace function private.fs74_append_only() returns trigger language plpgsql set search_path = public, private as $$
begin raise exception 'AP: This record is kept as it was issued.' using errcode = '42501'; end $$;
revoke all on function private.fs74_append_only() from public, anon, authenticated;
drop trigger if exists fs74_keep_pack on public.mis_packs;
create trigger fs74_keep_pack before update or delete on public.mis_packs for each row execute function private.fs74_append_only();
drop trigger if exists fs74_keep_budget_changes on public.budget_target_changes;
create trigger fs74_keep_budget_changes before update or delete on public.budget_target_changes for each row execute function private.fs74_append_only();
drop trigger if exists fs12_keep_recovery_decisions on public.recovery_standard_decisions;
create trigger fs12_keep_recovery_decisions before update or delete on public.recovery_standard_decisions for each row execute function private.fs74_append_only();

do $$
declare t text;
begin
  foreach t in array array['job_cost_rates', 'recovery_standard_decisions', 'budget_targets', 'budget_target_changes', 'mis_packs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('drop policy if exists "fs cost company read" on public.%I', t);
    -- Reads go through the gateways; this policy only keeps any future direct grant inside the company.
    execute format('create policy "fs cost company read" on public.%I for select to authenticated using (company_id = (select public.get_current_user_company_id()))', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Rates and press time
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.fs12_rate(p_company uuid, p_kind text, p_machine uuid, p_day date)
returns numeric language sql stable security definer set search_path = public, private as $$
  select r.rate from public.job_cost_rates r
  where r.company_id = p_company and r.kind = p_kind and r.machine_id is not distinct from p_machine
    and r.effective_from <= p_day and (r.effective_to is null or r.effective_to >= p_day)
  order by r.effective_from desc, r.created_at desc limit 1
$$;
revoke all on function private.fs12_rate(uuid, text, uuid, date) from public, anon, authenticated;

-- Press time per job, press and business day from the recorded pushes: each push runs until the next push of the same
-- job, capped at 20 minutes (the AP-010 rule); the last push takes the job's mean gap (5 minutes when it has one push).
-- Pass job ids, or a date window for every job that pressed in it.
create or replace function private.fs12_press_time(p_company uuid, p_jobs uuid[], p_from date, p_to date)
returns table(job_id uuid, machine_id uuid, on_day date, pushes integer, seconds numeric)
language sql stable security definer set search_path = public, private as $$
  with pe as (
    select e.production_job_id job, e.machine_id, e.event_at,
      lead(e.event_at) over (partition by e.production_job_id order by e.event_at, e.seq) next_at
    from public.production_push_events e
    where e.company_id = p_company and e.kind = 'push' and e.production_job_id is not null and e.machine_id is not null
      and (p_jobs is null or e.production_job_id = any(p_jobs))
      and (p_from is null or e.event_at >= (p_from::timestamp at time zone 'Asia/Kolkata'))
      and (p_to is null or e.event_at < ((p_to + 1)::timestamp at time zone 'Asia/Kolkata'))
      and not exists (select 1 from public.production_push_events v where v.company_id = p_company and v.voids_event_id = e.id)),
  iv as (select pe.*, case when pe.next_at is not null then least(extract(epoch from pe.next_at - pe.event_at), 1200) end gap from pe),
  av as (select iv.job, avg(iv.gap) mean_gap from iv group by iv.job)
  select iv.job, iv.machine_id, (iv.event_at at time zone 'Asia/Kolkata')::date, count(*)::integer, round(sum(coalesce(iv.gap, av.mean_gap, 300)), 0)
  from iv join av on av.job = iv.job group by iv.job, iv.machine_id, (iv.event_at at time zone 'Asia/Kolkata')::date
$$;
revoke all on function private.fs12_press_time(uuid, uuid[], date, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-123: energy readings to jobs
-- ---------------------------------------------------------------------------------------------------------------
-- An energy reading names its press in free text (the press id, code or name). Electricity only.
create or replace function private.fs123_readings(p_company uuid, p_from date, p_to date)
returns table(reading_id uuid, reading_date date, machine_text text, machine_id uuid, machine_name text, kwh numeric, cost numeric, rate numeric,
  entered_production_kg numeric, entered_cost_per_kg numeric)
language sql stable security definer set search_path = public, private as $$
  select r.id, r.reading_date, r.machine_id, m.id, m.machine_name,
    coalesce(r.consumption, r.closing_reading - r.opening_reading),
    coalesce(r.total_cost, round(coalesce(r.consumption, r.closing_reading - r.opening_reading) * r.rate_per_unit, 2)),
    r.rate_per_unit, r.production_kg, r.cost_per_kg
  from public.energy_readings r
  left join lateral (select x.id, x.machine_name from public.machines x where x.company_id = r.company_id and btrim(coalesce(r.machine_id, '')) <> ''
      and (r.machine_id = x.id::text or lower(btrim(r.machine_id)) = lower(x.machine_code) or lower(btrim(r.machine_id)) = lower(x.machine_name))
      order by (r.machine_id = x.id::text) desc, x.id limit 1) m on true
  where r.company_id = p_company and r.reading_date between p_from and p_to
    and (lower(coalesce(r.energy_type, '')) in ('electricity', 'electric', 'power') or lower(coalesce(r.unit, '')) = 'kwh')
$$;
revoke all on function private.fs123_readings(uuid, date, date) from public, anon, authenticated;

-- Each reading's kWh and cost shared between jobs: by press time on that press that day; where no push was recorded
-- that day, by the good kg of jobs completed on that press that day. A reading with neither is returned with no job.
-- Press-days without a reading use the closed shift meter readings (AP-010) at the electricity rate per kWh.
create or replace function private.fs123_energy_alloc(p_company uuid, p_from date, p_to date)
returns table(source text, reading_id uuid, machine_id uuid, on_day date, job_id uuid, basis text, share numeric, kwh numeric, cost numeric)
language sql stable security definer set search_path = public, private as $$
  with rd as (select * from private.fs123_readings(p_company, p_from, p_to)),
  pt as (select t.machine_id, t.on_day, t.job_id, sum(t.seconds) seconds from private.fs12_press_time(p_company, null, p_from, p_to) t group by 1, 2, 3),
  ptd as (select pt.*, sum(pt.seconds) over (partition by pt.machine_id, pt.on_day) total from pt),
  ck as (select j.machine_id, (j.completed_at at time zone 'Asia/Kolkata')::date on_day, j.id job_id, greatest(coalesce(j.actual_quantity_kg, 0), 0) kg
    from public.production_jobs j where j.company_id = p_company and j.status = 'completed' and j.completed_at is not null and j.machine_id is not null
      and (j.completed_at at time zone 'Asia/Kolkata')::date between p_from and p_to),
  ckd as (select ck.*, sum(ck.kg) over (partition by ck.machine_id, ck.on_day) total from ck),
  covered as (select distinct rd.machine_id, rd.reading_date on_day from rd where rd.machine_id is not null),
  meter as (select a.machine_id, a.shift_day on_day, a.job_id, sum(a.alloc_kwh) kwh from private.ap10_energy_alloc(p_company, p_from, p_to) a
    where not exists (select 1 from covered c where c.machine_id = a.machine_id and c.on_day = a.shift_day) group by 1, 2, 3)
  select 'reading', rd.reading_id, rd.machine_id, rd.reading_date, ptd.job_id, 'press_time', round(ptd.seconds / ptd.total, 6),
    round(rd.kwh * ptd.seconds / ptd.total, 3), round(rd.cost * ptd.seconds / ptd.total, 2)
    from rd join ptd on ptd.machine_id = rd.machine_id and ptd.on_day = rd.reading_date and ptd.total > 0
  union all
  select 'reading', rd.reading_id, rd.machine_id, rd.reading_date, ckd.job_id, 'completed_kg', round(ckd.kg / ckd.total, 6),
    round(rd.kwh * ckd.kg / ckd.total, 3), round(rd.cost * ckd.kg / ckd.total, 2)
    from rd join ckd on ckd.machine_id = rd.machine_id and ckd.on_day = rd.reading_date and ckd.total > 0
    where not exists (select 1 from ptd x where x.machine_id = rd.machine_id and x.on_day = rd.reading_date and x.total > 0)
  union all
  select 'reading', rd.reading_id, rd.machine_id, rd.reading_date, null, case when rd.machine_id is null then 'press_not_matched' else 'no_production' end, null, rd.kwh, rd.cost
    from rd where rd.machine_id is null or (not exists (select 1 from ptd x where x.machine_id = rd.machine_id and x.on_day = rd.reading_date and x.total > 0)
      and not exists (select 1 from ckd x where x.machine_id = rd.machine_id and x.on_day = rd.reading_date and x.total > 0))
  union all
  select 'meter', null, meter.machine_id, meter.on_day, meter.job_id, 'shift_meter', null, round(meter.kwh, 3),
    round(meter.kwh * coalesce(private.fs12_rate(p_company, 'electricity_kwh', null, meter.on_day),
      (select s.default_rate_per_unit from public.energy_sources s where s.company_id = p_company and s.is_active and lower(s.energy_type) in ('electricity', 'electric', 'power')
        and s.default_rate_per_unit > 0 order by s.created_at limit 1)), 2)
    from meter
$$;
revoke all on function private.fs123_energy_alloc(uuid, date, date) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-12: actual cost of completed jobs
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.fs12_job_costs(p_company uuid, p_from date, p_to date, p_jobs uuid[] default null)
returns table(
  job_id uuid, job_number text, completed_on date, completed_at timestamptz, order_id uuid, order_number text, customer_id uuid, customer_name text,
  profile_id uuid, profile_code text, die_id uuid, die_number text, machine_id uuid, machine_name text,
  output_kg numeric, rejected_kg numeric, good_kg numeric, input_kg numeric, input_basis text, process_scrap_kg numeric, recoverable_scrap_kg numeric,
  press_hours numeric, pushes integer,
  metal_cost numeric, metal_rate numeric, metal_basis text,
  conversion_cost numeric, conversion_basis text,
  energy_cost numeric, energy_kwh numeric, energy_basis text,
  die_cost numeric, die_basis text,
  finishing_cost numeric, finishing_basis text,
  packing_cost numeric, packing_basis text,
  freight_cost numeric, freight_basis text,
  other_cost numeric, scrap_credit numeric,
  total_cost numeric, missing text[], pending text[], complete boolean,
  revenue numeric, revenue_basis text, estimate jsonb)
language sql stable security definer set search_path = public, private as $$
  with j as (
    select x.id, x.job_number, (x.completed_at at time zone 'Asia/Kolkata')::date completed_on, x.completed_at, x.order_id, x.source_line_id, x.profile_id, x.die_id,
      x.machine_id, greatest(coalesce(x.actual_quantity_kg, 0), 0) output_kg, x.input_billet_weight, x.finishing_type
    from public.production_jobs x
    where x.company_id = p_company and x.status = 'completed' and x.completed_at is not null
      and (p_jobs is null or x.id = any(p_jobs))
      and (p_from is null or (x.completed_at at time zone 'Asia/Kolkata')::date >= p_from)
      and (p_to is null or (x.completed_at at time zone 'Asia/Kolkata')::date <= p_to)),
  win as (select coalesce(min(completed_on) - 60, private.business_today()) f, coalesce(max(completed_on), private.business_today()) t, count(*) n from j),
  pt as (select t.* from private.fs12_press_time(p_company, coalesce((select array_agg(id) from j), '{}'::uuid[]), null, null) t),
  ptj as (select pt.job_id, (array_agg(pt.machine_id order by pt.seconds desc))[1] machine_id, sum(pt.pushes)::integer pushes, sum(pt.seconds) seconds from pt group by pt.job_id),
  ea as (select a.* from win cross join lateral private.fs123_energy_alloc(p_company, win.f, win.t) a where win.n > 0 and a.job_id in (select id from j)),
  base as (
    select j.*, coalesce(j.machine_id, ptj.machine_id) press_id, coalesce(ptj.pushes, 0) pushes, ptj.seconds,
      o.order_number, o.customer_id, coalesce(nullif(cu.company_name, ''), cu.customer_name) customer_name,
      p.profile_code, p.packing_cost_per_kg, d.die_number, d.die_cost, d.die_life_tons, d.ownership_type, m.machine_name,
      coalesce(q.rejected, 0) rejected_kg, greatest(j.output_kg - coalesce(q.rejected, 0), 0) good_kg,
      b.kg billet_kg, b.costed_kg, b.costed_value, b.alloy,
      coalesce(s.process, 0) process_scrap_kg, coalesce(s.recoverable, 0) recoverable_scrap_kg,
      (private.applicable_costing_rate(p_company, 'billet', 'per_kg', j.completed_on, o.customer_id, coalesce(b.alloy, p.alloy), null)).rate std_billet,
      (private.applicable_costing_rate(p_company, 'conversion', 'per_kg', j.completed_on, o.customer_id, null, null)).rate std_conversion,
      private.fs12_rate(p_company, 'press_hour', coalesce(j.machine_id, ptj.machine_id), j.completed_on) press_rate,
      private.fs12_rate(p_company, 'scrap_credit_kg', null, j.completed_on) scrap_rate,
      e.cost e_cost, e.kwh e_kwh, e.bases e_bases, e.days e_days,
      pd.days press_days,
      fj.n fin_jobs, fj.cost fin_cost, fj.uncosted fin_uncosted, fj.billed fin_billed, fj.standard fin_standard,
      pk.jobs pack_jobs, pk.moves pack_moves, pk.cost pack_cost, pk.unpriced pack_unpriced,
      fr.dispatches, fr.freight, fr.undecided, og.good order_good_kg,
      oth.amount other_amount,
      rv.revenue order_revenue, rv.invoices,
      ln.line est_line
    from j
    left join ptj on ptj.job_id = j.id
    left join public.orders o on o.id = j.order_id and o.company_id = p_company
    left join public.customers cu on cu.id = o.customer_id and cu.company_id = p_company
    left join public.aluminium_profiles p on p.id = j.profile_id and p.company_id = p_company
    left join public.dies d on d.id = j.die_id and d.company_id = p_company
    left join public.machines m on m.id = coalesce(j.machine_id, ptj.machine_id) and m.company_id = p_company
    left join lateral (select sum(qi.quantity_checked_kg) rejected from public.quality_inspections qi
      where qi.company_id = p_company and qi.production_job_id = j.id and qi.status = 'rejected' and qi.quantity_checked_kg > 0) q on true
    left join lateral (select sum(coalesce(fb.measured_weight_kg, fb.weight_kg)) kg,
        sum(coalesce(fb.measured_weight_kg, fb.weight_kg)) filter (where ob.price_per_kg is not null) costed_kg,
        sum(coalesce(fb.measured_weight_kg, fb.weight_kg) * ob.price_per_kg) filter (where ob.price_per_kg is not null) costed_value,
        (array_agg(fb.alloy) filter (where fb.alloy is not null))[1] alloy
      from public.foundry_billets fb left join public.outsourced_billet_batches ob on ob.id = fb.outsourced_batch_id and ob.company_id = fb.company_id
      where fb.company_id = p_company and fb.production_job_id = j.id and fb.status in ('issued', 'consumed') and coalesce(fb.measured_weight_kg, fb.weight_kg) > 0) b on true
    left join lateral (select sum(sl.weight_kg) process, sum(sl.weight_kg) filter (where sl.recoverable) recoverable
      from public.production_scrap_lines sl where sl.company_id = p_company and sl.production_job_id = j.id) s on true
    left join lateral (select sum(ea.cost) cost, sum(ea.kwh) kwh, array_agg(distinct ea.basis) bases, array_agg(distinct ea.on_day) days from ea where ea.job_id = j.id) e on true
    left join lateral (select array_agg(distinct pt.on_day) days from pt where pt.job_id = j.id) pd on true
    left join lateral (select count(*)::integer n, sum(coalesce(fx.billed, fx.standard)) cost, count(*) filter (where fx.billed is null and fx.standard is null)::integer uncosted,
        count(*) filter (where fx.billed is not null)::integer billed, count(*) filter (where fx.billed is null and fx.standard is not null)::integer standard
      from (select f.id, (select sum(el.total_amount - coalesce(el.tax_amount, 0)) from public.expense_ledger el where el.company_id = p_company and el.source_record_id = f.id
            and el.deleted_at is null and el.approval_status in ('approved', 'paid')) billed,
          round(coalesce(f.input_weight_kg, j.output_kg) * (private.applicable_costing_rate(p_company, 'finishing', 'per_kg', j.completed_on, o.customer_id, null, f.finishing_type)).rate, 2) standard
        from public.finishing_jobs f where f.company_id = p_company and f.production_job_id = j.id and f.status <> 'not_required') fx) fj on true
    left join lateral (select count(distinct pj.id)::integer jobs, count(mv.id)::integer moves,
        sum(case when mv.movement_type = 'restore' then -mv.quantity else mv.quantity end * pr.rate) cost,
        count(*) filter (where mv.id is not null and pr.rate is null)::integer unpriced
      from public.packaging_jobs pj
      left join public.packaging_material_movements mv on mv.company_id = pj.company_id and mv.packaging_job_id = pj.id
      left join lateral (select sum(pp.base_amount) / nullif(sum(pp.quantity), 0) rate from public.packaging_material_purchases pp
        where pp.company_id = p_company and pp.material_id = mv.material_id and pp.quantity > 0) pr on true
      where pj.company_id = p_company and pj.production_job_id = j.id) pk on true
    left join lateral (select count(*)::integer dispatches, sum(coalesce(fd.billed_amount, fd.chosen_amount)) freight, count(*) filter (where fd.id is null)::integer undecided
      from public.dispatches dx left join public.freight_decisions fd on fd.company_id = dx.company_id and fd.target_kind = 'dispatch' and fd.target_id = dx.id and fd.status = 'current'
      where dx.company_id = p_company and dx.order_id = j.order_id and dx.delivery_status not in ('cancelled', 'pending')) fr on true
    left join lateral (select sum(greatest(coalesce(oj.actual_quantity_kg, 0) - coalesce((select sum(qx.quantity_checked_kg) from public.quality_inspections qx
        where qx.company_id = p_company and qx.production_job_id = oj.id and qx.status = 'rejected' and qx.quantity_checked_kg > 0), 0), 0)) good
      from public.production_jobs oj where oj.company_id = p_company and oj.order_id = j.order_id and oj.status = 'completed') og on true
    left join lateral (select sum(el.total_amount - coalesce(el.tax_amount, 0)) amount from public.expense_ledger el
      where el.company_id = p_company and el.source_record_id = j.id and el.deleted_at is null and el.approval_status in ('approved', 'paid')) oth on true
    left join lateral (select (select coalesce(sum(i.subtotal), 0) from public.invoices i where i.company_id = p_company and i.order_id = j.order_id and i.deleted_at is null and i.status not in ('draft', 'cancelled'))
        - (select coalesce(sum(cn.subtotal), 0) from public.credit_notes cn join public.invoices i on i.id = cn.invoice_id and i.company_id = cn.company_id
            where cn.company_id = p_company and i.order_id = j.order_id and cn.status = 'issued') revenue,
        (select count(*) from public.invoices i where i.company_id = p_company and i.order_id = j.order_id and i.deleted_at is null and i.status not in ('draft', 'cancelled'))::integer invoices) rv on true
    left join lateral (select l line from public.order_items oi join public.order_quote_snapshots os on os.order_id = oi.order_id and os.company_id = oi.company_id
        cross join lateral jsonb_array_elements(os.line_snapshots) l
      where oi.company_id = p_company and oi.id = j.source_line_id and oi.quote_item_id is not null and l ->> 'id' = oi.quote_item_id::text limit 1) ln on true),
  c as (
    select base.*,
      coalesce(nullif(base.billet_kg, 0), nullif(base.input_billet_weight, 0)) in_kg,
      case when base.billet_kg > 0 then 'issued billets' when base.input_billet_weight > 0 then 'job record' end in_basis,
      -- Metal: lot cost where the lot has a price, the approved standard billet rate for the rest.
      case when coalesce(base.billet_kg, 0) > 0 then
          case when base.billet_kg - coalesce(base.costed_kg, 0) <= 0.0005 then round(base.costed_value, 2)
            when base.std_billet is not null then round(coalesce(base.costed_value, 0) + (base.billet_kg - coalesce(base.costed_kg, 0)) * base.std_billet, 2) end
        when base.input_billet_weight > 0 and base.std_billet is not null then round(base.input_billet_weight * base.std_billet, 2) end metal,
      case when coalesce(base.costed_kg, 0) > 0 and base.billet_kg - base.costed_kg <= 0.0005 then 'billet lot cost'
        when coalesce(base.costed_kg, 0) > 0 then 'billet lot cost + standard billet rate' else 'standard billet rate' end metal_b,
      case when base.seconds > 0 and base.press_rate is not null then round(base.seconds / 3600.0 * base.press_rate, 2)
        when base.std_conversion is not null then round(base.good_kg * base.std_conversion, 2) end conv,
      case when base.seconds > 0 and base.press_rate is not null then 'press hours x press rate'
        when base.std_conversion is not null then case when coalesce(base.seconds, 0) > 0 then 'standard conversion rate (no press rate set)' else 'standard conversion rate (no press time recorded)' end end conv_b,
      -- Energy: every press-day of the job needs a reading or a closed shift meter; jobs without pushes use their completion day.
      (select count(*) from unnest(coalesce(base.press_days, array[base.completed_on])) dd where dd <> all(coalesce(base.e_days, array[]::date[])))::integer energy_gap_days,
      case when coalesce(base.ownership_type, '') = 'customer_owned' then 0::numeric
        when base.die_cost > 0 and base.die_life_tons > 0 then round(base.good_kg * base.die_cost / (base.die_life_tons * 1000), 2) end die_c,
      case when base.die_id is null then null when coalesce(base.ownership_type, '') = 'customer_owned' then 'customer-owned die'
        when base.die_cost > 0 and base.die_life_tons > 0 then 'die cost / rated life' end die_b,
      case when base.fin_jobs > 0 then base.fin_cost when base.finishing_type is null or lower(base.finishing_type) in ('mill', 'mill_finish', 'none', 'not_required') then 0::numeric end fin,
      case when base.fin_jobs > 0 then case when base.fin_billed = base.fin_jobs then 'vendor bill' when base.fin_standard = base.fin_jobs then 'standard finishing rate' else 'vendor bill + standard finishing rate' end
        when base.finishing_type is null or lower(base.finishing_type) in ('mill', 'mill_finish', 'none', 'not_required') then 'mill finish' end fin_b,
      case when base.pack_moves > 0 and base.pack_unpriced = 0 then round(coalesce(base.pack_cost, 0), 2)
        when base.pack_moves = 0 and base.packing_cost_per_kg is not null then round(base.good_kg * base.packing_cost_per_kg, 2) end pack,
      case when base.pack_moves > 0 and base.pack_unpriced = 0 then 'packing material issued' when base.pack_moves = 0 and base.packing_cost_per_kg is not null then 'profile packing rate' end pack_b,
      case when base.dispatches > 0 and base.undecided = 0 and base.order_good_kg > 0 then round(coalesce(base.freight, 0) * base.good_kg / base.order_good_kg, 2) end fr_c,
      round(coalesce(base.other_amount, 0), 2) oth_c,
      case when base.scrap_rate is not null then round(base.recoverable_scrap_kg * base.scrap_rate, 2) else 0::numeric end credit,
      case when base.invoices > 0 and base.order_good_kg > 0 then round(base.order_revenue * base.good_kg / base.order_good_kg, 2) end rev
    from base)
  select c.id, c.job_number, c.completed_on, c.completed_at, c.order_id, c.order_number, c.customer_id, c.customer_name,
    c.profile_id, c.profile_code, c.die_id, c.die_number, c.press_id, c.machine_name,
    c.output_kg, c.rejected_kg, c.good_kg, c.in_kg, c.in_basis, c.process_scrap_kg, c.recoverable_scrap_kg,
    round(c.seconds / 3600.0, 2), c.pushes,
    c.metal, case when c.metal is not null and c.in_kg > 0 then round(c.metal / c.in_kg, 4) end, case when c.metal is not null then c.metal_b end,
    c.conv, c.conv_b,
    case when c.energy_gap_days = 0 then round(coalesce(c.e_cost, 0), 2) end, round(c.e_kwh, 3),
    case when c.energy_gap_days = 0 then array_to_string(array(select replace(x, '_', ' ') from unnest(c.e_bases) x order by 1), ' + ') end,
    c.die_c, c.die_b, c.fin, c.fin_b, c.pack, c.pack_b,
    c.fr_c, case when c.fr_c is not null then 'order freight shared by kg' end,
    c.oth_c, c.credit,
    round(coalesce(c.metal, 0) + coalesce(c.conv, 0) + coalesce(case when c.energy_gap_days = 0 then c.e_cost end, 0) + coalesce(c.die_c, 0) + coalesce(c.fin, 0)
      + coalesce(c.pack, 0) + coalesce(c.fr_c, 0) + c.oth_c - c.credit, 2),
    array_remove(array[
      case when c.in_kg is null then 'billet input not recorded' when c.metal is null then 'no billet cost (lot price or approved billet rate)' end,
      case when c.conv is null then 'no press rate or approved conversion rate' end,
      case when c.energy_gap_days > 0 then 'no energy share for ' || c.energy_gap_days || ' press day(s): reading or press time missing' end,
      case when c.die_id is null then 'no die on the job' when c.die_c is null then 'die cost or rated life missing' end,
      case when c.fin is null and c.fin_jobs > 0 then 'finishing job without vendor bill or finishing rate' when c.fin is null then 'finishing not recorded' end,
      case when c.pack is null and c.pack_moves > 0 then 'packing material without a purchase rate' when c.pack is null then 'packing not recorded' end,
      case when c.dispatches > 0 and c.undecided > 0 then 'freight not decided on ' || c.undecided || ' dispatch(es)' end], null),
    array_remove(array[case when coalesce(c.dispatches, 0) = 0 then 'not dispatched yet: freight follows' end,
      case when coalesce(c.invoices, 0) = 0 then 'not invoiced yet' end], null),
    c.in_kg is not null and c.metal is not null and c.conv is not null and c.energy_gap_days = 0 and c.die_c is not null and c.fin is not null and c.pack is not null
      and not (c.dispatches > 0 and c.undecided > 0),
    c.rev, case when c.rev is not null then 'order net invoicing shared by kg' else 'not invoiced' end,
    case when c.est_line is not null and (c.est_line ->> 'total_weight_kg')::numeric > 0 then jsonb_build_object(
      'quote_item_id', c.est_line ->> 'id', 'kg', (c.est_line ->> 'total_weight_kg')::numeric,
      'metal_per_kg', round(coalesce((c.est_line ->> 'raw_material_cost')::numeric, 0) / (c.est_line ->> 'total_weight_kg')::numeric, 4),
      'conversion_per_kg', round(coalesce((c.est_line ->> 'conversion_cost')::numeric, 0) / (c.est_line ->> 'total_weight_kg')::numeric, 4),
      'finishing_per_kg', round(coalesce((c.est_line ->> 'finishing_cost')::numeric, 0) / (c.est_line ->> 'total_weight_kg')::numeric, 4),
      'die_per_kg', round(coalesce((c.est_line ->> 'die_amortization_amount')::numeric, 0) / (c.est_line ->> 'total_weight_kg')::numeric, 4),
      'packing_per_kg', round(coalesce((c.est_line ->> 'packing_charge')::numeric, 0) / (c.est_line ->> 'total_weight_kg')::numeric, 4),
      'freight_per_kg', round(coalesce((c.est_line ->> 'transport_charge')::numeric, 0) / (c.est_line ->> 'total_weight_kg')::numeric, 4),
      'other_per_kg', round(coalesce((c.est_line ->> 'other_charges')::numeric, 0) / (c.est_line ->> 'total_weight_kg')::numeric, 4),
      'price_per_kg', round(coalesce((c.est_line ->> 'line_total_before_gst')::numeric, 0) / (c.est_line ->> 'total_weight_kg')::numeric, 4),
      'recovery_percent', (c.est_line ->> 'expected_recovery_percent')::numeric, 'scrap_allowance_percent', (c.est_line ->> 'scrap_allowance_percent')::numeric) end
  from c
$$;
revoke all on function private.fs12_job_costs(uuid, date, date, uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-77 / FS-132: one KPI path
-- ---------------------------------------------------------------------------------------------------------------
-- Conversion cost per tonne: (press conversion + energy + die) of completed jobs / their good tonnes. Measured only when
-- every completed job in the period has all three captured; otherwise the count is stated.
create or replace function private.fs12_conversion_kpi(p_company uuid, p_from date, p_to date)
returns jsonb language sql stable security definer set search_path = public, private as $$
  with k as (select count(*) jobs, count(*) filter (where conversion_cost is null or energy_cost is null or die_cost is null) missing,
      sum(conversion_cost + energy_cost + die_cost) filter (where conversion_cost is not null and energy_cost is not null and die_cost is not null) cost,
      sum(good_kg) filter (where conversion_cost is not null and energy_cost is not null and die_cost is not null) kg
    from private.fs12_job_costs(p_company, p_from, p_to))
  select case when k.jobs = 0 then private.kpi_item(null, null, null, 'INR/t', 'not_captured', 'No job was completed in the period.')
    when k.missing > 0 then private.kpi_item(null, k.cost, round(coalesce(k.kg, 0) / 1000, 3), 'INR/t', 'not_captured',
      k.missing || ' of ' || k.jobs || ' completed job(s) lack press time and rate, energy or die cost. See Costing.')
    when coalesce(k.kg, 0) <= 0 then private.kpi_item(null, k.cost, 0, 'INR/t', 'not_captured', 'No good output in the period.')
    else private.kpi_item(round(k.cost / (k.kg / 1000), 2), round(k.cost, 2), round(k.kg / 1000, 3), 'INR/t', 'measured') end
    || jsonb_build_object('jobs', k.jobs, 'missing_jobs', k.missing)
  from k
$$;
revoke all on function private.fs12_conversion_kpi(uuid, date, date) from public, anon, authenticated;

do $$
begin
  if to_regprocedure('private.kpi_values_base(uuid, date, date, boolean)') is null then
    alter function private.kpi_values(uuid, date, date, boolean) rename to kpi_values_base;
  end if;
end $$;
revoke all on function private.kpi_values_base(uuid, date, date, boolean) from public, anon, authenticated;

create or replace function private.kpi_values(p_company uuid, p_from date, p_to date, p_finance boolean)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v jsonb := private.kpi_values_base(p_company, p_from, p_to, p_finance); v_inv numeric; v_cn numeric;
begin
  -- Internal cost: finance roles only, like every other money figure here.
  v := v - 'conversion_cost_per_tonne';
  if p_finance then
    v := v || jsonb_build_object('conversion_cost_per_tonne', private.fs12_conversion_kpi(p_company, p_from, p_to));
    -- Net invoicing: invoices dated in the period (the analytics statuses) less credit notes issued in the period.
    select coalesce(sum(grand_total), 0) into v_inv from public.invoices where company_id = p_company and deleted_at is null
      and status in ('generated', 'sent', 'partially_paid', 'paid', 'overdue', 'credited') and invoice_date between p_from and p_to;
    select coalesce(sum(grand_total), 0) into v_cn from public.credit_notes where company_id = p_company and status = 'issued' and credit_date between p_from and p_to;
    v := v || jsonb_build_object('invoiced_value', private.kpi_item(v_inv - v_cn, v_inv, v_cn, 'INR', 'measured', 'Invoices (numerator) less credit notes (denominator) dated in the period.'));
  end if;
  return v;
end;
$$;
revoke all on function private.kpi_values(uuid, date, date, boolean) from public, anon, authenticated;

-- The analytics and dashboard snapshots keep their own lists and trends, and take every overlapping month-to-date
-- figure from private.kpi_values, so the three screens cannot disagree.
do $$
begin
  if to_regprocedure('private.fs77_analytics_base(date, integer)') is null then
    alter function public.get_advanced_analytics_snapshot(date, integer) set schema private;
    alter function private.get_advanced_analytics_snapshot(date, integer) rename to fs77_analytics_base;
  end if;
  if to_regprocedure('private.fs77_dashboard_base(date)') is null then
    alter function public.get_dashboard_snapshot(date) set schema private;
    alter function private.get_dashboard_snapshot(date) rename to fs77_dashboard_base;
  end if;
end $$;
revoke all on function private.fs77_analytics_base(date, integer) from public, anon, authenticated;
revoke all on function private.fs77_dashboard_base(date) from public, anon, authenticated;

create or replace function public.get_advanced_analytics_snapshot(p_as_of date default ((now() at time zone 'Asia/Kolkata')::date), p_months integer default 6)
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, private as $$
declare v jsonb := private.fs77_analytics_base(p_as_of, p_months); u record; k jsonb; o jsonb;
begin
  select company_id, role::text role into u from public.app_users where id = auth.uid() and is_active;
  k := private.kpi_values(u.company_id, date_trunc('month', p_as_of)::date, p_as_of, u.role in ('owner', 'admin', 'accounts'));
  o := jsonb_strip_nulls(jsonb_build_object(
    'dispatchWeightMtd', k -> 'shipped_kg' -> 'value', 'dispatchOnTimeRate', k -> 'on_time_dispatch' -> 'value',
    'productionPlannedKgMtd', k -> 'production_planned_kg' -> 'value', 'productionActualKgMtd', k -> 'production_completed_kg' -> 'value',
    'quoteConversionRateMtd', k -> 'quote_win_rate' -> 'value', 'bookedRevenueMtd', k -> 'order_intake' -> 'value',
    'collectionsMtd', k -> 'collections' -> 'value', 'receivableOutstanding', k -> 'receivables_outstanding' -> 'value',
    'netInvoicedMtd', k -> 'invoiced_value' -> 'value'));
  return jsonb_set(jsonb_set(v, '{kpis}', coalesce(v -> 'kpis', '{}'::jsonb) || o), '{dataQuality,kpiSource}', '"private.kpi_values"');
end;
$$;
revoke all on function public.get_advanced_analytics_snapshot(date, integer) from public, anon;
grant execute on function public.get_advanced_analytics_snapshot(date, integer) to authenticated;

create or replace function public.get_dashboard_snapshot(p_as_of date default ((now() at time zone 'Asia/Kolkata')::date))
returns jsonb language plpgsql security definer set search_path = pg_catalog, public, private as $$
declare v jsonb := private.fs77_dashboard_base(p_as_of); u record; k jsonb;
begin
  if v ? 'monthlyOrderValue' and v -> 'monthlyOrderValue' <> 'null'::jsonb then
    select company_id into u from public.app_users where id = auth.uid() and is_active;
    k := private.kpi_values(u.company_id, date_trunc('month', p_as_of)::date, p_as_of, true);
    v := jsonb_set(v, '{monthlyOrderValue}', coalesce(k -> 'order_intake' -> 'value', v -> 'monthlyOrderValue'));
  end if;
  return v || jsonb_build_object('kpiSource', 'private.kpi_values');
end;
$$;
revoke all on function public.get_dashboard_snapshot(date) from public, anon;
grant execute on function public.get_dashboard_snapshot(date) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-38: the brief and the cockpit from the dictionary
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.fs38_yesterday_metrics(p_company uuid)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_day date := private.ist_today(); v_y date := private.ist_today() - 1; k jsonb := private.kpi_values(p_company, v_y, v_y, true);
  kt jsonb := private.kpi_values_base(p_company, v_day, v_day, true);
begin
  return jsonb_build_object(
    'production_kg', (k -> 'production_completed_kg' ->> 'value')::numeric,
    'recovery_percent', (k -> 'recovery' ->> 'value')::numeric,
    'recovery_missing_jobs', coalesce((k -> 'recovery' ->> 'missing_jobs')::integer, 0),
    'dispatch_kg', (k -> 'shipped_kg' ->> 'value')::numeric,
    'invoiced', (k -> 'invoiced_value' ->> 'value')::numeric,
    'collections', (k -> 'collections' ->> 'value')::numeric,
    'overdue', (kt -> 'receivables_overdue' ->> 'value')::numeric,
    'credit_holds', (select count(*) from public.order_credit_holds where company_id = p_company and status = 'held'),
    'red_lines', (select count(*) from public.order_line_predictions pr where pr.company_id = p_company
      and pr.predicted_on = (select max(predicted_on) from public.order_line_predictions where company_id = p_company) and pr.is_red
      and exists (select 1 from private.order_line_requirements(p_company, pr.order_id) r where r.order_item_id = pr.order_item_id and not r.order_closed
        and (r.ordered_kg is null or r.dispatched_kg < r.ordered_kg - 0.001))),
    'red_list_as_of', (select max(created_at) from public.order_line_predictions where company_id = p_company),
    'idle_presses', (select count(*) from (select distinct machine_id from public.production_jobs where company_id = p_company and status = 'in_progress' and machine_id is not null) presses
      cross join lateral private.ap2_settings(p_company, presses.machine_id) settings
      cross join lateral (select max(p.event_at) last_push from private.ap2_pushes p where p.company_id = p_company and p.machine_id = presses.machine_id) last_event
      where clock_timestamp() - last_event.last_push > make_interval(mins => settings.idle_gap_minutes)),
    'owner_approvals', (select count(*) from public.quote_floor_exceptions where company_id = p_company and status = 'requested')
      + (select count(*) from public.month_close_exceptions where company_id = p_company and status = 'requested')
      + (select count(*) from public.stock_adjustment_requests where company_id = p_company and status = 'requested'),
    'definitions', 'private.kpi_values', 'period', v_y);
end;
$$;
revoke all on function private.fs38_yesterday_metrics(uuid) from public, anon, authenticated;

-- The live parts of the cockpit (order book, billet days, OTIF, metal position, cash, exceptions).
create or replace function private.fs38_parts(p_company uuid, m jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_book jsonb := private.fs4_order_book(p_company); v_today date := private.ist_today(); v_otif jsonb; v_metal jsonb := private.fs4_metal_exposure(p_company);
  v_cash jsonb := private.ap9_cash_forecast(p_company, 13); v_low jsonb; v_free numeric; v_daily numeric; v_ex jsonb;
begin
  v_otif := private.fs4_otif_summary(p_company, v_today - 29, v_today);
  select w into v_low from jsonb_array_elements(v_cash -> 'weeks') w where w ? 'closing' order by (w ->> 'closing')::numeric limit 1;
  v_free := coalesce((select sum(b.available_weight_kg) from public.billet_batches b where b.company_id = p_company and b.status = 'available'), 0)
    + coalesce((select sum(coalesce(b.measured_weight_kg, b.weight_kg)) from public.foundry_billets b where b.company_id = p_company and b.status = 'cast' and b.order_id is null and b.production_job_id is null), 0);
  v_daily := (select sum(j.input_billet_weight) / 30 from public.production_jobs j where j.company_id = p_company and j.status = 'completed' and j.input_billet_weight > 0
    and j.completed_at >= clock_timestamp() - interval '30 days');
  v_ex := jsonb_build_array(
    jsonb_build_object('key', 'late_lines', 'label', 'Order lines likely late', 'count', coalesce((m ->> 'red_lines')::integer, 0), 'href', '/orders/at-risk'),
    jsonb_build_object('key', 'held_stock', 'label', 'Finished stock on quality hold', 'count', (select count(*) from public.profile_stock_batches s where s.company_id = p_company and s.qc_status = 'on_hold' and s.status = 'available'),
      'kg', (select round(coalesce(sum(s.total_weight_kg), 0), 1) from public.profile_stock_batches s where s.company_id = p_company and s.qc_status = 'on_hold' and s.status = 'available'), 'href', '/inventory'),
    jsonb_build_object('key', 'breakdowns', 'label', 'Presses broken down', 'count', (select count(*) from public.breakdown_logs b where b.company_id = p_company and b.status in ('open', 'in_progress')), 'href', '/production/promise'),
    jsonb_build_object('key', 'failed_heats', 'label', 'Heats failed chemistry (7 days)', 'count', (select count(distinct t.foundry_batch_id) from public.foundry_chemistry_tests t where t.company_id = p_company and t.result = 'fail'
      and t.tested_at >= clock_timestamp() - interval '7 days'), 'href', '/foundry'),
    jsonb_build_object('key', 'credit_holds', 'label', 'Orders held on credit', 'count', coalesce((m ->> 'credit_holds')::integer, 0), 'href', '/orders/credit'));
  return jsonb_build_object('order_book', jsonb_build_object('open_kg', v_book -> 'order_book' -> 'open_kg', 'presses', v_book -> 'presses'),
    'billet', jsonb_build_object('free_kg', round(v_free, 1), 'daily_use_kg', round(v_daily, 1), 'days', round(v_free / nullif(v_daily, 0), 1)),
    'otif', jsonb_build_object('percent', v_otif -> 'otif_percent', 'due', v_otif -> 'due', 'otif', v_otif -> 'otif'),
    'metal', jsonb_build_object('net_kg', v_metal -> 'net_kg', 'direction', v_metal -> 'direction', 'over_limit', v_metal -> 'over_limit', 'limit_kg', v_metal -> 'limit_kg'),
    'cash', jsonb_build_object('first_week_below_minimum', v_cash -> 'first_week_below_minimum', 'lowest_week', v_low ->> 'week_start', 'lowest_closing', v_low -> 'closing', 'opening_balance', v_cash -> 'opening_balance'),
    'exceptions', v_ex);
end;
$$;
revoke all on function private.fs38_parts(uuid, jsonb) from public, anon, authenticated;

create or replace function private.fs38_inr(p numeric) returns text language sql immutable set search_path = pg_catalog as $$
  select case when p is null then 'unknown' else 'INR ' || to_char(round(p), 'FM99,99,99,99,990') end
$$;
revoke all on function private.fs38_inr(numeric) from public, anon, authenticated;

-- The brief text. The first line is the short WhatsApp line (it fits the 280-character event summary).
create or replace function private.fs38_message(p_day date, m jsonb, parts jsonb, p_as_of timestamptz)
returns text language sql stable set search_path = public, private as $$
  select 'Yesterday ' || coalesce(round((m ->> 'production_kg')::numeric / 1000, 2)::text || ' t', 'production unknown')
      || ' at ' || coalesce((m ->> 'recovery_percent') || '% recovery', 'recovery not captured')
      || '; dispatched ' || coalesce(round((m ->> 'dispatch_kg')::numeric / 1000, 2)::text || ' t', 'unknown')
      || '; invoiced ' || private.fs38_inr((m ->> 'invoiced')::numeric) || '; cash in ' || private.fs38_inr((m ->> 'collections')::numeric)
      || '; overdue ' || private.fs38_inr((m ->> 'overdue')::numeric) || '; '
      || coalesce((select sum((e ->> 'count')::integer) from jsonb_array_elements(parts -> 'exceptions') e), 0) || ' exception(s). Owner cockpit has the detail.' || E'\n'
    || 'Omalco owner brief - ' || to_char(p_day, 'DD Mon YYYY') || E'\n'
    || 'Order book ' || round(coalesce((parts -> 'order_book' ->> 'open_kg')::numeric, 0) / 1000, 1) || ' t; billet stock '
      || coalesce((parts -> 'billet' ->> 'days') || ' days', 'days unknown') || E'\n'
    || 'OTIF (30 days) ' || coalesce((parts -> 'otif' ->> 'percent') || '%', 'no lines due') || '; metal position '
      || round(abs(coalesce((parts -> 'metal' ->> 'net_kg')::numeric, 0)) / 1000, 1) || ' t ' || coalesce(parts -> 'metal' ->> 'direction', '') || E'\n'
    || 'Exceptions: ' || coalesce((select string_agg((e ->> 'label') || ' ' || (e ->> 'count'), '; ') from jsonb_array_elements(parts -> 'exceptions') e where (e ->> 'count')::integer > 0), 'none') || E'\n'
    || 'Figures as of ' || to_char(p_as_of at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') || ' IST, by the KPI dictionary. Internal management summary.'
$$;
revoke all on function private.fs38_message(date, jsonb, jsonb, timestamptz) from public, anon, authenticated;

create or replace function private.ap5_digest(p_company uuid) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare v_day date := private.ist_today(); m jsonb; d public.owner_daily_digests%rowtype; v_parts jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text || ':owner-digest:' || v_day::text, 0));
  select * into d from public.owner_daily_digests where company_id = p_company and digest_date = v_day;
  if d.id is not null then return to_jsonb(d); end if;
  m := private.fs38_yesterday_metrics(p_company);
  v_parts := private.fs38_parts(p_company, m);
  insert into public.owner_daily_digests(company_id, digest_date, metrics, message)
    values (p_company, v_day, m, private.fs38_message(v_day, m, v_parts, clock_timestamp())) returning * into d;
  return to_jsonb(d);
end $$;
revoke all on function private.ap5_digest(uuid) from public, anon, authenticated;

create or replace function private.fs4_cockpit(p_company uuid)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_digest jsonb := private.ap5_digest(p_company); m jsonb; v_parts jsonb; v_month date := date_trunc('month', private.ist_today())::date;
begin
  m := v_digest -> 'metrics';
  v_parts := private.fs38_parts(p_company, m);
  return jsonb_build_object('as_of', clock_timestamp(), 'digest_generated_at', v_digest ->> 'generated_at', 'digest_date', v_digest ->> 'digest_date', 'yesterday', m,
    'order_book', v_parts -> 'order_book', 'billet', v_parts -> 'billet', 'otif', v_parts -> 'otif', 'metal', v_parts -> 'metal', 'cash', v_parts -> 'cash',
    'exceptions', v_parts -> 'exceptions',
    'conversion_cost', private.fs12_conversion_kpi(p_company, v_month, private.ist_today()),
    'message', private.fs38_message(private.ist_today(), m, v_parts, clock_timestamp()),
    'sent_message', v_digest ->> 'message');
end;
$$;
revoke all on function private.fs4_cockpit(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-12 aggregates and the costing gateway
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.fs12_period(p jsonb, p_default_days integer default null)
returns table(f date, t date) language plpgsql stable set search_path = public, private as $$
declare v_today date := private.business_today();
begin
  begin
    f := coalesce(nullif(p ->> 'from', '')::date, case when p_default_days is null then date_trunc('month', v_today)::date else v_today - p_default_days end);
    t := coalesce(nullif(p ->> 'to', '')::date, v_today);
  exception when others then raise exception 'AP: Use dates as YYYY-MM-DD.';
  end;
  if t > v_today then t := v_today; end if;
  if f > t or t - f > 366 then raise exception 'AP: Choose a period of up to 366 days that ends by today.'; end if;
  return next;
end;
$$;
revoke all on function private.fs12_period(jsonb, integer) from public, anon, authenticated;

-- One job's cost as lines, with the quotation estimate per line where the order came from an accepted quotation.
create or replace function private.fs12_lines(r jsonb)
returns jsonb language sql stable set search_path = public, private as $$
  select jsonb_agg(jsonb_build_object('key', x.k, 'label', x.l, 'amount', x.a, 'basis', x.b,
      'per_kg', case when x.a is not null and (r ->> 'good_kg')::numeric > 0 then round(x.a / (r ->> 'good_kg')::numeric, 4) end,
      'estimate_per_kg', case when jsonb_typeof(r -> 'estimate') = 'object' and x.e is not null then (r -> 'estimate' ->> x.e)::numeric end,
      'variance_per_kg', case when jsonb_typeof(r -> 'estimate') = 'object' and x.e is not null and x.a is not null and (r ->> 'good_kg')::numeric > 0
        then round(x.a / (r ->> 'good_kg')::numeric - (r -> 'estimate' ->> x.e)::numeric, 4) end) order by x.o)
  from (values (1, 'metal', 'Metal (billet)', (r ->> 'metal_cost')::numeric, r ->> 'metal_basis', 'metal_per_kg'),
    (2, 'conversion', 'Press conversion', (r ->> 'conversion_cost')::numeric, r ->> 'conversion_basis', 'conversion_per_kg'),
    (3, 'energy', 'Energy', (r ->> 'energy_cost')::numeric, r ->> 'energy_basis', null), (4, 'die', 'Die amortisation', (r ->> 'die_cost')::numeric, r ->> 'die_basis', 'die_per_kg'),
    (5, 'finishing', 'Finishing', (r ->> 'finishing_cost')::numeric, r ->> 'finishing_basis', 'finishing_per_kg'),
    (6, 'packing', 'Packing', (r ->> 'packing_cost')::numeric, r ->> 'packing_basis', 'packing_per_kg'),
    (7, 'freight', 'Freight', (r ->> 'freight_cost')::numeric, r ->> 'freight_basis', 'freight_per_kg'),
    (8, 'other', 'Other costs booked to the job', (r ->> 'other_cost')::numeric, 'expense ledger', 'other_per_kg'),
    (9, 'scrap_credit', 'Recoverable scrap credit', -(r ->> 'scrap_credit')::numeric, 'recoverable scrap x scrap credit rate', null)) x(o, k, l, a, b, e)
$$;
revoke all on function private.fs12_lines(jsonb) from public, anon, authenticated;

-- Median good kg per press hour of a profile's ten completed runs before a moment (from recorded pushes).
create or replace function private.fs12_profile_rate(p_company uuid, p_profile uuid, p_before timestamptz)
returns numeric language sql stable security definer set search_path = public, private as $$
  with prev as (select pj.id, greatest(coalesce(pj.actual_quantity_kg, 0) - coalesce((select sum(q.quantity_checked_kg) from public.quality_inspections q
        where q.company_id = p_company and q.production_job_id = pj.id and q.status = 'rejected' and q.quantity_checked_kg > 0), 0), 0) good
      from public.production_jobs pj where pj.company_id = p_company and pj.profile_id = p_profile and pj.status = 'completed' and pj.completed_at < p_before
      order by pj.completed_at desc limit 10),
  t as (select x.job_id, sum(x.seconds) s from private.fs12_press_time(p_company, coalesce((select array_agg(id) from prev), '{}'::uuid[]), null, null) x group by x.job_id)
  select round((percentile_cont(0.5) within group (order by prev.good / (t.s / 3600.0)))::numeric, 1) from prev join t on t.job_id = prev.id where t.s > 0
$$;
revoke all on function private.fs12_profile_rate(uuid, uuid, timestamptz) from public, anon, authenticated;

-- Profiles with ten or more measured runs since their last recovery decision, and what those runs show.
create or replace function private.fs12_recovery_suggestions(p_company uuid)
returns table(profile_id uuid, profile_code text, profile_name text, current_percent numeric, runs integer, median_percent numeric, mean_percent numeric,
  low_percent numeric, high_percent numeric, last_job_completed_at timestamptz, suggested_percent numeric, last_decision jsonb)
language sql stable security definer set search_path = public, private as $$
  with runs as (
    select k.job_id, j.profile_id, j.completed_at, (k.actual_kg - k.rejected_kg) * 100.0 / k.input_kg pct
    from private.kpi_completed_jobs(p_company, '2000-01-01', private.business_today()) k
    join public.production_jobs j on j.id = k.job_id and j.company_id = p_company
    where k.input_kg > 0 and k.actual_kg - k.rejected_kg >= 0 and j.profile_id is not null
      and j.completed_at > coalesce((select max(d.last_job_completed_at) from public.recovery_standard_decisions d where d.company_id = p_company and d.profile_id = j.profile_id), '-infinity')),
  ranked as (select runs.*, row_number() over (partition by profile_id order by completed_at desc) rn, count(*) over (partition by profile_id) n from runs),
  last10 as (select profile_id, max(n)::integer n, percentile_cont(0.5) within group (order by pct) med, avg(pct) mean, min(pct) lo, max(pct) hi, max(completed_at) last_at
    from ranked where rn <= 10 group by profile_id)
  select p.id, p.profile_code, p.profile_name, p.recovery_target_percent, l.n, round(l.med::numeric, 2), round(l.mean::numeric, 2), round(l.lo::numeric, 2), round(l.hi::numeric, 2), l.last_at,
    round(l.med::numeric, 1),
    (select jsonb_build_object('decision', d.decision, 'applied_percent', d.applied_percent, 'decided_at', d.decided_at) from public.recovery_standard_decisions d
      where d.company_id = p_company and d.profile_id = p.id order by d.decided_at desc limit 1)
  from last10 l join public.aluminium_profiles p on p.id = l.profile_id and p.company_id = p_company
  where l.n >= 10 and (p.recovery_target_percent is null or abs(l.med - p.recovery_target_percent) >= 0.5)
$$;
revoke all on function private.fs12_recovery_suggestions(uuid) from public, anon, authenticated;

create or replace function public.fs_costing(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  c record; p jsonb := coalesce(p_payload, '{}'::jsonb); v_f date; v_t date; v_page integer := private.ap3_page(coalesce(p_payload, '{}'::jsonb));
  v_rows jsonb; v_total bigint; v_search text; v_dim text; v_job uuid; jr record; v_out jsonb; v_kind text; v_machine uuid; v_rate numeric; v_from date;
  v_profile uuid; sg record; v_pct numeric; v_month date; v_sort text; v_dir text;
  v_finance constant text[] := array['owner', 'admin', 'accounts'];
begin
  select * into c from private.ap_ctx(v_finance);
  if p_command = 'overview' then
    perform private.ap_keys(p, array['from', 'to']);
    select * into v_f, v_t from private.fs12_period(p);
    with k as (select * from private.fs12_job_costs(c.company_id, v_f, v_t)),
    comp as (select * from k where complete),
    reasons as (select x reason, count(*) n from k cross join lateral unnest(k.missing) x group by x),
    orders as (select order_id, order_number, customer_name, sum(good_kg) kg, sum(total_cost) cost, sum(revenue) revenue, bool_and(revenue is not null) invoiced
      from comp where order_id is not null group by order_id, order_number, customer_name)
    select jsonb_build_object('from', v_f, 'to', v_t,
      'jobs', (select count(*) from k), 'complete_jobs', (select count(*) from comp), 'incomplete_jobs', (select count(*) from k where not complete),
      'good_kg', (select round(coalesce(sum(good_kg), 0), 1) from k), 'complete_good_kg', (select round(coalesce(sum(good_kg), 0), 1) from comp),
      'total_cost', (select round(sum(total_cost), 2) from comp), 'cost_per_kg', (select round(sum(total_cost) / nullif(sum(good_kg), 0), 2) from comp),
      'revenue', (select round(sum(revenue), 2) from comp where revenue is not null), 'invoiced_cost', (select round(sum(total_cost), 2) from comp where revenue is not null),
      'components', (select jsonb_build_object('metal', round(sum(metal_cost), 2), 'conversion', round(sum(conversion_cost), 2), 'energy', round(sum(energy_cost), 2),
          'die', round(sum(die_cost), 2), 'finishing', round(sum(finishing_cost), 2), 'packing', round(sum(packing_cost), 2), 'freight', round(sum(coalesce(freight_cost, 0)), 2),
          'other', round(sum(other_cost), 2), 'scrap_credit', round(sum(scrap_credit), 2)) from comp),
      'conversion_kpi', private.fs12_conversion_kpi(c.company_id, v_f, v_t),
      'missing', coalesce((select jsonb_agg(jsonb_build_object('reason', reason, 'jobs', n) order by n desc, reason) from reasons), '[]'),
      'loss_orders', coalesce((select jsonb_agg(to_jsonb(z) order by z.margin) from (select order_id, order_number, customer_name, round(kg, 1) kg, round(cost, 2) cost, round(revenue, 2) revenue,
          round(revenue - cost, 2) margin, round((revenue - cost) * 100 / nullif(revenue, 0), 2) margin_percent from orders where invoiced and revenue - cost < 0 order by revenue - cost limit 5) z), '[]'),
      'suggestions', (select count(*) from private.fs12_recovery_suggestions(c.company_id)),
      'rates', jsonb_build_object('press_rates', (select count(distinct machine_id) from public.job_cost_rates where company_id = c.company_id and kind = 'press_hour' and effective_to is null),
        'presses', (select count(*) from public.machines where company_id = c.company_id and machine_type = 'extrusion_press' and coalesce(is_active, true))),
      'basis', 'Management costing from recorded production, purchases, readings and bills. Totals, cost per kg and margin count only jobs whose every cost line is known; the rest are listed with what is missing. Statutory accounts stay in Tally.')
      into v_out;
    return v_out;

  elsif p_command = 'jobs' then
    perform private.ap_keys(p, array['from', 'to', 'page', 'search', 'state', 'sort', 'direction']);
    select * into v_f, v_t from private.fs12_period(p);
    v_search := coalesce(private.ap_text(p ->> 'search', 'Search', 1, 80, false), '');
    v_sort := coalesce(p ->> 'sort', 'completed_on'); v_dir := coalesce(p ->> 'direction', 'desc');
    if v_sort not in ('completed_on', 'good_kg', 'cost_per_kg', 'margin', 'job_number') or v_dir not in ('asc', 'desc') then raise exception 'AP: Unknown sort.'; end if;
    if coalesce(p ->> 'state', 'all') not in ('all', 'complete', 'incomplete', 'loss') then raise exception 'AP: Unknown filter.'; end if;
    with k as (select x.*, case when x.complete and x.good_kg > 0 then round(x.total_cost / x.good_kg, 2) end cpk,
        case when x.complete and x.revenue is not null then round(x.revenue - x.total_cost, 2) end margin
      from private.fs12_job_costs(c.company_id, v_f, v_t) x
      where (v_search = '' or concat_ws(' ', x.job_number, x.order_number, x.customer_name, x.profile_code, x.die_number, x.machine_name) ilike '%' || v_search || '%')
        and case coalesce(p ->> 'state', 'all') when 'complete' then x.complete when 'incomplete' then not x.complete
          when 'loss' then x.complete and x.revenue is not null and x.revenue < x.total_cost else true end),
    o as (select k.*, row_number() over (order by
        case when v_dir = 'asc' then case v_sort when 'completed_on' then extract(epoch from k.completed_at) when 'good_kg' then k.good_kg when 'cost_per_kg' then k.cpk when 'margin' then k.margin end end asc nulls last,
        case when v_dir = 'desc' then case v_sort when 'completed_on' then extract(epoch from k.completed_at) when 'good_kg' then k.good_kg when 'cost_per_kg' then k.cpk when 'margin' then k.margin end end desc nulls last,
        case when v_sort = 'job_number' and v_dir = 'asc' then k.job_number end asc, case when v_sort = 'job_number' and v_dir = 'desc' then k.job_number end desc, k.job_id) rn, count(*) over () total from k)
    select coalesce(jsonb_agg(jsonb_build_object('job_id', o.job_id, 'job_number', o.job_number, 'completed_on', o.completed_on, 'order_id', o.order_id, 'order_number', o.order_number,
        'customer_name', o.customer_name, 'profile_code', o.profile_code, 'die_number', o.die_number, 'machine_name', o.machine_name, 'good_kg', o.good_kg, 'total_cost', o.total_cost,
        'cost_per_kg', o.cpk, 'revenue', o.revenue, 'margin', o.margin, 'complete', o.complete, 'missing', to_jsonb(o.missing), 'pending', to_jsonb(o.pending)) order by o.rn), '[]'), max(o.total)
      into v_rows, v_total from o where o.rn > (v_page - 1) * 10 and o.rn <= v_page * 10;
    return jsonb_build_object('rows', v_rows, 'total_count', coalesce(v_total, 0), 'page', v_page, 'from', v_f, 'to', v_t);

  elsif p_command = 'job' then
    perform private.ap_keys(p, array['job_id']);
    v_job := private.ap_uuid(p, 'job_id');
    select * into jr from private.fs12_job_costs(c.company_id, null, null, array[v_job]);
    if jr.job_id is null then
      if exists (select 1 from public.production_jobs where id = v_job and company_id = c.company_id) then raise exception 'AP: Actual cost is worked out when the job is completed.'; end if;
      raise exception 'AP: Job not found.';
    end if;
    return to_jsonb(jr) || jsonb_build_object('lines', private.fs12_lines(to_jsonb(jr)),
      'cost_per_kg', case when jr.good_kg > 0 then round(jr.total_cost / jr.good_kg, 4) end,
      'margin', case when jr.complete and jr.revenue is not null then round(jr.revenue - jr.total_cost, 2) end,
      -- Recovery follows the KPI dictionary: only over issued billets (a job-record input costs metal but is not evidence).
      'recovery_percent', case when jr.input_basis = 'issued billets' then round(jr.good_kg * 100 / jr.input_kg, 2) end,
      'kg_per_press_hour', case when jr.press_hours > 0 then round(jr.good_kg / jr.press_hours, 1) end,
      'energy', coalesce((select jsonb_agg(jsonb_build_object('day', a.on_day, 'source', a.source, 'basis', a.basis, 'share', a.share, 'kwh', a.kwh, 'cost', a.cost) order by a.on_day)
        from private.fs123_energy_alloc(c.company_id, jr.completed_on - 60, jr.completed_on) a where a.job_id = jr.job_id), '[]'));

  elsif p_command = 'profit' then
    perform private.ap_keys(p, array['from', 'to', 'page', 'dimension', 'sort']);
    select * into v_f, v_t from private.fs12_period(p);
    v_dim := coalesce(p ->> 'dimension', 'order');
    if v_dim not in ('order', 'customer', 'profile', 'die', 'press') then raise exception 'AP: Choose order, customer, profile, die or press.'; end if;
    v_sort := coalesce(p ->> 'sort', 'margin');
    if v_sort not in ('margin', 'margin_percent', 'revenue', 'kg') then raise exception 'AP: Unknown sort.'; end if;
    with k as (select x.*, case v_dim when 'order' then x.order_id::text when 'customer' then x.customer_id::text when 'profile' then x.profile_id::text when 'die' then x.die_id::text else x.machine_id::text end gkey,
        case v_dim when 'order' then x.order_number when 'customer' then x.customer_name when 'profile' then x.profile_code when 'die' then x.die_number else x.machine_name end glabel
      from private.fs12_job_costs(c.company_id, v_f, v_t) x),
    g as (select gkey key, max(glabel) label, count(*) jobs, count(*) filter (where complete and revenue is not null) costed_jobs,
        count(*) filter (where not complete) incomplete_jobs, count(*) filter (where complete and revenue is null) uninvoiced_jobs,
        round(sum(good_kg) filter (where complete and revenue is not null), 1) kg, round(sum(total_cost) filter (where complete and revenue is not null), 2) cost,
        round(sum(revenue) filter (where complete and revenue is not null), 2) revenue
      from k group by gkey),
    o as (select g.*, round(g.revenue - g.cost, 2) margin, round((g.revenue - g.cost) * 100 / nullif(g.revenue, 0), 2) margin_percent, round(g.cost / nullif(g.kg, 0), 2) cost_per_kg,
        row_number() over (order by case v_sort when 'margin' then g.revenue - g.cost when 'margin_percent' then (g.revenue - g.cost) / nullif(g.revenue, 0) when 'revenue' then -g.revenue else -g.kg end asc nulls last, g.label) rn,
        count(*) over () total from g)
    select coalesce(jsonb_agg(to_jsonb(o) - 'rn' - 'total' order by o.rn), '[]'), max(o.total) into v_rows, v_total from o where o.rn > (v_page - 1) * 10 and o.rn <= v_page * 10;
    return jsonb_build_object('dimension', v_dim, 'rows', v_rows, 'total_count', coalesce(v_total, 0), 'page', v_page, 'from', v_f, 'to', v_t,
      'basis', 'Profit counts jobs whose every cost line is known and whose order is invoiced (revenue shared by kg). Jobs still missing a cost, or not invoiced, are counted beside each row, not costed at zero. Losses first.');

  elsif p_command = 'variance' then
    perform private.ap_keys(p, array['from', 'to', 'page']);
    select * into v_f, v_t from private.fs12_period(p);
    with k as (select x.*, row_number() over (order by x.completed_at desc, x.job_id) rn, count(*) over () total from private.fs12_job_costs(c.company_id, v_f, v_t) x),
    v as (select k.job_id, k.job_number, k.completed_on, k.profile_code, k.die_number, k.machine_name, k.good_kg,
        case when k.input_basis = 'issued billets' then round(k.good_kg * 100 / k.input_kg, 2) end recovery_actual, (k.estimate ->> 'recovery_percent')::numeric recovery_estimate,
        case when k.input_basis = 'issued billets' then round(k.process_scrap_kg * 100 / k.input_kg, 2) end scrap_actual, (k.estimate ->> 'scrap_allowance_percent')::numeric scrap_estimate,
        case when k.press_hours > 0 then round(k.good_kg / k.press_hours, 1) end kg_per_hour,
        case when k.profile_id is not null then private.fs12_profile_rate(c.company_id, k.profile_id, k.completed_at) end kg_per_hour_profile_median,
        case when k.complete and k.good_kg > 0 then round(k.total_cost / k.good_kg, 2) end cost_per_kg,
        case when k.estimate is not null then round((k.estimate ->> 'metal_per_kg')::numeric + (k.estimate ->> 'conversion_per_kg')::numeric + (k.estimate ->> 'finishing_per_kg')::numeric
          + (k.estimate ->> 'die_per_kg')::numeric + (k.estimate ->> 'packing_per_kg')::numeric + (k.estimate ->> 'freight_per_kg')::numeric + (k.estimate ->> 'other_per_kg')::numeric, 2) end estimate_cost_per_kg,
        k.complete, k.rn, k.total
      from k where k.rn > (v_page - 1) * 10 and k.rn <= v_page * 10)
    select coalesce(jsonb_agg(to_jsonb(v) - 'rn' - 'total' order by v.rn), '[]'), max(v.total) into v_rows, v_total from v;
    return jsonb_build_object('rows', v_rows, 'total_count', coalesce(v_total, 0), 'page', v_page, 'from', v_f, 'to', v_t,
      'suggestions', coalesce((select jsonb_agg(to_jsonb(s) order by s.profile_code) from private.fs12_recovery_suggestions(c.company_id) s), '[]'),
      'basis', 'Estimate = the accepted quotation line. Actual recovery = (output - QC-rejected kg) / issued billet input, as in the KPI dictionary (not captured without issued billets); scrap = process scrap / billet input; kg per press hour from recorded pushes, against the median of the profile''s ten runs before it.');

  elsif p_command = 'decide_suggestion' then
    perform private.ap4_need(c.role, array['owner', 'admin']);
    perform private.ap_keys(p, array['profile_id', 'decision', 'percent', 'note']);
    v_profile := private.ap_uuid(p, 'profile_id');
    if coalesce(p ->> 'decision', '') not in ('apply', 'dismiss') then raise exception 'AP: Choose apply or dismiss.'; end if;
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':recovery-standard:' || v_profile::text, 0));
    select * into sg from private.fs12_recovery_suggestions(c.company_id) x where x.profile_id = v_profile;
    if sg.profile_id is null then raise exception 'AP: There is no recovery suggestion for this profile now. Reload.'; end if;
    v_pct := case when p ->> 'decision' = 'apply' then coalesce(private.ap4_num(p, 'percent', 'Recovery standard', 40, 100, false), sg.suggested_percent) end;
    insert into public.recovery_standard_decisions(company_id, profile_id, decision, previous_percent, suggested_percent, applied_percent, runs, last_job_completed_at, note, decided_by)
      values (c.company_id, v_profile, case when p ->> 'decision' = 'apply' then 'applied' else 'dismissed' end, sg.current_percent, sg.suggested_percent, v_pct, sg.runs, sg.last_job_completed_at,
        private.ap_text(p ->> 'note', 'Note', 3, 300, false), c.actor_id);
    if v_pct is not null then
      update public.aluminium_profiles set recovery_target_percent = v_pct, updated_at = clock_timestamp() where id = v_profile and company_id = c.company_id;
    end if;
    return jsonb_build_object('saved', true, 'profile_id', v_profile, 'applied_percent', v_pct);

  elsif p_command = 'rates' then
    perform private.ap_keys(p, array[]::text[]);
    return jsonb_build_object('today', private.business_today(),
      'presses', coalesce((select jsonb_agg(jsonb_build_object('machine_id', m.id, 'machine_name', m.machine_name, 'rate', private.fs12_rate(c.company_id, 'press_hour', m.id, private.business_today()))
        order by m.machine_name) from public.machines m where m.company_id = c.company_id and m.machine_type = 'extrusion_press' and coalesce(m.is_active, true)), '[]'),
      'electricity_kwh', private.fs12_rate(c.company_id, 'electricity_kwh', null, private.business_today()),
      'electricity_source_rate', (select s.default_rate_per_unit from public.energy_sources s where s.company_id = c.company_id and s.is_active
        and lower(s.energy_type) in ('electricity', 'electric', 'power') and s.default_rate_per_unit > 0 order by s.created_at limit 1),
      'scrap_credit_kg', private.fs12_rate(c.company_id, 'scrap_credit_kg', null, private.business_today()),
      'approved_costing_rates', (select jsonb_object_agg(rate_type, n) from (select rate_type, count(*) n from public.costing_rates where company_id = c.company_id and status = 'approved'
        and effective_from <= private.business_today() and (effective_to is null or effective_to >= private.business_today()) group by rate_type) x),
      'history', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'machine_name', m.machine_name, 'rate', r.rate, 'effective_from', r.effective_from, 'effective_to', r.effective_to,
          'note', r.note, 'created_by', u.full_name, 'created_at', r.created_at) order by r.created_at desc)
        from (select * from public.job_cost_rates where company_id = c.company_id order by created_at desc limit 30) r left join public.machines m on m.id = r.machine_id
        left join public.app_users u on u.id = r.created_by), '[]'));

  elsif p_command = 'set_rate' then
    perform private.ap_keys(p, array['kind', 'machine_id', 'rate', 'effective_from', 'note']);
    v_kind := p ->> 'kind';
    if v_kind not in ('press_hour', 'electricity_kwh', 'scrap_credit_kg') then raise exception 'AP: Choose a rate type.'; end if;
    v_machine := case when v_kind = 'press_hour' then private.ap_uuid(p, 'machine_id') end;
    if v_kind = 'press_hour' and not exists (select 1 from public.machines where id = v_machine and company_id = c.company_id and machine_type = 'extrusion_press') then raise exception 'AP: Press not found.'; end if;
    v_rate := private.ap4_num(p, 'rate', 'Rate', 0, 10000000);
    begin v_from := coalesce(nullif(p ->> 'effective_from', '')::date, private.business_today()); exception when others then raise exception 'AP: Use the date as YYYY-MM-DD.'; end;
    if v_from < private.business_today() - 400 then raise exception 'AP: A rate can start at most 400 days back.'; end if;
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':job-cost-rate:' || v_kind || ':' || coalesce(v_machine::text, ''), 0));
    if exists (select 1 from public.job_cost_rates where company_id = c.company_id and kind = v_kind and machine_id is not distinct from v_machine and effective_from >= v_from) then
      raise exception 'AP: A rate already starts on or after this date. Choose a later start date.';
    end if;
    update public.job_cost_rates set effective_to = v_from - 1 where company_id = c.company_id and kind = v_kind and machine_id is not distinct from v_machine and effective_to is null;
    insert into public.job_cost_rates(company_id, kind, machine_id, rate, effective_from, note, created_by)
      values (c.company_id, v_kind, v_machine, v_rate, v_from, private.ap_text(p ->> 'note', 'Note', 3, 300, false), c.actor_id);
    return jsonb_build_object('saved', true);

  elsif p_command = 'energy' then
    perform private.ap_keys(p, array['month']);
    if p ? 'month' and (p ->> 'month') !~ '^\d{4}-\d{2}$' then raise exception 'AP: Choose a month.'; end if;
    v_month := coalesce(((p ->> 'month') || '-01')::date, date_trunc('month', private.business_today())::date);
    v_f := v_month; v_t := least((v_month + interval '1 month - 1 day')::date, private.business_today());
    if v_f > v_t then raise exception 'AP: Choose a month that has started.'; end if;
    return (with rd as (select * from private.fs123_readings(c.company_id, v_f, v_t)),
      al as (select * from private.fs123_energy_alloc(c.company_id, v_f, v_t)),
      kg as (select j.machine_id, (j.completed_at at time zone 'Asia/Kolkata')::date on_day, sum(greatest(coalesce(j.actual_quantity_kg, 0), 0)) kg from public.production_jobs j
        where j.company_id = c.company_id and j.status = 'completed' and j.completed_at is not null and (j.completed_at at time zone 'Asia/Kolkata')::date between v_f and v_t group by 1, 2)
      select jsonb_build_object('month', to_char(v_month, 'YYYY-MM'), 'from', v_f, 'to', v_t,
        'readings', coalesce((select jsonb_agg(jsonb_build_object('reading_id', rd.reading_id, 'reading_date', rd.reading_date, 'machine_text', rd.machine_text, 'machine_name', rd.machine_name,
            'kwh', rd.kwh, 'cost', rd.cost, 'entered_production_kg', rd.entered_production_kg, 'entered_cost_per_kg', rd.entered_cost_per_kg,
            'production_kg', kg.kg, 'cost_per_kg', case when kg.kg > 0 then round(rd.cost / kg.kg, 4) end,
            'jobs', coalesce((select jsonb_agg(jsonb_build_object('job_id', a.job_id, 'job_number', j.job_number, 'basis', a.basis, 'share', a.share, 'kwh', a.kwh, 'cost', a.cost) order by a.cost desc)
              from al a join public.production_jobs j on j.id = a.job_id where a.reading_id = rd.reading_id), '[]'),
            'unallocated', (select a.basis from al a where a.reading_id = rd.reading_id and a.job_id is null limit 1)) order by rd.reading_date desc, rd.machine_name)
          from rd left join kg on kg.machine_id = rd.machine_id and kg.on_day = rd.reading_date), '[]'),
        'presses', coalesce((select jsonb_agg(to_jsonb(z) order by z.machine_name) from (
            select m.machine_name, sum(a.kwh) filter (where a.source = 'reading') reading_kwh, sum(a.cost) filter (where a.source = 'reading' and a.job_id is not null) allocated_cost,
              sum(a.kwh) filter (where a.source = 'meter') meter_kwh, sum(a.cost) filter (where a.source = 'meter') meter_cost,
              (select sum(kg.kg) from kg where kg.machine_id = m.id) production_kg,
              round(sum(a.cost) filter (where a.job_id is not null) / nullif((select sum(kg.kg) from kg where kg.machine_id = m.id), 0), 4) cost_per_kg
            from al a join public.machines m on m.id = a.machine_id group by m.id, m.machine_name) z), '[]'),
        'unmatched_readings', (select count(*) from rd where rd.machine_id is null),
        'basis', 'Production kg on a reading = good output of jobs completed on that press that day (the entered value is shown beside it). The reading''s cost is shared between the jobs pressed that day by press time from recorded pushes, or by completed kg when none was recorded. Press-days without a reading use closed shift meter readings at the electricity rate.'));
  end if;
  raise exception 'AP: Unknown request.';
end;
$$;
revoke all on function public.fs_costing(text, jsonb) from public, anon;
grant execute on function public.fs_costing(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-74: budgets and the monthly MIS pack
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.fs74_receivables_ageing(p_company uuid, p_as_of date)
returns jsonb language sql stable security definer set search_path = public, private as $$
  with inv as (
    select i.id, i.due_date, i.grand_total
      - coalesce((select sum(case when pm.payment_type = 'REFUND' then -pm.amount else pm.amount end) from public.payments pm
          where pm.company_id = p_company and pm.invoice_id = i.id and pm.payment_status = 'PAID' and pm.payment_date <= p_as_of), 0)
      - coalesce((select sum(cn.grand_total) from public.credit_notes cn where cn.company_id = p_company and cn.invoice_id = i.id and cn.status = 'issued' and cn.credit_date <= p_as_of
          and not exists (select 1 from public.payments px where px.company_id = p_company and px.invoice_id = i.id and px.payment_method = 'credit_note')), 0) balance
    from public.invoices i where i.company_id = p_company and i.deleted_at is null and i.status not in ('draft', 'cancelled') and i.invoice_date <= p_as_of),
  b as (select case when due_date is null or due_date >= p_as_of then 'current' when p_as_of - due_date <= 30 then 'd1_30' when p_as_of - due_date <= 60 then 'd31_60'
      when p_as_of - due_date <= 90 then 'd61_90' else 'd90_plus' end bucket, balance from inv where balance > 0.005)
  select jsonb_build_object('as_of', p_as_of, 'total', round(coalesce(sum(balance), 0), 2),
    'current', round(coalesce(sum(balance) filter (where bucket = 'current'), 0), 2), 'd1_30', round(coalesce(sum(balance) filter (where bucket = 'd1_30'), 0), 2),
    'd31_60', round(coalesce(sum(balance) filter (where bucket = 'd31_60'), 0), 2), 'd61_90', round(coalesce(sum(balance) filter (where bucket = 'd61_90'), 0), 2),
    'd90_plus', round(coalesce(sum(balance) filter (where bucket = 'd90_plus'), 0), 2), 'invoices', count(*)) from b
$$;
revoke all on function private.fs74_receivables_ageing(uuid, date) from public, anon, authenticated;

create or replace function private.fs74_pack_data(p_company uuid, p_month date)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_to date := (p_month + interval '1 month - 1 day')::date; v_ly date := (p_month - interval '1 year')::date; v_ly_to date; k jsonb; ly jsonb; b jsonb; cost jsonb;
  v_book jsonb := private.fs4_order_book(p_company); v_cock jsonb; m jsonb;
begin
  v_ly_to := (v_ly + interval '1 month - 1 day')::date;
  k := private.kpi_values(p_company, p_month, v_to, true);
  ly := private.kpi_values(p_company, v_ly, v_ly_to, true);
  select coalesce(jsonb_object_agg(metric, target), '{}') into b from public.budget_targets where company_id = p_company and month = p_month;
  select jsonb_build_object('jobs', count(*), 'complete_jobs', count(*) filter (where complete), 'good_kg', round(sum(good_kg), 1),
      'complete_cost', round(sum(total_cost) filter (where complete), 2), 'cost_per_kg', round(sum(total_cost) filter (where complete) / nullif(sum(good_kg) filter (where complete), 0), 2),
      'revenue', round(sum(revenue) filter (where complete and revenue is not null), 2), 'margin', round(sum(revenue - total_cost) filter (where complete and revenue is not null), 2))
    into cost from private.fs12_job_costs(p_company, p_month, v_to);
  m := private.fs38_yesterday_metrics(p_company);
  v_cock := private.fs38_parts(p_company, m);
  return jsonb_build_object('month', to_char(p_month, 'YYYY-MM'), 'from', p_month, 'to', v_to, 'last_year', jsonb_build_object('from', v_ly, 'to', v_ly_to),
    'company', (select jsonb_build_object('name', coalesce(nullif(name, ''), 'Omalco Extrusion')) from public.companies where id = p_company),
    'kpis', k, 'kpis_last_year', ly, 'budget', b,
    'production', jsonb_build_object('completed_t', round(coalesce((k -> 'production_completed_kg' ->> 'value')::numeric, 0) / 1000, 3),
      'planned_t', round(coalesce((k -> 'production_planned_kg' ->> 'value')::numeric, 0) / 1000, 3),
      'completed_t_ly', round(coalesce((ly -> 'production_completed_kg' ->> 'value')::numeric, 0) / 1000, 3), 'budget_t', b -> 'production_tonnes'),
    'metal', jsonb_build_object('input_kg', k -> 'recovery' -> 'denominator', 'good_kg', k -> 'recovery' -> 'numerator', 'qc_rejected_kg', k -> 'qc_rejected_kg' -> 'value',
      'process_scrap_kg', k -> 'process_scrap_percent' -> 'numerator',
      'unaccounted_kg', case when (k -> 'recovery' ->> 'status') = 'measured' then round((k -> 'recovery' ->> 'denominator')::numeric - (k -> 'recovery' ->> 'numerator')::numeric
        - coalesce((k -> 'qc_rejected_kg' ->> 'value')::numeric, 0) - coalesce((k -> 'process_scrap_percent' ->> 'numerator')::numeric, 0), 1) end,
      'status', k -> 'recovery' ->> 'status', 'note', k -> 'recovery' ->> 'note'),
    'cost', cost,
    'receivables', private.fs74_receivables_ageing(p_company, least(v_to, private.business_today())),
    'order_book', jsonb_build_object('open_t', round(coalesce((v_book -> 'order_book' ->> 'open_kg')::numeric, 0) / 1000, 2), 'as_of', clock_timestamp()),
    'stock', jsonb_build_object('as_of', clock_timestamp(), 'billet_free_kg', v_cock -> 'billet' -> 'free_kg', 'billet_days', v_cock -> 'billet' -> 'days',
      'finished_kg', (select round(coalesce(sum(s.total_weight_kg), 0), 1) from public.profile_stock_batches s where s.company_id = p_company and s.status = 'available' and coalesce(s.qc_status, '') <> 'on_hold'),
      'held_kg', (select round(coalesce(sum(s.total_weight_kg), 0), 1) from public.profile_stock_batches s where s.company_id = p_company and s.status = 'available' and s.qc_status = 'on_hold')),
    'exceptions', v_cock -> 'exceptions',
    'definitions', 'Every figure from private.kpi_values (docs/KPI_DICTIONARY.md); cost from private.fs12_job_costs. Order book, stock and exceptions are as at generation.',
    'generated_at', clock_timestamp());
end;
$$;
revoke all on function private.fs74_pack_data(uuid, date) from public, anon, authenticated;

create or replace function private.fs74_generate(p_company uuid, p_month date, p_source text, p_actor uuid)
returns uuid language plpgsql security definer set search_path = public, private as $$
declare v_id uuid; v_version integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_company::text || ':mis-pack:' || p_month::text, 0));
  if p_source = 'scheduled' and exists (select 1 from public.mis_packs where company_id = p_company and month = p_month) then return null; end if;
  select coalesce(max(version), 0) + 1 into v_version from public.mis_packs where company_id = p_company and month = p_month;
  insert into public.mis_packs(company_id, month, version, source, data, generated_by)
    values (p_company, p_month, v_version, p_source, private.fs74_pack_data(p_company, p_month), p_actor) returning id into v_id;
  insert into public.notifications(company_id, recipient_role, notification_type, severity, title, body, action_link, entity_reference)
    select p_company, r, 'mis_pack', 'info', 'MIS pack ' || to_char(p_month, 'Mon YYYY') || case when v_version > 1 then ' (version ' || v_version || ')' else '' end || ' is ready',
      'Production, yield, cost, sales, OTIF, quality, receivables, stock and metal against budget and last year.', '/insights/mis/' || v_id, 'mis:' || v_id || ':' || r
    from unnest(array['owner', 'accounts']) r;
  return v_id;
end;
$$;
revoke all on function private.fs74_generate(uuid, date, text, uuid) from public, anon, authenticated;

-- First working day of the month (factory calendar): last month's pack, once.
create or replace function private.fs74_monthly_job(p_company uuid)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_today date := private.business_today(); v_month date := (date_trunc('month', private.business_today()) - interval '1 month')::date; v_id uuid;
begin
  if not private.factory_is_working_day(p_company, v_today)
     or exists (select 1 from generate_series(date_trunc('month', v_today)::date, v_today - 1, interval '1 day') d where private.factory_is_working_day(p_company, d::date)) then
    return jsonb_build_object('examined', 1, 'proposals', 0, 'alerts', 0, 'details', jsonb_build_object('skipped', 'not the first working day'));
  end if;
  v_id := private.fs74_generate(p_company, v_month, 'scheduled', null);
  return jsonb_build_object('examined', 1, 'proposals', case when v_id is null then 0 else 1 end, 'alerts', case when v_id is null then 0 else 2 end,
    'details', jsonb_build_object('month', v_month, 'pack_id', v_id));
end;
$$;
revoke all on function private.fs74_monthly_job(uuid) from public, anon, authenticated;

do $$
begin
  if to_regprocedure('private.fs74_previous_job_registry()') is null then
    alter function private.ap_job_registry() rename to fs74_previous_job_registry;
    alter function private.ap_job_execute(uuid, text, uuid) rename to fs74_previous_job_execute;
  end if;
end $$;
create or replace function private.ap_job_registry() returns table(job_key text, schedule text, label text, description text)
language sql immutable set search_path = public, private as $$
  select * from private.fs74_previous_job_registry() union all values
    ('mis.monthly_pack', 'morning', 'Monthly MIS pack', 'On the first working day of the month, issues last month''s MIS pack (production, yield, cost, sales, OTIF, quality, receivables, stock, metal) against budget and last year.')
$$;
revoke all on function private.ap_job_registry() from public, anon, authenticated;
create or replace function private.ap_job_execute(p_company uuid, p_job text, p_run uuid) returns jsonb
language plpgsql security definer set search_path = public, private as $$
begin
  if p_job = 'mis.monthly_pack' then return private.fs74_monthly_job(p_company); end if;
  return private.fs74_previous_job_execute(p_company, p_job, p_run);
end;
$$;
revoke all on function private.ap_job_execute(uuid, text, uuid) from public, anon, authenticated;

create or replace function public.fs_mis(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare c record; p jsonb := coalesce(p_payload, '{}'::jsonb); v_fy jsonb; v_start date; v_month date; x jsonb; v_old numeric; v_new numeric; v_reason text; v_n integer := 0;
  v_rows jsonb; v_total bigint; v_page integer := private.ap3_page(coalesce(p_payload, '{}'::jsonb)); v_id uuid;
begin
  select * into c from private.ap_ctx(array['owner', 'admin', 'accounts']);
  if p_command = 'budget' then
    perform private.ap_keys(p, array['fy_start']);
    begin v_start := coalesce(nullif(p ->> 'fy_start', '')::date, (private.business_financial_year() ->> 'starts_on')::date); exception when others then raise exception 'AP: Choose a financial year.'; end;
    v_fy := private.business_financial_year(v_start);
    v_start := (v_fy ->> 'starts_on')::date;
    return jsonb_build_object('financial_year', v_fy, 'months', (select jsonb_agg(to_char(g, 'YYYY-MM-DD') order by g) from generate_series(v_start, v_start + interval '11 months', interval '1 month') g),
      'targets', coalesce((select jsonb_agg(jsonb_build_object('month', t.month, 'metric', t.metric, 'target', t.target, 'updated_by', u.full_name, 'updated_at', t.updated_at))
        from public.budget_targets t left join public.app_users u on u.id = t.updated_by where t.company_id = c.company_id and t.month between v_start and v_start + 335), '[]'),
      'changes', coalesce((select jsonb_agg(to_jsonb(z) order by z.changed_at desc) from (select h.month, h.metric, h.previous_target, h.new_target, h.reason, u.full_name changed_by, h.changed_at
        from public.budget_target_changes h left join public.app_users u on u.id = h.changed_by where h.company_id = c.company_id and h.month between v_start and v_start + 335
        order by h.changed_at desc limit 20) z), '[]'),
      'can_edit', c.role in ('owner', 'admin', 'accounts'));
  elsif p_command = 'save_budget' then
    perform private.ap_keys(p, array['rows', 'reason']);
    v_reason := private.ap_text(p ->> 'reason', 'Reason', 5, 300);
    if jsonb_typeof(p -> 'rows') <> 'array' or jsonb_array_length(p -> 'rows') = 0 or jsonb_array_length(p -> 'rows') > 60 then raise exception 'AP: Enter between 1 and 60 targets.'; end if;
    for x in select * from jsonb_array_elements(p -> 'rows') loop
      perform private.ap_keys(x, array['month', 'metric', 'target']);
      begin v_month := (x ->> 'month')::date; exception when others then raise exception 'AP: Use months as YYYY-MM-01.'; end;
      if v_month is null or extract(day from v_month) <> 1 then raise exception 'AP: Use months as YYYY-MM-01.'; end if;
      if coalesce(x ->> 'metric', '') not in ('production_tonnes', 'recovery_percent', 'conversion_cost_per_tonne', 'sales_value', 'collections') then raise exception 'AP: Unknown budget measure.'; end if;
      v_new := private.ap4_num(x, 'target', 'Target', 0, case when x ->> 'metric' = 'recovery_percent' then 100 else 100000000000 end, false);
      v_old := null;
      select target into v_old from public.budget_targets where company_id = c.company_id and month = v_month and metric = x ->> 'metric' for update;
      if v_old is not distinct from v_new then continue; end if;
      if v_new is null then delete from public.budget_targets where company_id = c.company_id and month = v_month and metric = x ->> 'metric';
      else insert into public.budget_targets(company_id, month, metric, target, updated_by) values (c.company_id, v_month, x ->> 'metric', v_new, c.actor_id)
        on conflict (company_id, month, metric) do update set target = excluded.target, updated_by = excluded.updated_by, updated_at = clock_timestamp(); end if;
      insert into public.budget_target_changes(company_id, month, metric, previous_target, new_target, reason, changed_by) values (c.company_id, v_month, x ->> 'metric', v_old, v_new, v_reason, c.actor_id);
      v_n := v_n + 1;
    end loop;
    return jsonb_build_object('saved', v_n);
  elsif p_command = 'packs' then
    perform private.ap_keys(p, array['page']);
    select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'month', z.month, 'version', z.version, 'source', z.source, 'generated_at', z.generated_at, 'generated_by', z.generated_by_name,
        'production_t', z.data -> 'production' -> 'completed_t', 'recovery', z.data -> 'kpis' -> 'recovery' -> 'value', 'net_invoicing', z.data -> 'kpis' -> 'invoiced_value' -> 'value') order by z.rn), '[]'), max(z.total)
      into v_rows, v_total from (select m.*, u.full_name generated_by_name, row_number() over (order by m.month desc, m.version desc) rn, count(*) over () total
        from public.mis_packs m left join public.app_users u on u.id = m.generated_by where m.company_id = c.company_id) z where z.rn > (v_page - 1) * 10 and z.rn <= v_page * 10;
    return jsonb_build_object('rows', v_rows, 'total_count', coalesce(v_total, 0), 'page', v_page,
      'next_scheduled', (select to_char((date_trunc('month', private.business_today()) + interval '1 month')::date, 'YYYY-MM-DD')),
      'last_month', to_char((date_trunc('month', private.business_today()) - interval '1 month')::date, 'YYYY-MM'));
  elsif p_command = 'pack' then
    perform private.ap_keys(p, array['id']);
    v_id := private.ap_uuid(p, 'id');
    select jsonb_build_object('id', m.id, 'month', m.month, 'version', m.version, 'source', m.source, 'generated_at', m.generated_at, 'generated_by', u.full_name, 'data', m.data,
        'versions', (select jsonb_agg(jsonb_build_object('id', y.id, 'version', y.version, 'generated_at', y.generated_at) order by y.version) from public.mis_packs y where y.company_id = m.company_id and y.month = m.month))
      into x from public.mis_packs m left join public.app_users u on u.id = m.generated_by where m.id = v_id and m.company_id = c.company_id;
    if x is null then raise exception 'AP: MIS pack not found.'; end if;
    return x;
  elsif p_command = 'generate' then
    perform private.ap_keys(p, array['month']);
    if coalesce(p ->> 'month', '') !~ '^\d{4}-\d{2}$' then raise exception 'AP: Choose a month.'; end if;
    v_month := ((p ->> 'month') || '-01')::date;
    if v_month > date_trunc('month', private.business_today())::date then raise exception 'AP: Choose this month or an earlier one.'; end if;
    return jsonb_build_object('id', private.fs74_generate(c.company_id, v_month, 'manual', c.actor_id));
  end if;
  raise exception 'AP: Unknown request.';
end;
$$;
revoke all on function public.fs_mis(text, jsonb) from public, anon;
grant execute on function public.fs_mis(text, jsonb) to authenticated;

commit;
