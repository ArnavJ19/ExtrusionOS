-- Four commercial and material rules that disagreed with what the factory buys, bills and presses.
--   1. A quote line saved without a recovery costs metal at the 75% billet planning uses, not at 100%.
--   2. Payment clearance and credit exposure count the die and freight charges an invoice will carry.
--   3. A die or freight charge refunded by a full return credit note is billed again on the replacement, and an
--      invoice that carries such a charge can be issued.
--   4. Billet requirements are covered by metal weight, so short billets no longer complete an order by count.
-- Function bodies are patched on their exact installed text; no signature or grant changes, no data is removed.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

alter table public.quote_items alter column expected_recovery_percent set default 75;

-- ---------------------------------------------------------------------------------------------------------------
-- Die and freight charges
-- ---------------------------------------------------------------------------------------------------------------
-- True when an issued credit note refunded this exact invoice line. Only a full return note copies charge lines;
-- partial, weight and connected-return notes credit goods and leave the charge billed.
create function private.invoice_line_credited(p_company uuid, p_invoice uuid, p_item uuid) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists (select 1 from public.credit_notes n where n.company_id = p_company and n.invoice_id = p_invoice
    and n.status = 'issued' and n.item_snapshot @> jsonb_build_array(jsonb_build_object('id', p_item)))
$$;

-- Die and freight of every order line carried by a set of dispatches, once per line, with GST. Billed or not.
create function private.shipped_line_charges(p_company uuid, p_dispatches uuid[]) returns numeric
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(sum(round(ch.amount, 2) + round(round(ch.amount, 2) * coalesce(oi.gst_percent, qi.gst_percent,
      (select s.default_gst_percent from public.company_settings s where s.company_id = p_company), 18) / 100, 2)), 0)
  from public.order_items oi
  left join public.quote_items qi on (qi.company_id, qi.id) = (oi.company_id, oi.quote_item_id)
  cross join lateral (values (oi.die_service_charge), (oi.freight_charge)) ch(amount)
  where oi.company_id = p_company and oi.charges_billed_separately and ch.amount > 0
    and oi.id in (select p.order_item_id from public.packing_list_items p
      where p.company_id = p_company and p.dispatch_id = any(p_dispatches)
        and not exists (select 1 from private.toll_dispatch_billing t where (t.company_id, t.dispatch_id) = (p.company_id, p.dispatch_id)))
$$;

-- The part of those charges this dispatch's invoice will still add. When several unbilled dispatches carry the same
-- line, the first to leave carries its charge, so a sum over dispatches never counts it twice.
create function private.unbilled_dispatch_charges(p_company uuid, p_dispatch uuid) returns numeric
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(sum(round(ch.amount, 2) + round(round(ch.amount, 2) * coalesce(oi.gst_percent, qi.gst_percent,
      (select s.default_gst_percent from public.company_settings s where s.company_id = p_company), 18) / 100, 2)), 0)
  from public.dispatches d
  join public.order_items oi on oi.company_id = d.company_id and oi.charges_billed_separately
    and oi.id in (select p.order_item_id from public.packing_list_items p where p.company_id = p_company and p.dispatch_id = d.id)
  left join public.quote_items qi on (qi.company_id, qi.id) = (oi.company_id, oi.quote_item_id)
  cross join lateral (values (oi.die_service_charge, 'die_charge'), (oi.freight_charge, 'freight_charge')) ch(amount, kind)
  where d.company_id = p_company and d.id = p_dispatch and ch.amount > 0
    and not exists (select 1 from private.toll_dispatch_billing t where (t.company_id, t.dispatch_id) = (d.company_id, d.id))
    and not exists (select 1 from public.invoice_items other join public.invoices i on (i.company_id, i.id) = (other.company_id, other.invoice_id)
      where other.company_id = p_company and other.order_item_id = oi.id and other.line_kind = ch.kind
        and i.status <> 'cancelled' and i.deleted_at is null and not private.invoice_line_credited(p_company, i.id, other.id))
    and not exists (select 1 from public.packing_list_items p join public.dispatches x on (x.company_id, x.id) = (p.company_id, p.dispatch_id)
      where p.company_id = p_company and p.order_item_id = oi.id and x.id <> d.id
        and x.actual_dispatched_at is not null and x.delivery_status not in ('returned', 'damaged')
        and (d.actual_dispatched_at is null or (x.actual_dispatched_at, x.id) < (d.actual_dispatched_at, d.id))
        and not exists (select 1 from private.toll_dispatch_billing t where (t.company_id, t.dispatch_id) = (x.company_id, x.id))
        and not exists (select 1 from public.invoices i where i.company_id = p_company and i.dispatch_id = x.id
          and i.status <> 'cancelled' and i.deleted_at is null))
