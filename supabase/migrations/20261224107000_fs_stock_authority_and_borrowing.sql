-- FS-08, FS-109 and FS-58. Closing the changeover to one stock ledger, resolving old billet lots that match no
-- physical metal, and a reviewed way to borrow a customer's metal.
begin;
set local lock_timeout = '10s';

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Old aggregate billet lots with no physical match
-- ---------------------------------------------------------------------------------------------------------------
create table public.billet_lot_resolutions (
  id uuid primary key, company_id uuid not null references public.companies(id), legacy_billet_batch_id uuid not null,
  outcome text not null check (outcome in ('used_before_go_live','scrapped_before_go_live','never_received','entered_twice')),
  duplicate_of_id uuid, recorded_available_kg numeric(14,3) not null check (recorded_available_kg >= 0),
  evidence text not null check (length(btrim(evidence)) between 10 and 500),
  proposed_by uuid not null, proposed_at timestamptz not null default clock_timestamp(),
  status text not null default 'proposed' check (status in ('proposed','confirmed','refused')),
  decided_by uuid, decided_at timestamptz, decision_note text check (decision_note is null or length(btrim(decision_note)) between 3 and 300),
  check ((outcome = 'entered_twice') = (duplicate_of_id is not null)), check (duplicate_of_id is distinct from legacy_billet_batch_id),
  check ((status = 'proposed') = (decided_by is null)), check ((decided_by is null) = (decided_at is null)), check (decided_by is distinct from proposed_by),
  foreign key (company_id, legacy_billet_batch_id) references private.billet_batches(company_id, id),
  foreign key (company_id, proposed_by) references public.app_users(company_id, id), foreign key (company_id, decided_by) references public.app_users(company_id, id)
);
create unique index billet_lot_resolution_live on public.billet_lot_resolutions(company_id, legacy_billet_batch_id) where status <> 'refused';
alter table public.billet_lot_resolutions enable row level security;
revoke all on public.billet_lot_resolutions from public, anon, authenticated;
create trigger fs79_audit_history after insert or update or delete on public.billet_lot_resolutions for each row execute function private.audit_row_change('inventory');

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Closing the changeover for one kind of stock
-- ---------------------------------------------------------------------------------------------------------------
create table public.stock_ledger_closures (
  id uuid primary key default gen_random_uuid(), company_id uuid not null references public.companies(id),
  material_kind text not null check (material_kind in ('inventory_item','packaging','maintenance_spare','finished_stock','foundry_billet','foundry_scrap','foundry_source','short_length','legacy_billet')),
  closed_by uuid not null, closed_at timestamptz not null default clock_timestamp(), reason text not null check (length(btrim(reason)) between 10 and 500),
  evidence jsonb not null check (jsonb_typeof(evidence) = 'object'),
  reopened_by uuid, reopened_at timestamptz, reopen_reason text check (reopen_reason is null or length(btrim(reopen_reason)) between 10 and 500),
  check ((reopened_by is null) = (reopened_at is null)), check ((reopened_by is null) = (reopen_reason is null)),
  foreign key (company_id, closed_by) references public.app_users(company_id, id), foreign key (company_id, reopened_by) references public.app_users(company_id, id)
);
create unique index stock_ledger_closure_live on public.stock_ledger_closures(company_id, material_kind) where reopened_at is null;
alter table public.stock_ledger_closures enable row level security;
revoke all on public.stock_ledger_closures from public, anon, authenticated;
create trigger fs79_audit_history after insert or update or delete on public.stock_ledger_closures for each row execute function private.audit_row_change('inventory');

create function private.fs_stock_kind_closed(p_company uuid, p_kind text) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists (select 1 from public.stock_ledger_closures where company_id = p_company and material_kind = p_kind and reopened_at is null)
$$;
revoke all on function private.fs_stock_kind_closed(uuid, text) from public, anon, authenticated;

