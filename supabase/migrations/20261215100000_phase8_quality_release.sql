-- Phase 8: quality management and traceability (directive §24–26).
--   §24  one material-release decision. private.p8_release_decision reads every hold the existing guards enforce
--        (recall, heat and supplier-lot laboratory, in-process and laboratory job holds, containment, finishing receipt,
--        final stock inspection) and adds four restriction kinds the system did not have: customer, drawing revision,
--        supplier lot and material identity. Open quality recalls still win over heat-recall release (20261207210000);
--        nothing here releases material. Restrictions are enforced at billet allocation, issue and consumption,
--        production start, packing, finished-goods transfer, stock transfer and dispatch. A concession is a second
--        person's approval for one customer, with an expiry; it can waive only a customer or drawing-revision
--        restriction, never a recall, laboratory, inspection or containment hold.
--   §25  genealogy gains heat-treatment batches, customer returns, remelted process scrap, suppliers and customers;
--        a descendants read lists what a failed result touches, with its holds, dispatches and customers.
--   §26  SPC capability is shown only when it means something (25 or more readings, both specification limits, no
--        reading outside the individuals-chart control limits); defect Pareto and first-pass yield with sample-size
--        flags; a register of engineering documents (control plan, PFMEA, MSA, PPAP, first-article inspection) with
--        a second-person approval. Approval records an internal review. It is not a certification.
-- Additive only.

-- ---------------------------------------------------------------- §24 restrictions and concessions
create table public.quality_material_restrictions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  restriction_kind text not null check (restriction_kind in ('customer','drawing_revision','supplier_lot','material_identity')),
  subject_kind text not null check (subject_kind in ('heat','supplier_lot','legacy_lot','charge_lot','scrap','billet','job','finishing',
    'packaging','stock','supplier','drawing_revision')),
  subject_id uuid not null,
  customer_id uuid,
  reason text not null check (length(btrim(reason)) between 8 and 1000),
  opened_by uuid not null,
  opened_at timestamptz not null default clock_timestamp(),
  lifted_by uuid,
  lifted_at timestamptz,
  lift_note text check (lift_note is null or length(btrim(lift_note)) between 8 and 1000),
  unique (company_id, id),
  foreign key (company_id, customer_id) references public.customers(company_id, id),
  foreign key (company_id, opened_by) references public.app_users(company_id, id),
  foreign key (company_id, lifted_by) references public.app_users(company_id, id),
  check (num_nonnulls(lifted_by, lifted_at, lift_note) in (0, 3)),
  check (lifted_by is null or lifted_by <> opened_by),
  check ((restriction_kind = 'customer') = (customer_id is not null)),
  check ((restriction_kind = 'drawing_revision') = (subject_kind = 'drawing_revision')),
  check (restriction_kind <> 'supplier_lot' or subject_kind in ('supplier_lot','legacy_lot','charge_lot','scrap','supplier')),
  check (subject_kind <> 'supplier' or restriction_kind = 'supplier_lot')
);
create unique index p8_restriction_open on public.quality_material_restrictions(company_id, restriction_kind, subject_kind, subject_id,
  coalesce(customer_id, '00000000-0000-0000-0000-000000000000'::uuid)) where lifted_at is null;
create index p8_restriction_subject on public.quality_material_restrictions(company_id, subject_kind, subject_id) where lifted_at is null;
create index p8_restriction_history on public.quality_material_restrictions(company_id, opened_at desc, id);
alter table public.quality_material_restrictions enable row level security;
revoke all on public.quality_material_restrictions from public, anon, authenticated, service_role;

create table public.quality_concessions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  restriction_id uuid not null,
  customer_id uuid not null,
  reason text not null check (length(btrim(reason)) between 8 and 1000),
  valid_until date not null,
  requested_by uuid not null,
  requested_at timestamptz not null default clock_timestamp(),
  approved_by uuid,
  approved_at timestamptz,
  approval_note text check (approval_note is null or length(btrim(approval_note)) between 5 and 500),
  revoked_by uuid,
  revoked_at timestamptz,
  revoke_note text check (revoke_note is null or length(btrim(revoke_note)) between 8 and 500),
  unique (company_id, id),
  foreign key (company_id, restriction_id) references public.quality_material_restrictions(company_id, id),
  foreign key (company_id, customer_id) references public.customers(company_id, id),
  foreign key (company_id, requested_by) references public.app_users(company_id, id),
  foreign key (company_id, approved_by) references public.app_users(company_id, id),
  foreign key (company_id, revoked_by) references public.app_users(company_id, id),
  check (num_nonnulls(approved_by, approved_at, approval_note) in (0, 3)),
  check (approved_by is null or approved_by <> requested_by),
  check (num_nonnulls(revoked_by, revoked_at, revoke_note) in (0, 3))
);
create index p8_concession_restriction on public.quality_concessions(company_id, restriction_id, customer_id);
alter table public.quality_concessions enable row level security;
revoke all on public.quality_concessions from public, anon, authenticated, service_role;

-- An approved concession keeps its customer, scope and expiry; only revocation may follow.
create function private.p8_concession_fixed() returns trigger language plpgsql as $$
begin
  if old.approved_at is not null and (new.restriction_id, new.customer_id, new.reason, new.valid_until, new.requested_by, new.approved_by, new.approved_at)
      is distinct from (old.restriction_id, old.customer_id, old.reason, old.valid_until, old.requested_by, old.approved_by, old.approved_at) then
    raise exception 'An approved concession is fixed; revoke it and request a new one' using errcode = '23514';
  end if;
  if old.revoked_at is not null and new is distinct from old then
    raise exception 'A revoked concession is closed' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger p8_concession_fixed before update on public.quality_concessions for each row execute function private.p8_concession_fixed();

create function private.p8_restriction_fixed() returns trigger language plpgsql as $$
begin
  if (new.restriction_kind, new.subject_kind, new.subject_id, new.customer_id, new.reason, new.opened_by, new.opened_at)
      is distinct from (old.restriction_kind, old.subject_kind, old.subject_id, old.customer_id, old.reason, old.opened_by, old.opened_at)
    or (old.lifted_at is not null and new is distinct from old) then
    raise exception 'A restriction is fixed once opened; lift it and open another' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger p8_restriction_fixed before update on public.quality_material_restrictions for each row execute function private.p8_restriction_fixed();

create function private.p8_material_kinds() returns text[] language sql immutable as $$
  select array['heat','supplier_lot','legacy_lot','charge_lot','scrap','billet','job','finishing','packaging','stock','packed',
    'transformation','treatment','return'] $$;

-- Every open restriction that reaches this material: on the material or an ancestor in the material lineage, on a
-- drawing revision a job in that lineage was made to, or on the supplier of a supplier lot or charge lot in it.
-- blocking: a customer restriction blocks only that customer; with no customer it is reported, not enforced.
create function private.p8_restriction_hits(p_company uuid, p_kind text, p_id uuid, p_customer uuid)
returns table (restriction_id uuid, restriction_kind text, subject_kind text, subject_id uuid, customer_id uuid, reason text,
  blocking boolean, concession_id uuid)