$$;

-- A refunded charge that has been billed again must not come back through a reversal of the credit note.
create function private.guard_recharged_credit_reversal() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare line record; v_invoice text;
begin
  for line in select ii.id, ii.order_item_id, ii.line_kind from public.invoice_items ii
    where ii.company_id = new.company_id and ii.invoice_id = new.invoice_id and ii.line_kind <> 'goods'
      and private.invoice_line_credited(new.company_id, new.invoice_id, ii.id)
    order by ii.order_item_id, ii.line_kind
  loop
    perform pg_advisory_xact_lock(hashtextextended('order-line-charges:' || line.order_item_id::text, 0));
    select i.invoice_number into v_invoice from public.invoice_items other
      join public.invoices i on (i.company_id, i.id) = (other.company_id, other.invoice_id)
      where other.company_id = new.company_id and other.order_item_id = line.order_item_id and other.line_kind = line.line_kind
        and other.id <> line.id and i.status <> 'cancelled' and i.deleted_at is null
        and not private.invoice_line_credited(new.company_id, i.id, other.id) limit 1;
    if found then
      raise exception 'This credit note cannot be reversed: its % is billed again on invoice %. Cancel or credit that invoice first.',
        replace(line.line_kind, '_', ' '), v_invoice using errcode = '23514';
    end if;
  end loop;
  return new;
end;
$$;
create trigger guard_recharged_credit_reversal before update of status on public.credit_notes
  for each row when (old.status = 'issued' and new.status = 'reversed') execute function private.guard_recharged_credit_reversal();

-- Value of an order not yet dispatched. Charges already carried by a dispatch are owed there, not here.
create or replace function private.ap3_order_remaining_value(p_company uuid, p_order uuid)
returns numeric language sql stable security definer set search_path = public, private as $$
  select greatest(coalesce(o.order_value, 0) - s.goods - private.shipped_line_charges(p_company, s.ids), 0)
  from public.orders o cross join lateral (
    select coalesce(sum(coalesce(private.ap3_dispatch_value(p_company, d.id), 0)), 0) goods, coalesce(array_agg(d.id), '{}') ids
    from public.dispatches d
    where d.company_id = p_company and d.order_id = o.id and d.actual_dispatched_at is not null and d.delivery_status not in ('returned', 'damaged')) s
  where o.id = p_order and o.company_id = p_company
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Billet cover by metal weight
-- ---------------------------------------------------------------------------------------------------------------
-- Metal a requirement needs (output / recovery) against the weight of the billets linked to it. billets_short is the
-- missing metal in standard billets. Rows without a weight keep the count they were given. Once the profile's
-- production is finished the count also caps the shortage: finished work never calls for another billet.
create function private.billet_requirement_cover(p_requirement uuid)
returns table(by_weight boolean, input_kg numeric, covered_kg numeric, pieces integer, billets_short integer)
language sql stable security definer set search_path = pg_catalog as $$
  select n.by_weight, n.input_kg, b.kg, b.pieces,
    case when not n.by_weight then greatest(r.billets_required - b.pieces, 0)
      when n.input_kg - b.kg <= 0.01 then 0
      when exists (select 1 from public.production_jobs j where j.company_id = r.company_id and j.order_id = r.order_id
          and j.profile_id = r.profile_id and j.status = 'completed')
        and not private.order_profile_needs_billet_allocation(r.company_id, r.order_id, r.profile_id)
        then least(ceil((n.input_kg - b.kg) / r.billet_weight_kg), greatest(ceil(n.input_kg / r.billet_weight_kg) - b.pieces, 0))::integer
      else ceil((n.input_kg - b.kg) / r.billet_weight_kg)::integer end
  from public.order_billet_requirements r
  cross join lateral (select r.required_weight_kg > 0 and r.billet_weight_kg > 0 by_weight,
    round(r.required_weight_kg * 100 / r.extrusion_efficiency_percent, 3) input_kg) n
  cross join lateral (select count(*)::integer pieces, coalesce(sum(coalesce(x.measured_weight_kg, x.weight_kg)), 0) kg
    from public.foundry_billets x where x.company_id = r.company_id and x.order_id = r.order_id and x.allocation_requirement_id = r.id
      and x.status in ('allocated', 'issued', 'consumed')) b
  where r.id = p_requirement
