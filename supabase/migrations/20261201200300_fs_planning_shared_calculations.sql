begin;
set local lock_timeout = '5s';

-- Auto-arrange uses the measured recipe when a profile/press standard exists.
create or replace function private.ap6_plan_build(p_company uuid, p_day date, p_actor uuid, p_run uuid)
returns uuid language plpgsql security definer set search_path = public, private as $$
declare v_draft uuid; v_wd integer := extract(isodow from p_day)::integer; j record; w record; v_best record; v_remaining numeric; v_start timestamptz; v_kg numeric;
  v_rate numeric; v_minutes numeric; v_allow integer; v_reasons jsonb; v_un jsonb; v_due date; v_found boolean; v_block record; v_change boolean; v_end timestamptz;
  v_windows integer; v_placed integer := 0; v_skipped integer := 0;
  r public.press_recipe_revisions; v_job public.production_jobs; v_billet record; v_avail numeric; v_draft_need numeric;
begin
  create temporary table if not exists ap6_windows (machine_id uuid, machine_name text, shift text, starts_at timestamptz, ends_at timestamptz, capacity_kg numeric,
    used_kg numeric, cursor_at timestamptz, last_die uuid, last_alloy text, seq integer, allowance integer) on commit drop;
  truncate pg_temp.ap6_windows;
  insert into pg_temp.ap6_windows
  select m.id, m.machine_name, c.shift_name, ws, we, c.capacity_kg,
    coalesce((select sum(s.capacity_kg) from public.production_plan_slots s where s.company_id = p_company and s.machine_id = m.id and lower(s.shift) = lower(c.shift_name)
      and s.status in ('scheduled', 'released') and s.planned_start_at >= ws and s.planned_start_at < we), 0),
    greatest(ws, coalesce((select max(s.planned_end_at) from public.production_plan_slots s where s.company_id = p_company and s.machine_id = m.id
      and s.status in ('draft', 'scheduled', 'released') and s.planned_start_at < we and s.planned_end_at > ws), ws)),
    (select j2.die_id from public.production_plan_slots s join public.production_jobs j2 on j2.id = s.production_job_id where s.company_id = p_company and s.machine_id = m.id
      and s.status in ('scheduled', 'released') and s.planned_start_at < we order by s.planned_end_at desc limit 1),
    null, coalesce((select max(s.sequence_number) from public.production_plan_slots s where s.company_id = p_company and s.machine_id = m.id and s.planned_start_at >= ws and s.planned_start_at < we), 0),
    coalesce((select f.die_change_allowance_minutes from public.press_floor_settings f where f.company_id = p_company and f.machine_id = m.id), 0)
  from public.machines m join public.factory_shift_capacities c on c.machine_id = m.id and c.company_id = p_company and c.weekday = v_wd
    cross join lateral (select (p_day + c.starts_local) at time zone 'Asia/Kolkata' ws,
      (p_day + c.ends_local + case when c.ends_local <= c.starts_local then interval '1 day' else interval '0' end) at time zone 'Asia/Kolkata' we) t
  where m.company_id = p_company and m.machine_type = 'extrusion_press' and m.is_active and m.status in ('active', 'operational', 'idle')
    -- FS-26: a press with an open breakdown takes no new work.
    and not exists (select 1 from public.breakdown_logs bl where bl.company_id = p_company and bl.machine_ref_id = m.id and bl.status in ('open', 'in_progress'));
  if exists(select 1 from public.factory_calendar_settings where company_id = p_company)
    or exists(select 1 from public.factory_calendar_exceptions where company_id = p_company and removed_at is null and p_day between date_from and date_to) then
    if not private.factory_is_working_day(p_company,p_day) then truncate pg_temp.ap6_windows; end if;
  end if;
  select count(*) into v_windows from pg_temp.ap6_windows;

  insert into public.press_plan_drafts(company_id, plan_date, generated_by, job_run_id, schedule_fingerprint, basis)
    values (p_company, p_day, p_actor, p_run, private.factory_schedule_fingerprint(p_company, p_day, p_day),
      jsonb_build_object('rule', 'press-plan-heuristic-v1', 'weekday', v_wd, 'shift_windows', v_windows,
        'order', 'Earliest line promise, urgent first, then alloy/temper and die; same die on the same press avoids a die change.'))
    returning id into v_draft;

  for j in select pj.id, pj.job_number, pj.die_id, pj.profile_id, pj.planned_quantity_kg, pj.actual_quantity_kg, pj.status, d.die_number, d.die_status, d.profile_id die_profile,
      p.alloy, p.temper, p.compatible_presses, o.billets_short, o.billet_allocation_status, o.order_number, coalesce(lr.effective_date, o.expected_dispatch_date, pj.planned_date) due,
      coalesce(lr.effective_priority, o.priority, 'normal') priority
    from public.production_jobs pj join public.orders o on o.id = pj.order_id and o.company_id = p_company and o.deleted_at is null
      left join public.dies d on d.id = pj.die_id and d.company_id = p_company
      left join public.aluminium_profiles p on p.id = pj.profile_id and p.company_id = p_company
      left join private.order_line_requirements(p_company, null) lr on lr.order_item_id = pj.source_line_id
    where pj.company_id = p_company and pj.status in ('planned', 'ready') and o.current_stage not in ('closed', 'cancelled', 'delivered', 'dispatched', 'payment_pending')
      and not exists (select 1 from public.production_plan_slots s where s.company_id = p_company and s.production_job_id = pj.id and s.status in ('draft', 'scheduled', 'released'))
    order by coalesce(lr.effective_date, o.expected_dispatch_date, pj.planned_date) nulls last, case coalesce(lr.effective_priority, o.priority, 'normal') when 'urgent' then 0 when 'high' then 1 else 2 end,
      p.alloy nulls last, p.temper nulls last, pj.die_id, pj.job_number, pj.id loop
    v_remaining := greatest(coalesce(j.planned_quantity_kg, 0) - coalesce(j.actual_quantity_kg, 0), 0);
    v_un := '[]';
    if j.planned_quantity_kg is null or v_remaining <= 0 then v_un := v_un || to_jsonb('Planned quantity is missing or already produced.'::text); end if;
    if j.die_id is null or j.die_status not in ('active', 'approved') or j.die_profile is distinct from j.profile_id then
      v_un := v_un || to_jsonb(('Die ' || coalesce(j.die_number, 'not assigned') || ' is not available' || coalesce(' (' || j.die_status || ')', '') || '.')::text);
    end if;
    if coalesce(j.billets_short, 0) > 0 then v_un := v_un || to_jsonb(('Billets short: ' || j.billets_short || ' for order ' || j.order_number || '.')::text); end if;
    -- FS-26: a die that is away (AP-065 window open over the plan date) cannot be planned.
    if exists (select 1 from public.die_availability_windows dw where dw.company_id = p_company and dw.die_id = j.die_id and dw.status = 'open'
        and dw.starts_on <= p_day and (dw.expected_return is null or dw.expected_return > p_day)) then
      v_un := v_un || to_jsonb(('Die ' || coalesce(j.die_number, 'not assigned') || ' is away' || coalesce(' until ' || to_char((select max(dw.expected_return) from public.die_availability_windows dw
        where dw.company_id = p_company and dw.die_id = j.die_id and dw.status = 'open' and dw.starts_on <= p_day), 'DD Mon'), ' with no return date') || '.')::text);
    end if;
    if v_windows = 0 then v_un := v_un || to_jsonb(('No press shift capacity is configured for ' || to_char(p_day, 'Dy DD Mon') || '.')::text); end if;
    if jsonb_array_length(v_un) > 0 then
      insert into public.press_plan_unscheduled(company_id, draft_id, production_job_id, reasons) values (p_company, v_draft, j.id, v_un);
      v_skipped := v_skipped + 1; continue;
    end if;
    select * into v_job from public.production_jobs where id = j.id and company_id = p_company;
    select * into v_billet from private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,v_job.order_id);
    v_found := false;
    for w in select x.*, x.last_die is not distinct from j.die_id same_die, x.last_alloy is not distinct from j.alloy same_alloy from pg_temp.ap6_windows x
      where private.fs_press_fits(p_company,j.profile_id,x.machine_id,v_billet.diameter) and not coalesce(v_billet.prep_conflict,false)
        and x.used_kg < x.capacity_kg - 0.5 and x.cursor_at < x.ends_at
      order by (x.last_die is not distinct from j.die_id) desc, (x.last_alloy is not distinct from j.alloy) desc, x.cursor_at, x.machine_name, x.shift loop
      select * into r from public.press_recipe_revisions x where x.company_id = p_company and x.profile_id = j.profile_id
        and x.machine_id = w.machine_id and x.status = 'approved';
      v_change := w.last_die is not null and w.last_die is distinct from j.die_id;
      v_rate := coalesce(60 / r.standard_kg_per_hour, extract(epoch from (w.ends_at - w.starts_at)) / 60 / w.capacity_kg);
      v_allow := coalesce(r.die_change_minutes,case when v_change then w.allowance else 0 end);
      v_start := w.cursor_at;
      if r.id is not null then
        v_start := greatest(v_start,now());
        if v_billet.alloy is null or v_billet.diameter is null then continue; end if;
        select coalesce(sum(private.fs_press_job_billet_need(p_company,pj,v_billet.alloy,v_billet.diameter,l.capacity_kg,rr.standard_recovery_percent)),0)
          into v_draft_need from public.press_plan_draft_lines l
          join public.production_jobs pj on pj.id = l.production_job_id and pj.company_id = p_company
          cross join lateral private.fs_press_billet_spec(p_company,pj.profile_id,pj.die_id,pj.order_id) lb
          join public.press_recipe_revisions rr on rr.company_id = p_company and rr.profile_id = pj.profile_id and rr.machine_id = l.machine_id and rr.status = 'approved'
          where l.draft_id = v_draft and lb.alloy = v_billet.alloy and abs((lb.diameter-v_billet.diameter)*25.4) <= 1;
        v_avail := private.fs_press_uncommitted_billet(p_company,v_billet.alloy,v_billet.diameter,j.id) - v_draft_need;
      end if;
      -- Skip past planned maintenance and the same die running on another press.
      loop
        select b.ends_at into v_block from public.factory_maintenance_blocks b where b.company_id = p_company and b.machine_id = w.machine_id and b.status = 'planned'
          and b.starts_at < w.ends_at and b.ends_at > v_start and b.starts_at < v_start + make_interval(mins => greatest(1, ceil(least(v_remaining, w.capacity_kg - w.used_kg) * v_rate + v_allow)::integer))
          order by b.ends_at desc limit 1;
        exit when v_block is null;
        v_start := v_block.ends_at;
      end loop;
      v_minutes := floor(extract(epoch from (w.ends_at - v_start)) / 60) - v_allow;
      v_kg := trunc(least(v_remaining, w.capacity_kg - w.used_kg, greatest(v_minutes, 0) / v_rate), 3);
      if v_kg < least(v_remaining, 100) then continue; end if;
      if r.id is not null and private.fs_press_job_billet_need(p_company,v_job,v_billet.alloy,v_billet.diameter,v_kg,r.standard_recovery_percent) > v_avail + 0.001 then continue; end if;
      v_end := v_start + make_interval(mins => greatest(1, ceil(v_kg * v_rate + v_allow)::integer));
      if v_end > w.ends_at then continue; end if;
      if exists (select 1 from public.die_availability_windows dw where dw.company_id = p_company and dw.die_id = j.die_id
        and dw.status = 'open' and dw.starts_on <= ((v_end - interval '1 microsecond') at time zone 'Asia/Kolkata')::date
        and (dw.expected_return is null or dw.expected_return > (v_start at time zone 'Asia/Kolkata')::date)) then continue; end if;
      if exists (select 1 from public.production_plan_slots s join public.production_jobs j2 on j2.id = s.production_job_id
          where s.company_id = p_company and j2.die_id = j.die_id and s.machine_id <> w.machine_id and s.status in ('draft', 'scheduled', 'released')
            and s.planned_start_at < v_end and s.planned_end_at > v_start)
        or exists (select 1 from public.press_plan_draft_lines l join public.production_jobs j2 on j2.id = l.production_job_id
          where l.draft_id = v_draft and j2.die_id = j.die_id and l.machine_id <> w.machine_id and l.planned_start_at < v_end and l.planned_end_at > v_start) then continue; end if;
      v_best := w; v_found := true; exit;
    end loop;
    if not v_found then
      insert into public.press_plan_unscheduled(company_id, draft_id, production_job_id, reasons)
        values (p_company, v_draft, j.id, jsonb_build_array('No compatible press has enough free capacity on ' || to_char(p_day, 'Dy DD Mon') || ' outside maintenance with the required die and billet.'));
      v_skipped := v_skipped + 1; continue;
    end if;
    v_reasons := jsonb_build_array(case when j.due is null then 'No promise date recorded.' else 'Due ' || to_char(j.due, 'DD Mon') || ' (' || j.priority || ').' end,
      'Die ' || j.die_number || ' available; billets ' || coalesce(j.billet_allocation_status, 'not tracked') || '.',
      case when v_best.same_die then 'Same die as the previous job on ' || v_best.machine_name || ': no die change.'
        when v_best.last_die is null then 'First job in this shift on ' || v_best.machine_name || '.'
        else 'Die change on ' || v_best.machine_name || ' (' || v_best.allowance || ' min allowance).' end);
    if r.id is not null then v_reasons := v_reasons || to_jsonb(('Recipe revision ' || r.revision || ': ' ||
      trim_scale(r.standard_kg_per_hour) || ' kg/hour and ' || r.die_change_minutes || ' min setup reserved.')::text); end if;
    if v_best.same_alloy and j.alloy is not null then v_reasons := v_reasons || to_jsonb(('Grouped with ' || j.alloy || coalesce(' ' || j.temper, '') || ' run.')::text); end if;
    if v_kg < v_remaining then v_reasons := v_reasons || to_jsonb(('Partial: ' || v_kg || ' of ' || v_remaining || ' kg fits this shift.')::text); end if;
    insert into public.press_plan_draft_lines(company_id, draft_id, production_job_id, machine_id, shift, planned_start_at, planned_end_at, capacity_kg, sequence_number, reasons, origin)
      values (p_company, v_draft, j.id, v_best.machine_id, v_best.shift, v_start, v_end, v_kg, v_best.seq + 1, v_reasons, 'system');
    update pg_temp.ap6_windows set used_kg = used_kg + v_kg, cursor_at = v_end, last_die = j.die_id, last_alloy = j.alloy, seq = seq + 1
      where machine_id = v_best.machine_id and shift = v_best.shift and starts_at = v_best.starts_at;
    v_placed := v_placed + 1;
  end loop;
  update public.press_plan_drafts set basis = basis || jsonb_build_object('placed', v_placed, 'unscheduled', v_skipped) where id = v_draft;
  return v_draft;