-- What each kind holds: records with stock, records whose balance differs from the ledger, and balances that were
-- taken over from an old screen without a signed count.
create function private.fs_stock_changeover(p_company uuid) returns table(kind text, records bigint, differences bigint, unsigned_openings bigint)
language sql stable security definer set search_path = pg_catalog as $$
  with ledger as materialized (
    select a.id, a.material_kind, a.observed_opening_quantity, a.opened_with_source, a.opening_snapshot,
      coalesce(a.inventory_item_id, a.foundry_billet_id, a.maintenance_spare_part_id, a.profile_stock_batch_id, a.foundry_scrap_id, a.material_id) as record_id,
      a.observed_opening_quantity + coalesce((select sum(m.quantity) from public.stock_movements m where (m.company_id, m.account_id) = (a.company_id, a.id)), 0) as kg
    from public.stock_ledger_accounts a where a.company_id = p_company and a.material_kind <> 'customer_metal'
  ), held as (
    select 'inventory_item' as kind, i.id, i.current_stock as quantity from public.inventory_items i where i.company_id = p_company
    union all select 'packaging', p.id, p.current_stock from public.packaging_materials p where p.company_id = p_company
    union all select 'maintenance_spare', s.id, s.current_stock from public.maintenance_spare_parts s where s.company_id = p_company
    union all select 'finished_stock', b.id, (private.fs_finished_amount(b)).kg from public.profile_stock_batches b where b.company_id = p_company
    union all select 'foundry_billet', f.id, private.fs_billet_on_hand(f) from public.foundry_billets f where f.company_id = p_company
    union all select x.kind, x.id, (private.fs_stock_material(x.source, x.record)).quantity from (
      select 'foundry_scrap' as kind, 'scrap' as source, c.id, to_jsonb(c) as record from public.foundry_aluminium_scrap c where c.company_id = p_company
      union all select 'foundry_source', 'foundry_source', e.id, to_jsonb(e) from public.foundry_external_aluminium_sources e where e.company_id = p_company
      union all select 'short_length', 'short_length', r.id, to_jsonb(r) from public.remnant_lots r where r.company_id = p_company
      union all select 'legacy_billet', 'legacy_billet', l.id, to_jsonb(l) from private.billet_batches l where l.company_id = p_company) x
  )
  select h.kind, count(*) filter (where coalesce(h.quantity, 0) <> 0),
    -- Two ledgers can describe one record (its own and the general material account); each must agree.
    count(*) filter (where (coalesce(h.quantity, 0) <> 0 and not exists (select 1 from ledger l where l.record_id = h.id))
      or exists (select 1 from ledger l where l.record_id = h.id and l.kg is distinct from coalesce(h.quantity, 0))),
    count(*) filter (where coalesce(h.quantity, 0) <> 0 and exists (select 1 from ledger l where l.record_id = h.id and l.observed_opening_quantity <> 0
      and coalesce(l.opened_with_source, false) is not true and coalesce(l.opening_snapshot ->> 'basis', 'observed_projection') = 'observed_projection'
      and not exists (select 1 from public.stock_opening_verifications v where v.company_id = p_company and v.account_id = l.id)))
  from held h group by h.kind
$$;
revoke all on function private.fs_stock_changeover(uuid) from public, anon, authenticated;

-- After closing, a balance can no longer be taken over as it stands: it needs a receipt or a signed opening count.
create function private.fs_guard_closed_stock_kind() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_kind text := case new.material_kind when 'finished_profile' then 'finished_stock' when 'scrap' then 'foundry_scrap' else new.material_kind end;
begin
  -- The stock triggers offer an account on every change and keep the existing one, so only a truly new account counts.
  if new.observed_opening_quantity <> 0 and coalesce(new.opened_with_source, false) is not true and private.fs_stock_kind_closed(new.company_id, v_kind)
    and not exists (select 1 from public.stock_ledger_accounts a where a.company_id = new.company_id and a.material_kind = new.material_kind
      and coalesce(a.material_id, a.inventory_item_id, a.foundry_billet_id, a.maintenance_spare_part_id, a.profile_stock_batch_id, a.finishing_job_id, a.foundry_scrap_id)
        = coalesce(new.material_id, new.inventory_item_id, new.foundry_billet_id, new.maintenance_spare_part_id, new.profile_stock_batch_id, new.finishing_job_id, new.foundry_scrap_id)) then
    raise exception 'This stock has never been posted. Record it as a receipt or a signed opening count.' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function private.fs_guard_closed_stock_kind() from public, anon, authenticated;
create trigger fs08_guard_closed_kind before insert on public.stock_ledger_accounts for each row execute function private.fs_guard_closed_stock_kind();

-- The old aggregate billet table takes no new lots once its changeover is closed. Physical billets are the record.
create function private.fs_guard_legacy_billet_intake() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if private.fs_stock_kind_closed(new.company_id, 'legacy_billet')
    and (tg_op = 'INSERT' or new.available_weight_kg > old.available_weight_kg or new.total_weight_kg is distinct from old.total_weight_kg) then
    raise exception 'Old billet lots are closed. Receive billets against the certificate, or cast a heat.' using errcode = '23514';
  end if;
  return new;
end
$$;
revoke all on function private.fs_guard_legacy_billet_intake() from public, anon, authenticated;
create trigger a_fs109_guard_intake before insert or update on private.billet_batches for each row execute function private.fs_guard_legacy_billet_intake();

