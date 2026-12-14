-- Phase 10: canonical inventory and warehouse management (directive §29–31).
--   The stock ledger (public.stock_ledger_accounts + public.stock_movements) is already the single authority: finished
--   bundles, remnants, billets, spares, packaging, finishing custody, foundry scrap and inventory items all post to it,
--   and movements are append-only. Putaway, picking and rack scans (stock_workspace_command), cycle counts with an
--   independent recount, bundle split/merge, QR label reprints with a reason, inter-site transfers with a movement
--   document, dispatch bundle scanning and counter sales already exist. This phase does not add a second ledger. It adds:
--   §29  * One position read over every stock state the directive names (register, by-site matrix, bundle list), each
--          state traced to the record and ledger that hold it.
--        * A deferred guard: at commit, no ledger account (in any custody position) may hold negative kg or pieces.
--        * An integrity scan: negative balances, ledger drift, over-allocation, possible duplicate movements, ownership
--          that disagrees with the ledger, unknown positions, stale in-transit bundles.
--   §30  * Measured and theoretical kg side by side for every bundle (theoretical = length x section weight); the
--          variance is judged against the profile's own weight tolerance, else 5 % (D-24), and never replaces either.
--   §31  * Retail counter sites (Om Udyog) designated on existing branches; a trace from a factory bundle through
--          transfer, receipt, splits into smaller bundles or single pieces, counter sale, invoice and payment, with a kg
--          balance and an unexplained difference; a reconciliation list over bundles received at retail sites.
--   All new tables are closed to every role; public.inventory_authority_command is the only path. Invoice amounts are
--   returned only to owner, admin and accounts.
begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------- retail counter sites (§31)
create table public.inventory_retail_sites (
  company_id uuid not null references public.companies(id),
  branch_id uuid not null,
  label text not null check (length(btrim(label)) between 2 and 80),
  note text check (note is null or length(btrim(note)) between 3 and 300),
  designated_by uuid not null,
  designated_at timestamptz not null default clock_timestamp(),
  primary key (company_id, branch_id),
  foreign key (company_id, branch_id) references public.branches(company_id, id),
  foreign key (company_id, designated_by) references public.app_users(company_id, id)
);
alter table public.inventory_retail_sites enable row level security;
revoke all on public.inventory_retail_sites from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- §29 no negative ledger balance
-- Every outflow is checked at commit, after all legs of the transaction are posted. Accounts that carry their opening
-- in a custody position (finished stock, finishing custody) are checked in the position the outflow left; every other
-- account keeps its opening on opening_position and is checked as a whole.
create function private.p10_check_ledger_nonnegative() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare a public.stock_ledger_accounts; amount private.fs_stock_amount; v_custody text;
begin
  select * into a from public.stock_ledger_accounts where company_id = new.company_id and id = new.account_id;
  if not found then return null; end if;
  v_custody := case when a.opening_custody is not null then new.custody end;
  amount := private.fs_stock_custody_balance(a, v_custody);
  if coalesce(amount.kg, 0) < -0.0005 or coalesce(amount.pieces, 0) < 0 then
    raise exception 'Stock would go negative (% %, % pieces) on ledger account %; record the receipt or an approved adjustment first',
      round(amount.kg, 3), a.unit, amount.pieces, a.id::text || case when v_custody is null then '' else ' at ' || v_custody end
      using errcode = '23514';
  end if;
  return null;
end $$;
revoke all on function private.p10_check_ledger_nonnegative() from public, anon, authenticated, service_role;
create constraint trigger zz_p10_ledger_nonnegative
  after insert on public.stock_movements
  deferrable initially deferred
  for each row when (new.quantity < 0 or coalesce(new.quantity_pieces, 0) < 0)
  execute function private.p10_check_ledger_nonnegative();
comment on trigger zz_p10_ledger_nonnegative on public.stock_movements is
  'Phase 10 §29: at commit an outflow may not leave its ledger account negative in kg or pieces at its custody position.';

-- ---------------------------------------------------------------- shared reads
create function private.p10_bundle_site(b public.profile_stock_batches) returns uuid
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce((select l.branch_id from public.inventory_locations l where l.company_id = b.company_id
    and l.id = coalesce(b.stock_location_id, b.inventory_location_id)), b.warehouse_id, b.branch_id);
$$;

-- The latest owner the ledger recorded for a finished bundle (company when nothing is recorded).
create function private.p10_ledger_owner(b public.profile_stock_batches) returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce((select jsonb_build_object('owner_type', m.owner_type, 'owner_id', coalesce(m.owner_id, m.owner_dealer_id))
    from public.stock_ledger_accounts a join public.stock_movements m on m.company_id = a.company_id and m.account_id = a.id
    where a.company_id = b.company_id and a.profile_stock_batch_id = b.id and m.owner_type is not null
    order by m.recorded_at desc, m.id desc limit 1), jsonb_build_object('owner_type', 'company', 'owner_id', null));
$$;