language sql stable security definer set search_path = pg_catalog as $$
  with anc as materialized (select w.kind, w.id from private.fs_trace_walk(p_company, p_kind, p_id, false, true) w),
  hit as (
    select r.* from public.quality_material_restrictions r
    where r.company_id = p_company and r.lifted_at is null and (
      exists (select 1 from anc where (anc.kind, anc.id) = (r.subject_kind, r.subject_id))
      or (r.subject_kind = 'drawing_revision' and exists (select 1 from anc join public.production_jobs j on (j.company_id, j.id) = (p_company, anc.id)
        where anc.kind = 'job' and j.approved_drawing_revision_id = r.subject_id))
      or (r.subject_kind = 'supplier' and exists (
        select 1 from anc join public.outsourced_billet_batches s on (s.company_id, s.id) = (p_company, anc.id)
          where anc.kind = 'supplier_lot' and s.vendor_id = r.subject_id
        union all select 1 from anc join public.foundry_external_aluminium_sources s on (s.company_id, s.id) = (p_company, anc.id)
          where anc.kind = 'charge_lot' and s.vendor_id = r.subject_id
        union all select 1 from anc join public.foundry_aluminium_scrap s on (s.company_id, s.id) = (p_company, anc.id)
          where anc.kind = 'scrap' and s.vendor_id = r.subject_id)))
  )
  select h.id, h.restriction_kind, h.subject_kind, h.subject_id, h.customer_id,
    case h.restriction_kind
      when 'customer' then 'Restricted for ' || coalesce(cu.company_name, cu.customer_name, 'a customer') || ': ' || h.reason
      when 'drawing_revision' then 'Made to a restricted drawing revision: ' || h.reason
      when 'supplier_lot' then 'Supplier material restricted: ' || h.reason
      else 'Material identity is in question: ' || h.reason end,
    h.restriction_kind <> 'customer' or coalesce(h.customer_id = p_customer, false),
    case when p_customer is not null and h.restriction_kind in ('customer','drawing_revision') then (
      select k.id from public.quality_concessions k
      where (k.company_id, k.restriction_id, k.customer_id) = (p_company, h.id, p_customer)
        and k.approved_at is not null and k.revoked_at is null and k.valid_until >= private.ist_today()
      order by k.approved_at desc, k.id limit 1) end
  from hit h left join public.customers cu on (cu.company_id, cu.id) = (p_company, h.customer_id)
$$;
revoke all on function private.p8_restriction_hits(uuid, text, uuid, uuid) from public, anon, authenticated, service_role;

create function private.p8_hold(p_code text, p_kind text, p_id uuid, p_reason text) returns jsonb language sql immutable as $$
  select jsonb_build_object('code', p_code, 'kind', p_kind, 'id', p_id, 'reason', p_reason) $$;

-- The authoritative release decision for one material record, optionally for one customer.
--   holds       enforced today by the guards at each movement (and, for restrictions, by p8_assert_unrestricted)
--   advisories  evaluated and shown, not enforced by a movement guard: open NCR, open rework order, heat treatment
--               not yet released, a customer restriction when no customer is in view (owner decision D-19)
--   concessions restrictions waived for this customer by an approved, unexpired concession
create function private.p8_release_decision(p_company uuid, p_kind text, p_id uuid, p_customer uuid default null)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare holds jsonb := '[]'; advisories jsonb := '[]'; waived jsonb := '[]'; n record; r record; reason text; b public.profile_stock_batches;
  nodes integer := 0;
begin
  if not (p_kind = any(private.p8_material_kinds())) then raise exception 'Choose a material record' using errcode = '22023'; end if;
  if not exists (select 1 from private.fs_trace_nodes t where (t.company_id, t.kind, t.id) = (p_company, p_kind, p_id)) then
    raise exception 'Material is unavailable for this company' using errcode = '42501';
  end if;
  if p_customer is not null and not exists (select 1 from public.customers c where (c.company_id, c.id) = (p_company, p_customer)) then
    raise exception 'Customer is unavailable for this company' using errcode = '42501';
  end if;
  reason := private.fs_quality_recall_hold(p_company, p_kind, p_id);
  if reason is not null then holds := holds || private.p8_hold('recall', p_kind, p_id, reason); end if;

  for n in select w.kind, w.id from private.fs_trace_walk(p_company, p_kind, p_id, false, true) w loop
    nodes := nodes + 1;
    if n.kind = 'heat' and private.fs_physical_billet_lab_hold(p_company, n.id, null) then
      holds := holds || private.p8_hold('chemistry', n.kind, n.id, 'The heat''s chemistry or laboratory result is not released');
    elsif n.kind = 'supplier_lot' and private.fs_physical_billet_lab_hold(p_company, null, n.id) then
      holds := holds || private.p8_hold('chemistry', n.kind, n.id, 'The supplier lot''s laboratory result is not released');
    elsif n.kind = 'job' then
      reason := coalesce(private.fs_quality_job_hold(p_company, n.id),
        case private.fs_job_quality_hold(p_company, n.id)
          when 'sample_due' then 'A required in-process sample is due or was missed'
          when 'sample_failed' then 'An in-process sample failed and has no passing retest'
          when 'laboratory_hold' then 'A laboratory request on this job is not reviewed and released' end);
      if reason is not null then holds := holds || private.p8_hold('inspection', n.kind, n.id, reason); end if;
      for r in select c.containment_number, c.defect from public.quality_containments c
        where (c.company_id, c.production_job_id) = (p_company, n.id) and c.status in ('open','partially_resolved') order by c.containment_number loop
        holds := holds || private.p8_hold('containment', n.kind, n.id, 'Containment ' || r.containment_number || ' is open: ' || r.defect);
      end loop;
      for r in select q.ncr_number, q.title from public.quality_ncrs q
        where (q.company_id, q.production_job_id, q.status) = (p_company, n.id, 'open') order by q.ncr_number loop
        advisories := advisories || private.p8_hold('nonconformance', n.kind, n.id, 'NCR ' || r.ncr_number || ' is open: ' || r.title);
      end loop;
      for r in select o.method from public.quality_rework_orders o join public.quality_inspections i on (i.company_id, i.id) = (o.company_id, o.inspection_id)
        where (i.company_id, i.production_job_id) = (p_company, n.id) and o.resolution_id is null loop
        advisories := advisories || private.p8_hold('rework', n.kind, n.id, 'A ' || replace(r.method, '_', ' ') || ' rework order is not resolved');
      end loop;
      for r in select t.batch_number, t.status from public.treatment_inputs ti join public.treatment_batches t on (t.company_id, t.id) = (ti.company_id, ti.batch_id)
        where (ti.company_id, ti.production_job_id) = (p_company, n.id) and t.status not in ('released','partially_released') order by t.batch_number loop
        advisories := advisories || private.p8_hold('heat_treatment', n.kind, n.id, 'Treatment batch ' || r.batch_number || ' is ' || replace(r.status, '_', ' '));
      end loop;
    elsif n.kind = 'finishing' then
      reason := private.fs_finishing_release_hold(p_company, n.id);
      if reason is not null then
        holds := holds || private.p8_hold('finishing', n.kind, n.id, case reason
          when 'finishing_receipt_open' then 'The finishing receipt is not complete'
          when 'finishing_custody_mismatch' then 'The finishing custody balance does not match the received weight'
          when 'finishing_inspection_hold' then 'The finishing inspection is not approved'
          when 'sample_due' then 'A required in-process sample is due or was missed'
          when 'sample_failed' then 'An in-process sample failed and has no passing retest'
          when 'laboratory_hold' then 'A laboratory request on the job is not reviewed and released'
          else reason end);
      end if;
    elsif n.kind = 'stock' then
      select * into b from public.profile_stock_batches s where (s.company_id, s.id) = (p_company, n.id);
      if b.id is not null and (b.qc_status not in ('released','not_required')
          or coalesce(private.fs_latest_stock_inspection(p_company, b.id), 'approved') <> 'approved') then
        holds := holds || private.p8_hold('final_inspection', n.kind, n.id, 'Final inspection has not released this stock (QC status ' || b.qc_status || ')');
      end if;
    end if;
  end loop;

  for r in select * from private.p8_restriction_hits(p_company, p_kind, p_id, p_customer) h order by h.restriction_kind, h.restriction_id loop
    if not r.blocking then
      advisories := advisories || (private.p8_hold('restriction_customer', r.subject_kind, r.subject_id, r.reason) || jsonb_build_object('restriction_id', r.restriction_id));
    elsif r.concession_id is not null then
      waived := waived || jsonb_build_object('restriction_id', r.restriction_id, 'concession_id', r.concession_id, 'reason', r.reason);
    else
      holds := holds || (private.p8_hold('restriction_' || r.restriction_kind, r.subject_kind, r.subject_id, r.reason) || jsonb_build_object('restriction_id', r.restriction_id));
    end if;
  end loop;

  return jsonb_build_object('kind', p_kind, 'id', p_id, 'customer_id', p_customer, 'released', jsonb_array_length(holds) = 0,
    'holds', holds, 'advisories', advisories, 'concessions', waived, 'lineage_records', nodes, 'evaluated_at', clock_timestamp());
