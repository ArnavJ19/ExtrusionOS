-- PR #18 review fixes (Codex review of afc000a / 55facb1). Redefines two functions; nothing is dropped.
-- 1. FS-12: an energy share that has kWh but no rate leaves the job's energy cost unknown (the job is not complete).
-- 2. FS-12: a job with several finishing jobs is costed only when every finishing job has a bill or a standard rate.
-- 3. FS-48: a WhatsApp approval button finds its request on any approval-inbox page, not only the first ten.
-- 4. FS-48: customer messages are re-checked against current consent when claimed, so STOP also stops queued messages.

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
      e.cost e_cost, e.kwh e_kwh, e.bases e_bases, e.days e_days, coalesce(e.unpriced, 0) e_unpriced,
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
    left join lateral (select sum(ea.cost) cost, sum(ea.kwh) kwh, array_agg(distinct ea.basis) bases, array_agg(distinct ea.on_day) days, count(*) filter (where ea.cost is null)::integer unpriced from ea where ea.job_id = j.id) e on true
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
      case when base.fin_jobs > 0 and base.fin_uncosted = 0 then base.fin_cost when base.fin_jobs > 0 then null when base.finishing_type is null or lower(base.finishing_type) in ('mill', 'mill_finish', 'none', 'not_required') then 0::numeric end fin,
      case when base.fin_jobs > 0 and base.fin_uncosted > 0 then null when base.fin_jobs > 0 then case when base.fin_billed = base.fin_jobs then 'vendor bill' when base.fin_standard = base.fin_jobs then 'standard finishing rate' else 'vendor bill + standard finishing rate' end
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
    case when c.energy_gap_days = 0 and c.e_unpriced = 0 then round(coalesce(c.e_cost, 0), 2) end, round(c.e_kwh, 3),
    case when c.energy_gap_days = 0 and c.e_unpriced = 0 then array_to_string(array(select replace(x, '_', ' ') from unnest(c.e_bases) x order by 1), ' + ') end,
    c.die_c, c.die_b, c.fin, c.fin_b, c.pack, c.pack_b,
    c.fr_c, case when c.fr_c is not null then 'order freight shared by kg' end,
    c.oth_c, c.credit,
    round(coalesce(c.metal, 0) + coalesce(c.conv, 0) + coalesce(case when c.energy_gap_days = 0 and c.e_unpriced = 0 then c.e_cost end, 0) + coalesce(c.die_c, 0) + coalesce(c.fin, 0)
      + coalesce(c.pack, 0) + coalesce(c.fr_c, 0) + c.oth_c - c.credit, 2),
    array_remove(array[
      case when c.in_kg is null then 'billet input not recorded' when c.metal is null then 'no billet cost (lot price or approved billet rate)' end,
      case when c.conv is null then 'no press rate or approved conversion rate' end,
      case when c.energy_gap_days > 0 then 'no energy share for ' || c.energy_gap_days || ' press day(s): reading or press time missing' end,
      case when c.energy_gap_days = 0 and c.e_unpriced > 0 then 'no electricity rate for ' || c.e_unpriced || ' energy share(s)' end,
      case when c.die_id is null then 'no die on the job' when c.die_c is null then 'die cost or rated life missing' end,
      case when c.fin is null and c.fin_jobs > 0 then c.fin_uncosted || ' finishing job(s) without vendor bill or finishing rate' when c.fin is null then 'finishing not recorded' end,
      case when c.pack is null and c.pack_moves > 0 then 'packing material without a purchase rate' when c.pack is null then 'packing not recorded' end,
      case when c.dispatches > 0 and c.undecided > 0 then 'freight not decided on ' || c.undecided || ' dispatch(es)' end], null),
    array_remove(array[case when coalesce(c.dispatches, 0) = 0 then 'not dispatched yet: freight follows' end,
      case when coalesce(c.invoices, 0) = 0 then 'not invoiced yet' end], null),
    c.in_kg is not null and c.metal is not null and c.conv is not null and c.energy_gap_days = 0 and c.e_unpriced = 0 and c.die_c is not null and c.fin is not null and c.pack is not null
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