-- Open reservation on a bundle: reserved less what has been consumed against the reservation.
create function private.p10_open_reservation(p_company uuid, p_batch uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object('kg', coalesce(sum(greatest(coalesce(r.initial_reserved_weight_kg, r.reserved_weight_kg) - coalesce(c.kg, 0), 0)), 0),
    'pieces', coalesce(sum(greatest(coalesce(r.initial_reserved_pieces, r.reserved_pieces, 0) - coalesce(c.pieces, 0), 0)), 0))
  from public.profile_stock_reservations r
  left join lateral (select sum(x.consumed_weight_kg) kg, sum(coalesce(x.consumed_pieces, 0)) pieces from public.profile_stock_consumptions x
    where x.company_id = r.company_id and x.reservation_id = r.id) c on true
  where r.company_id = p_company and r.profile_stock_batch_id = p_batch and r.status = 'active';
$$;

-- One row per finished bundle held anywhere (not dispatched, transformed or scrapped), with its stock state.
-- The state is the first that applies: in transit, quality held, dealer stock, customer-owned, retail, reserved, available.
create function private.p10_bundles(p_company uuid) returns table (
  id uuid, bundle_number text, profile_id uuid, profile_code text, profile_name text, finish text, status text, qc_status text,
  state text, site_id uuid, site_name text, rack text, owner_type text, owner_id uuid, owner_name text, dealer_id uuid,
  pieces integer, length_m numeric, measured_kg numeric, theoretical_kg numeric, variance_percent numeric, tolerance_percent numeric,
  reserved_kg numeric, stock_position text, retail boolean, updated_at timestamptz)
language sql stable security definer set search_path = pg_catalog as $$
  with b as (
    select s.*, private.p10_bundle_site(s) site, private.p10_ledger_owner(s) owner, private.p10_open_reservation(s.company_id, s.id) res,
      private.fs_finished_position(s) pos
    from public.profile_stock_batches s
    where s.company_id = p_company and s.status in ('available','reserved','rejected','in_transit')
  )
  select b.id, b.bundle_number, b.profile_id, p.profile_code, p.profile_name, b.finish, b.status, b.qc_status,
    case when b.status = 'in_transit' then 'in_transit'
      when b.status = 'rejected' or b.qc_status in ('on_hold','rejected') then 'quality_held'
      when b.dealer_id is not null or b.owner->>'owner_type' = 'dealer' then 'dealer'
      when b.owner->>'owner_type' = 'customer' then 'customer_owned'
      when rs.branch_id is not null then 'retail'
      when b.status = 'reserved' or (b.res->>'kg')::numeric > 0.0005 or b.reserved_for_order_id is not null then 'reserved'
      else 'available' end,
    b.site, br.branch_name, coalesce((select l.location_name from public.inventory_locations l where l.company_id = b.company_id and l.id = b.stock_location_id), nullif(btrim(b.location), '')),
    b.owner->>'owner_type', (b.owner->>'owner_id')::uuid,
    case b.owner->>'owner_type' when 'customer' then (select coalesce(c.company_name, c.customer_name) from public.customers c where c.company_id = b.company_id and c.id = (b.owner->>'owner_id')::uuid)
      when 'dealer' then (select d.dealer_name from public.dealers d where d.company_id = b.company_id and d.id = coalesce((b.owner->>'owner_id')::uuid, b.dealer_id)) end,
    b.dealer_id, b.quantity_pieces, b.length_m, b.total_weight_kg,
    case when coalesce(p.section_weight_kg_per_m, 0) > 0 and coalesce(b.length_m, 0) > 0 then round(b.length_m * p.section_weight_kg_per_m, 3) end,
    case when coalesce(p.section_weight_kg_per_m, 0) > 0 and coalesce(b.length_m, 0) > 0
      then round((b.total_weight_kg - b.length_m * p.section_weight_kg_per_m) * 100 / (b.length_m * p.section_weight_kg_per_m), 2) end,
    coalesce(nullif(p.weight_tolerance_percent, 0), 5),
    (b.res->>'kg')::numeric, b.pos, rs.branch_id is not null, b.updated_at
  from b
  join public.aluminium_profiles p on p.id = b.profile_id
  left join public.branches br on br.company_id = b.company_id and br.id = b.site
  left join public.inventory_retail_sites rs on rs.company_id = b.company_id and rs.branch_id = b.site;
$$;

-- The stock states of §29, each with the record that holds it, whether the ledger posts it, and live totals.
create function private.p10_register(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare bundles jsonb; rows jsonb;
begin
  select coalesce(jsonb_object_agg(state, jsonb_build_object('count', n, 'kg', kg)), '{}'::jsonb) into bundles
  from (select x.state, count(*) n, round(sum(x.measured_kg), 3) kg from private.p10_bundles(p_company) x group by x.state) s;
  with metal as (
    select coalesce(sum(s.available_weight_kg) filter (where s.vendor_id is not null), 0) bought_kg,
      count(*) filter (where s.vendor_id is not null) bought_n,
      coalesce(sum(s.available_weight_kg) filter (where s.vendor_id is null), 0) scrap_kg,
      count(*) filter (where s.vendor_id is null) scrap_n
    from public.foundry_aluminium_scrap s where s.company_id = p_company and s.status in ('available','reserved') and s.available_weight_kg > 0
  ), items as (
    select i.item_category, count(*) n, coalesce(sum(i.current_stock), 0) qty, string_agg(distinct i.unit, ', ') units
    from public.inventory_items i where i.company_id = p_company and coalesce(i.is_active, true) and i.current_stock <> 0 group by i.item_category
  ), billets as (
    select count(*) n, coalesce(sum(v.on_hand_kg), 0) kg from private.fs_physical_billet_balances v where v.company_id = p_company and v.on_hand_kg > 0
  ), finishing as (
    select coalesce(sum(greatest(coalesce(f.input_weight_kg, 0) - coalesce(f.output_weight_kg, 0) - coalesce(f.rejection_weight_kg, 0), 0))
        filter (where f.vendor_id is not null), 0) vendor_kg,
      count(*) filter (where f.vendor_id is not null) vendor_n,
      coalesce(sum(greatest(coalesce(f.input_weight_kg, 0) - coalesce(f.output_weight_kg, 0) - coalesce(f.rejection_weight_kg, 0), 0))
        filter (where f.vendor_id is null), 0) wip_kg,
      count(*) filter (where f.vendor_id is null) wip_n
    from public.finishing_jobs f where f.company_id = p_company and f.status in ('sent_to_vendor','in_process')
  ), presses as (
    select count(*) n from public.production_jobs j where j.company_id = p_company and j.status = 'in_progress'
  ), remnants as (
    select count(*) filter (where r.status = 'available') n, coalesce(sum(r.pieces * r.weight_per_piece_kg) filter (where r.status = 'available'), 0) kg,
      count(*) filter (where r.status = 'held') held_n, coalesce(sum(r.pieces * r.weight_per_piece_kg) filter (where r.status = 'held'), 0) held_kg
    from public.remnant_lots r where r.company_id = p_company and r.pieces > 0
  ), spares as (
    select count(*) n, coalesce(sum(s.current_stock), 0) qty from public.maintenance_spare_parts s where s.company_id = p_company and coalesce(s.is_active, true) and s.current_stock > 0
  )
  select jsonb_agg(r order by r->>'order') into rows from (
    select jsonb_build_object('order', '01', 'state', 'raw_material', 'label', 'Raw material',
      'authority', 'Purchased metal lots (foundry metal receipts) and inventory items in the billets category', 'ledger', 'foundry_scrap and inventory_item accounts', 'ledger_backed', true,
      'count', (select bought_n from metal) + coalesce((select n from items where item_category = 'billets'), 0),
      'kg', (select bought_kg from metal) + coalesce((select qty from items where item_category = 'billets'), 0), 'unit', 'kg') r
    union all select jsonb_build_object('order', '02', 'state', 'scrap', 'label', 'Scrap',
      'authority', 'Internal scrap lots (cutting, finishing, recalls) and inventory items in the scrap category', 'ledger', 'foundry_scrap and inventory_item accounts', 'ledger_backed', true,
      'count', (select scrap_n from metal) + coalesce((select n from items where item_category = 'scrap'), 0),
      'kg', (select scrap_kg from metal) + coalesce((select qty from items where item_category = 'scrap'), 0), 'unit', 'kg')
    union all select jsonb_build_object('order', '03', 'state', 'billets', 'label', 'Billets', 'authority', 'Physical billet balances (foundry cast and outsourced)',
      'ledger', 'foundry_billet accounts', 'ledger_backed', true, 'count', (select n from billets), 'kg', (select kg from billets), 'unit', 'kg')
    union all select jsonb_build_object('order', '04', 'state', 'reserved', 'label', 'Reserved', 'authority', 'Finished bundles with an open reservation or order hold',
      'ledger', 'finished_stock accounts; reservation is a state of the bundle, not a movement', 'ledger_backed', true,
      'count', coalesce((bundles->'reserved'->>'count')::numeric, 0), 'kg', coalesce((bundles->'reserved'->>'kg')::numeric, 0), 'unit', 'kg')
    union all select jsonb_build_object('order', '05', 'state', 'available', 'label', 'Available', 'authority', 'Finished bundles at a company site, released, unreserved',
      'ledger', 'finished_stock accounts', 'ledger_backed', true,
      'count', coalesce((bundles->'available'->>'count')::numeric, 0), 'kg', coalesce((bundles->'available'->>'kg')::numeric, 0), 'unit', 'kg')
    union all select jsonb_build_object('order', '06', 'state', 'quality_held', 'label', 'Quality-held', 'authority', 'Finished bundles on QC hold or rejected, and held remnants',
      'ledger', 'finished_stock and remnant accounts', 'ledger_backed', true,
      'count', coalesce((bundles->'quality_held'->>'count')::numeric, 0) + (select held_n from remnants),
      'kg', coalesce((bundles->'quality_held'->>'kg')::numeric, 0) + (select held_kg from remnants), 'unit', 'kg')
    union all select jsonb_build_object('order', '07', 'state', 'wip', 'label', 'Work in progress',
      'authority', 'In-house finishing lots in process (kg not yet returned) and press jobs in progress (count only: billets issued to a running press are tracked on the job, not as stock)',
      'ledger', 'finishing_custody accounts', 'ledger_backed', false,
      'count', (select wip_n from finishing) + (select n from presses), 'kg', (select wip_kg from finishing), 'unit', 'kg')
    union all select jsonb_build_object('order', '08', 'state', 'finished_goods', 'label', 'Finished goods (all states)', 'authority', 'Every finished bundle held anywhere; overlays the bundle states',
      'ledger', 'finished_stock accounts', 'ledger_backed', true,
      'count', coalesce((select sum((v->>'count')::numeric) from jsonb_each(bundles) e(k, v)), 0),
      'kg', coalesce((select sum((v->>'kg')::numeric) from jsonb_each(bundles) e(k, v)), 0), 'unit', 'kg')
    union all select jsonb_build_object('order', '09', 'state', 'packaging', 'label', 'Packaging materials', 'authority', 'Inventory items in the packing material category',
      'ledger', 'inventory_item accounts', 'ledger_backed', true, 'count', coalesce((select n from items where item_category = 'packing_material'), 0),
      'quantity', coalesce((select qty from items where item_category = 'packing_material'), 0), 'unit', coalesce((select units from items where item_category = 'packing_material'), 'mixed'))
    union all select jsonb_build_object('order', '10', 'state', 'consumables', 'label', 'Consumables', 'authority', 'Inventory items in the hardware and powder coating material categories',
      'ledger', 'inventory_item accounts', 'ledger_backed', true,
      'count', coalesce((select sum(n) from items where item_category in ('hardware','powder_coating_material')), 0),
      'quantity', coalesce((select sum(qty) from items where item_category in ('hardware','powder_coating_material')), 0), 'unit', 'mixed')
    union all select jsonb_build_object('order', '11', 'state', 'spare_parts', 'label', 'Spare parts', 'authority', 'Maintenance spare parts',
      'ledger', 'maintenance_spare accounts', 'ledger_backed', true, 'count', (select n from spares), 'quantity', (select qty from spares), 'unit', 'units')
    union all select jsonb_build_object('order', '12', 'state', 'vendor_custody', 'label', 'Vendor custody', 'authority', 'Finishing lots at an outside vendor (kg sent less kg returned and rejected)',
      'ledger', 'finishing_custody accounts', 'ledger_backed', true, 'count', (select vendor_n from finishing), 'kg', (select vendor_kg from finishing), 'unit', 'kg')
    union all select jsonb_build_object('order', '13', 'state', 'customer_owned', 'label', 'Customer-owned material', 'authority', 'Finished bundles whose ledger owner is a customer',
      'ledger', 'finished_stock accounts (owner on the movement)', 'ledger_backed', true,
      'count', coalesce((bundles->'customer_owned'->>'count')::numeric, 0), 'kg', coalesce((bundles->'customer_owned'->>'kg')::numeric, 0), 'unit', 'kg')
    union all select jsonb_build_object('order', '14', 'state', 'dealer', 'label', 'Dealer stock', 'authority', 'Finished bundles held for or owned by a dealer',
      'ledger', 'finished_stock accounts (dealer owner)', 'ledger_backed', true,
      'count', coalesce((bundles->'dealer'->>'count')::numeric, 0), 'kg', coalesce((bundles->'dealer'->>'kg')::numeric, 0), 'unit', 'kg')
    union all select jsonb_build_object('order', '15', 'state', 'retail', 'label', 'Retail stock', 'authority', 'Finished bundles at a designated retail counter site',
      'ledger', 'finished_stock accounts', 'ledger_backed', true,
      'count', coalesce((bundles->'retail'->>'count')::numeric, 0), 'kg', coalesce((bundles->'retail'->>'kg')::numeric, 0), 'unit', 'kg')
    union all select jsonb_build_object('order', '16', 'state', 'in_transit', 'label', 'In transit', 'authority', 'Finished bundles issued on a transfer and not yet received',
      'ledger', 'finished_stock accounts (transfer custody)', 'ledger_backed', true,
      'count', coalesce((bundles->'in_transit'->>'count')::numeric, 0), 'kg', coalesce((bundles->'in_transit'->>'kg')::numeric, 0), 'unit', 'kg')
    union all select jsonb_build_object('order', '17', 'state', 'remnants', 'label', 'Short lengths and reusable remnants', 'authority', 'Remnant lots available for reuse',
      'ledger', 'remnant accounts', 'ledger_backed', true, 'count', (select n from remnants), 'kg', round((select kg from remnants), 3), 'unit', 'kg')
  ) z;
  return jsonb_build_object('states', rows,
    'notes', jsonb_build_array(
      'Bundle states are exclusive and taken in this order: in transit, quality-held, dealer, customer-owned, retail, reserved, available. Finished goods is their total.',
      'Inventory items with a non-kg unit show a quantity, not kg.',
      'Work in progress is not ledger-backed as stock: the press job, not the ledger, holds billets issued to a running press.'));
end $$;

-- Integrity exceptions (§29). Each row: code, severity, record, label and detail.
create function private.p10_integrity(p_company uuid) returns table (code text, severity text, record_type text, record_id uuid, label text, detail jsonb)
language sql stable security definer set search_path = pg_catalog as $$
  with legs as (
    select a.id, a.material_kind, a.unit, a.opening_custody, a.observed_opening_quantity, coalesce(a.opening_pieces, 0) opening_pieces,
      case when a.opening_custody is not null then m.custody end custody, m.quantity, coalesce(m.quantity_pieces, 0) pieces
    from public.stock_ledger_accounts a join public.stock_movements m on m.company_id = a.company_id and m.account_id = a.id
    where a.company_id = p_company
  ), balances as (
    -- Custody-tracked accounts per position (the opening counts in its own position); every other account as a whole.
    select l.id, l.material_kind, l.unit, l.custody,
      sum(l.quantity) + case when l.opening_custody is null or l.opening_custody = l.custody then max(l.observed_opening_quantity) else 0 end kg,
      sum(l.pieces) + case when l.opening_custody is null or l.opening_custody = l.custody then max(l.opening_pieces) else 0 end pieces
    from legs l group by l.id, l.material_kind, l.unit, l.opening_custody, l.custody
  ), bundles as (select * from private.p10_bundles(p_company))
  select 'negative_balance', 'critical', 'stock_ledger_account', b.id, b.material_kind || coalesce(' at ' || b.custody, ''),
    jsonb_build_object('kg', round(b.kg, 3), 'pieces', b.pieces, 'unit', b.unit)
  from balances b where b.kg < -0.0005 or b.pieces < 0
  union all
  select 'ledger_drift', 'critical', 'profile_stock_batch', s.id, coalesce(s.bundle_number, 'untagged bundle'),
    jsonb_build_object('record_kg', (private.fs_finished_amount(s)).kg, 'ledger_kg', (private.fs_stock_custody_balance(a, null)).kg,
      'record_pieces', (private.fs_finished_amount(s)).pieces, 'ledger_pieces', (private.fs_stock_custody_balance(a, null)).pieces)
  from public.profile_stock_batches s join public.stock_ledger_accounts a on a.company_id = s.company_id and a.profile_stock_batch_id = s.id
  where s.company_id = p_company and ((private.fs_finished_amount(s)).kg is distinct from (private.fs_stock_custody_balance(a, null)).kg
    or (private.fs_finished_amount(s)).pieces is distinct from (private.fs_stock_custody_balance(a, null)).pieces)
  union all
  select 'over_allocated', 'critical', 'profile_stock_batch', s.id, coalesce(s.bundle_number, 'untagged bundle'),
    jsonb_build_object('bundle_kg', s.total_weight_kg, 'reserved_kg', (r->>'kg')::numeric, 'bundle_pieces', s.quantity_pieces, 'reserved_pieces', (r->>'pieces')::numeric)
  from public.profile_stock_batches s cross join lateral private.p10_open_reservation(s.company_id, s.id) r
  where s.company_id = p_company and s.status not in ('dispatched','transformed','scrap')
    and ((r->>'kg')::numeric > s.total_weight_kg + 0.0005 or (r->>'pieces')::numeric > s.quantity_pieces)
  union all
  select 'possible_duplicate', 'review', 'stock_ledger_account', d.account_id, d.source_type || ' ' || d.movement_type,
    jsonb_build_object('source_type', d.source_type, 'source_id', d.source_id, 'quantity', d.quantity, 'custody', d.custody, 'copies', d.n)
  from (select m.account_id, m.source_type, m.source_id, m.movement_type, m.quantity, m.custody, count(*) n
    from public.stock_movements m where m.company_id = p_company and m.source_type is not null and m.source_id is not null
      and m.source_movement_id is null and m.source_billet_event_id is null and m.source_spare_event_id is null and m.source_custody_event_id is null
    group by 1, 2, 3, 4, 5, 6 having count(*) > 1) d
  union all
  select 'ownership_mismatch', 'critical', 'profile_stock_batch', b.id, coalesce(b.bundle_number, 'untagged bundle'),
    jsonb_build_object('bundle_dealer_id', b.dealer_id, 'ledger_owner_type', b.owner_type, 'ledger_owner_id', b.owner_id)
  from bundles b where (b.dealer_id is not null and (b.owner_type <> 'dealer' or b.owner_id is distinct from b.dealer_id))
    or (b.dealer_id is null and b.owner_type = 'dealer')
  union all
  select 'unknown_position', 'review', 'profile_stock_batch', b.id, coalesce(b.bundle_number, 'untagged bundle'),
    jsonb_build_object('position', b.stock_position, 'state', b.state)
  from bundles b where b.stock_position in ('unknown_location','unknown_transit')
  union all
  select 'weight_variance', 'review', 'profile_stock_batch', b.id, coalesce(b.bundle_number, 'untagged bundle'),
    jsonb_build_object('measured_kg', b.measured_kg, 'theoretical_kg', b.theoretical_kg, 'variance_percent', b.variance_percent, 'tolerance_percent', b.tolerance_percent)
  from bundles b where b.variance_percent is not null and abs(b.variance_percent) > b.tolerance_percent
  union all
  select 'stale_in_transit', 'review', 'stock_transfer', t.id, t.transfer_number,
    jsonb_build_object('issued_at', t.issued_at, 'destination', coalesce((select br.branch_name from public.branches br where br.id = t.to_branch_id), t.destination),
      'days', (private.business_today() - (t.issued_at at time zone 'Asia/Kolkata')::date))
  from public.stock_transfers t where t.company_id = p_company and t.status in ('in_transit','partially_received') and t.issued_at < pg_catalog.now() - interval '7 days';
$$;

-- §31 the chain from one bundle: transfers, splits (descendants), sales, invoices, payments and a kg balance.
create function private.p10_trace(p_company uuid, p_root uuid, p_values boolean) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare root public.profile_stock_batches; nodes uuid[]; result jsonb; merged_in numeric; variance numeric; sold numeric; on_hand numeric;
  other_dispatch numeric; scrapped numeric; consumed numeric; root_kg numeric; has_merge boolean;
begin
  select * into root from public.profile_stock_batches where company_id = p_company and id = p_root;
  if not found then raise exception 'Choose a bundle from this company' using errcode = '42501'; end if;
  with recursive d(id, depth) as (
    select p_root, 0
    union
    select l.to_id, d.depth + 1 from d join public.material_lineage_links l on l.company_id = p_company and l.from_type = 'stock_batch'
      and l.from_id = d.id and l.to_type = 'stock_batch' and l.relation in ('split_into','merged_into')
    where d.depth < 25
  ) select array_agg(distinct id) into nodes from d;

  -- Kg brought in by merges with bundles outside this lineage, and the recorded variance of every transformation it went through.
  select coalesce(sum(l.kg), 0) into merged_in from public.bundle_transformation_lines l join public.bundle_transformations t on t.company_id = l.company_id and t.id = l.transformation_id
  where l.company_id = p_company and t.status = 'completed' and l.direction = 'input' and not (l.stock_batch_id = any(nodes))
    and exists (select 1 from public.bundle_transformation_lines o where o.company_id = l.company_id and o.transformation_id = t.id and o.direction = 'output' and o.stock_batch_id = any(nodes));
  select coalesce(sum(t.variance_kg), 0), coalesce(bool_or(t.kind = 'merge'), false) into variance, has_merge from public.bundle_transformations t
  where t.company_id = p_company and t.status = 'completed' and exists (select 1 from public.bundle_transformation_lines l
    where l.company_id = t.company_id and l.transformation_id = t.id and l.direction = 'input' and l.stock_batch_id = any(nodes));
  root_kg := case when root.status = 'transformed' then coalesce((select l.kg from public.bundle_transformation_lines l join public.bundle_transformations t
      on t.company_id = l.company_id and t.id = l.transformation_id where l.company_id = p_company and l.stock_batch_id = p_root and l.direction = 'input' and t.status = 'completed'
      order by t.recorded_at limit 1), root.total_weight_kg) else root.total_weight_kg end;

  select coalesce(sum(s.total_weight_kg) filter (where cs.request_id is not null), 0),
    coalesce(sum(s.total_weight_kg) filter (where cs.request_id is null and s.status = 'dispatched'), 0),
    coalesce(sum(s.total_weight_kg) filter (where s.status in ('available','reserved','rejected','in_transit')), 0),
    coalesce(sum(s.total_weight_kg) filter (where s.status = 'scrap'), 0)
  into sold, other_dispatch, on_hand, scrapped
  from public.profile_stock_batches s left join public.counter_sales cs on cs.company_id = s.company_id and cs.stock_batch_id = s.id
  where s.company_id = p_company and s.id = any(nodes) and s.status <> 'transformed';
  select coalesce(sum(x.consumed_weight_kg), 0) into consumed from public.profile_stock_consumptions x where x.company_id = p_company and x.profile_stock_batch_id = any(nodes);

  result := jsonb_build_object(
    'root', jsonb_build_object('id', root.id, 'bundle_number', root.bundle_number, 'status', root.status, 'kg', root_kg, 'pieces', root.quantity_pieces,
      'profile_code', (select p.profile_code from public.aluminium_profiles p where p.id = root.profile_id), 'finish', root.finish,
      'origin', root.origin_type, 'production_job_id', root.production_job_id),
    'transfers', coalesce((select jsonb_agg(jsonb_build_object('transfer_id', t.id, 'transfer_number', t.transfer_number, 'status', t.status, 'line_state', l.state,
        'bundle_id', l.batch_id, 'bundle', l.bundle_label, 'kg', l.weight_kg, 'pieces', l.pieces,
        'from', (select br.branch_name from public.branches br where br.id = t.from_branch_id),
        'to', coalesce((select br.branch_name from public.branches br where br.id = t.to_branch_id), t.destination),
        'to_retail', exists (select 1 from public.inventory_retail_sites r where r.company_id = t.company_id and r.branch_id = t.to_branch_id),
        'issued_at', t.issued_at, 'received_at', coalesce(l.resolved_at, t.closed_at), 'document', t.movement_document_type || ' ' || t.movement_document_ref)
        order by t.requested_at)
      from public.stock_transfer_lines l join public.stock_transfers t on t.company_id = l.company_id and t.id = l.transfer_id
      where l.company_id = p_company and l.batch_id = any(nodes)), '[]'::jsonb),
    'transformations', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'kind', t.kind, 'status', t.status, 'input_kg', t.input_kg, 'output_kg', t.output_kg,
        'variance_kg', t.variance_kg, 'variance_reason', t.variance_reason, 'recorded_at', t.recorded_at,
        'outputs', (select jsonb_agg(jsonb_build_object('bundle_id', o.stock_batch_id, 'bundle', o.bundle_number, 'pieces', o.pieces, 'kg', o.kg) order by o.bundle_number)
          from public.bundle_transformation_lines o where o.company_id = t.company_id and o.transformation_id = t.id and o.direction = 'output')) order by t.recorded_at)
      from public.bundle_transformations t where t.company_id = p_company and exists (select 1 from public.bundle_transformation_lines l
        where l.company_id = t.company_id and l.transformation_id = t.id and l.stock_batch_id = any(nodes))), '[]'::jsonb),
    'bundles', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'bundle_number', s.bundle_number, 'status', s.status, 'qc_status', s.qc_status,
        'pieces', s.quantity_pieces, 'kg', s.total_weight_kg, 'piece_length_m', s.piece_length_m, 'single_piece', s.quantity_pieces = 1,
        'site', (select br.branch_name from public.branches br where br.id = private.p10_bundle_site(s)),
        'retail', exists (select 1 from public.inventory_retail_sites r where r.company_id = s.company_id and r.branch_id = private.p10_bundle_site(s)),
        'sold', exists (select 1 from public.counter_sales c where c.company_id = s.company_id and c.stock_batch_id = s.id)) order by s.created_at, s.bundle_number)
      from public.profile_stock_batches s where s.company_id = p_company and s.id = any(nodes)), '[]'::jsonb),
    'sales', coalesce((select jsonb_agg(jsonb_build_object('bundle_id', c.stock_batch_id, 'bundle', c.priced_stock->>'bundle', 'posted_at', c.posted_at,
        'kg', (c.priced_stock->>'kg')::numeric, 'pieces', (c.priced_stock->>'pieces')::numeric, 'order_id', c.order_id, 'dispatch_id', c.dispatch_id,
        'invoice_id', c.invoice_id, 'invoice_number', i.invoice_number, 'invoice_status', i.status,
        'customer', (select coalesce(cu.company_name, cu.customer_name) from public.customers cu where cu.id = i.customer_id))
        || case when p_values then jsonb_build_object('grand_total', i.grand_total, 'amount_paid', i.amount_paid, 'balance_due', i.balance_due) else '{}'::jsonb end
        order by c.posted_at)
      from public.counter_sales c join public.invoices i on i.company_id = c.company_id and i.id = c.invoice_id
      where c.company_id = p_company and c.stock_batch_id = any(nodes)), '[]'::jsonb),
    'balance', jsonb_build_object('started_kg', root_kg, 'merged_in_kg', merged_in, 'transformation_variance_kg', variance,
      'sold_at_counter_kg', sold, 'dispatched_otherwise_kg', other_dispatch, 'on_hand_kg', on_hand, 'scrapped_kg', scrapped,
      'consumed_against_reservations_kg', consumed,
      'unexplained_kg', round(root_kg + merged_in + variance - sold - other_dispatch - on_hand - scrapped, 3),
      'includes_merge', has_merge,
      'basis', 'Started + merged in + recorded transformation variance, less sold at the counter, dispatched otherwise, on hand and scrapped. Consumption against reservations is shown, not subtracted: consumed stock stays in its bundle until the bundle is dispatched or split.'));
  if p_values then
    result := result || jsonb_build_object('financial', (select jsonb_build_object('invoiced', coalesce(sum(i.grand_total), 0), 'paid', coalesce(sum(i.amount_paid), 0),
      'balance_due', coalesce(sum(i.balance_due), 0), 'invoices', count(*))
      from public.counter_sales c join public.invoices i on i.company_id = c.company_id and i.id = c.invoice_id where c.company_id = p_company and c.stock_batch_id = any(nodes)));
  end if;
  return result;