create function public.stock_authority_command(p_command text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c record; v_kind text; v_state record; v_lot private.billet_batches%rowtype; v_row public.billet_lot_resolutions%rowtype; v_id uuid; v_note text; v_outcome text; v_duplicate uuid; v_pending bigint;
  v_page integer; v_total bigint; v_rows jsonb;
begin
  if p_command in ('overview','lots') then select * into c from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager','production_manager','accounts','quality']);
  elsif p_command = 'propose_lot' then select * into c from private.ap_ctx(array['owner','admin','inventory_manager']);
  else select * into c from private.ap_ctx(array['owner','admin']); end if;

  if p_command = 'overview' then
    perform private.ap_keys(p_payload, array[]::text[]);
    return jsonb_build_object('can_close', c.role = 'owner', 'kinds', (select jsonb_agg(jsonb_build_object('kind', s.kind, 'records', s.records, 'differences', s.differences, 'unsigned', s.unsigned_openings,
        'waiting', case when s.kind = 'legacy_billet' then private.fs_open_legacy_lots(c.company_id) else 0 end,
        'closed', (select jsonb_build_object('at', x.closed_at, 'by', u.full_name, 'reason', x.reason) from public.stock_ledger_closures x left join public.app_users u on u.id = x.closed_by
          where x.company_id = c.company_id and x.material_kind = s.kind and x.reopened_at is null)) order by s.kind)
      from (select k.kind, coalesce(o.records, 0) records, coalesce(o.differences, 0) differences, coalesce(o.unsigned_openings, 0) unsigned_openings
        from unnest(array['inventory_item','packaging','maintenance_spare','finished_stock','foundry_billet','foundry_scrap','foundry_source','short_length','legacy_billet']) k(kind)
        left join private.fs_stock_changeover(c.company_id) o using (kind)) s));

  elsif p_command = 'close_kind' then
    perform private.ap_keys(p_payload, array['kind','reason']);
    if c.role <> 'owner' then raise exception 'Only the owner closes a stock changeover' using errcode = '42501'; end if;
    v_kind := p_payload ->> 'kind'; v_note := private.ap_text(p_payload ->> 'reason', 'Reason', 10, 500);
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':stock-closure:' || coalesce(v_kind, ''), 0));
    if private.fs_stock_kind_closed(c.company_id, v_kind) then raise exception 'AP: This stock is already closed.'; end if;
    select o.* into v_state from (select k kind from unnest(array[v_kind]) k) q left join private.fs_stock_changeover(c.company_id) o using (kind);
    if coalesce(v_state.differences, 0) > 0 then raise exception 'AP: % balance(s) differ from the ledger. Correct them first.', v_state.differences; end if;
    if v_kind <> 'legacy_billet' and coalesce(v_state.unsigned_openings, 0) > 0 then raise exception 'AP: % opening balance(s) have no signed count.', v_state.unsigned_openings; end if;
    if v_kind = 'legacy_billet' then
      v_pending := private.fs_open_legacy_lots(c.company_id);
      if v_pending > 0 then raise exception 'AP: % old billet lot(s) still have weight and no match. Match or resolve them first.', v_pending; end if;
    end if;
    insert into public.stock_ledger_closures(company_id, material_kind, closed_by, reason, evidence)
      values (c.company_id, v_kind, c.actor_id, v_note, jsonb_build_object('records', coalesce(v_state.records, 0), 'differences', 0, 'unsigned', coalesce(v_state.unsigned_openings, 0))) returning id into v_id;
    return jsonb_build_object('id', v_id);

  elsif p_command = 'reopen_kind' then
    perform private.ap_keys(p_payload, array['kind','reason']);
    if c.role <> 'owner' then raise exception 'Only the owner reopens a stock changeover' using errcode = '42501'; end if;
    update public.stock_ledger_closures set reopened_by = c.actor_id, reopened_at = clock_timestamp(), reopen_reason = private.ap_text(p_payload ->> 'reason', 'Reason', 10, 500)
      where company_id = c.company_id and material_kind = p_payload ->> 'kind' and reopened_at is null returning id into v_id;
    if v_id is null then raise exception 'AP: This stock is not closed.'; end if;
    return jsonb_build_object('id', v_id);

  elsif p_command = 'lots' then
    perform private.ap_keys(p_payload, array['page','status']);
    v_page := private.ap3_page(p_payload);
    with x as (select r.*, b.batch_number, b.alloy, b.temper, d.batch_number duplicate_number, p.full_name proposer, u.full_name decider, count(*) over () total
      from public.billet_lot_resolutions r join private.billet_batches b on b.id = r.legacy_billet_batch_id left join private.billet_batches d on d.id = r.duplicate_of_id
        left join public.app_users p on p.id = r.proposed_by left join public.app_users u on u.id = r.decided_by
      where r.company_id = c.company_id and (p_payload ->> 'status' is null or r.status = p_payload ->> 'status')
      order by (r.status = 'proposed') desc, r.proposed_at desc, r.id limit 10 offset (v_page - 1) * 10)
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'lot', batch_number, 'alloy', alloy, 'temper', temper, 'outcome', outcome, 'duplicate_of', duplicate_number, 'kg', recorded_available_kg,
        'evidence', evidence, 'status', status, 'proposed_by', proposer, 'proposed_at', proposed_at, 'mine', proposed_by = c.actor_id, 'decided_by', decider, 'decided_at', decided_at, 'note', decision_note)
        order by (status = 'proposed') desc, proposed_at desc, id), '[]'::jsonb), max(total) into v_rows, v_total from x;
    return jsonb_build_object('rows', v_rows, 'total', coalesce(v_total, 0), 'page', v_page, 'waiting', private.fs_open_legacy_lots(c.company_id), 'can_decide', c.role in ('owner','admin'));

  elsif p_command = 'propose_lot' then
    perform private.ap_keys(p_payload, array['request_id','lot_id','outcome','duplicate_of_id','evidence']);
    v_id := private.ap_uuid(p_payload, 'request_id'); v_outcome := p_payload ->> 'outcome'; v_duplicate := private.ap_uuid(p_payload, 'duplicate_of_id', false);
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':fs-lot-quality:' || coalesce(p_payload ->> 'lot_id', ''), 0));
    select * into v_row from public.billet_lot_resolutions where id = v_id and company_id = c.company_id;
    if v_row.id is not null then return jsonb_build_object('id', v_row.id, 'status', v_row.status); end if;
    select * into v_lot from private.billet_batches where id = private.ap_uuid(p_payload, 'lot_id') and company_id = c.company_id for update;
    if v_lot.id is null then raise exception 'AP: Choose an old billet lot of this company.'; end if;
    if exists (select 1 from public.billet_lot_identity_links l where l.company_id = c.company_id and l.legacy_billet_batch_id = v_lot.id) then raise exception 'AP: This lot is already matched to physical billets.'; end if;
    if v_duplicate is not null and not exists (select 1 from private.billet_batches b where b.id = v_duplicate and b.company_id = c.company_id) then raise exception 'AP: Choose the lot it repeats.'; end if;
    if exists (select 1 from public.billet_lot_resolutions r where r.company_id = c.company_id and r.legacy_billet_batch_id = v_lot.id and r.status <> 'refused') then raise exception 'AP: This lot already has a resolution.'; end if;
    insert into public.billet_lot_resolutions(id, company_id, legacy_billet_batch_id, outcome, duplicate_of_id, recorded_available_kg, evidence, proposed_by)
      values (v_id, c.company_id, v_lot.id, v_outcome, v_duplicate, coalesce(v_lot.available_weight_kg, 0), private.ap_text(p_payload ->> 'evidence', 'Evidence', 10, 500), c.actor_id);
    perform private.ap3_notify_roles(c.company_id, array['owner','admin'], 'stock_review', 'warning', 'Old billet lot to resolve', v_lot.batch_number || ': ' || trim_scale(coalesce(v_lot.available_weight_kg, 0)) || ' kg on record with no matching billets.',
      null, null, '/inventory/billet-reconciliation', 'billet-lot-resolution:' || v_id, c.actor_id);
    return jsonb_build_object('id', v_id, 'status', 'proposed');

  elsif p_command = 'decide_lot' then
    perform private.ap_keys(p_payload, array['id','decision','note']);
    select * into v_row from public.billet_lot_resolutions where id = private.ap_uuid(p_payload, 'id') and company_id = c.company_id for update;
    if v_row.id is null then raise exception 'AP: This resolution is not available.'; end if;
    if v_row.status <> 'proposed' then raise exception 'AP: This resolution is already decided.'; end if;
    if v_row.proposed_by = c.actor_id then raise exception 'A second person decides; you proposed this one' using errcode = '42501'; end if;
    if p_payload ->> 'decision' not in ('confirmed','refused') then raise exception 'AP: Confirm or refuse.'; end if;
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':fs-lot-quality:' || v_row.legacy_billet_batch_id::text, 0));
    update public.billet_lot_resolutions set status = p_payload ->> 'decision', decided_by = c.actor_id, decided_at = clock_timestamp(),
      decision_note = private.ap_text(p_payload ->> 'note', 'Note', 3, 300, p_payload ->> 'decision' = 'refused') where id = v_row.id;
    if p_payload ->> 'decision' = 'confirmed' then
      select * into v_lot from private.billet_batches where id = v_row.legacy_billet_batch_id for update;
      if exists (select 1 from public.billet_lot_identity_links l where l.company_id = c.company_id and l.legacy_billet_batch_id = v_lot.id) then raise exception 'AP: This lot was matched to physical billets meanwhile.'; end if;
      if coalesce(v_lot.available_weight_kg, 0) <> v_row.recorded_available_kg then raise exception 'AP: The recorded weight changed since this was proposed. Propose it again.'; end if;
      -- The lot leaves available stock through the ledger; its original record and weight stay readable.
      update private.billet_batches set available_weight_kg = 0, status = case v_row.outcome when 'used_before_go_live' then 'consumed' when 'scrapped_before_go_live' then 'depleted' else 'cancelled' end where id = v_lot.id;
    end if;
    update public.notifications set resolved_at = clock_timestamp() where company_id = c.company_id and condition_key = 'billet-lot-resolution:' || v_row.id and resolved_at is null;
    return jsonb_build_object('id', v_row.id, 'status', p_payload ->> 'decision');
  end if;
  raise exception 'AP: Unknown request.';
