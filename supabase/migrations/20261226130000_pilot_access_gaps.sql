-- Access rules for the pilot. Nothing here changes or removes a record.
begin;
set local lock_timeout = '10s';

-- 1. Staff accounts are made by invitation or by an owner or admin, never by the person signing in. Both paths run with
--    the service key or inside a security definer function, so signed-in users need no right to add a staff row.
drop policy if exists "app users insert self" on public.app_users;
revoke insert on public.app_users from public, anon, authenticated;

-- 2. Supplier scrap bills show purchase rates: owner, admin and accounts only, whatever the general rules on the
--    documents bucket allow.
create policy scrap_bill_finance_read on storage.objects as restrictive for select to authenticated
  using (bucket_id <> 'documents' or coalesce((storage.foldername(name))[2], '') <> 'scrap-receipt-bills'
    or coalesce((select private.get_current_user_role()) in ('owner', 'admin', 'accounts'), false));
create policy scrap_bill_finance_insert on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'documents' or coalesce((storage.foldername(name))[2], '') <> 'scrap-receipt-bills'
    or coalesce((select private.get_current_user_role()) in ('owner', 'admin', 'accounts'), false));
create policy scrap_bill_finance_update on storage.objects as restrictive for update to authenticated
  using (bucket_id <> 'documents' or coalesce((storage.foldername(name))[2], '') <> 'scrap-receipt-bills'
    or coalesce((select private.get_current_user_role()) in ('owner', 'admin', 'accounts'), false))
  with check (bucket_id <> 'documents' or coalesce((storage.foldername(name))[2], '') <> 'scrap-receipt-bills'
    or coalesce((select private.get_current_user_role()) in ('owner', 'admin', 'accounts'), false));

-- 3. Orders from a quotation go through create_order_from_quote_with_dealer_workflow_atomic, which plans the factory
--    quantity. The first conversion function did not, and no screen calls it.
revoke execute on function public.convert_quote_to_order_atomic(uuid, jsonb) from public, anon, authenticated;

-- 4. save_order_atomic stays for editing an existing order. New orders have their own functions.
create or replace function public.save_order_atomic(p_order_id uuid, p_order jsonb) returns uuid
language plpgsql security definer set search_path = public, private as $$
begin
  if p_order_id is null then
    raise exception 'New orders are created from the approved quotation or by direct priced order entry' using errcode = '23514';
  end if;
  return private.save_order_atomic(p_order_id, p_order);
end $$;
revoke all on function public.save_order_atomic(uuid, jsonb) from public, anon;
grant execute on function public.save_order_atomic(uuid, jsonb) to authenticated, service_role;

commit;