end $$;

-- ---------------------------------------------------------------- the command
create function public.inventory_authority_command(p_command text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; company uuid; actor uuid; v_role text; p jsonb := coalesce(p_payload, '{}'::jsonb); v_page integer; v_total bigint; v_rows jsonb;
  v_state text; v_site uuid; v_search text; v_code text; v_values boolean; site public.inventory_retail_sites; v_label text;
  states constant text[] := array['available','reserved','quality_held','in_transit','dealer','customer_owned','retail'];
  codes constant text[] := array['negative_balance','ledger_drift','over_allocated','possible_duplicate','ownership_mismatch','unknown_position','weight_variance','stale_in_transit'];
begin
  if jsonb_typeof(p) <> 'object' then raise exception 'Payload must be an object' using errcode = '22023'; end if;
  if p_command in ('register','sites','bundles','integrity','retail.sites','retail.trace','retail.reconciliation') then a := private.olo_actor(private.olo_reader_roles());
  elsif p_command in ('retail.designate','retail.remove') then a := private.olo_actor(array['owner','admin']);
  else raise exception 'Unknown inventory authority command' using errcode = '22023'; end if;
  company := (a->>'company')::uuid; actor := (a->>'actor')::uuid; v_role := a->>'role';
  v_values := v_role = any(private.p6_cost_roles());
  v_page := greatest(least(coalesce((p->>'page')::integer, 1), 1000), 1);
  v_search := nullif(btrim(coalesce(p->>'search', '')), '');
  if v_search is not null and length(v_search) > 60 then raise exception 'Search for at most 60 characters' using errcode = '22023'; end if;
  v_site := nullif(p->>'site_id', '')::uuid;
  if v_site is not null and not exists (select 1 from public.branches b where b.company_id = company and b.id = v_site) then
    raise exception 'Choose a site from this company' using errcode = '42501';
  end if;

  case p_command
  when 'register' then
    return private.p10_register(company);

  when 'sites' then
    return jsonb_build_object('sites', coalesce((select jsonb_agg(jsonb_build_object('site_id', s.site_id, 'site', coalesce(s.site_name, 'No site recorded'),
        'retail', s.retail, 'states', s.states, 'kg', s.kg, 'bundles', s.n) order by s.site_name nulls last)
      from (select x.site_id, x.site_name, bool_or(x.retail) retail, jsonb_object_agg(x.state, jsonb_build_object('count', x.n, 'kg', x.kg)) states,
          sum(x.kg) kg, sum(x.n) n
        from (select b.site_id, b.site_name, b.retail, b.state, count(*) n, round(sum(b.measured_kg), 3) kg from private.p10_bundles(company) b
          group by b.site_id, b.site_name, b.retail, b.state) x group by x.site_id, x.site_name) s), '[]'::jsonb));

  when 'bundles' then
    v_state := nullif(p->>'state', '');
    if v_state is not null and not (v_state = any(states || array['variance'])) then raise exception 'Unknown stock state' using errcode = '22023'; end if;
    with r as (select b.* from private.p10_bundles(company) b
      where (v_state is null or b.state = v_state or (v_state = 'variance' and abs(b.variance_percent) > b.tolerance_percent))
        and (v_site is null or b.site_id = v_site)
        and (v_search is null or b.bundle_number ilike '%' || v_search || '%' or b.profile_code ilike '%' || v_search || '%' or b.profile_name ilike '%' || v_search || '%'))
    select count(*), coalesce(jsonb_agg(to_jsonb(q) - 'rn' order by q.updated_at desc, q.id) filter (where q.rn > (v_page - 1) * 10 and q.rn <= v_page * 10), '[]'::jsonb)
    into v_total, v_rows from (select r.*, row_number() over (order by r.updated_at desc, r.id) rn from r) q;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page);

  when 'integrity' then
    v_code := nullif(p->>'code', '');
    if v_code is not null and not (v_code = any(codes)) then raise exception 'Unknown integrity check' using errcode = '22023'; end if;
    with r as (select i.* from private.p10_integrity(company) i), c as (select r.code, count(*) n from r group by r.code)
    select (select count(*) from r where v_code is null or r.code = v_code),
      jsonb_build_object('counts', coalesce((select jsonb_object_agg(c.code, c.n) from c), '{}'::jsonb),
        'rows', coalesce((select jsonb_agg(to_jsonb(q) - 'rn' order by q.rn) from (select r.*, row_number() over (order by case r.severity when 'critical' then 0 else 1 end, r.code, r.label, r.record_id) rn
          from r where v_code is null or r.code = v_code) q where q.rn > (v_page - 1) * 10 and q.rn <= v_page * 10), '[]'::jsonb))
    into v_total, v_rows;
    return v_rows || jsonb_build_object('total', v_total, 'page', v_page);

  when 'retail.sites' then
    return jsonb_build_object('sites', coalesce((select jsonb_agg(jsonb_build_object('site_id', r.branch_id, 'label', r.label, 'branch', b.branch_name, 'branch_type', b.branch_type,
        'note', r.note, 'designated_at', r.designated_at, 'designated_by', (select u.full_name from public.app_users u where u.id = r.designated_by),
        'on_hand', (select jsonb_build_object('bundles', count(*), 'kg', coalesce(round(sum(x.measured_kg), 3), 0), 'single_pieces', count(*) filter (where x.pieces = 1))
          from private.p10_bundles(company) x where x.site_id = r.branch_id),
        'received_30d', (select jsonb_build_object('lines', count(*), 'kg', coalesce(sum(l.weight_kg), 0)) from public.stock_transfer_lines l
          join public.stock_transfers t on t.company_id = l.company_id and t.id = l.transfer_id
          where l.company_id = company and t.to_branch_id = r.branch_id and l.state = 'received' and coalesce(l.resolved_at, t.closed_at) >= pg_catalog.now() - interval '30 days'),
        'sold_30d', (select jsonb_build_object('sales', count(*), 'kg', coalesce(sum((c.priced_stock->>'kg')::numeric), 0))
          || case when v_values then jsonb_build_object('invoiced', coalesce(sum(i.grand_total), 0), 'paid', coalesce(sum(i.amount_paid), 0)) else '{}'::jsonb end
          from public.counter_sales c join public.profile_stock_batches s on s.company_id = c.company_id and s.id = c.stock_batch_id
          join public.invoices i on i.company_id = c.company_id and i.id = c.invoice_id
          where c.company_id = company and private.p10_bundle_site(s) = r.branch_id and c.posted_at >= pg_catalog.now() - interval '30 days'))
        order by r.label)
      from public.inventory_retail_sites r join public.branches b on b.company_id = r.company_id and b.id = r.branch_id where r.company_id = company), '[]'::jsonb),
      'candidates', case when v_role in ('owner','admin') then coalesce((select jsonb_agg(jsonb_build_object('site_id', b.id, 'branch', b.branch_name, 'branch_type', b.branch_type) order by b.branch_name)
        from public.branches b where b.company_id = company and coalesce(b.is_active, true)
          and not exists (select 1 from public.inventory_retail_sites r where r.company_id = b.company_id and r.branch_id = b.id)), '[]'::jsonb) else '[]'::jsonb end,
      'values_visible', v_values);

  when 'retail.designate' then
    if v_site is null then raise exception 'Choose the retail counter site' using errcode = '22023'; end if;
    v_label := btrim(coalesce(p->>'label', ''));
    if length(v_label) not between 2 and 80 then raise exception 'Name the retail counter in 2 to 80 characters' using errcode = '22023'; end if;
    if not exists (select 1 from public.branches b where b.company_id = company and b.id = v_site and coalesce(b.is_active, true)) then
      raise exception 'Choose an active site' using errcode = '23514';
    end if;
    insert into public.inventory_retail_sites(company_id, branch_id, label, note, designated_by)
    values (company, v_site, v_label, nullif(btrim(coalesce(p->>'note', '')), ''), actor) returning * into site;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'inventory_retail_site.designated', 'branch', v_site, jsonb_build_object('label', site.label, 'note', site.note));
    return to_jsonb(site);

  when 'retail.remove' then
    if v_site is null then raise exception 'Choose the retail counter site' using errcode = '22023'; end if;
    if length(btrim(coalesce(p->>'reason', ''))) not between 5 and 300 then raise exception 'Give a reason of 5 to 300 characters' using errcode = '22023'; end if;
    delete from public.inventory_retail_sites where company_id = company and branch_id = v_site returning * into site;
    if not found then raise exception 'That site is not a retail counter' using errcode = '23514'; end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'inventory_retail_site.removed', 'branch', v_site, jsonb_build_object('label', site.label, 'reason', btrim(p->>'reason')));
    return jsonb_build_object('removed', v_site);

  when 'retail.trace' then
    return private.p10_trace(company, (p->>'stock_batch_id')::uuid, v_values);

  when 'retail.reconciliation' then
    -- Bundles received at a retail counter, newest first, each with its kg balance.
    with roots as (
      select distinct on (l.batch_id) l.batch_id, t.to_branch_id, coalesce(l.resolved_at, t.closed_at, t.issued_at) received_at, t.transfer_number
      from public.stock_transfer_lines l join public.stock_transfers t on t.company_id = l.company_id and t.id = l.transfer_id
      join public.inventory_retail_sites r on r.company_id = t.company_id and r.branch_id = t.to_branch_id
      where l.company_id = company and l.state = 'received' and (v_site is null or t.to_branch_id = v_site)
      order by l.batch_id, coalesce(l.resolved_at, t.closed_at, t.issued_at) desc
    ), numbered as (select r.*, row_number() over (order by r.received_at desc, r.batch_id) rn, count(*) over () total from roots r)
    select coalesce(max(n.total), 0), coalesce(jsonb_agg(jsonb_build_object('bundle_id', n.batch_id, 'site', (select x.label from public.inventory_retail_sites x
        where x.company_id = company and x.branch_id = n.to_branch_id), 'transfer_number', n.transfer_number, 'received_at', n.received_at,
        'trace', (select jsonb_build_object('root', t->'root', 'balance', t->'balance', 'financial', t->'financial', 'sales', jsonb_array_length(t->'sales'),
          'bundles', jsonb_array_length(t->'bundles')) from private.p10_trace(company, n.batch_id, v_values) t)) order by n.rn)
        filter (where n.rn > (v_page - 1) * 10 and n.rn <= v_page * 10), '[]'::jsonb)
    into v_total, v_rows from numbered n;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page, 'values_visible', v_values);
  end case;
end $$;

revoke all on function private.p10_bundle_site(public.profile_stock_batches), private.p10_ledger_owner(public.profile_stock_batches),
  private.p10_open_reservation(uuid, uuid), private.p10_bundles(uuid), private.p10_register(uuid), private.p10_integrity(uuid),
  private.p10_trace(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.inventory_authority_command(text, jsonb) from public, anon;
grant execute on function public.inventory_authority_command(text, jsonb) to authenticated;
commit;
