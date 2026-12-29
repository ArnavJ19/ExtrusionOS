begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Existing accepted orders and invoices retain their original calculation basis.
create function private.mark_exact_quote_invoice_basis() returns trigger
language plpgsql set search_path = pg_catalog
as $$
begin
  new.quote_snapshot := new.quote_snapshot || '{"invoice_allocation_version":1}'::jsonb;
  return new;
end;
$$;
revoke all on function private.mark_exact_quote_invoice_basis() from public, anon, authenticated, service_role;
create trigger mark_exact_quote_invoice_basis before insert on public.order_quote_snapshots
for each row execute function private.mark_exact_quote_invoice_basis();

create function private.lock_exact_quote_invoice_order(p_company uuid, p_order uuid) returns void
language plpgsql set search_path = pg_catalog
as $$
begin
  if exists (
    select 1 from public.order_quote_snapshots s
    where (s.company_id, s.order_id) = (p_company, p_order)
      and s.quote_snapshot->>'invoice_allocation_version' = '1'
  ) and not pg_try_advisory_xact_lock(hashtextextended('invoice-quote-order:' || p_company || ':' || p_order, 0)) then
    raise exception 'Another invoice for this order is being posted. Review the updated billing amounts and retry.' using errcode = '55P03';
  end if;
end;
$$;
revoke all on function private.lock_exact_quote_invoice_order(uuid,uuid) from public, anon, authenticated, service_role;

create function private.lock_exact_quote_invoice_removal() returns trigger
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if (old.deleted_at is null and old.status not in ('draft','cancelled')) is distinct from
     (new.deleted_at is null and new.status not in ('draft','cancelled')) then
    perform private.lock_exact_quote_invoice_order(old.company_id, old.order_id);
  end if;
  return new;
end;
$$;
revoke all on function private.lock_exact_quote_invoice_removal() from public, anon, authenticated, service_role;
create trigger lock_exact_quote_invoice_removal before update of status, deleted_at on public.invoices
for each row execute function private.lock_exact_quote_invoice_removal();
comment on trigger lock_exact_quote_invoice_removal on public.invoices is 'Makes a cancelled or removed invoice wait for other invoices of the same accepted quotation';

create function private.exact_quote_invoice_goods_amount(
  p public.packing_list_items, p_basis text, p_kg numeric, p_rate numeric, p_gst numeric
) returns numeric language plpgsql stable set search_path = pg_catalog
as $$
declare
  accepted jsonb;
  order_line public.order_items;
  accepted_kg numeric;
  accepted_amount numeric;
  goods_amount numeric;
  prior_kg numeric;
  prior_amount numeric;
  manifest_prefix_kg numeric;
  value_before numeric;
begin
  if p_basis not in ('actual_weighed','theoretical','legacy_packing') or p_kg is null or p_kg <= 0
     or p.quote_item_id is null or p.order_item_id is null then
    return null;
  end if;

  select oi.* into order_line
  from public.dispatches d join public.order_items oi on (oi.company_id, oi.order_id) = (d.company_id, d.order_id)
  where (d.company_id, d.id) = (p.company_id, p.dispatch_id)
    and oi.id = p.order_item_id and oi.quote_item_id = p.quote_item_id;
  if not found then return null; end if;
  select line into accepted
  from public.order_quote_snapshots s
  cross join lateral jsonb_array_elements(s.line_snapshots) line
  where (s.company_id, s.order_id) = (p.company_id, order_line.order_id)
    and s.quote_snapshot->>'invoice_allocation_version' = '1' and line->>'id' = p.quote_item_id::text;
  if not found then return null; end if;

  accepted_kg := (accepted->>'total_weight_kg')::numeric;
  accepted_amount := (accepted->>'line_total_before_gst')::numeric;
  goods_amount := accepted_amount - case when (accepted->>'charges_billed_separately')::boolean is true
    then coalesce((accepted->>'die_service_charge')::numeric, 0) + coalesce((accepted->>'freight_charge')::numeric, 0) else 0 end;
  -- Preserve the operative rate and tax when an approved order amendment changes commercial terms.
  if accepted_kg is null or accepted_kg <= 0 or goods_amount is null or goods_amount <= 0
     or p_rate is distinct from round(goods_amount / accepted_kg, 2)
     or p_gst is distinct from (accepted->>'gst_percent')::numeric
     or coalesce(order_line.final_line_value, accepted_amount) <> accepted_amount
     or coalesce(order_line.theoretical_weight, accepted_kg) <> accepted_kg
     or coalesce(order_line.die_service_charge, 0) <> coalesce((accepted->>'die_service_charge')::numeric, 0)
     or coalesce(order_line.freight_charge, 0) <> coalesce((accepted->>'freight_charge')::numeric, 0)
     or order_line.charges_billed_separately is distinct from (accepted->>'charges_billed_separately')::boolean then
    return null;
  end if;

  select coalesce(sum(ii.quantity), 0), coalesce(sum(ii.line_total), 0) into prior_kg, prior_amount
  from public.invoices i join public.invoice_items ii on (ii.company_id, ii.invoice_id) = (i.company_id, i.id)
  where (i.company_id, i.order_id) = (p.company_id, order_line.order_id) and i.dispatch_id <> p.dispatch_id
    and i.status not in ('draft','cancelled') and i.deleted_at is null and ii.line_kind = 'goods'
    and ii.order_item_id = p.order_item_id and ii.quote_item_id = p.quote_item_id;

  select coalesce(sum(case p_basis
    when 'actual_weighed' then private.packing_net_kg(earlier)
    when 'theoretical' then (private.weight_compare(earlier.number_of_pieces,
      coalesce(nullif(earlier.cut_length, 0), earlier.net_length_m / nullif(earlier.number_of_pieces, 0)),
      coalesce(nullif(pr.section_weight_kg_per_m, 0), earlier.section_weight_kg_per_m),
      private.packing_net_kg(earlier), pr.weight_tolerance_percent)->>'theoretical_kg')::numeric
    else coalesce(nullif(earlier.net_weight_kg, 0), nullif(earlier.gross_weight_kg, 0)) end), 0)
  into manifest_prefix_kg
  from public.packing_list_items earlier
  left join public.aluminium_profiles pr on (pr.company_id, pr.id) = (earlier.company_id, earlier.profile_id)
  where (earlier.company_id, earlier.dispatch_id, earlier.order_item_id, earlier.quote_item_id) =
    (p.company_id, p.dispatch_id, p.order_item_id, p.quote_item_id) and earlier.id < p.id;

  -- Use posted values for earlier shipments. Cancellations release their allocation, while
  -- credit notes and refunds remain separate financial documents tied to immutable invoice values.
  value_before := case when manifest_prefix_kg = 0 then prior_amount
    else round(goods_amount * (prior_kg + manifest_prefix_kg) / accepted_kg, 2) end;
  return round(goods_amount * (prior_kg + manifest_prefix_kg + round(p_kg, 3)) / accepted_kg, 2) - value_before;
