begin;

create or replace function private.enforce_customer_accepted_quote_order_link()
returns trigger
language plpgsql
security definer
set search_path = public, private
as $$
declare
  v_role text := private.get_current_user_role();
  v_quote_company_id uuid;
  v_quote_customer_id uuid;
  v_quote_status text;
begin
  if new.quote_id is null then
    return new;
  end if;

  -- The canonical conversion creates this authorization after locking and scoping the quote.
  if tg_op = 'INSERT'
     and v_role not in ('owner','admin','sales','sales_manager','factory_manager','production_manager')
     and not (
       v_role in ('dealer_admin','dealer_staff')
       and new.dealer_id is not null
       and new.dealer_id is not distinct from private.get_current_user_dealer_id()
       and exists (
         select 1 from private.quote_fulfillment_authorizations a
         where a.transaction_id = txid_current()
           and a.actor_id = auth.uid()
           and a.company_id = new.company_id
           and a.quote_id = new.quote_id
       )
     ) then
    raise exception 'Permission denied for orders' using errcode = '42501';
  end if;

  if tg_op = 'UPDATE'
    and old.quote_id is not distinct from new.quote_id
    and old.company_id is not distinct from new.company_id
    and old.customer_id is not distinct from new.customer_id
  then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('order-quote:' || new.quote_id::text, 0));

  select q.company_id, q.customer_id, q.status
  into v_quote_company_id, v_quote_customer_id, v_quote_status
  from public.quotes q
  where q.id = new.quote_id;

  if not found then
    raise exception 'Quote not found';
  end if;
  if v_quote_company_id <> new.company_id or v_quote_customer_id <> new.customer_id then
    raise exception 'Quote does not belong to this company and customer';
  end if;
  if v_quote_status <> 'customer_approved' then
    raise exception 'Only customer-approved quotes can be linked to a new order';
  end if;
  if not exists (
    select 1 from public.quote_items item
    where item.company_id = new.company_id and item.quote_id = new.quote_id
  ) then
    raise exception 'A customer-approved quote must contain at least one item before order creation'
      using errcode = '23514';
  end if;
  if exists (
    select 1 from public.quote_items item
    where item.company_id = new.company_id and item.quote_id = new.quote_id
      and lower(coalesce(item.drawing_approval_status, '')) <> 'approved'
  ) then
    raise exception 'Every quote item drawing must be approved before order creation'
      using errcode = '23514';
  end if;
  if exists (
    select 1 from public.orders existing
    where existing.company_id = new.company_id and existing.quote_id = new.quote_id and existing.id <> new.id
  ) then
    raise exception 'An order already exists for this quote';
  end if;

  return new;
end;
$$;

revoke all on function private.enforce_customer_accepted_quote_order_link() from public, anon, authenticated;

create function private.snapshot_configuration_quote_drawing() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, private as $$
begin
  if new.configuration_cut_snapshot is not null and exists (
    select 1 from public.quotes q
    where q.company_id = new.company_id and q.id = new.quote_id
      and q.system_configuration_id = new.source_record_id
  ) then
    select p.drawing_document_id, p.drawing_revision,
      case p.drawing_approval_status
        when 'approved' then 'Approved'
        when 'rejected' then 'Rejected'
        else 'Pending'
      end
      into new.drawing_document_id, new.drawing_revision, new.drawing_approval_status
      from public.aluminium_profiles p
      where p.company_id = new.company_id and p.id = new.profile_id;
  end if;
  return new;
end;
$$;

revoke all on function private.snapshot_configuration_quote_drawing() from public, anon, authenticated;
create trigger snapshot_configuration_quote_drawing before insert on public.quote_items
  for each row execute function private.snapshot_configuration_quote_drawing();

commit;