end;
$$;
revoke all on function private.ap6_plan_build(uuid, date, uuid, uuid) from public, anon, authenticated;

-- Weekly material planning reuses the same stock scope and scheduled job identity as the press board.
create or replace function private.fs4_mrp_demand(p_company uuid)
returns table(alloy text, diameter numeric, week_start date, kg numeric, firm boolean, reference text, href text, billet_kg numeric)
language sql stable security definer set search_path = public, private as $$
  with today as (select private.ap8_week(private.ist_today()) w0)
  select b.alloy, b.diameter,
    greatest(private.ap8_week(coalesce(s.need_day, j.planned_date, private.ist_today())), (select w0 from today)),
    case when inp.kg is not null then greatest(inp.kg - coalesce(al.kg, 0), 0) end, true, coalesce(j.job_number, 'Job'), '/production/' || j.id, r.billet_weight_kg
  from public.production_jobs j join public.aluminium_profiles p on p.id = j.profile_id
  left join lateral (select min((x.planned_start_at at time zone 'Asia/Kolkata')::date) need_day from public.production_plan_slots x
    where x.company_id = p_company and x.production_job_id = j.id and x.status in ('scheduled', 'released')) s on true
  left join lateral (select x.* from public.order_billet_requirements x where x.company_id = p_company and x.order_id = j.order_id and x.profile_id = j.profile_id
    and x.status <> 'cancelled' order by x.id limit 1) r on true
  cross join lateral private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,j.order_id) b
  left join public.press_recipe_revisions recipe on recipe.company_id = p_company and recipe.profile_id = j.profile_id
    and recipe.machine_id = coalesce((select ps.machine_id from public.production_plan_slots ps where ps.company_id = p_company
      and ps.production_job_id = j.id and ps.status in ('scheduled','released') order by ps.planned_start_at limit 1),j.machine_id) and recipe.status = 'approved'
  cross join lateral (select case when b.prep_conflict then null when j.input_billet_weight > 0 then j.input_billet_weight
    when j.planned_quantity_kg > 0 and coalesce(recipe.standard_recovery_percent,r.extrusion_efficiency_percent,j.extrusion_efficiency_percent) > 0
    then round(j.planned_quantity_kg / (coalesce(recipe.standard_recovery_percent,r.extrusion_efficiency_percent,j.extrusion_efficiency_percent) / 100), 3) end kg) inp
  left join lateral (select sum(coalesce(b.measured_weight_kg, b.weight_kg)) kg from public.foundry_billets b where b.company_id = p_company
    and b.production_job_id = j.id and b.status in ('allocated', 'issued', 'consumed')
    and upper(btrim(b.alloy)) = upper(coalesce(r.alloy,p.alloy))
    and abs(b.billet_diameter_mm - coalesce(r.billet_diameter_inch,p.billet_diameter_required_inch) * 25.4) <= 1) al on true
  where j.company_id = p_company and j.status in ('planned', 'ready', 'on_hold', 'in_progress')
  union all
  select upper(coalesce(r.alloy, p.alloy)), coalesce(r.billet_diameter_inch, p.billet_diameter_required_inch),
    greatest(private.ap8_week(coalesce(l.effective_date, private.ist_today()) - 7), (select w0 from today)),
    case when r.extrusion_efficiency_percent > 0 then round(greatest(coalesce(l.ordered_kg, 0) - coalesce(l.produced_kg, 0) - coalesce(l.from_stock_kg, 0) - coalesce(l.planned_open_kg, 0), 0)
      / (r.extrusion_efficiency_percent / 100), 3) end, false, l.order_number, '/orders/' || l.order_id, r.billet_weight_kg
  from private.order_line_requirements(p_company, null) l join public.order_items oi on oi.id = l.order_item_id
  join public.aluminium_profiles p on p.id = oi.profile_id
  left join lateral (select x.* from public.order_billet_requirements x where x.company_id = p_company and x.order_id = l.order_id and x.profile_id = oi.profile_id
    and x.status <> 'cancelled' order by x.id limit 1) r on true
  where not l.order_closed and l.ordered_kg is not null
    and coalesce(l.ordered_kg, 0) - coalesce(l.produced_kg, 0) - coalesce(l.from_stock_kg, 0) - coalesce(l.planned_open_kg, 0) > 0.0005
