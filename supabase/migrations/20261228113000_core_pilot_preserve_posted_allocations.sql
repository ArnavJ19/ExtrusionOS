begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Bind replay lookup to the already validated request identifier. PL/pgSQL
-- does not qualify a variable declared in the function body by function name.
do $migration$
declare definition text := replace(pg_get_functiondef('private.issue_work_order_spare(uuid,uuid,jsonb)'::regprocedure),chr(13),'');
  anchor constant text := 'x.request_id=issue_work_order_spare.request_id';
begin
  if length(definition) - length(replace(definition, anchor, '')) <> length(anchor) then
    raise exception 'Review the installed work-order spare issue request lookup';
  end if;
  execute replace(definition, anchor, 'x.request_id=(p->>''request_id'')::uuid');
end
$migration$;

-- A requirement is planning evidence; it must not be edited below the net
-- quantity already issued for its breakdown. Reversal removes the live usage
-- and retains the original movement and audit histories.
create function private.guard_work_order_net_spare_requirement() returns trigger
language plpgsql security definer set search_path = pg_catalog
as $$
declare w public.maintenance_work_orders; issued numeric;
begin
  select * into w from public.maintenance_work_orders x
    where x.company_id=new.company_id and x.id=new.work_order_id for update;
  if not found then raise exception 'Work order does not belong to this company' using errcode='23514'; end if;
  if w.source_kind <> 'breakdown' then return new; end if;
  perform 1 from public.breakdown_logs b where b.company_id=w.company_id and b.id=w.source_id for update;
  select coalesce(sum(u.quantity_used),0) into issued from public.breakdown_spare_part_usage u
    where u.company_id=w.company_id and u.breakdown_id=w.source_id and u.spare_part_id=new.spare_part_id;
  if new.quantity_required < issued then
    raise exception 'Spare requirement cannot be reduced below the quantity already issued' using errcode='23514';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_work_order_net_spare_requirement() from public, anon, authenticated, service_role;
create trigger guard_work_order_net_spare_requirement before insert or update of quantity_required on public.maintenance_work_order_parts
  for each row execute function private.guard_work_order_net_spare_requirement();

-- If an order's approved price changed between shipments and later returned
-- to its original rounded invoice rate, the accepted quote's residual cannot
-- absorb the financial difference from the intervening posted amendment.
do $migration$
declare definition text := replace(pg_get_functiondef('private.exact_quote_invoice_goods_amount(public.packing_list_items,text,numeric,numeric,numeric)'::regprocedure),chr(13),'');
  anchor constant text := '  select coalesce(sum(ii.quantity), 0), coalesce(sum(ii.line_total), 0) into prior_kg, prior_amount';
begin
  if length(definition) - length(replace(definition, anchor, '')) <> length(anchor) then
    raise exception 'Review installed accepted-quote invoice allocation before adding amendment protection';
  end if;
  execute replace(definition, anchor, $guard$
  if exists (
    select 1 from public.invoices i join public.invoice_items ii
      on (ii.company_id, ii.invoice_id) = (i.company_id, i.id)
    where (i.company_id, i.order_id) = (p.company_id, order_line.order_id) and i.dispatch_id <> p.dispatch_id
      and i.status not in ('draft','cancelled') and i.deleted_at is null and ii.line_kind='goods'
      and ii.order_item_id=p.order_item_id and ii.quote_item_id=p.quote_item_id
      and (ii.unit_rate is distinct from p_rate or ii.gst_percent is distinct from p_gst)
  ) then return null; end if;

  $guard$ || anchor);
end
$migration$;

commit;