end $$;
revoke all on function private.p8_release_decision(uuid, text, uuid, uuid) from public, anon, authenticated, service_role;

-- Enforcement of restrictions at a movement. Cheap when no restriction is open. The triggers are named a0_* so the
-- restriction is reported before any other refusal at the same movement.
create function private.p8_assert_unrestricted(p_company uuid, p_kind text, p_id uuid, p_customer uuid, p_point text) returns void
language plpgsql stable security definer set search_path = pg_catalog as $$
declare r record;
begin
  if p_id is null or not exists (select 1 from public.quality_material_restrictions x where x.company_id = p_company and x.lifted_at is null) then
    return;
  end if;
  select * into r from private.p8_restriction_hits(p_company, p_kind, p_id, p_customer) h where h.blocking and h.concession_id is null
    order by h.restriction_kind, h.restriction_id limit 1;
  if found then
    raise exception '% refused. %', p_point, r.reason using errcode = '23514';
  end if;
end $$;
revoke all on function private.p8_assert_unrestricted(uuid, text, uuid, uuid, text) from public, anon, authenticated, service_role;

create function private.p8_order_customer(p_company uuid, p_order uuid) returns uuid language sql stable security definer set search_path = pg_catalog as $$
  select o.customer_id from public.orders o where (o.company_id, o.id) = (p_company, p_order) $$;
revoke all on function private.p8_order_customer(uuid, uuid) from public, anon, authenticated, service_role;

create function private.p8_guard_billet() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare customer uuid;
begin
  if new.production_job_id is null or (tg_op = 'UPDATE' and old.production_job_id is not distinct from new.production_job_id
      and (old.status is not distinct from new.status or new.status not in ('allocated','issued','consumed'))) then
    return new;
  end if;
  select private.p8_order_customer(j.company_id, j.order_id) into customer from public.production_jobs j where (j.company_id, j.id) = (new.company_id, new.production_job_id);
  perform private.p8_assert_unrestricted(new.company_id, 'billet', new.id, customer,
    case when new.status = 'consumed' then 'Billet consumption' when new.status = 'issued' then 'Billet issue' else 'Billet allocation' end);
  perform private.p8_assert_unrestricted(new.company_id, 'job', new.production_job_id, customer, 'Billet allocation');
  return new;
end $$;
create trigger a0_p8_guard_billet before insert or update of production_job_id, status on public.foundry_billets
  for each row execute function private.p8_guard_billet();

create function private.p8_guard_billet_issue() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare customer uuid;
begin
  select private.p8_order_customer(j.company_id, j.order_id) into customer from public.production_jobs j where (j.company_id, j.id) = (new.company_id, new.production_job_id);
  perform private.p8_assert_unrestricted(new.company_id, 'billet', new.billet_id, customer, 'Billet issue');
  perform private.p8_assert_unrestricted(new.company_id, 'job', new.production_job_id, customer, 'Billet issue');
  return new;
end $$;
create trigger a0_p8_guard_billet_issue before insert on public.production_billet_issues
  for each row execute function private.p8_guard_billet_issue();

create function private.p8_guard_job_start() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.status = 'in_progress' and old.status is distinct from 'in_progress' then
    perform private.p8_assert_unrestricted(new.company_id, 'job', new.id, private.p8_order_customer(new.company_id, new.order_id), 'Production start');
  end if;
  return new;
end $$;
create trigger a0_p8_guard_job_start before update of status on public.production_jobs
  for each row execute function private.p8_guard_job_start();

create function private.p8_guard_packaging() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    perform private.p8_assert_unrestricted(new.company_id, case when new.finishing_job_id is null then 'job' else 'finishing' end,
      coalesce(new.finishing_job_id, new.production_job_id), private.p8_order_customer(new.company_id, new.order_id), 'Packing');
  end if;
  return new;
end $$;
create trigger a0_p8_guard_packaging before insert or update of status on public.packaging_jobs
  for each row execute function private.p8_guard_packaging();

create function private.p8_guard_packed() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare customer uuid;
begin
  select private.p8_order_customer(d.company_id, d.order_id) into customer from public.dispatches d where (d.company_id, d.id) = (new.company_id, new.dispatch_id);
  if new.profile_stock_batch_id is not null then
    perform private.p8_assert_unrestricted(new.company_id, 'stock', new.profile_stock_batch_id, customer, 'Dispatch');
  elsif new.source_kind = 'production' and new.source_line_id is not null then
    perform private.p8_assert_unrestricted(new.company_id, 'job', new.source_line_id, customer, 'Dispatch');
  end if;
  return new;
end $$;
create trigger a0_p8_guard_packed before insert or update of profile_stock_batch_id, source_line_id, dispatch_id on public.packing_list_items
  for each row execute function private.p8_guard_packed();

create function private.p8_guard_fg_transfer() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
declare b public.prepared_physical_bundles;
begin
  select * into b from public.prepared_physical_bundles p where (p.company_id, p.id) = (new.company_id, new.bundle_id);
  if b.source_kind = 'production' then
    perform private.p8_assert_unrestricted(new.company_id, 'job', b.source_line_id, private.p8_order_customer(new.company_id, new.order_id), 'Finished-goods transfer');
  end if;
  return new;
end $$;
create trigger a0_p8_guard_fg_transfer before insert on public.fg_transfer_bundles
  for each row execute function private.p8_guard_fg_transfer();

create function private.p8_guard_stock_transfer() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  perform private.p8_assert_unrestricted(new.company_id, 'stock', new.batch_id, null, 'Stock transfer');
  return new;