$$;
revoke all on function private.fs4_mrp_demand(uuid) from public, anon, authenticated;

create or replace function private.fs4_mrp(p_company uuid, p_weeks integer)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_w0 date := private.ap8_week(private.ist_today()); v_billet jsonb; v_unknown jsonb; v_cons jsonb; v_dies jsonb; v_lines jsonb;
begin
  with d as materialized (select * from private.fs4_mrp_demand(p_company) where week_start < v_w0 + p_weeks * 7),
  g as (select alloy, diameter, min(billet_kg) filter (where billet_kg > 0) billet_kg from d where alloy is not null and diameter is not null and kg is not null group by alloy, diameter),
  wk as (select v_w0 + n * 7 w from generate_series(0, p_weeks - 1) n),
  grid as (
    select g.alloy, g.diameter, g.billet_kg, wk.w,
      coalesce((select sum(x.kg) from d x where x.alloy = g.alloy and x.diameter = g.diameter and x.week_start = wk.w and x.firm and x.kg is not null), 0) firm_kg,
      coalesce((select sum(x.kg) from d x where x.alloy = g.alloy and x.diameter = g.diameter and x.week_start = wk.w and not x.firm and x.kg is not null), 0) uncertain_kg,
      coalesce((select sum(greatest(l.ordered_quantity - coalesce((select sum(rl.received_quantity) from public.purchase_receipt_lines rl where rl.company_id = p_company and rl.purchase_order_line_id = l.id), 0), 0))
        from public.procurement_supply_links sl join public.purchase_order_lines l on l.id = sl.purchase_order_line_id and l.company_id = p_company
        join public.purchase_orders po on po.id = l.purchase_order_id and po.company_id = p_company
        join public.supplier_commitments sc on sc.purchase_order_id = po.id and sc.company_id = p_company
        where sl.company_id = p_company and upper(btrim(sl.alloy)) = g.alloy and sl.diameter_inch = g.diameter and po.status = 'open' and l.unit = 'kg'
          and greatest(private.ap8_week(sc.current_date_promised), v_w0) = wk.w), 0)
      + coalesce((select sum(coalesce(b.total_billet_weight_density_kg, b.total_billet_weight_kg)) from public.foundry_batches b where b.company_id = p_company
          and b.status in ('planned', 'melting') and greatest(private.ap8_week(b.production_date), v_w0) = wk.w and upper(btrim(b.alloy)) = g.alloy
          and abs(b.billet_diameter_mm - g.diameter * 25.4) <= 1), 0) incoming_kg,
      private.fs_press_billet_free(p_company,g.alloy,g.diameter) free_kg
    from g cross join wk
  ),
  run as (select *, sum(firm_kg) over w cf, sum(uncertain_kg) over w cu, sum(incoming_kg) over w ci from grid window w as (partition by alloy, diameter order by w)),
  agg as (
    select alloy, diameter, max(billet_kg) billet_kg, max(free_kg) free_kg,
      jsonb_agg(jsonb_build_object('week_start', w, 'firm_kg', round(firm_kg, 1), 'uncertain_kg', round(uncertain_kg, 1), 'incoming_kg', round(incoming_kg, 1),
        'firm_shortfall_kg', round(greatest(cf - free_kg - ci, 0), 1), 'total_shortfall_kg', round(greatest(cf + cu - free_kg - ci, 0), 1)) order by w) weeks,
      max(greatest(cf - free_kg - ci, 0)) firm_peak, max(greatest(cf + cu - free_kg - ci, 0)) total_peak,
      min(w) filter (where cf > free_kg + ci) firm_need_by, min(w) filter (where cf + cu > free_kg + ci) need_by
    from run group by alloy, diameter
  )
  select coalesce(jsonb_agg(jsonb_build_object('line_key', 'billet:' || a.alloy || ':' || a.diameter, 'alloy', a.alloy, 'diameter_inch', a.diameter, 'free_kg', round(a.free_kg, 1),
      'weeks', a.weeks, 'firm_shortfall_kg', round(a.firm_peak, 1), 'total_shortfall_kg', round(a.total_peak, 1), 'need_by', a.need_by, 'firm_need_by', a.firm_need_by,
      'suggest_kg', case when a.total_peak > 0.0005 then round(a.total_peak, 1) end,
      'suggest_billets', case when a.total_peak > 0.0005 and a.billet_kg > 0 then ceil(a.total_peak / a.billet_kg) end,
      'action', case when a.total_peak <= 0.0005 then 'none'
        when exists (select 1 from public.foundry_batches b where b.company_id = p_company and upper(btrim(b.alloy)) = a.alloy and abs(b.billet_diameter_mm - a.diameter * 25.4) <= 1
          and b.production_date >= private.ist_today() - 180) then 'cast' else 'buy' end,
      'action_basis', case when exists (select 1 from public.foundry_batches b where b.company_id = p_company and upper(btrim(b.alloy)) = a.alloy and abs(b.billet_diameter_mm - a.diameter * 25.4) <= 1
          and b.production_date >= private.ist_today() - 180) then 'This alloy and diameter was cast in-house in the last 180 days' else 'Not cast in-house in the last 180 days' end,
      'drivers', coalesce((select jsonb_agg(jsonb_build_object('reference', x.reference, 'href', x.href, 'week_start', x.week_start, 'kg', round(x.kg, 1), 'firm', x.firm) order by x.week_start, x.kg desc)
        from (select * from d y where y.alloy = a.alloy and y.diameter = a.diameter and y.kg > 0 and y.week_start < v_w0 + p_weeks * 7 order by y.week_start, y.kg desc limit 25) x), '[]'))
      order by a.need_by nulls last, a.alloy, a.diameter), '[]') into v_billet from agg a;

  select coalesce(jsonb_agg(jsonb_build_object('reference', x.reference, 'href', x.href, 'firm', x.firm,
      'missing', concat_ws(', ', case when x.alloy is null then 'alloy' end, case when x.diameter is null then 'billet diameter' end, case when x.kg is null then 'billet input or recorded recovery' end))
      order by x.firm desc, x.reference), '[]') into v_unknown
    from (select * from private.fs4_mrp_demand(p_company) where (alloy is null or diameter is null or kg is null) limit 50) x;

  -- Packaging and consumables at or below their reorder point: the approved reorder quantity when one exists (AP-033), else back up to the reorder level.
  select coalesce(jsonb_agg(jsonb_build_object('line_key', i.line_prefix || ':' || i.id, 'item_id', i.id, 'item_code', i.item_code, 'item_name', i.item_name, 'category', i.item_category, 'unit', i.unit,
      'current_stock', i.current_stock, 'reorder_point', coalesce(rp.approved_min, i.reorder_level),
      'suggest_quantity', round(coalesce(rp.approved_qty, coalesce(rp.approved_min, i.reorder_level) - i.current_stock), 3),
      'basis', case when rp.approved_qty is not null then 'Approved reorder quantity' else 'Back up to the reorder level' end) order by i.item_category, i.item_name), '[]')
    into v_cons
  from (
    select a.id,a.item_code,a.item_name,a.item_category,a.unit,a.current_stock,a.reorder_level,'item' line_prefix,'inventory_items' source_table
    from public.inventory_items a where a.company_id = p_company and coalesce(a.is_active,true)
      and not exists(select 1 from public.packaging_materials p where p.company_id = p_company and p.is_active and lower(p.material_code) = lower(a.item_code))
    union all
    select a.id,a.material_code,a.material_name,'packaging',a.unit,a.current_stock,a.reorder_level,'packaging','packaging_materials'
    from public.packaging_materials a where a.company_id = p_company and a.is_active
  ) i left join public.reorder_policies rp on rp.company_id = p_company and rp.source_table = i.source_table and rp.source_id = i.id
  where coalesce(rp.approved_min, i.reorder_level) > 0 and i.current_stock <= coalesce(rp.approved_min, i.reorder_level)
    and coalesce(rp.approved_qty, coalesce(rp.approved_min, i.reorder_level) - i.current_stock) > 0;

  select coalesce(jsonb_agg(jsonb_build_object('line_key', 'die:' || x.die_id, 'die_id', x.die_id, 'die_number', x.die_number, 'profile_code', x.profile_code, 'maker', x.maker,
      'remaining_kg', x.remaining_kg, 'open_demand_kg', x.open_demand_kg, 'lead_days', x.lead_days, 'reason', x.replace_reason) order by x.weeks_left nulls last), '[]')
    into v_dies from private.fs4_die_life(p_company, null) x where x.replace_flag;

  v_lines := (select coalesce(jsonb_agg(l order by l ->> 'line_key'), '[]') from (
    select jsonb_build_object('line_key', b ->> 'line_key', 'kind', 'billet', 'action', b ->> 'action', 'label', (b ->> 'alloy') || ' billet ' || (b ->> 'diameter_inch') || '"',
      'quantity', b -> 'suggest_kg', 'unit', 'kg', 'need_by', b -> 'need_by') l from jsonb_array_elements(v_billet) b where b ->> 'action' <> 'none'
    union all select jsonb_build_object('line_key', x ->> 'line_key', 'kind', 'consumable', 'action', 'buy', 'label', x ->> 'item_name', 'quantity', x -> 'suggest_quantity', 'unit', x -> 'unit') from jsonb_array_elements(v_cons) x
    union all select jsonb_build_object('line_key', x ->> 'line_key', 'kind', 'die', 'action', 'buy', 'label', 'Replacement die for ' || coalesce(x ->> 'profile_code', x ->> 'die_number'), 'quantity', 1, 'unit', 'die') from jsonb_array_elements(v_dies) x
  ) z);

  return jsonb_build_object('week_start', v_w0, 'weeks', p_weeks, 'billet', v_billet, 'unknown', v_unknown, 'consumables', v_cons, 'dies', v_dies, 'lines', v_lines,
    'fingerprint', md5(v_lines::text),
    'basis', 'Billet demand from live jobs and uncovered orders, net of free stock, dated purchase lines and planned casts. Packaging and consumables at or below their reorder point. Dies with remaining life below demand and lead time.');