end;
$$;
revoke all on function private.exact_quote_invoice_goods_amount(public.packing_list_items,text,numeric,numeric,numeric)
  from public, anon, authenticated, service_role;

do $migration$
declare
  change record;
  definition text;
  active_signature text;
begin
  for change in select * from (values
    ('private.fs_invoice_line_basis(public.packing_list_items)',
      'round(amount.kg,3),round(amount.rate,2),round(round(amount.kg,3)*round(amount.rate,2),2),',
      'round(amount.kg,3),round(amount.rate,2),coalesce(private.exact_quote_invoice_goods_amount(p, facts.basis, amount.kg, round(amount.rate,2), taxes.gst),round(round(amount.kg,3)*round(amount.rate,2),2)),'),
    ('private.fs_invoice_line_basis(public.packing_list_items)',
      'coalesce(t.gst_percent,case when direct_order.order_id is not null then oi.gst_percent
      else coalesce(p.gst_percent,oi.gst_percent,qi.gst_percent,q.gst_percent) end),',
      'taxes.gst,'),
    ('private.fs_invoice_line_basis(public.packing_list_items)',
      'coalesce(t.rate,p.net_rate) rate) amount',
      'coalesce(t.rate,p.net_rate) rate) amount
  cross join lateral (select coalesce(t.gst_percent,case when direct_order.order_id is not null then oi.gst_percent
      else coalesce(p.gst_percent,oi.gst_percent,qi.gst_percent,q.gst_percent) end) gst) taxes'),
    ('private.save_reviewed_invoice_atomic(uuid,jsonb,jsonb,boolean)',
      '  v_current_fingerprint := private.reviewed_invoice_source_fingerprint(v_company_id, v_dispatch_id);',
      '  perform private.lock_exact_quote_invoice_order(v_company_id, v_order_id);
  v_current_fingerprint := private.reviewed_invoice_source_fingerprint(v_company_id, v_dispatch_id);'),
    ('private.save_invoice_atomic(uuid,jsonb,jsonb,boolean)',
      '  select * into v_dispatch from public.dispatches where id=v_dispatch_id and company_id=v_company_id and order_id=v_order_id for update nowait;',
      '  perform private.lock_exact_quote_invoice_order(v_company_id, v_order_id);
  select * into v_dispatch from public.dispatches where id=v_dispatch_id and company_id=v_company_id and order_id=v_order_id for update nowait;'),
    ('private.ap3_prepare_invoice_draft(uuid,uuid)',
      'round(coalesce(sum(round(round(x.w, 3) * round(x.rate, 2), 2)), 0), 2), coalesce(sum(round(round(round(x.w, 3) * round(x.rate, 2), 2) * x.gst / 100, 2)), 0)',
      'coalesce(sum(x.amount), 0), coalesce(sum(round(x.amount * x.gst / 100, 2)), 0)'),
    ('private.ap3_prepare_invoice_draft(uuid,uuid)',
      'select b.billed_kg w,b.billed_rate rate,b.gst_percent gst',
      'select b.billed_total amount,b.gst_percent gst')
  ) as changes(signature, previous, replacement)
  loop
    if active_signature is distinct from change.signature then
      if active_signature is not null then execute definition; end if;
      active_signature := change.signature;
      definition := replace(pg_get_functiondef(active_signature::regprocedure),chr(13),'');
    end if;
    if length(definition) - length(replace(definition, change.previous, '')) <> length(change.previous) then
      raise exception 'Review the installed definition of % before changing pilot billing', change.signature;
    end if;
    definition := replace(definition, change.previous, change.replacement);
  end loop;
  execute definition;
end
$migration$;

commit;