end $$;
create trigger a0_p8_guard_stock_transfer before insert on public.stock_transfer_lines
  for each row execute function private.p8_guard_stock_transfer();

revoke all on function private.p8_guard_billet(), private.p8_guard_billet_issue(), private.p8_guard_job_start(), private.p8_guard_packaging(),
  private.p8_guard_packed(), private.p8_guard_fg_transfer(), private.p8_guard_stock_transfer(), private.p8_concession_fixed(),
  private.p8_restriction_fixed() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- §25 genealogy
-- Same columns as 20261202100000; five more sources. Treatment batches and customer returns carry material; remelted
-- process scrap, suppliers and customers are shown in the genealogy but do not carry holds (a remelted heat is tested
-- on its own chemistry; a supplier or customer is not material).
create or replace view private.fs_trace_source_edges as
select s.company_id, 'foundry_charge_lines'::text source_table, l.id source_id,
  case when l.scrap_lot_id is not null then 'scrap' else 'charge_lot' end parent_kind,
  coalesce(l.scrap_lot_id, l.external_lot_id) parent_id, 'heat'::text child_kind, s.heat_id child_id,
  l.charge_kg quantity_kg, s.posted_at occurred_at, true material
from public.foundry_charge_sheets s join public.foundry_charge_lines l on (l.company_id, l.sheet_id) = (s.company_id, s.id)
where coalesce(l.scrap_lot_id, l.external_lot_id) is not null
union all select b.company_id, 'foundry_billets', b.id, case when b.foundry_batch_id is not null then 'heat' else 'supplier_lot' end,
  coalesce(b.foundry_batch_id, b.outsourced_batch_id), 'billet', b.id,
  coalesce(b.measured_weight_kg, b.weight_kg), b.created_at, true
from public.foundry_billets b where coalesce(b.foundry_batch_id, b.outsourced_batch_id) is not null
union all select b.company_id, 'foundry_billets', b.id, 'billet', b.id, 'job', b.production_job_id,
  coalesce(b.measured_weight_kg, b.weight_kg), b.allocated_at, true
from public.foundry_billets b where b.production_job_id is not null and b.status in ('issued', 'consumed')
union all select e.company_id, 'production_billet_issues', e.id, 'billet', e.billet_id, 'job', e.production_job_id,
  coalesce(b.measured_weight_kg, b.weight_kg), e.issued_at, true
from public.production_billet_issues e join public.foundry_billets b on (b.company_id, b.id) = (e.company_id, e.billet_id)
union all select b.company_id, 'billet_lot_identity_links', b.id, 'legacy_lot', b.legacy_billet_batch_id,
  case when b.foundry_batch_id is null then 'supplier_lot' else 'heat' end,
  coalesce(b.foundry_batch_id, b.outsourced_batch_id), null, b.reconciled_at, true
from public.billet_lot_identity_links b
union all select l.company_id, 'production_job_lines', l.production_job_id, 'order_line', l.order_item_id, 'job',
  l.production_job_id, l.planned_quantity_kg, null, false from public.production_job_lines l
union all select f.company_id, 'finishing_jobs', f.id, case when f.retry_of_finishing_job_id is null then 'job' else 'finishing' end,
  coalesce(f.retry_of_finishing_job_id, f.production_job_id), 'finishing', f.id, f.input_weight_kg, f.created_at, true
from public.finishing_jobs f where coalesce(f.retry_of_finishing_job_id, f.production_job_id) is not null
union all select p.company_id, 'packaging_jobs', p.id, case when p.finishing_job_id is null then 'job' else 'finishing' end,
  coalesce(p.finishing_job_id, p.production_job_id), 'packaging', p.id, p.profile_weight_kg, p.created_at, true
from public.packaging_jobs p where coalesce(p.finishing_job_id, p.production_job_id) is not null
union all select b.company_id, 'profile_stock_batches', b.id, case when b.packaging_job_id is null then 'job' else 'packaging' end,
  coalesce(b.packaging_job_id, b.production_job_id), 'stock', b.id, null, b.created_at, true
from public.profile_stock_batches b where coalesce(b.packaging_job_id, b.production_job_id) is not null
union all select l.company_id, 'bundle_transformation_lines', l.id,
  case when l.direction = 'input' then 'stock' else 'transformation' end,
  case when l.direction = 'input' then l.stock_batch_id else l.transformation_id end,
  case when l.direction = 'input' then 'transformation' else 'stock' end,
  case when l.direction = 'input' then l.transformation_id else l.stock_batch_id end, l.kg, t.recorded_at, true
from public.bundle_transformation_lines l join public.bundle_transformations t on (t.company_id, t.id) = (l.company_id, l.transformation_id)
where l.stock_batch_id is not null
union all select p.company_id, 'packing_list_items', p.id,
  case when p.profile_stock_batch_id is null then 'job' else 'stock' end,
  coalesce(p.profile_stock_batch_id, j.id), 'packed', p.id, private.packing_net_kg(p), p.created_at, true
from public.packing_list_items p join public.dispatches d on (d.company_id, d.id) = (p.company_id, p.dispatch_id)
left join public.production_jobs j on p.source_kind = 'production'
  and (j.company_id, j.order_id, j.id) = (p.company_id, d.order_id, p.source_line_id)
where coalesce(p.profile_stock_batch_id, j.id) is not null
union all select p.company_id, 'packing_list_items', p.id, 'packed', p.id, 'dispatch', p.dispatch_id,
  private.packing_net_kg(p), p.created_at, true from public.packing_list_items p
union all select l.company_id, 'invoice_packing_links', l.invoice_item_id, 'packed', l.packing_item_id, 'invoice',
  l.invoice_id, private.packing_net_kg(p), i.issued_at, true
from public.invoice_packing_links l join public.packing_list_items p on (p.company_id, p.id) = (l.company_id, l.packing_item_id)
join public.invoices i on (i.company_id, i.id) = (l.company_id, l.invoice_id)
-- Phase 8 sources
union all select ti.company_id, 'treatment_inputs', ti.id, 'job', ti.production_job_id, 'treatment', ti.batch_id,
  ti.quantity_kg, t.created_at, true
from public.treatment_inputs ti join public.treatment_batches t on (t.company_id, t.id) = (ti.company_id, ti.batch_id)
union all select r.company_id, 'connected_return_receipts', r.id, 'packed', r.packing_list_item_id, 'return', r.id,
  r.received_kg, r.received_at, true from public.connected_return_receipts r
union all select l.company_id, 'production_scrap_lines', l.id, 'job', l.production_job_id, 'scrap', l.foundry_scrap_id,
  l.weight_kg, l.created_at, false from public.production_scrap_lines l where l.foundry_scrap_id is not null
union all select d.company_id, 'dispatches', d.id, 'dispatch', d.id, 'customer', o.customer_id, d.total_weight_kg, d.actual_dispatched_at, false
from public.dispatches d join public.orders o on (o.company_id, o.id) = (d.company_id, d.order_id) where o.customer_id is not null
union all select b.company_id, 'outsourced_billet_batches', b.id, 'supplier', b.vendor_id, 'supplier_lot', b.id, null, b.created_at, false
from public.outsourced_billet_batches b where b.vendor_id is not null
union all select s.company_id, 'foundry_external_aluminium_sources', s.id, 'supplier', s.vendor_id, 'charge_lot', s.id, null, s.created_at, false
from public.foundry_external_aluminium_sources s where s.vendor_id is not null
union all select s.company_id, 'foundry_aluminium_scrap', s.id, 'supplier', s.vendor_id, 'scrap', s.id, null, s.created_at, false
from public.foundry_aluminium_scrap s where s.vendor_id is not null;