end;
$$;
revoke all on function private.fs4_mrp(uuid, integer) from public, anon, authenticated;

-- Keep the existing RPC field name for consumers. Its weight is now confirmed delivered weight.
create or replace function private.fs4_otif_lines(p_company uuid, p_from date, p_to date)
returns table(order_item_id uuid, order_id uuid, order_number text, customer_id uuid, customer_name text, salesperson_id uuid, salesperson text,
  profile_id uuid, profile_code text, ordered_kg numeric, dispatched_kg numeric, first_promised_date date, first_promise_source text, current_promise date,
  changes integer, complete_on date, outcome text, cause text)
language sql stable security definer set search_path = public, private as $$
  with tol as (select private.fs4_otif_tolerance(p_company) pct),
  lines as (
    select fp.order_item_id, fp.order_id, fp.first_promised_date, fp.source, o.order_number, o.customer_id, o.created_by,
      oi.profile_id, coalesce(s.required_date, o.expected_dispatch_date) current_promise,
      coalesce(nullif(oi.quantity_kg,0), case when (select count(*) from public.order_items x where x.order_id = o.id) = 1 then o.production_quantity_kg end) ordered_kg
    from public.order_line_first_promises fp
    join public.orders o on o.id = fp.order_id and o.company_id = p_company
    join public.order_items oi on oi.id = fp.order_item_id
    left join public.order_line_schedules s on s.order_item_id = fp.order_item_id
    where fp.company_id = p_company and fp.first_promised_date between p_from and least(p_to, private.ist_today())
      and o.deleted_at is null and coalesce(o.current_stage, '') not in ('cancelled')
  ),
  confirmed as (
    select l.order_item_id, d.id dispatch_id, d.delivered_at, sum(pl.net_weight_kg) kg
    from lines l join public.packing_list_items pl on pl.company_id = p_company and pl.order_item_id = l.order_item_id
    join public.dispatches d on d.id = pl.dispatch_id and d.company_id = p_company and d.order_id = l.order_id
    where d.delivery_status = 'delivered' and d.delivered_at is not null and nullif(btrim(d.proof_of_delivery_url),'') is not null
      and d.delivered_at <= now()
    group by l.order_item_id, d.id, d.delivered_at
  ), delivered as (
    select *, sum(kg) over (partition by order_item_id order by delivered_at, dispatch_id) cum_kg from confirmed
  )
  select l.order_item_id, l.order_id, l.order_number, l.customer_id, coalesce(nullif(btrim(cu.company_name), ''), cu.customer_name),
    l.created_by, coalesce(u.full_name, 'Not recorded'), l.profile_id, p.profile_code, l.ordered_kg,
    coalesce((select max(x.cum_kg) from delivered x where x.order_item_id = l.order_item_id), 0),
    l.first_promised_date, l.source, l.current_promise,
    (select count(*)::integer from public.order_promise_changes c where c.company_id = p_company and c.order_item_id = l.order_item_id),
    done.complete_on,
    case when l.ordered_kg is null or l.ordered_kg <= 0 then 'quantity_missing'
      when done.complete_on is null then 'open_late'
      when done.complete_on <= l.first_promised_date then 'otif'
      else 'late' end,
    coalesce(
      (select c.cause from public.order_line_delay_causes c where c.company_id = p_company and c.order_item_id = l.order_item_id order by c.recorded_at desc, c.id desc limit 1),
      (select c.cause from public.order_promise_changes c where c.company_id = p_company and c.order_item_id = l.order_item_id and c.cause <> 'not_recorded' order by c.changed_at desc, c.id desc limit 1),
      'not_recorded')
  from lines l
  join public.customers cu on cu.id = l.customer_id
  left join public.app_users u on u.id = l.created_by
  left join public.aluminium_profiles p on p.id = l.profile_id
  left join lateral (select (min(x.delivered_at) at time zone 'Asia/Kolkata')::date complete_on from delivered x
    where x.order_item_id = l.order_item_id and l.ordered_kg > 0 and x.cum_kg >= l.ordered_kg * (1 - (select pct from tol) / 100) - 0.001) done on true
