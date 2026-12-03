begin;
set local lock_timeout = '5s';

-- In-house ancestry is already immutable. The purchased source key must be
-- frozen too, otherwise an assigned billet can move between quality decisions.
create function private.fs_guard_purchased_billet_ancestry() returns trigger
language plpgsql set search_path=pg_catalog as $$
begin
  if new.outsourced_batch_id is distinct from old.outsourced_batch_id then
    raise exception 'Purchased billet source lot is immutable; reconcile its provenance before issuing stock' using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.fs_guard_purchased_billet_ancestry() from public,anon,authenticated;
create trigger fs_guard_purchased_billet_ancestry before update of outsourced_batch_id on public.foundry_billets
  for each row execute function private.fs_guard_purchased_billet_ancestry();

create function private.fs_retain_linked_billet_lab_request() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if old.billet_batch_id is not null then
    perform pg_advisory_xact_lock(hashtextextended(old.company_id::text||':fs-lot-quality:'||old.billet_batch_id::text,0));
    if exists (select 1 from public.billet_lot_identity_links
        where company_id=old.company_id and legacy_billet_batch_id=old.billet_batch_id) then
      raise exception 'Laboratory history for a reconciled billet must be retained; record a reviewed disposition' using errcode='23514';
    end if;
  end if;
  return old;
end $$;
revoke all on function private.fs_retain_linked_billet_lab_request() from public,anon,authenticated;
create trigger fs_retain_linked_billet_lab_request before delete on public.lab_requests
  for each row execute function private.fs_retain_linked_billet_lab_request();

create function private.fs_order_line_commitments(p_company uuid,p_order uuid,p_line uuid,p_exclude_job uuid)
returns numeric language sql stable set search_path=pg_catalog as $$
  select coalesce((select sum(case when job.status='completed' and coalesce(job.actual_quantity_kg,0)>0
    then job.actual_quantity_kg else job.planned_quantity_kg end) from public.production_jobs job
    where job.company_id=p_company and job.order_id=p_order and job.source_line_id=p_line
      and job.status<>'cancelled' and (p_exclude_job is null or job.id<>p_exclude_job)),0)
    + coalesce((select sum(fulfilled_weight_kg)
       from public.order_dealer_stock_fulfillments where company_id=p_company and order_id=p_order
         and order_item_id=p_line and credited_at is null),0)
$$;
revoke all on function private.fs_order_line_commitments(uuid,uuid,uuid,uuid) from public,anon,authenticated;

create or replace function private.guard_production_order_balance() returns trigger
language plpgsql security definer set search_path=public,private as $$
declare
  v_order public.orders%rowtype;
  v_line public.order_items%rowtype;
  v_target numeric;
  v_committed numeric;
  v_stock numeric;
  v_line_count integer;
  v_exclude_job_id uuid;
begin
  if tg_op = 'UPDATE' then v_exclude_job_id := old.id; end if;
  if tg_op = 'UPDATE' and old.order_id is not distinct from new.order_id and old.source_line_id is not distinct from new.source_line_id
    and old.planned_quantity_kg is not distinct from new.planned_quantity_kg and old.actual_quantity_kg is not distinct from new.actual_quantity_kg
    and old.status is not distinct from new.status then return new; end if;
  if new.order_id is null or new.status = 'cancelled' then return new; end if;
  select * into v_order from public.orders where id = new.order_id and company_id = new.company_id for update nowait;
  if not found or v_order.current_stage in ('closed','cancelled','delivered','payment_pending') then
    raise exception 'Order is not available for production commitment' using errcode = '23514';
  end if;
  select count(*) into v_line_count from public.order_items where company_id = new.company_id and order_id = new.order_id;
  if v_line_count > 0 then
    if new.source_line_id is null then raise exception 'Select the exact order line before committing production quantity'; end if;
    select * into v_line from public.order_items where id = new.source_line_id and company_id = new.company_id and order_id = new.order_id for update nowait;
    if not found then raise exception 'Production order line does not belong to the selected order'; end if;
    v_target := v_line.quantity_kg;
    if v_target is null and v_line_count = 1 then v_target := coalesce(v_order.production_quantity_kg, v_order.manufacturing_weight_kg); end if;
    if v_target is null or v_target <= 0 then raise exception 'Order line lacks an authoritative kilogram quantity for safe production planning'; end if;
    v_committed := private.fs_order_line_commitments(new.company_id,new.order_id,new.source_line_id,v_exclude_job_id);
    v_stock := 0;
  else
    v_target := coalesce(v_order.production_quantity_kg, v_order.manufacturing_weight_kg, 0);
    select coalesce(sum(case when job.status = 'completed' and coalesce(job.actual_quantity_kg, 0) > 0 then job.actual_quantity_kg else job.planned_quantity_kg end), 0)
      into v_committed from public.production_jobs job
      where job.company_id = new.company_id and job.order_id = new.order_id
        and job.status <> 'cancelled' and (v_exclude_job_id is null or job.id <> v_exclude_job_id);
    select coalesce(sum(fulfilled_weight_kg), 0) into v_stock from public.order_dealer_stock_fulfillments
      where company_id = new.company_id and order_id = new.order_id and credited_at is null;
  end if;
  if v_target <= 0 or v_committed + v_stock + (case when new.status = 'completed' then coalesce(new.actual_quantity_kg, 0) else coalesce(new.planned_quantity_kg, 0) end) > v_target + 0.001 then
    raise exception 'Production commitment exceeds the order line remaining kilogram balance';
  end if;
  return new;
exception when lock_not_available then
  raise exception 'Order or line balance is being changed; retry production planning after refresh' using errcode = '55P03';
end $$;

create function private.fs_guard_order_line_against_commitments() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare
  committed numeric;
  target numeric := new.quantity_kg;
begin
  if new.quantity_kg is not distinct from old.quantity_kg then return new; end if;
  committed := private.fs_order_line_commitments(old.company_id,old.order_id,old.id,null);
  if committed <= 0 then return new; end if;
  if target is null and (select count(*) from public.order_items where company_id=old.company_id and order_id=old.order_id)=1 then
    select coalesce(production_quantity_kg,manufacturing_weight_kg) into target from public.orders
      where company_id=old.company_id and id=old.order_id;
  end if;
  -- Other BEFORE triggers may derive quantity_kg without a SET quantity_kg target.
  if target is null or target::text in ('NaN','Infinity','-Infinity') or target <= 0 or committed > target+0.001 then
    raise exception 'This order line already has % kg committed to production or stock; reconcile those commitments before reducing the quantity',committed
      using errcode='23514';
  end if;
  return new;
end $$;
revoke all on function private.fs_guard_order_line_against_commitments() from public,anon,authenticated;
create trigger zzzzz_fs_guard_order_line_against_commitments before update on public.order_items
  for each row execute function private.fs_guard_order_line_against_commitments();

commit;