$$;

-- Returns billets the order can spare, oldest allocation first, while the rest still cover its metal.
create function private.release_surplus_billets(p_order uuid) returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare v_billet record; v_cover record;
begin
  for v_billet in
    select b.id, b.allocation_requirement_id requirement, coalesce(b.measured_weight_kg, b.weight_kg) kg, r.billets_required
    from public.foundry_billets b join public.order_billet_requirements r on (r.company_id, r.id) = (b.company_id, b.allocation_requirement_id)
    where r.order_id = p_order and b.status = 'allocated'
    order by b.allocated_at nulls first, b.created_at, b.id
  loop
    select * into v_cover from private.billet_requirement_cover(v_billet.requirement);
    if (case when v_cover.by_weight then v_cover.covered_kg - v_billet.kg >= v_cover.input_kg - 0.01
        else v_cover.pieces > v_billet.billets_required end) then
      update public.foundry_billets set order_id = null, allocation_requirement_id = null, status = 'cast',
        allocated_at = null, allocated_by = null, updated_at = now()
      where id = v_billet.id and status = 'allocated' and allocation_requirement_id = v_billet.requirement;
    end if;
  end loop;
end;
$$;

revoke all on function private.invoice_line_credited(uuid, uuid, uuid), private.shipped_line_charges(uuid, uuid[]),
  private.unbilled_dispatch_charges(uuid, uuid), private.guard_recharged_credit_reversal(),
  private.billet_requirement_cover(uuid), private.release_surplus_billets(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Installed functions
-- ---------------------------------------------------------------------------------------------------------------
do $patch$
declare change record; definition text; before_text text; matches integer; v_from integer; v_to integer;
begin
  for change in select * from (values
    -- 3. A credited charge line no longer counts as billed: invoice writer, its line guard and the draft.
    ('private.add_invoice_charge_lines(uuid,uuid)', $q$i.status <> 'cancelled' and i.deleted_at is null$q$,
      $q$i.status <> 'cancelled' and i.deleted_at is null and not private.invoice_line_credited(i.company_id, i.id, other.id)$q$),
    ('private.canonicalize_invoice_charge_line()', $q$i.status <> 'cancelled' and i.deleted_at is null$q$,
      $q$i.status <> 'cancelled' and i.deleted_at is null and not private.invoice_line_credited(i.company_id, i.id, other.id)$q$),
    ('private.ap3_prepare_invoice_draft(uuid,uuid)', $q$i.status <> 'cancelled' and i.deleted_at is null$q$,
      $q$i.status <> 'cancelled' and i.deleted_at is null and not private.invoice_line_credited(i.company_id, i.id, other.id)$q$),
    -- 3. A charge line has no kg, so an invoice that carried one could not be issued or credited.
    ('private.fs_snapshot_v1(text,jsonb)', $q$or jsonb_typeof(x -> 'quantity') is distinct from 'number' or$q$,
      $q$or (jsonb_typeof(x -> 'quantity') is distinct from 'number'
              and not (x -> 'quantity' is not distinct from 'null'::jsonb and x -> 'source_line_id' is not distinct from 'null'::jsonb)) or$q$),
    -- 2. Credit exposure and the credit check at gate-out.
    ('private.ap3_exposure(uuid,uuid,numeric,uuid)', 'select private.ap3_dispatch_value(p_company, d.id) val from',
      'select private.ap3_dispatch_value(p_company, d.id) + private.unbilled_dispatch_charges(p_company, d.id) val from'),
    ('private.ap3_guard_credit_dispatch()', 'v_value := coalesce(private.ap3_dispatch_value(new.company_id, new.id), 0);',
      'v_value := coalesce(private.ap3_dispatch_value(new.company_id, new.id), 0) + private.unbilled_dispatch_charges(new.company_id, new.id);'),
    -- 2. Payment clearance: the charges of a line fall due with the first dispatch that carries it.
    ('private.olo_dispatch_clearance(uuid,uuid)', 'v_state text; v_release jsonb;', 'v_state text; v_release jsonb; v_shipped uuid[];'),
    ('private.olo_dispatch_clearance(uuid,uuid)', 'v_value := private.ap3_dispatch_value(p_company, d.id);',
      $q$select coalesce(array_agg(x.id), '{}') into v_shipped from public.dispatches x
    where x.company_id = p_company and x.order_id = o.id and x.id <> d.id and x.actual_dispatched_at is not null and x.delivery_status not in ('returned','damaged');
  v_value := private.ap3_dispatch_value(p_company, d.id)
    + private.shipped_line_charges(p_company, v_shipped || d.id) - private.shipped_line_charges(p_company, v_shipped);$q$),
    ('private.olo_dispatch_clearance(uuid,uuid)', 'select v_other + coalesce(sum(coalesce(private.ap3_dispatch_value(p_company, x.id), 0)), 0) into v_other',
      'select v_other + coalesce(sum(coalesce(private.ap3_dispatch_value(p_company, x.id), 0) + private.unbilled_dispatch_charges(p_company, x.id)), 0) into v_other'),
    ('private.olo_dispatch_clearance(uuid,uuid)', 'select coalesce(sum(coalesce(private.ap3_dispatch_value(p_company, x.id), 0)), 0) into v_prior',
      'select coalesce(sum(coalesce(private.ap3_dispatch_value(p_company, x.id), 0)), 0) + private.shipped_line_charges(p_company, v_shipped) into v_prior'),
    -- 4. A rebuild keeps a weight-raised count until the refresh below it recounts, so alerts do not flicker.
    ('public.rebuild_order_billet_requirements(uuid)', 'billets_required = excluded.billets_required',
      'billets_required = case when excluded.billets_required = 0 then 0 else greatest(excluded.billets_required, public.order_billet_requirements.billets_required) end'),
    ('private.rebuild_direct_order_billet_requirements_before_counter(uuid)', 'billets_required=excluded.billets_required',
      'billets_required=case when excluded.billets_required=0 then 0 else greatest(excluded.billets_required,public.order_billet_requirements.billets_required) end'),
    ('public.allocate_billets_by_priority(uuid)', 'if found then v_needed:=v_needed-1;end if;',
      'if found then select c.billets_short into v_needed from private.billet_requirement_cover(v_current.id) c;end if;'),
    -- 4. The material-risk alert also reads free stock as metal, not as pieces.
    ('private.olo_requirement_risk(uuid,uuid)', 'v_short := greatest(v_needed - v_available, 0);',
      $q$v_short := greatest(v_needed - v_available, 0);
  if r.required_weight_kg > 0 and r.billet_weight_kg > 0 then
    select ceil(greatest(c.input_kg - c.covered_kg - 0.01 - greatest(free.kg - v_ahead * r.billet_weight_kg, 0), 0) / r.billet_weight_kg)::integer into v_short
    from private.billet_requirement_cover(r.id) c cross join (select coalesce(sum(coalesce(b.measured_weight_kg, b.weight_kg)), 0) kg from public.foundry_billets b
      where b.company_id = p_company and b.status = 'cast' and b.order_id is null and b.allocation_requirement_id is null and b.production_job_id is null
        and lower(btrim(coalesce(b.alloy,''))) = lower(btrim(coalesce(r.alloy,''))) and lower(btrim(coalesce(b.temper,''))) = lower(btrim(coalesce(r.temper,'')))
        and b.billet_diameter_inch = r.billet_diameter_inch) free;
  end if;$q$)
  ) as changes(target, before_text, after_text)
  loop
    definition := replace(pg_get_functiondef(change.target::regprocedure), E'\r\n', E'\n');
    before_text := replace(change.before_text, E'\r\n', E'\n');
    matches := (length(definition) - length(replace(definition, before_text, ''))) / length(before_text);
    -- The order rebuild writes the count in its quoted and its direct branch.
    if matches <> (case when change.target = 'public.rebuild_order_billet_requirements(uuid)' then 2 else 1 end) then
      raise exception 'Review the installed definition of %: found % of %', change.target, matches, left(before_text, 80);
    end if;
    execute replace(definition, before_text, replace(change.after_text, E'\r\n', E'\n'));
  end loop;

  -- 4. Both rebuilds released surplus billets by count.
  for change in select unnest(array['public.rebuild_order_billet_requirements(uuid)',
      'private.rebuild_direct_order_billet_requirements_before_counter(uuid)']) target
  loop
    definition := replace(pg_get_functiondef(change.target::regprocedure), E'\r\n', E'\n');
    v_from := strpos(definition, 'with surplus as (');
    v_to := strpos(substr(definition, greatest(v_from, 1)), 'perform public.refresh_order_billet_allocations(v_order.id);');
    if v_from = 0 or v_to = 0 then raise exception 'Review the surplus billet release in %', change.target; end if;
    execute left(definition, v_from - 1) || E'perform private.release_surplus_billets(v_order.id);\n  ' || substr(definition, v_from + v_to - 1);
  end loop;
end
$patch$;

create or replace function public.repair_order_billet_requirement_links(p_order_id uuid)
returns void language plpgsql security definer set search_path=public,private as $$
declare
  v_order record;
  v_req record;
  v_billet record;
  v_needed integer;
begin
  select id,company_id into v_order from public.orders where id=p_order_id;
  if v_order.id is null then return;end if;
  if exists(select 1 from public.foundry_billets b join public.order_billet_requirements r on r.id=b.allocation_requirement_id
    where r.company_id=v_order.company_id and r.order_id=v_order.id and r.status<>'cancelled'
      and b.status in ('allocated','issued','consumed')
      and (b.company_id is distinct from r.company_id or b.order_id is distinct from r.order_id
        or lower(btrim(coalesce(b.alloy,'')))<>lower(btrim(coalesce(r.alloy,'')))
        or lower(btrim(coalesce(b.temper,'')))<>lower(btrim(coalesce(r.temper,'')))
        or b.billet_diameter_inch is distinct from r.billet_diameter_inch
        or (b.production_job_id is not null and not exists(select 1 from public.production_jobs j
          where j.id=b.production_job_id and j.company_id=r.company_id and j.order_id=r.order_id and j.profile_id=r.profile_id)))) then
    raise exception 'Existing billet links are inconsistent; review historical allocation evidence before repair' using errcode='23514';
  end if;
  for v_req in
    select r.id,r.profile_id,r.alloy,r.temper,r.billet_diameter_inch
    from public.order_billet_requirements r
    where r.company_id=v_order.company_id and r.order_id=v_order.id and r.status<>'cancelled'
    order by r.created_at,r.id
  loop
    -- The stored counter may be stale before refresh; the weight of retained links is the evidence.
    select c.billets_short into v_needed from private.billet_requirement_cover(v_req.id) c;
    if v_needed<=0 then continue;end if;
    for v_billet in
      select b.id from public.foundry_billets b
      where b.company_id=v_order.company_id and b.order_id=v_order.id and b.allocation_requirement_id is null
        and b.status in ('allocated','issued','consumed')
        and lower(btrim(coalesce(b.alloy,'')))=lower(btrim(coalesce(v_req.alloy,'')))
        and lower(btrim(coalesce(b.temper,'')))=lower(btrim(coalesce(v_req.temper,'')))
        and b.billet_diameter_inch=v_req.billet_diameter_inch
        and (b.production_job_id is null or exists(select 1 from public.production_jobs j where j.id=b.production_job_id
          and j.company_id=v_order.company_id and j.order_id=v_order.id and j.profile_id=v_req.profile_id))
      order by b.allocated_at nulls last,b.created_at,b.billet_code,b.id
      for update skip locked
    loop
      exit when v_needed<=0;
      update public.foundry_billets set allocation_requirement_id=v_req.id,updated_at=now()
      where id=v_billet.id and company_id=v_order.company_id and order_id=v_order.id
        and allocation_requirement_id is null and status in ('allocated','issued','consumed');
      select c.billets_short into v_needed from private.billet_requirement_cover(v_req.id) c;
    end loop;
  end loop;
end;
$$;

-- Counts now follow the metal: required = billets linked + standard billets still missing.
create or replace function public.refresh_order_billet_allocations(p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_order record;
  v_req record;
  v_total_required integer := 0;
  v_total_allocated integer := 0;
  v_total_short integer := 0;
  v_status text := 'not_required';
begin
  select id, company_id into v_order from public.orders where id = p_order_id;
  if v_order.id is null then return; end if;

  perform public.repair_order_billet_requirement_links(p_order_id);

  update public.foundry_billets
  set order_id = null,
      allocation_requirement_id = null,
      allocated_at = null,
      allocated_by = null,
      updated_at = now()
  where company_id = v_order.company_id
    and order_id = p_order_id
    and status = 'cancelled';

  for v_req in
    select r.id, c.pieces, c.billets_short,
      case when c.by_weight then c.pieces + c.billets_short else r.billets_required end as required_count
    from public.order_billet_requirements r cross join lateral private.billet_requirement_cover(r.id) c
    where r.company_id = v_order.company_id and r.order_id = p_order_id
  loop
    update public.order_billet_requirements
    set billets_required = v_req.required_count,
        billets_allocated = least(v_req.pieces, v_req.required_count),
        billets_short = v_req.billets_short,
        status = case
          when v_req.required_count <= 0 then 'not_required'
          when v_req.pieces <= 0 then 'shortage'
          when v_req.billets_short > 0 then 'partial'
          else 'complete'
        end
    where id = v_req.id;
  end loop;

  select coalesce(sum(billets_required), 0)::integer,
         coalesce(sum(billets_allocated), 0)::integer,
         coalesce(sum(billets_short), 0)::integer
  into v_total_required, v_total_allocated, v_total_short
  from public.order_billet_requirements
  where company_id = v_order.company_id and order_id = p_order_id and status <> 'cancelled';

  v_status := case
    when v_total_required <= 0 then 'not_required'
    when v_total_allocated <= 0 then 'shortage'
    when v_total_allocated < v_total_required then 'partial'
    when v_total_short > 0 then 'partial'
    else 'complete'
  end;

  update public.orders
  set billets_required = v_total_required,
      billets_allocated = v_total_allocated,
      billets_short = v_total_short,
      billet_allocation_status = v_status
  where id = p_order_id and company_id = v_order.company_id;

  update public.orders
  set current_stage = 'billet_ready'
  where id = p_order_id
    and company_id = v_order.company_id
    and v_status = 'complete'
    and current_stage in ('order_confirmed','die_ready');
end;
$$;

-- Recount open orders whose stored shortage was a bar count. Stages are left as they are: moving an order back is a
-- planning decision, and its shortage now shows. An order with inconsistent links keeps its counts for review.
do $recount$
declare v_order uuid;
begin
  for v_order in
    select distinct o.id from public.orders o join public.order_billet_requirements r on (r.company_id, r.order_id) = (o.company_id, o.id)
      cross join lateral private.billet_requirement_cover(r.id) c
    where o.deleted_at is null and r.status <> 'cancelled' and c.billets_short <> r.billets_short
      and o.current_stage not in ('closed', 'cancelled', 'dispatched', 'delivered', 'payment_pending')
  loop
    begin
      perform public.refresh_order_billet_allocations(v_order);
    exception when check_violation then
      raise warning 'Billet counts of order % were not recalculated: %', v_order, sqlerrm;
    end;
  end loop;
end
$recount$;

commit;