$$;
revoke all on function private.fs4_otif_lines(uuid, date, date) from public, anon, authenticated;

create or replace function private.fs4_otif_summary(p_company uuid, p_from date, p_to date)
returns jsonb language sql stable security definer set search_path = public, private as $$
  with l as (select * from private.fs4_otif_lines(p_company, p_from, p_to) where outcome <> 'quantity_missing'),
  grp as (
    select 'customer' dim, customer_id::text k, customer_name label, outcome, cause from l
    union all select 'salesperson', coalesce(salesperson_id::text, 'none'), salesperson, outcome, cause from l
    union all select 'profile', coalesce(profile_id::text, 'none'), coalesce(profile_code, 'No profile'), outcome, cause from l
    union all select 'cause', cause, cause, outcome, cause from l where outcome <> 'otif'
  ),
  agg as (select dim, k, max(label) label, count(*) due, count(*) filter (where outcome = 'otif') otif from grp group by dim, k)
  select jsonb_build_object('from', p_from, 'to', least(p_to, private.ist_today()), 'tolerance_percent', private.fs4_otif_tolerance(p_company),
    'due', (select count(*) from l), 'otif', (select count(*) from l where outcome = 'otif'),
    'late', (select count(*) from l where outcome = 'late'), 'open_late', (select count(*) from l where outcome = 'open_late'),
    'quantity_missing', (select count(*) from private.fs4_otif_lines(p_company, p_from, p_to) where outcome = 'quantity_missing'),
    'otif_percent', (select case when count(*) > 0 then round(count(*) filter (where outcome = 'otif') * 100.0 / count(*), 1) end from l),
    'reconstructed_first_promises', (select count(*) from l where first_promise_source <> 'captured'),
    'by', coalesce((select jsonb_object_agg(dim, rows) from (select dim, jsonb_agg(jsonb_build_object('key', k, 'label', label, 'due', due, 'otif', otif,
        'otif_percent', round(otif * 100.0 / nullif(due, 0), 1)) order by due desc, label) rows from agg group by dim) z), '{}'),
    'basis', 'Lines whose first promised date fell due in the period. On time in full: confirmed delivered kg reached ordered kg less the in-full tolerance on or before the first promise. Later promise changes never move the target.')
$$;
revoke all on function private.fs4_otif_summary(uuid, date, date) from public, anon, authenticated;

commit;