create or replace function public.fs_comms_worker(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  v_page integer;
  p jsonb := coalesce(p_payload, '{}'::jsonb); v_limit integer; v_rows jsonb; v_id uuid; v_company uuid; v_phone text; v_customer uuid; v_user uuid; v_kind text; v_body text; v_button text;
  v_out uuid; v_inbound uuid; v_token public.whatsapp_action_tokens%rowtype; v_prev jsonb; v_list jsonb; v_row jsonb; v_decision text; v_result jsonb; v_handled text; v_status text;
  r public.report_schedule_runs%rowtype; s public.report_schedules%rowtype; v_channels text[]; v_found_company uuid;
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' and coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'role', '') <> 'service_role' then
    raise exception 'Not permitted' using errcode = '42501';
  end if;
  v_limit := greatest(1, least(coalesce(nullif(p ->> 'limit', '')::integer, 50), 200));
  -- Only the channels this server can send right now are claimed; the rest stay queued (nothing is burnt as failed
  -- because a provider is not configured yet).
  v_channels := coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(p -> 'channels') = 'array' then p -> 'channels' end)), array['email', 'push', 'whatsapp']);

  if p_command = 'tick' then
    return private.fs_comms_tick();

  elsif p_command = 'claim' then
    -- A customer who replied STOP, or whose consent staff withdrew, gets nothing more: queued customer messages
    -- (and retries) are closed before anything is leased.
    update public.outbound_messages x set status = 'failed', failed_reason = 'Not sent: customer has withdrawn WhatsApp consent', lease_until = null
      where x.status = 'queued' and x.channel = 'whatsapp' and x.message_type is not null and x.customer_id is not null and x.recipient_user_id is null
        and not exists (select 1 from public.customer_whatsapp_consents w where w.customer_id = x.customer_id and w.company_id = x.company_id and w.opted_in);
    -- Leases due work for five minutes and returns what the server needs to send it.
    with d as (
      update public.notification_deliveries x set state = 'sending', lease_until = now() + interval '5 minutes', attempts = x.attempts + 1
      where x.id in (select y.id from public.notification_deliveries y where y.state = 'queued' and y.channel in ('push', 'email', 'whatsapp') and y.channel = any(v_channels) and y.next_attempt_at <= now()
        order by y.next_attempt_at limit v_limit for update skip locked)
      returning x.*)
    select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'channel', d.channel, 'attempts', d.attempts, 'title', n.title, 'body', n.body, 'link', n.action_link, 'urgency', n.urgency,
        'notification_id', n.id, 'email', nullif(btrim(u.email), ''), 'name', u.full_name,
        'phone', coalesce(private.fs_phone(pr.whatsapp_phone), private.fs_phone(u.phone)),
        'template', (select jsonb_build_object('name', w.template_name, 'language', w.language, 'approved', w.approval_status = 'approved', 'enabled', m.is_enabled)
          from public.whatsapp_message_types m left join public.whatsapp_templates w on w.id = m.template_id where m.company_id = d.company_id and m.message_type = 'staff_alert'),
        'push', coalesce((select jsonb_agg(jsonb_build_object('endpoint', s2.endpoint, 'p256dh', s2.p256dh, 'auth', s2.auth)) from public.web_push_subscriptions s2 where s2.user_id = d.user_id and s2.disabled_at is null), '[]'))), '[]')
      into v_rows from d join public.notifications n on n.id = d.notification_id join public.app_users u on u.id = d.user_id left join public.notification_preferences pr on pr.user_id = d.user_id;
    with o as (
      update public.outbound_messages x set status = 'sending', lease_until = now() + interval '5 minutes', attempts = x.attempts + 1
      where x.id in (select y.id from public.outbound_messages y where y.status = 'queued' and y.channel = 'whatsapp' and y.message_type is not null and 'whatsapp' = any(v_channels)
        and coalesce(y.next_attempt_at, y.created_at) <= now()
        order by coalesce(y.next_attempt_at, y.created_at) limit v_limit for update skip locked)
      returning x.*)
    select v_rows, coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'phone', o.recipient_phone, 'message_type', o.message_type, 'body', o.message_body, 'params', o.payload -> 'params',
        'buttons', o.payload -> 'buttons', 'attempts', o.attempts,
        'template', (select jsonb_build_object('name', w.template_name, 'language', w.language, 'approved', w.approval_status = 'approved') from public.whatsapp_templates w where w.id = o.template_id),
        'enabled', coalesce((select m.is_enabled from public.whatsapp_message_types m where m.company_id = o.company_id and m.message_type = o.message_type), true))), '[]')
      into v_rows, v_list from o;
    with q as (
      update public.report_schedule_runs x set state = 'sending', lease_until = now() + interval '5 minutes', attempts = x.attempts + 1
      where x.id in (select y.id from public.report_schedule_runs y join public.report_schedules z on z.id = y.schedule_id where y.state = 'queued' and z.channel = any(v_channels) order by y.created_at limit least(v_limit, 20) for update skip locked)
      returning x.*)
    select jsonb_build_object('deliveries', v_rows, 'whatsapp', v_list, 'reports', coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'schedule_id', q.schedule_id, 'name', sc.name, 'module', sc.module,
        'view_query', sc.view_query, 'channel', sc.channel, 'window', q.window_key, 'company_id', q.company_id, 'recipient_id', q.recipient_id, 'recipient_name', u.full_name,
        'email', nullif(btrim(u.email), ''), 'phone', coalesce(private.fs_phone(pr.whatsapp_phone), private.fs_phone(u.phone)), 'whatsapp_opt_in', coalesce(pr.whatsapp_opt_in, false),
        'role', u.role,
        'template', (select jsonb_build_object('name', w.template_name, 'language', w.language, 'approved', w.approval_status = 'approved', 'enabled', m.is_enabled)
          from public.whatsapp_message_types m left join public.whatsapp_templates w on w.id = m.template_id where m.company_id = q.company_id and m.message_type = 'scheduled_report'))), '[]'))
      into v_rows from q join public.report_schedules sc on sc.id = q.schedule_id join public.app_users u on u.id = q.recipient_id left join public.notification_preferences pr on pr.user_id = q.recipient_id;
    return v_rows;

  elsif p_command = 'mark_delivery' then
    perform private.ap_keys(p, array['id', 'ok', 'provider_ref', 'error', 'permanent', 'phone', 'body']);
    update public.notification_deliveries set state = case when (p ->> 'ok')::boolean then 'sent' when coalesce((p ->> 'permanent')::boolean, false) or attempts >= 5 then 'failed' else 'queued' end,
        sent_at = case when (p ->> 'ok')::boolean then clock_timestamp() end, provider_ref = left(p ->> 'provider_ref', 200), lease_until = null,
        reason = case when (p ->> 'ok')::boolean then null else left(p ->> 'error', 300) end,
        next_attempt_at = case when (p ->> 'ok')::boolean then next_attempt_at else now() + make_interval(mins => power(2, least(attempts, 6))::integer) end
      where id = (p ->> 'id')::uuid and state = 'sending' returning id, company_id, user_id, channel into v_id, v_company, v_user, v_kind;
    if v_id is null then return jsonb_build_object('updated', false); end if;
    -- Every WhatsApp message is logged with the others.
    if v_kind = 'whatsapp' and p ? 'phone' then
      insert into public.outbound_messages(company_id, channel, message_body, recipient_phone, status, message_type, recipient_user_id, provider_message_id, sent_at, failed_reason, notification_delivery_id, payload)
        values (v_company, 'whatsapp', left(coalesce(p ->> 'body', ''), 4096), p ->> 'phone', case when (p ->> 'ok')::boolean then 'sent' else 'failed' end, 'staff_alert', v_user,
          nullif(p ->> 'provider_ref', ''), case when (p ->> 'ok')::boolean then now() end, case when not (p ->> 'ok')::boolean then left(p ->> 'error', 300) end, v_id, '{}'::jsonb)
        on conflict do nothing;
    end if;
    return jsonb_build_object('updated', true);

  elsif p_command = 'mark_outbound' then
    perform private.ap_keys(p, array['id', 'ok', 'provider_ref', 'error', 'permanent', 'app_url']);
    if p ? 'app_url' and coalesce(p ->> 'app_url', '') !~ '^https?://[A-Za-z0-9.:-]{1,190}$' then raise exception 'Invalid app address'; end if;
    update public.outbound_messages set status = case when (p ->> 'ok')::boolean then 'sent' when coalesce((p ->> 'permanent')::boolean, false) or attempts >= 5 then 'failed' else 'queued' end,
        provider_message_id = coalesce(nullif(p ->> 'provider_ref', ''), provider_message_id), sent_at = case when (p ->> 'ok')::boolean then clock_timestamp() end, lease_until = null,
        failed_reason = case when (p ->> 'ok')::boolean then null else left(p ->> 'error', 300) end,
        next_attempt_at = case when (p ->> 'ok')::boolean then null else now() + make_interval(mins => power(2, least(attempts, 6))::integer) end,
        -- One-time approval button tokens are not kept on the message once it has gone (or will never go).
        payload = case when (p ->> 'ok')::boolean or coalesce((p ->> 'permanent')::boolean, false) or attempts >= 5 then payload - 'buttons' else payload end,
        -- The log shows the link as it was sent (the database does not know the app's address; the server does).
        message_body = case when p ? 'app_url' then replace(message_body, '{{app_url}}', p ->> 'app_url') else message_body end
      where id = (p ->> 'id')::uuid and status = 'sending' returning id into v_id;
    return jsonb_build_object('updated', v_id is not null);

  elsif p_command = 'mark_report' then
    perform private.ap_keys(p, array['id', 'state', 'rows', 'error', 'file_path', 'phone', 'body']);
    if coalesce(p ->> 'state', '') not in ('sent', 'failed', 'skipped', 'retry') then raise exception 'Invalid state'; end if;
    update public.report_schedule_runs set state = case when p ->> 'state' = 'retry' then case when attempts >= 3 then 'failed' else 'queued' end else p ->> 'state' end,
        reason = left(p ->> 'error', 300), row_count = nullif(p ->> 'rows', '')::integer, file_path = left(p ->> 'file_path', 300), lease_until = null,
        sent_at = case when p ->> 'state' = 'sent' then clock_timestamp() end
      where id = (p ->> 'id')::uuid and state = 'sending' returning * into r;
    if r.id is not null and p ? 'phone' then
      insert into public.outbound_messages(company_id, channel, message_body, recipient_phone, status, message_type, recipient_user_id, sent_at, failed_reason, report_run_id, payload)
        values (r.company_id, 'whatsapp', left(coalesce(p ->> 'body', ''), 4096), p ->> 'phone', case when p ->> 'state' = 'sent' then 'sent' else 'failed' end, 'scheduled_report', r.recipient_id,
          case when p ->> 'state' = 'sent' then now() end, case when p ->> 'state' <> 'sent' then left(p ->> 'error', 300) end, r.id, '{}'::jsonb);
    end if;
    return jsonb_build_object('updated', r.id is not null);

  elsif p_command = 'report_rows' then
    perform private.ap_keys(p, array['run_id', 'query', 'limit']);
    select * into r from public.report_schedule_runs where id = (p ->> 'run_id')::uuid and state = 'sending';
    if r.id is null then raise exception 'Run not leased'; end if;
    select * into s from public.report_schedules where id = r.schedule_id;
    -- Permission is checked as the recipient now: a recipient whose role no longer opens the list gets nothing.
    begin
      return private.fs_report_rows_as(r.recipient_id, s.module, coalesce(p -> 'query', '{}'::jsonb), coalesce(nullif(p ->> 'limit', '')::integer, 2000));
    exception when sqlstate '42501' then
      return jsonb_build_object('denied', true, 'reason', 'The recipient cannot open this list with their current role');
    end;

  elsif p_command = 'push_gone' then
    perform private.ap_keys(p, array['endpoint']);
    update public.web_push_subscriptions set disabled_at = now(), failure_count = failure_count + 1 where endpoint = p ->> 'endpoint';
    return jsonb_build_object('disabled', true);

  elsif p_command = 'push_ok' then
    perform private.ap_keys(p, array['endpoint']);
    update public.web_push_subscriptions set last_success_at = now(), failure_count = 0 where endpoint = p ->> 'endpoint';
    return jsonb_build_object('ok', true);

  elsif p_command = 'wa_status' then
    perform private.ap_keys(p, array['provider_message_id', 'status', 'at', 'error']);
    v_status := p ->> 'status';
    if v_status not in ('sent', 'delivered', 'read', 'failed') then return jsonb_build_object('updated', false); end if;
    update public.outbound_messages set provider_status = v_status,
        status = case when v_status = 'failed' then 'failed' when status in ('read') then status when v_status = 'read' then 'read' when v_status = 'delivered' and status <> 'read' then 'delivered' else status end,
        delivered_at = case when v_status in ('delivered', 'read') then coalesce(delivered_at, (p ->> 'at')::timestamptz, now()) else delivered_at end,
        read_at = case when v_status = 'read' then coalesce((p ->> 'at')::timestamptz, now()) else read_at end,
        failed_reason = case when v_status = 'failed' then left(coalesce(p ->> 'error', 'Provider reported a failure'), 300) else failed_reason end
      where provider_message_id = p ->> 'provider_message_id' and channel = 'whatsapp' returning id into v_id;
    return jsonb_build_object('updated', v_id is not null);

  elsif p_command = 'wa_inbound' then
    perform private.ap_keys(p, array['provider_message_id', 'from', 'kind', 'body', 'button_payload', 'context_id', 'at']);
    v_phone := private.fs_phone(p ->> 'from');
    if v_phone is null or coalesce(p ->> 'provider_message_id', '') = '' then raise exception 'Invalid inbound message'; end if;
    if exists (select 1 from public.whatsapp_inbound_messages where provider_message_id = p ->> 'provider_message_id') then return jsonb_build_object('replayed', true); end if;
    -- A reply to one of our messages belongs to that message's company. (SELECT INTO with no row sets its targets to
    -- null, so each lookup has its own company variable and only a found row may set the company.)
    select o.id, o.company_id into v_out, v_company from public.outbound_messages o where o.provider_message_id = nullif(p ->> 'context_id', '') limit 1;
    -- The number decides who wrote: a customer (consent number or record number) or an employee.
    select x.customer_id, x.company_id into v_customer, v_found_company from public.customer_whatsapp_consents x
      where x.phone = v_phone and (v_company is null or x.company_id = v_company) order by x.recorded_at desc limit 1;
    if v_customer is null then
      select cu.id, cu.company_id into v_customer, v_found_company from public.customers cu
        where cu.deleted_at is null and (private.fs_phone(cu.whatsapp_number) = v_phone or private.fs_phone(cu.phone) = v_phone) and (v_company is null or cu.company_id = v_company)
        order by cu.created_at limit 1;
    end if;
    if v_customer is not null then v_company := coalesce(v_company, v_found_company); end if;
    select u.id, u.company_id into v_user, v_found_company from public.app_users u left join public.notification_preferences pr on pr.user_id = u.id
      where u.is_active and u.dealer_id is null and (private.fs_phone(pr.whatsapp_phone) = v_phone or private.fs_phone(u.phone) = v_phone) and (v_company is null or u.company_id = v_company)
      order by u.created_at limit 1;
    if v_user is not null then v_company := coalesce(v_company, v_found_company); end if;
    -- An unknown number writing to the business number: ExtrusionOS runs for one company (Omalco), so it is theirs.
    if v_company is null then select id into v_company from public.companies order by created_at limit 1; end if;
    v_kind := case when p ->> 'kind' in ('text', 'button', 'interactive', 'media') then p ->> 'kind' else 'other' end;
    v_body := left(nullif(p ->> 'body', ''), 4096); v_button := left(nullif(p ->> 'button_payload', ''), 256);
    insert into public.whatsapp_inbound_messages(company_id, provider_message_id, from_phone, customer_id, app_user_id, message_kind, body, button_payload, context_message_id, outbound_message_id, received_at)
      values (v_company, p ->> 'provider_message_id', v_phone, v_customer, v_user, v_kind, v_body, v_button, nullif(p ->> 'context_id', ''), v_out, coalesce((p ->> 'at')::timestamptz, now()))
      returning id into v_inbound;
    -- STOP / START from a customer changes their consent (WhatsApp policy: opting out must be honoured at once).
    if v_customer is not null and upper(btrim(coalesce(v_body, ''))) in ('STOP', 'UNSUBSCRIBE') then
      insert into public.customer_whatsapp_consents(customer_id, company_id, opted_in, phone, source, note, recorded_at, opted_out_at)
        values (v_customer, v_company, false, v_phone, 'whatsapp_reply', 'Customer replied STOP', now(), now())
        on conflict (customer_id) do update set opted_in = false, source = 'whatsapp_reply', note = 'Customer replied STOP', recorded_at = now(), opted_out_at = now(), recorded_by = null;
      v_handled := 'opted_out';
    elsif v_customer is not null and upper(btrim(coalesce(v_body, ''))) in ('START', 'SUBSCRIBE') then
      insert into public.customer_whatsapp_consents(customer_id, company_id, opted_in, phone, source, note, recorded_at)
        values (v_customer, v_company, true, v_phone, 'whatsapp_reply', 'Customer replied START', now())
        on conflict (customer_id) do update set opted_in = true, phone = excluded.phone, source = 'whatsapp_reply', note = 'Customer replied START', recorded_at = now(), opted_out_at = null, recorded_by = null;
      v_handled := 'opted_in';
    elsif v_button like 'apv:%' then
      -- Approval by button: the token must be unused, unexpired and sent to this very number; the decision is made
      -- through the approval inbox as that approver, so their role and the request's current version are checked.
      select * into v_token from public.whatsapp_action_tokens where token_hash = encode(extensions.digest(convert_to(split_part(v_button, ':', 2), 'UTF8'), 'sha256'), 'hex') for update;
      v_decision := split_part(v_button, ':', 3);
      if v_token.token_hash is null or v_decision not in ('approve', 'reject') then v_handled := 'approval_unknown';
      elsif v_token.used_at is not null then v_handled := 'approval_already_used';
      elsif v_token.expires_at < now() then v_handled := 'approval_expired';
      elsif v_token.phone <> v_phone then v_handled := 'approval_wrong_number';
      else
        v_prev := private.fs_claims_as(v_token.user_id);
        begin
          v_page := 1; v_row := null;
          loop
            v_list := public.approval_inbox_command('inbox.list', jsonb_build_object('type', v_token.source_type, 'page', v_page));
            select x into v_row from jsonb_array_elements(coalesce(v_list -> 'rows', '[]'::jsonb)) x where x ->> 'source_id' = v_token.source_id::text;
            exit when v_row is not null or jsonb_array_length(coalesce(v_list -> 'rows', '[]'::jsonb)) < 10 or v_page >= 1000;
            v_page := v_page + 1;
          end loop;
          if v_row is null then v_handled := 'approval_not_pending';
          else
            v_result := public.approval_inbox_command('inbox.decide', jsonb_build_object('source_type', v_token.source_type, 'source_id', v_token.source_id, 'version', v_row ->> 'version',
              'decision', v_decision, 'note', case when v_decision = 'reject' then 'Rejected by button on WhatsApp' else 'Approved on WhatsApp' end, 'request_id', gen_random_uuid()));
            v_handled := 'approval_' || v_decision || 'd';
          end if;
        exception when others then
          v_handled := 'approval_refused: ' || left(sqlerrm, 120);
        end;
        perform private.fs_claims_restore(v_prev);
        update public.whatsapp_action_tokens set used_at = now(), outcome = v_handled where token_hash = v_token.token_hash;
        -- One decision closes the request for every approver who received it.
        if v_handled in ('approval_approved', 'approval_rejected') then
          update public.whatsapp_action_tokens set used_at = coalesce(used_at, now()), outcome = coalesce(outcome, 'decided_by_another')
            where company_id = v_token.company_id and source_type = v_token.source_type and source_id = v_token.source_id and used_at is null;
        end if;
      end if;
    elsif v_customer is not null then
      -- A customer reply lands on the customer record and tells the people who look after that customer.
      insert into public.notifications(company_id, recipient_role, notification_type, severity, urgency, title, body, action_link, entity_reference, condition_key)
        values (v_company, 'sales_manager', 'whatsapp_reply', 'warning', 'today', left('WhatsApp reply from ' || coalesce((select customer_name from public.customers where id = v_customer), 'a customer'), 200),
          left(coalesce(v_body, v_button, '(attachment)'), 300), '/customers/' || v_customer, 'wa-in:' || v_inbound, 'wa-in:' || v_inbound);
      v_handled := null;
    end if;
    update public.whatsapp_inbound_messages set handled = v_handled where id = v_inbound;
    return jsonb_build_object('id', v_inbound, 'customer_id', v_customer, 'app_user_id', v_user, 'handled', v_handled);
  end if;
  raise exception 'Unknown request';
end;
$$;
revoke all on function public.fs_comms_worker(text, jsonb) from public, anon, authenticated;
grant execute on function public.fs_comms_worker(text, jsonb) to service_role;