insert into public.lineage_edges
select * from private.fs_trace_source_edges e
where e.source_table in ('treatment_inputs','connected_return_receipts','production_scrap_lines','dispatches','outsourced_billet_batches',
  'foundry_external_aluminium_sources','foundry_aluminium_scrap') and (e.quantity_kg is null or e.quantity_kg >= 0)
on conflict do nothing;

create trigger p8_trace_treatment after insert or update or delete on public.treatment_inputs
  for each row execute function private.fs_trace_sync_edges('id');
create trigger p8_trace_return after insert or update of packing_list_item_id, received_kg or delete on public.connected_return_receipts
  for each row execute function private.fs_trace_sync_edges('id');
create trigger p8_trace_remelt after insert or update of foundry_scrap_id, weight_kg or delete on public.production_scrap_lines
  for each row execute function private.fs_trace_sync_edges('id');
create trigger p8_trace_customer after insert or update of order_id, total_weight_kg, actual_dispatched_at or delete on public.dispatches
  for each row execute function private.fs_trace_sync_edges('id');
create trigger p8_trace_supplier_lot after insert or update of vendor_id or delete on public.outsourced_billet_batches
  for each row execute function private.fs_trace_sync_edges('id');
create trigger p8_trace_charge_supplier after insert or update of vendor_id or delete on public.foundry_external_aluminium_sources
  for each row execute function private.fs_trace_sync_edges('id');
create trigger p8_trace_scrap_supplier after insert or update of vendor_id or delete on public.foundry_aluminium_scrap
  for each row execute function private.fs_trace_sync_edges('id');

alter view private.fs_trace_nodes rename to fs_trace_nodes_p7;
create view private.fs_trace_nodes as
select * from private.fs_trace_nodes_p7
union all select t.company_id, 'treatment', t.id, t.batch_number, t.status,
  jsonb_build_object('date', coalesce(t.ended_at, t.started_at, t.created_at),
    'weight_kg', (select sum(i.quantity_kg) from public.treatment_inputs i where (i.company_id, i.batch_id) = (t.company_id, t.id)))
from public.treatment_batches t
union all select r.company_id, 'return', r.id, 'Return ' || left(r.id::text, 8), r.status,
  jsonb_build_object('date', r.received_at, 'weight_kg', r.received_kg, 'disposition', r.disposition)
from public.connected_return_receipts r
union all select c.company_id, 'customer', c.id, coalesce(c.company_name, c.customer_name), case when c.is_active then 'active' else 'inactive' end,
  jsonb_build_object('city', c.city) from public.customers c
union all select v.company_id, 'supplier', v.id, v.vendor_name, case when v.is_active then 'active' else 'inactive' end,
  jsonb_build_object('city', v.city) from public.vendors v;
revoke all on private.fs_trace_nodes, private.fs_trace_nodes_p7 from public, anon, authenticated, service_role;

-- Everything downstream of a material record, with the holds that now apply to it: what a failed result touches.
create function private.p8_descendants(p_company uuid, p_kind text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare result jsonb;
begin
  if not exists (select 1 from private.fs_trace_nodes t where (t.company_id, t.kind, t.id) = (p_company, p_kind, p_id)) then
    raise exception 'Material is unavailable for this company' using errcode = '42501';
  end if;
  with d as materialized (
    select w.kind, w.id from private.fs_trace_walk(p_company, p_kind, p_id, true, true) w where (w.kind, w.id) <> (p_kind, p_id)
  ), listed as (
    select n.kind, n.id, n.label, n.status, n.detail,
      case when n.kind = any(private.p8_material_kinds()) then jsonb_array_length((private.p8_release_decision(p_company, n.kind, n.id)) -> 'holds') end hold_count
    from d join private.fs_trace_nodes n on (n.company_id, n.kind, n.id) = (p_company, d.kind, d.id)
    order by n.kind, n.label, n.id limit 300
  )
  select jsonb_build_object('root', jsonb_build_object('kind', p_kind, 'id', p_id), 'total', (select count(*) from d),
    'nodes', coalesce((select jsonb_agg(to_jsonb(l)) from listed l), '[]'),
    'dispatches', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'number', x.dispatch_number, 'status', x.delivery_status,
        'customer', coalesce(c.company_name, c.customer_name)) order by x.dispatch_number)
      from public.dispatches x join public.orders o on (o.company_id, o.id) = (x.company_id, x.order_id)
      left join public.customers c on (c.company_id, c.id) = (o.company_id, o.customer_id)
      where x.company_id = p_company and x.id in (select id from d where kind = 'dispatch')), '[]'),
    'customers', coalesce((select jsonb_agg(distinct coalesce(c.company_name, c.customer_name))
      from public.dispatches x join public.orders o on (o.company_id, o.id) = (x.company_id, x.order_id)
      join public.customers c on (c.company_id, c.id) = (o.company_id, o.customer_id)
      where x.company_id = p_company and x.id in (select id from d where kind = 'dispatch')), '[]'))
  into result;
  return result;
end $$;
revoke all on function private.p8_descendants(uuid, text, uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- §26 engineering documents
create table public.quality_engineering_documents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  document_kind text not null check (document_kind in ('control_plan','pfmea','msa','ppap','first_article')),
  document_number text not null check (document_number ~ '^[A-Za-z0-9][A-Za-z0-9/._-]{2,59}$'),
  revision text not null check (revision ~ '^[A-Za-z0-9._-]{1,20}$'),
  title text not null check (length(btrim(title)) between 5 and 200),
  profile_id uuid,
  customer_id uuid,
  customer_required boolean not null default false,
  reference text not null check (length(btrim(reference)) between 5 and 300),
  status text not null default 'draft' check (status in ('draft','approved','superseded')),
  prepared_by uuid not null,
  prepared_at timestamptz not null default clock_timestamp(),
  approved_by uuid,
  approved_at timestamptz,
  approval_note text check (approval_note is null or length(btrim(approval_note)) between 5 and 500),
  superseded_at timestamptz,
  unique (company_id, id),
  unique (company_id, document_number, revision),
  foreign key (company_id, profile_id) references public.aluminium_profiles(company_id, id),
  foreign key (company_id, customer_id) references public.customers(company_id, id),
  foreign key (company_id, prepared_by) references public.app_users(company_id, id),
  foreign key (company_id, approved_by) references public.app_users(company_id, id),
  check (approved_by is null or approved_by <> prepared_by),
  check ((status in ('approved','superseded')) = (approved_by is not null and approved_at is not null and approval_note is not null)),
  check ((status = 'superseded') = (superseded_at is not null)),
  check (not customer_required or customer_id is not null)
);
create unique index p8_document_one_approved on public.quality_engineering_documents(company_id, document_number) where status = 'approved';
create index p8_document_register on public.quality_engineering_documents(company_id, status, document_kind, prepared_at desc, id);
alter table public.quality_engineering_documents enable row level security;
revoke all on public.quality_engineering_documents from public, anon, authenticated, service_role;