end
$$;
create function private.fs_open_legacy_lots(p_company uuid) returns bigint language sql stable security definer set search_path = pg_catalog as $$
  select count(*) from private.billet_batches b where b.company_id = p_company and coalesce(b.available_weight_kg, 0) > 0
    and not exists (select 1 from public.billet_lot_identity_links l where (l.company_id, l.legacy_billet_batch_id) = (b.company_id, b.id))
$$;
revoke all on function private.fs_open_legacy_lots(uuid) from public, anon, authenticated;
revoke all on function public.stock_authority_command(text, jsonb) from public, anon, authenticated;
grant execute on function public.stock_authority_command(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Borrowing a customer's metal (FS-58)
-- ---------------------------------------------------------------------------------------------------------------
-- The metal stays the customer's: it moves from "customer raw" to "lent", and comes back when it is replaced.
alter table public.toll_movements drop constraint toll_movements_check, drop constraint toll_movements_check1, drop constraint toll_movements_kind_check;
alter table public.toll_movements
  add constraint toll_movements_kind_check check (kind in ('issue','output','scrap','explained_loss','return_metal','return_scrap','borrow','borrow_replace')),
  add constraint toll_movements_check check ((kind in ('issue','return_metal','borrow','borrow_replace')) = (receipt_id is not null)),
  add constraint toll_movements_check1 check ((kind in ('issue','output','scrap','explained_loss')) = (production_job_id is not null));

create table public.customer_metal_borrows (
  id uuid primary key, company_id uuid not null references public.companies(id), borrow_number text not null, customer_id uuid not null, receipt_id uuid not null,
  borrowing_job_id uuid not null, quantity_kg numeric(14,3) not null check (quantity_kg > 0), replaced_kg numeric(14,3) not null default 0 check (replaced_kg >= 0 and replaced_kg <= quantity_kg),
  reason text not null check (length(btrim(reason)) between 10 and 500), customer_consent text not null check (length(btrim(customer_consent)) between 5 and 300),
  replace_by date not null, status text not null default 'requested' check (status in ('requested','approved','refused','cancelled','replaced')),
  requested_by uuid not null, requested_at timestamptz not null default clock_timestamp(), decided_by uuid, decided_at timestamptz, decision_note text check (decision_note is null or length(btrim(decision_note)) between 3 and 300),
  closed_at timestamptz, unique (company_id, borrow_number), unique (company_id, id),
  check (status not in ('approved','refused','replaced') or decided_by is not null), check (status not in ('approved','replaced') or decided_by <> requested_by),
  check ((status = 'replaced') = (replaced_kg = quantity_kg)), check (replaced_kg = 0 or status in ('approved','replaced')),
  foreign key (company_id, customer_id) references public.customers(company_id, id), foreign key (company_id, borrowing_job_id) references public.production_jobs(company_id, id),
  foreign key (receipt_id) references public.toll_receipts(id),
  foreign key (company_id, requested_by) references public.app_users(company_id, id), foreign key (company_id, decided_by) references public.app_users(company_id, id)
);
create index customer_metal_borrows_customer on public.customer_metal_borrows(company_id, customer_id, status);
create index customer_metal_borrows_open on public.customer_metal_borrows(company_id, replace_by) where status = 'approved';
create index customer_metal_borrows_receipt on public.customer_metal_borrows(receipt_id);
create index customer_metal_borrows_job on public.customer_metal_borrows(company_id, borrowing_job_id);
alter table public.toll_movements add column borrow_id uuid, add constraint toll_movements_borrow_fk foreign key (company_id, borrow_id) references public.customer_metal_borrows(company_id, id),
  add constraint toll_movements_borrow_link check ((kind in ('borrow','borrow_replace')) = (borrow_id is not null));
create index toll_movements_borrow on public.toll_movements(company_id, borrow_id) where borrow_id is not null;
alter table public.customer_metal_borrows enable row level security;
revoke all on public.customer_metal_borrows from public, anon, authenticated;
create trigger fs79_audit_history after insert or update or delete on public.customer_metal_borrows for each row execute function private.audit_row_change('inventory', 'borrow_number');

do $toll$
declare v_def text; v_new text;
begin
  v_def := replace(pg_get_functiondef('private.fs_toll_ledger_event(uuid,uuid,uuid,text,numeric,uuid,uuid,text,uuid,timestamptz,boolean)'::regprocedure), E'\r', '');
  v_new := replace(v_def, 'src:=case p_kind when ''issue'' then ''customer_raw''', 'src:=case p_kind when ''borrow'' then ''customer_raw'' when ''borrow_replace'' then ''customer_lent'' when ''issue'' then ''customer_raw''');
  v_new := replace(v_new, 'dst:=case p_kind when ''receipt'' then ''customer_raw''', 'dst:=case p_kind when ''borrow'' then ''customer_lent'' when ''borrow_replace'' then ''customer_raw'' when ''receipt'' then ''customer_raw''');
  v_new := replace(v_new, 'case src when ''customer_raw'' then receipt', 'case src when ''customer_raw'' then receipt when ''customer_lent'' then ''{}''::jsonb');
  v_new := replace(v_new, 'case dst when ''customer_raw'' then receipt', 'case dst when ''customer_raw'' then receipt when ''customer_lent'' then ''{}''::jsonb');
  if v_new = v_def or v_new !~ 'when ''borrow'' then ''customer_lent''' or v_new !~ 'when ''borrow_replace'' then ''customer_lent''' then raise exception 'Review the customer metal ledger before adding borrowing'; end if;
  execute v_new;

  v_def := replace(pg_get_functiondef('private.toll_position(uuid,uuid)'::regprocedure), E'\r', '');
  v_new := replace(v_def, '''issued_kg'',mv.issued,''returned_kg'',mv.returned,''usable_kg'',case when tr.quality_status=''accepted'' then tr.received_kg-mv.issued-mv.returned else 0 end',
    '''issued_kg'',mv.issued,''returned_kg'',mv.returned,''lent_kg'',mv.lent,''usable_kg'',case when tr.quality_status=''accepted'' then tr.received_kg-mv.issued-mv.returned-mv.lent else 0 end');
  v_new := replace(v_new, '''returnable_kg'',tr.received_kg-mv.issued-mv.returned', '''returnable_kg'',tr.received_kg-mv.issued-mv.returned-mv.lent');
  v_new := replace(v_new, 'coalesce(sum(m.quantity_kg) filter (where m.kind=''return_metal''),0) returned' || E'\n',
    'coalesce(sum(m.quantity_kg) filter (where m.kind=''return_metal''),0) returned,coalesce(sum(case m.kind when ''borrow'' then m.quantity_kg when ''borrow_replace'' then -m.quantity_kg end),0) lent' || E'\n');
  v_new := replace(v_new, '''scrap_on_hand_kg'',(v_tot', '''lent_kg'',(select coalesce(sum((x->>''lent_kg'')::numeric),0) from jsonb_array_elements(v_receipts) x),' || E'\n    ''scrap_on_hand_kg'',(v_tot');
  if (select count(*) from regexp_matches(v_new, 'lent', 'g')) < 7 then raise exception 'Review the customer metal position before adding borrowing'; end if;
  execute v_new;
end
$toll$;

-- A borrow is undone by replacing the metal, never by reversing the movement.
create function private.fs_guard_borrow_movement() returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if old.borrow_id is not null and new.status is distinct from old.status then
    raise exception 'Borrowed metal is put back by recording its replacement' using errcode = '23514'; end if;
  return new;
end
$$;
revoke all on function private.fs_guard_borrow_movement() from public, anon, authenticated;
create trigger a_fs58_guard_borrow before update on public.toll_movements for each row execute function private.fs_guard_borrow_movement();

create function public.customer_metal_borrow_command(p_command text, p_payload jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare c record; b public.customer_metal_borrows%rowtype; v_receipt public.toll_receipts%rowtype; v_job public.production_jobs%rowtype; v_order public.orders%rowtype; v_customer text;
  v_usable numeric; v_kg numeric; v_id uuid; v_rows jsonb; v_total bigint; v_page integer; v_today date := private.business_today(); v_date date; v_status text; v_search text;
  v_readers constant text[] := array['owner','admin','inventory_manager','factory_manager','production_manager','quality','accounts'];
begin
  if p_command in ('list','get','receipts') then select * into c from private.ap_ctx(v_readers);
  elsif p_command in ('approve','refuse') then select * into c from private.ap_ctx(array['owner','admin']);
  else select * into c from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager','production_manager']); end if;

  if p_command = 'list' then
    perform private.ap_keys(p_payload, array['page','status','search','customer_id']);
    v_page := private.ap3_page(p_payload); v_status := nullif(p_payload ->> 'status', ''); v_search := nullif(btrim(coalesce(p_payload ->> 'search', '')), '');
    if length(v_search) > 60 then raise exception 'AP: Shorten the search.'; end if;
    with x as (select w.*, cu.customer_name, j.job_number, r.receipt_number, count(*) over () total from public.customer_metal_borrows w
        join public.customers cu on cu.id = w.customer_id join public.production_jobs j on j.id = w.borrowing_job_id join public.toll_receipts r on r.id = w.receipt_id
      where w.company_id = c.company_id and (private.ap_uuid(p_payload, 'customer_id', false) is null or w.customer_id = private.ap_uuid(p_payload, 'customer_id', false))
        and (v_status is null or w.status = v_status or (v_status = 'overdue' and w.status = 'approved' and w.replace_by < v_today))
        and (v_search is null or concat_ws(' ', w.borrow_number, cu.customer_name, j.job_number, r.receipt_number) ilike '%' || replace(replace(replace(v_search, '\', '\\'), '%', '\%'), '_', '\_') || '%')
      order by case w.status when 'requested' then 0 when 'approved' then 1 else 2 end, w.replace_by, w.requested_at desc, w.id limit 10 offset (v_page - 1) * 10)
    select coalesce(jsonb_agg(jsonb_build_object('id', id, 'number', borrow_number, 'customer', customer_name, 'job', job_number, 'receipt', receipt_number, 'kg', quantity_kg, 'replaced_kg', replaced_kg,
        'outstanding_kg', case when status = 'approved' then quantity_kg - replaced_kg else 0 end, 'replace_by', replace_by, 'overdue', status = 'approved' and replace_by < v_today, 'status', status)
        order by case status when 'requested' then 0 when 'approved' then 1 else 2 end, replace_by, requested_at desc, id), '[]'::jsonb), max(total) into v_rows, v_total from x;
    return jsonb_build_object('rows', v_rows, 'total', coalesce(v_total, 0), 'page', v_page,
      'summary', (select jsonb_build_object('requested', count(*) filter (where status = 'requested'), 'outstanding_kg', coalesce(sum(quantity_kg - replaced_kg) filter (where status = 'approved'), 0),
        'overdue', count(*) filter (where status = 'approved' and replace_by < v_today)) from public.customer_metal_borrows where company_id = c.company_id));

  elsif p_command = 'receipts' then
    -- What can be borrowed: accepted customer metal that is still in the raw store.
    perform private.ap_keys(p_payload, array[]::text[]);
    return coalesce((select jsonb_agg(jsonb_build_object('receipt_id', e ->> 'receipt_id', 'customer_id', cu.id, 'customer', cu.customer_name, 'receipt', e ->> 'receipt_number', 'alloy', e ->> 'alloy', 'usable_kg', (e ->> 'usable_kg')::numeric)
        order by cu.customer_name, e ->> 'receipt_number')
      from (select distinct customer_id from public.toll_receipts where company_id = c.company_id and quality_status = 'accepted') t join public.customers cu on cu.id = t.customer_id
        cross join lateral jsonb_array_elements(private.toll_position(c.company_id, cu.id) -> 'receipts') e where (e ->> 'usable_kg')::numeric > 0), '[]'::jsonb);

  elsif p_command = 'request' then
    perform private.ap_keys(p_payload, array['request_id','receipt_id','borrowing_job_id','quantity_kg','reason','customer_consent','replace_by']);
    v_id := private.ap_uuid(p_payload, 'request_id');
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':metal-borrow:' || v_id::text, 0));
    select * into b from public.customer_metal_borrows where id = v_id and company_id = c.company_id;
    if b.id is not null then return jsonb_build_object('id', b.id, 'number', b.borrow_number, 'status', b.status); end if;
    select * into v_receipt from public.toll_receipts where id = private.ap_uuid(p_payload, 'receipt_id') and company_id = c.company_id;
    if v_receipt.id is null or v_receipt.quality_status <> 'accepted' then raise exception 'AP: Choose accepted customer metal.'; end if;
    select * into v_job from public.production_jobs where id = private.ap_uuid(p_payload, 'borrowing_job_id') and company_id = c.company_id;
    if v_job.id is null or v_job.status in ('completed','cancelled') then raise exception 'AP: Choose a job that is still open.'; end if;
    select * into v_order from public.orders where id = v_job.order_id and company_id = c.company_id;
    if v_order.customer_id = v_receipt.customer_id then raise exception 'AP: This job is for the metal''s own customer. Issue the metal to the job instead of borrowing it.'; end if;
    v_kg := round((p_payload ->> 'quantity_kg')::numeric, 3);
    if v_kg is null or v_kg <= 0 or v_kg = 'NaN'::numeric then raise exception 'AP: Give the weight to borrow.'; end if;
    select (e ->> 'usable_kg')::numeric into v_usable from jsonb_array_elements(private.toll_position(c.company_id, v_receipt.customer_id) -> 'receipts') e where e ->> 'receipt_id' = v_receipt.id::text;
    if v_kg > coalesce(v_usable, 0) then raise exception 'AP: Only % kg of receipt % is free.', trim_scale(coalesce(v_usable, 0)), v_receipt.receipt_number; end if;
    v_date := (p_payload ->> 'replace_by')::date;
    if v_date is null or v_date < v_today or v_date > v_today + 180 then raise exception 'AP: Choose a replacement date within the next 180 days.'; end if;
    select customer_name into v_customer from public.customers where id = v_receipt.customer_id;
    insert into public.customer_metal_borrows(id, company_id, borrow_number, customer_id, receipt_id, borrowing_job_id, quantity_kg, reason, customer_consent, replace_by, requested_by)
      values (v_id, c.company_id, private.next_business_number_locked('public.customer_metal_borrows'::regclass, 'borrow_number', c.company_id, 'CMB', v_today), v_receipt.customer_id, v_receipt.id, v_job.id, v_kg,
        private.ap_text(p_payload ->> 'reason', 'Reason', 10, 500), private.ap_text(p_payload ->> 'customer_consent', 'Customer consent', 5, 300), v_date, c.actor_id) returning * into b;
    perform private.ap3_notify_roles(c.company_id, array['owner','admin'], 'approval_required', 'warning', 'Request to borrow customer metal', b.borrow_number || ': ' || trim_scale(v_kg) || ' kg of ' || v_customer || '''s metal for job ' || v_job.job_number || '.',
      null, null, '/inventory/customer-metal/borrows/' || b.id, 'metal-borrow:' || b.id, c.actor_id);
    return jsonb_build_object('id', b.id, 'number', b.borrow_number, 'status', b.status);
  end if;

  select * into b from public.customer_metal_borrows where id = private.ap_uuid(p_payload, 'id') and company_id = c.company_id;
  if b.id is null then raise exception 'AP: This borrowing record is not available.'; end if;

  if p_command = 'get' then
    perform private.ap_keys(p_payload, array['id']);
    return (select jsonb_build_object('id', b.id, 'number', b.borrow_number, 'status', b.status, 'customer_id', b.customer_id, 'customer', cu.customer_name, 'receipt', r.receipt_number, 'alloy', r.alloy, 'job_id', j.id, 'job', j.job_number,
        'order', o.order_number, 'kg', b.quantity_kg, 'replaced_kg', b.replaced_kg, 'outstanding_kg', case when b.status = 'approved' then b.quantity_kg - b.replaced_kg else 0 end, 'reason', b.reason, 'consent', b.customer_consent,
        'replace_by', b.replace_by, 'overdue', b.status = 'approved' and b.replace_by < v_today, 'requested_by', q.full_name, 'requested_at', b.requested_at, 'decided_by', d.full_name, 'decided_at', b.decided_at, 'note', b.decision_note,
        'can_decide', b.status = 'requested' and c.role in ('owner','admin') and b.requested_by <> c.actor_id, 'can_cancel', b.status = 'requested' and (b.requested_by = c.actor_id or c.role in ('owner','admin')),
        'can_replace', b.status = 'approved' and c.role in ('owner','admin','inventory_manager','factory_manager','production_manager'),
        'movements', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'kg', m.quantity_kg, 'reference', m.reference, 'by', mu.full_name, 'at', m.recorded_at) order by m.recorded_at, m.id)
          from public.toll_movements m left join public.app_users mu on mu.id = m.recorded_by where m.company_id = c.company_id and m.borrow_id = b.id), '[]'::jsonb))
      from public.customers cu join public.toll_receipts r on r.id = b.receipt_id join public.production_jobs j on j.id = b.borrowing_job_id left join public.orders o on o.id = j.order_id
        left join public.app_users q on q.id = b.requested_by left join public.app_users d on d.id = b.decided_by where cu.id = b.customer_id);
  end if;

  -- Every change below serialises on the customer's account, as issues and returns do.
  perform 1 from public.customers where id = b.customer_id and company_id = c.company_id for update;
  select * into b from public.customer_metal_borrows where id = b.id for update;

  if p_command = 'approve' then
    perform private.ap_keys(p_payload, array['id','note']);
    if b.status <> 'requested' then raise exception 'AP: This request is already %.', b.status; end if;
    if b.requested_by = c.actor_id then raise exception 'A second person approves; you asked for this metal' using errcode = '42501'; end if;
    if b.replace_by < v_today then raise exception 'AP: The replacement date has passed. Ask for a new request.'; end if;
    if not exists (select 1 from public.production_jobs j where j.id = b.borrowing_job_id and j.status not in ('completed','cancelled')) then raise exception 'AP: The job is no longer open.'; end if;
    select (e ->> 'usable_kg')::numeric into v_usable from jsonb_array_elements(private.toll_position(c.company_id, b.customer_id) -> 'receipts') e where e ->> 'receipt_id' = b.receipt_id::text;
    if b.quantity_kg > coalesce(v_usable, 0) then raise exception 'AP: Only % kg of this metal is still free.', trim_scale(coalesce(v_usable, 0)); end if;
    update public.customer_metal_borrows set status = 'approved', decided_by = c.actor_id, decided_at = clock_timestamp(), decision_note = private.ap_text(p_payload ->> 'note', 'Note', 3, 300, false) where id = b.id;
    insert into public.toll_movements(id, company_id, customer_id, kind, receipt_id, quantity_kg, reference, note, recorded_by, borrow_id)
      values (gen_random_uuid(), c.company_id, b.customer_id, 'borrow', b.receipt_id, b.quantity_kg, b.borrow_number, left(b.reason, 300), c.actor_id, b.id);
    v_status := 'approved';
  elsif p_command in ('refuse','cancel') then
    perform private.ap_keys(p_payload, array['id','note']);
    if b.status <> 'requested' then raise exception 'AP: This request is already %.', b.status; end if;
    if p_command = 'cancel' and b.requested_by <> c.actor_id and c.role not in ('owner','admin') then raise exception 'Only the person who asked can cancel' using errcode = '42501'; end if;
    v_status := case p_command when 'refuse' then 'refused' else 'cancelled' end;
    update public.customer_metal_borrows set status = v_status, decided_by = c.actor_id, decided_at = clock_timestamp(), closed_at = clock_timestamp(), decision_note = private.ap_text(p_payload ->> 'note', 'Note', 3, 300) where id = b.id;
  elsif p_command = 'replace' then
    perform private.ap_keys(p_payload, array['id','request_id','quantity_kg','reference']);
    v_id := private.ap_uuid(p_payload, 'request_id');
    if exists (select 1 from public.toll_movements where id = v_id and company_id = c.company_id and borrow_id = b.id) then return jsonb_build_object('id', b.id, 'status', b.status); end if;
    if b.status <> 'approved' then raise exception 'AP: Only borrowed metal that is still out can be replaced.'; end if;
    v_kg := round((p_payload ->> 'quantity_kg')::numeric, 3);
    if v_kg is null or v_kg <= 0 or v_kg = 'NaN'::numeric or v_kg > b.quantity_kg - b.replaced_kg then raise exception 'AP: Between 0 and % kg can be replaced.', trim_scale(b.quantity_kg - b.replaced_kg); end if;
    insert into public.toll_movements(id, company_id, customer_id, kind, receipt_id, quantity_kg, reference, note, recorded_by, borrow_id)
      values (v_id, c.company_id, b.customer_id, 'borrow_replace', b.receipt_id, v_kg, private.ap_text(p_payload ->> 'reference', 'Replacement reference', 3, 60), 'Replaces metal borrowed on ' || b.borrow_number, c.actor_id, b.id);
    v_status := case when b.replaced_kg + v_kg = b.quantity_kg then 'replaced' else 'approved' end;
    update public.customer_metal_borrows set replaced_kg = b.replaced_kg + v_kg, status = v_status, closed_at = case when v_status = 'replaced' then clock_timestamp() end where id = b.id;
  else raise exception 'AP: Unknown request.'; end if;
  update public.notifications set resolved_at = clock_timestamp() where company_id = c.company_id and condition_key = 'metal-borrow:' || b.id and resolved_at is null;
  return jsonb_build_object('id', b.id, 'number', b.borrow_number, 'status', v_status);
end
$$;
revoke all on function public.customer_metal_borrow_command(text, jsonb) from public, anon, authenticated;
grant execute on function public.customer_metal_borrow_command(text, jsonb) to authenticated;

insert into public.entity_types(type_key, table_name, display_label, page_url_pattern, search_number_fields, search_title_field, search_status_field, search_keyword_fields, search_read_relation, search_roles, registry_read)
values ('customer_metal_borrow', 'customer_metal_borrows', 'Customer metal borrowed', '/inventory/customer-metal/borrows/{id}', array['borrow_number'], 'reason', 'status', array['customer_consent'], 'customer_metal_borrows',
  array['owner','admin','inventory_manager','factory_manager','production_manager','quality','accounts'], true);
create trigger fs_sync_search_index after insert or update or delete on public.customer_metal_borrows for each row execute function private.fs_sync_search_index('customer_metal_borrow');

commit;