create function private.p8_document_fixed() returns trigger language plpgsql as $$
begin
  if old.status <> 'draft' and (new.document_kind, new.document_number, new.revision, new.title, new.profile_id, new.customer_id,
      new.customer_required, new.reference, new.prepared_by, new.approved_by, new.approved_at, new.approval_note)
      is distinct from (old.document_kind, old.document_number, old.revision, old.title, old.profile_id, old.customer_id,
      old.customer_required, old.reference, old.prepared_by, old.approved_by, old.approved_at, old.approval_note) then
    raise exception 'An approved document revision is fixed; prepare a new revision' using errcode = '23514';
  end if;
  if old.status = 'superseded' and new.status <> 'superseded' then
    raise exception 'A superseded revision stays superseded' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger p8_document_fixed before update on public.quality_engineering_documents for each row execute function private.p8_document_fixed();
revoke all on function private.p8_document_fixed() from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- §26 defect Pareto and first-pass yield
-- First-pass yield: jobs whose first final inspection in the period was approved, over jobs first inspected in the
-- period. Below 20 jobs the figure is returned with sufficient = false and the page does not present it as a rate.
create function private.p8_quality_analytics(p_company uuid, p_from date, p_to date) returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  with first_inspection as (
    select distinct on (q.production_job_id) q.production_job_id, q.status, q.inspection_date
    from public.quality_inspections q
    where q.company_id = p_company and q.production_job_id is not null and q.reversal_id is null
    order by q.production_job_id, q.inspection_date, q.created_at, q.id
  ), period as (
    select * from first_inspection where (inspection_date at time zone 'Asia/Kolkata')::date between p_from and p_to
  ), scrap as (
    select l.category, sum(l.weight_kg) kg from public.production_scrap_lines l
    join public.production_jobs j on (j.company_id, j.id) = (l.company_id, l.production_job_id)
    where l.company_id = p_company and (l.created_at at time zone 'Asia/Kolkata')::date between p_from and p_to
      and not exists (select 1 from public.scrap_record_reversals r where r.scrap_record_id = l.scrap_record_id)
    group by l.category
  ), ncr as (
    select q.source_kind category, count(*) n from public.quality_ncrs q
    where q.company_id = p_company and q.status <> 'dismissed' and (q.created_at at time zone 'Asia/Kolkata')::date between p_from and p_to
    group by q.source_kind
  )
  select jsonb_build_object('from', p_from, 'to', p_to,
    'first_pass', jsonb_build_object('inspected_jobs', (select count(*) from period),
      'first_pass_jobs', (select count(*) from period where status = 'approved'),
      'rate', (select round(100.0 * count(*) filter (where status = 'approved') / nullif(count(*), 0), 1) from period),
      'sufficient', (select count(*) >= 20 from period)),
    'scrap_pareto', coalesce((select jsonb_agg(jsonb_build_object('category', s.category, 'kg', s.kg) order by s.kg desc, s.category) from scrap s), '[]'),
    'ncr_by_source', coalesce((select jsonb_agg(jsonb_build_object('category', n.category, 'count', n.n) order by n.n desc, n.category) from ncr n), '[]'))
$$;
revoke all on function private.p8_quality_analytics(uuid, date, date) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------- §26 SPC capability only when it means something
-- The chart already keeps its plan limits, alarms and rules. Capability changes: the individuals-chart control limits
-- come from the data (mean ± 2.66 × average moving range); Cp/Cpk use the within-subgroup sigma (MR̄/1.128) and
-- Pp/Ppk the overall sigma, and all four are returned only with 25 or more readings, both specification limits and no
-- reading outside the control limits. Otherwise capability_note says why there is no figure. Same signature.
do $spc$
declare definition text := pg_get_functiondef('private.ap8_spc_chart(uuid,uuid,text)'::regprocedure);
  old_cpk text := '  if v_n >= 2 and coalesce(v_sd, 0) > 0 and it.lower_limit is not null and it.upper_limit is not null then
    v_cpk := least(it.upper_limit - v_mean, v_mean - it.lower_limit) / (3 * v_sd);
  end if;';
  old_out text := '''cpk'', private.ap8_round(v_cpk, 2), ''rules'', v_rules,';
  old_decl text := '  v_cpk numeric; v_label text;';
begin
  if strpos(definition, old_cpk) = 0 or strpos(definition, old_out) = 0 or strpos(definition, old_decl) = 0 then
    raise exception 'Review the existing SPC chart before changing capability';
  end if;
  definition := replace(definition, old_decl, '  v_cpk numeric; v_label text; v_mr numeric; v_ucl numeric; v_lcl numeric; v_beyond integer := 0;
  v_cp numeric; v_pp numeric; v_ppk numeric; v_note text;');
  definition := replace(definition, old_cpk, '  if v_n >= 2 then
    select avg(abs((v_points -> i ->> ''value'')::numeric - (v_points -> (i - 1) ->> ''value'')::numeric)) into v_mr
      from generate_series(1, v_n - 1) i;
    v_ucl := v_mean + 2.66 * v_mr; v_lcl := v_mean - 2.66 * v_mr;
    select count(*) into v_beyond from jsonb_array_elements(v_points) x
      where (x ->> ''value'')::numeric > v_ucl or (x ->> ''value'')::numeric < v_lcl;
  end if;
  if it.lower_limit is null or it.upper_limit is null then
    v_note := ''Capability needs both specification limits on the inspection plan.'';
  elsif v_n < 25 then
    v_note := format(''Capability needs at least 25 readings; this chart has %s.'', v_n);
  elsif coalesce(v_mr, 0) = 0 or coalesce(v_sd, 0) = 0 then
    v_note := ''Every reading is the same value; check the measurement resolution before judging capability.'';
  elsif v_beyond > 0 then
    v_note := format(''%s reading(s) fall outside the control limits: the process is not stable, so capability is not stated.'', v_beyond);
  else
    v_cp := (it.upper_limit - it.lower_limit) / (6 * v_mr / 1.128);
    v_cpk := least(it.upper_limit - v_mean, v_mean - it.lower_limit) / (3 * v_mr / 1.128);
    v_pp := (it.upper_limit - it.lower_limit) / (6 * v_sd);
    v_ppk := least(it.upper_limit - v_mean, v_mean - it.lower_limit) / (3 * v_sd);
    v_note := ''Assumes the readings are independent and roughly normal; it does not check the measurement system.'';
  end if;');
  definition := replace(definition, old_out, '''cpk'', private.ap8_round(v_cpk, 2), ''cp'', private.ap8_round(v_cp, 2), ''pp'', private.ap8_round(v_pp, 2),
    ''ppk'', private.ap8_round(v_ppk, 2), ''control_upper'', private.ap8_round(v_ucl, 4), ''control_lower'', private.ap8_round(v_lcl, 4),
    ''beyond_control'', v_beyond, ''capability_note'', v_note, ''rules'', v_rules,');
  execute definition;
end;
$spc$;

-- ---------------------------------------------------------------- command
create function public.quality_release_command(p_command text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; company uuid; actor uuid; p jsonb := coalesce(p_payload, '{}'::jsonb); restriction public.quality_material_restrictions;
  concession public.quality_concessions; doc public.quality_engineering_documents; page integer; total bigint; rows jsonb;
  managers text[] := array['owner','admin','quality','factory_manager'];
begin
  if jsonb_typeof(p) <> 'object' then raise exception 'Payload must be an object' using errcode = '22023'; end if;
  page := greatest(coalesce((p->>'page')::integer, 1), 1);
  case p_command
  when 'decision' then
    a := private.olo_actor(private.olo_reader_roles()); company := (a->>'company')::uuid;
    return private.p8_release_decision(company, p->>'kind', (p->>'id')::uuid, nullif(p->>'customer_id', '')::uuid);

  when 'descendants' then
    a := private.olo_actor(array['owner','admin','quality','factory_manager','production_manager','dispatch_manager']); company := (a->>'company')::uuid;
    return private.p8_descendants(company, p->>'kind', (p->>'id')::uuid);

  when 'restriction.list' then
    a := private.olo_actor(private.olo_reader_roles()); company := (a->>'company')::uuid;
    select count(*) into total from public.quality_material_restrictions r
      where r.company_id = company and (coalesce(p->>'state', 'open') = 'all' or r.lifted_at is null);
    select coalesce(jsonb_agg(x order by x.opened_at desc, x.id), '[]') into rows from (
      select r.id, r.restriction_kind, r.subject_kind, r.subject_id, r.reason, r.opened_at, r.lifted_at, r.lift_note,
        coalesce(n.label, d.revision_label) subject_label, coalesce(c.company_name, c.customer_name) customer, u.full_name opened_by,
        (select count(*) from public.quality_concessions k where (k.company_id, k.restriction_id) = (r.company_id, r.id)
          and k.approved_at is not null and k.revoked_at is null and k.valid_until >= private.ist_today()) active_concessions,
        (select count(*) from public.quality_concessions k where (k.company_id, k.restriction_id) = (r.company_id, r.id)
          and k.approved_at is null and k.revoked_at is null) pending_concessions
      from public.quality_material_restrictions r
      left join private.fs_trace_nodes n on (n.company_id, n.kind, n.id) = (r.company_id, r.subject_kind, r.subject_id)
      left join public.drawing_revisions d on r.subject_kind = 'drawing_revision' and (d.company_id, d.id) = (r.company_id, r.subject_id)
      left join public.customers c on (c.company_id, c.id) = (r.company_id, r.customer_id)
      left join public.app_users u on (u.company_id, u.id) = (r.company_id, r.opened_by)
      where r.company_id = company and (coalesce(p->>'state', 'open') = 'all' or r.lifted_at is null)
      order by r.opened_at desc, r.id limit 10 offset (page - 1) * 10) x;
    return jsonb_build_object('rows', rows, 'total', total, 'page', page);

  when 'restriction.open' then
    a := private.olo_actor(managers); company := (a->>'company')::uuid; actor := (a->>'actor')::uuid;
    if p->>'subject_kind' = 'drawing_revision' then
      if not exists (select 1 from public.drawing_revisions d where (d.company_id, d.id) = (company, (p->>'subject_id')::uuid)) then
        raise exception 'Drawing revision is unavailable for this company' using errcode = '42501';
      end if;
    elsif not exists (select 1 from private.fs_trace_nodes n where (n.company_id, n.kind, n.id) = (company, p->>'subject_kind', (p->>'subject_id')::uuid)) then
      raise exception 'Choose a material record or supplier from this company' using errcode = '42501';
    end if;
    insert into public.quality_material_restrictions(company_id, restriction_kind, subject_kind, subject_id, customer_id, reason, opened_by)
    values (company, p->>'restriction_kind', p->>'subject_kind', (p->>'subject_id')::uuid, nullif(p->>'customer_id', '')::uuid, btrim(p->>'reason'), actor)
    returning * into restriction;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'quality_restriction.opened', 'quality_material_restriction', restriction.id,
      jsonb_build_object('kind', restriction.restriction_kind, 'subject_kind', restriction.subject_kind, 'subject_id', restriction.subject_id,
        'customer_id', restriction.customer_id, 'reason', restriction.reason));
    perform private.ap3_notify_roles(company, array['owner','quality','factory_manager','dispatch_manager'], 'quality_restriction', 'warning',
      'Material restricted', restriction.reason, 'quality_material_restriction', restriction.id, '/quality/release', 'p8-restriction:' || restriction.id, null);
    return jsonb_build_object('id', restriction.id,
      'descendants', case when restriction.subject_kind = any(private.p8_material_kinds())
        then (private.p8_descendants(company, restriction.subject_kind, restriction.subject_id) -> 'total') end);

  when 'restriction.lift' then
    a := private.olo_actor(managers); company := (a->>'company')::uuid; actor := (a->>'actor')::uuid;
    select * into restriction from public.quality_material_restrictions r where (r.company_id, r.id) = (company, (p->>'id')::uuid) for update;
    if restriction.id is null then raise exception 'Restriction is unavailable for this company' using errcode = '42501'; end if;
    if restriction.lifted_at is not null then raise exception 'This restriction is already lifted' using errcode = '23514'; end if;
    if restriction.opened_by = actor then raise exception 'A different person must lift the restriction' using errcode = '42501'; end if;
    update public.quality_material_restrictions set lifted_by = actor, lifted_at = clock_timestamp(), lift_note = btrim(p->>'note')
      where id = restriction.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'quality_restriction.lifted', 'quality_material_restriction', restriction.id, jsonb_build_object('note', p->>'note'));
    return jsonb_build_object('id', restriction.id);

  when 'concession.request' then
    a := private.olo_actor(array['owner','admin','quality','factory_manager','sales_manager','dispatch_manager']);
    company := (a->>'company')::uuid; actor := (a->>'actor')::uuid;
    select * into restriction from public.quality_material_restrictions r where (r.company_id, r.id) = (company, (p->>'restriction_id')::uuid);
    if restriction.id is null then raise exception 'Restriction is unavailable for this company' using errcode = '42501'; end if;
    if restriction.lifted_at is not null then raise exception 'This restriction is lifted; no concession is needed' using errcode = '23514'; end if;
    if restriction.restriction_kind not in ('customer','drawing_revision') then
      raise exception 'Only a customer or drawing-revision restriction can be waived by concession' using errcode = '23514';
    end if;
    if restriction.restriction_kind = 'customer' and restriction.customer_id is distinct from (p->>'customer_id')::uuid then
      raise exception 'A customer restriction can only be waived for that customer' using errcode = '23514';
    end if;
    if (p->>'valid_until')::date < private.ist_today() or (p->>'valid_until')::date > private.ist_today() + 180 then
      raise exception 'A concession runs from today for at most 180 days' using errcode = '22023';
    end if;
    insert into public.quality_concessions(company_id, restriction_id, customer_id, reason, valid_until, requested_by)
    values (company, restriction.id, (p->>'customer_id')::uuid, btrim(p->>'reason'), (p->>'valid_until')::date, actor) returning * into concession;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'quality_concession.requested', 'quality_concession', concession.id,
      jsonb_build_object('restriction_id', restriction.id, 'customer_id', concession.customer_id, 'valid_until', concession.valid_until));
    return jsonb_build_object('id', concession.id);

  when 'concession.approve' then
    a := private.olo_actor(array['owner','admin','quality']); company := (a->>'company')::uuid; actor := (a->>'actor')::uuid;
    select * into concession from public.quality_concessions k where (k.company_id, k.id) = (company, (p->>'id')::uuid) for update;
    if concession.id is null then raise exception 'Concession is unavailable for this company' using errcode = '42501'; end if;
    if concession.approved_at is not null or concession.revoked_at is not null then raise exception 'This concession is already decided' using errcode = '23514'; end if;
    if concession.requested_by = actor then raise exception 'A different person must approve the concession' using errcode = '42501'; end if;
    if concession.valid_until < private.ist_today() then raise exception 'This concession request has expired' using errcode = '23514'; end if;
    update public.quality_concessions set approved_by = actor, approved_at = clock_timestamp(), approval_note = btrim(p->>'note') where id = concession.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'quality_concession.approved', 'quality_concession', concession.id, jsonb_build_object('note', p->>'note'));
    return jsonb_build_object('id', concession.id);

  when 'concession.revoke' then
    a := private.olo_actor(array['owner','admin','quality']); company := (a->>'company')::uuid; actor := (a->>'actor')::uuid;
    select * into concession from public.quality_concessions k where (k.company_id, k.id) = (company, (p->>'id')::uuid) for update;
    if concession.id is null then raise exception 'Concession is unavailable for this company' using errcode = '42501'; end if;
    if concession.revoked_at is not null then raise exception 'This concession is already revoked' using errcode = '23514'; end if;
    update public.quality_concessions set revoked_by = actor, revoked_at = clock_timestamp(), revoke_note = btrim(p->>'note') where id = concession.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'quality_concession.revoked', 'quality_concession', concession.id, jsonb_build_object('note', p->>'note'));
    return jsonb_build_object('id', concession.id);

  when 'concession.list' then
    a := private.olo_actor(private.olo_reader_roles()); company := (a->>'company')::uuid;
    return coalesce((select jsonb_agg(x order by x.requested_at desc, x.id) from (
      select k.id, k.restriction_id, k.reason, k.valid_until, k.requested_at, k.approved_at, k.revoked_at, k.approval_note, k.revoke_note,
        coalesce(c.company_name, c.customer_name) customer, ru.full_name requested_by, au.full_name approved_by, k.requested_by requested_by_id,
        case when k.revoked_at is not null then 'revoked' when k.approved_at is null and k.valid_until < private.ist_today() then 'expired'
          when k.approved_at is null then 'pending' when k.valid_until < private.ist_today() then 'expired' else 'active' end state
      from public.quality_concessions k
      join public.customers c on (c.company_id, c.id) = (k.company_id, k.customer_id)
      join public.app_users ru on (ru.company_id, ru.id) = (k.company_id, k.requested_by)
      left join public.app_users au on (au.company_id, au.id) = (k.company_id, k.approved_by)
      where k.company_id = company and (p->>'restriction_id' is null or k.restriction_id = (p->>'restriction_id')::uuid)
      order by k.requested_at desc, k.id limit 50) x), '[]'::jsonb);

  when 'analytics' then
    a := private.olo_actor(private.olo_reader_roles()); company := (a->>'company')::uuid;
    if (p->>'from')::date is null or (p->>'to')::date is null or (p->>'to')::date < (p->>'from')::date
        or (p->>'to')::date - (p->>'from')::date > 366 then
      raise exception 'Choose a period of at most one year' using errcode = '22023';
    end if;
    return private.p8_quality_analytics(company, (p->>'from')::date, (p->>'to')::date);

  when 'document.list' then
    a := private.olo_actor(private.olo_reader_roles()); company := (a->>'company')::uuid;
    select count(*) into total from public.quality_engineering_documents d
      where d.company_id = company and (p->>'kind' is null or d.document_kind = p->>'kind') and (p->>'status' is null or d.status = p->>'status');
    select coalesce(jsonb_agg(x order by x.prepared_at desc, x.id), '[]') into rows from (
      select d.id, d.document_kind, d.document_number, d.revision, d.title, d.reference, d.status, d.customer_required, d.prepared_at,
        d.approved_at, d.approval_note, d.superseded_at, d.prepared_by prepared_by_id, pr.profile_code profile, coalesce(c.company_name, c.customer_name) customer,
        pu.full_name prepared_by, au.full_name approved_by
      from public.quality_engineering_documents d
      left join public.aluminium_profiles pr on (pr.company_id, pr.id) = (d.company_id, d.profile_id)
      left join public.customers c on (c.company_id, c.id) = (d.company_id, d.customer_id)
      join public.app_users pu on (pu.company_id, pu.id) = (d.company_id, d.prepared_by)
      left join public.app_users au on (au.company_id, au.id) = (d.company_id, d.approved_by)
      where d.company_id = company and (p->>'kind' is null or d.document_kind = p->>'kind') and (p->>'status' is null or d.status = p->>'status')
      order by d.prepared_at desc, d.id limit 10 offset (page - 1) * 10) x;
    return jsonb_build_object('rows', rows, 'total', total, 'page', page);

  when 'document.prepare' then
    a := private.olo_actor(array['owner','admin','quality','factory_manager','production_manager']); company := (a->>'company')::uuid; actor := (a->>'actor')::uuid;
    insert into public.quality_engineering_documents(company_id, document_kind, document_number, revision, title, profile_id, customer_id,
      customer_required, reference, prepared_by)
    values (company, p->>'document_kind', btrim(p->>'document_number'), btrim(p->>'revision'), btrim(p->>'title'), nullif(p->>'profile_id', '')::uuid,
      nullif(p->>'customer_id', '')::uuid, coalesce((p->>'customer_required')::boolean, false), btrim(p->>'reference'), actor)
    returning * into doc;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'engineering_document.prepared', 'quality_engineering_document', doc.id,
      jsonb_build_object('kind', doc.document_kind, 'number', doc.document_number, 'revision', doc.revision));
    return jsonb_build_object('id', doc.id);

  when 'document.approve' then
    a := private.olo_actor(array['owner','admin','quality']); company := (a->>'company')::uuid; actor := (a->>'actor')::uuid;
    select * into doc from public.quality_engineering_documents d where (d.company_id, d.id) = (company, (p->>'id')::uuid) for update;
    if doc.id is null then raise exception 'Document is unavailable for this company' using errcode = '42501'; end if;
    if doc.status <> 'draft' then raise exception 'Only a draft revision can be approved' using errcode = '23514'; end if;
    if doc.prepared_by = actor then raise exception 'A different person must approve the document' using errcode = '42501'; end if;
    perform 1 from public.quality_engineering_documents d where (d.company_id, d.document_number) = (company, doc.document_number) for update;
    update public.quality_engineering_documents set status = 'superseded', superseded_at = clock_timestamp()
      where (company_id, document_number, status) = (company, doc.document_number, 'approved');
    update public.quality_engineering_documents set status = 'approved', approved_by = actor, approved_at = clock_timestamp(), approval_note = btrim(p->>'note')
      where id = doc.id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'engineering_document.approved', 'quality_engineering_document', doc.id, jsonb_build_object('note', p->>'note'));
    return jsonb_build_object('id', doc.id);

  else
    raise exception 'Unsupported quality release command' using errcode = '22023';
  end case;
end $$;
revoke all on function public.quality_release_command(text, jsonb) from public, anon;
grant execute on function public.quality_release_command(text, jsonb) to authenticated;
