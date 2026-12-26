begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20261224350000 and 20261224360000 closed Omalco's own records to dealer logins. Three gaps were left:
--   1. A login counted as a dealer only while it had a dealership. app_users.dealer_id is cleared when a dealership is
--      deleted, and the login then passed every rule written as "no dealership means staff".
--   2. The rules covered reading only. "documents role insert" and "documents role update" admit every role except
--      viewer, so a dealer login could add document records and change every one of the company.
--   3. Settings, roles, calendars, component lists, factory stock places and factory-wide notices had no dealer rule.
-- Every rule here is restrictive: it can only take access away. Staff access is unchanged. The dealer screens use
-- trade_read, trade_command and other checked functions, which these rules do not reach.
create function private.is_dealer_login()
returns boolean language sql stable security definer set search_path = '' as $$
  select private.get_current_user_dealer_id() is not null
    or coalesce(private.get_current_user_role() in ('dealer_admin', 'dealer_staff'), false)
$$;
revoke all on function private.is_dealer_login() from public, anon;
grant execute on function private.is_dealer_login() to authenticated, service_role;

-- A dealer login without a dealership belongs to no company until it is given one again, so every company rule and every
-- function that asks for the caller's company refuses it.
do $helper$
declare
  v_def text := replace(pg_get_functiondef('private.get_current_user_company_id()'::regprocedure), E'\r\n', E'\n');
  v_old constant text := 'where id = auth.uid() and is_active';
begin
  if length(v_def) - length(replace(v_def, v_old, '')) <> length(v_old) or v_def ~ 'dealer_staff' then
    raise exception 'Review the installed company helper before adding the dealer boundary';
  end if;
  execute replace(v_def, v_old, v_old || E'\n    and (dealer_id is not null or role not in (''dealer_admin'', ''dealer_staff''))');
end
$helper$;

-- The tables already closed for reading are now closed for every action, and the open ones join them.
do $boundary$
declare v_table text; v_closed integer;
begin
  select count(*) into v_closed from pg_policies where schemaname = 'public' and policyname = 'omalco_only_boundary';
  if v_closed < 53 then raise exception 'Expected the 53 tables closed by the dealer migrations, found %', v_closed; end if;
  for v_table in
    select tablename from pg_policies where schemaname = 'public' and policyname = 'omalco_only_boundary'
    union select unnest(array['company_settings', 'factory_calendar_exceptions', 'factory_calendar_settings', 'portal_users', 'role_navigation', 'roles', 'system_components'])
    order by 1
  loop
    execute format('drop policy if exists omalco_only_boundary on public.%I', v_table);
    execute format('create policy omalco_only_boundary on public.%I as restrictive for all to authenticated
      using (not (select private.is_dealer_login())) with check (not (select private.is_dealer_login()))', v_table);
  end loop;
end
$boundary$;

create policy dealer_location_boundary on public.inventory_locations as restrictive for all to authenticated
  using (not (select private.is_dealer_login()) or dealer_id = (select private.get_current_user_dealer_id()))
  with check (not (select private.is_dealer_login()) or dealer_id = (select private.get_current_user_dealer_id()));

-- A notice sent to everyone in the factory is not for dealers. One sent to them, their role or their dealership is.
create policy dealer_notice_boundary on public.notifications as restrictive for select to authenticated
  using (not (select private.is_dealer_login()) or recipient_user_id = (select auth.uid())
    or dealer_id = (select private.get_current_user_dealer_id())
    or (dealer_id is null and recipient_role = (select private.get_current_user_role())));

-- Order history is written by the order commands. The live database already refuses a dealer here; a database built from
-- these files still carried an older rule that checked only the company.
create policy dealer_history_write_boundary on public.dealer_order_status_history as restrictive for insert to authenticated
  with check (not (select private.is_dealer_login()));

-- Stored factory files. Dealers may load the company logo; they may not read the rest or add, replace or remove any.
create policy dealer_login_file_read on storage.objects as restrictive for select to authenticated
  using (bucket_id not in ('profile-drawings', 'die-drawings', 'quote-pdfs', 'dispatch-documents', 'reports')
    or not (select private.is_dealer_login()));
create policy dealer_login_file_insert on storage.objects as restrictive for insert to authenticated
  with check (bucket_id not in ('company-assets', 'profile-drawings', 'die-drawings', 'quote-pdfs', 'dispatch-documents', 'reports')
    or not (select private.is_dealer_login()));
create policy dealer_login_file_update on storage.objects as restrictive for update to authenticated
  using (bucket_id not in ('company-assets', 'profile-drawings', 'die-drawings', 'quote-pdfs', 'dispatch-documents', 'reports')
    or not (select private.is_dealer_login()))
  with check (bucket_id not in ('company-assets', 'profile-drawings', 'die-drawings', 'quote-pdfs', 'dispatch-documents', 'reports')
    or not (select private.is_dealer_login()));
create policy dealer_login_file_delete on storage.objects as restrictive for delete to authenticated
  using (bucket_id not in ('company-assets', 'profile-drawings', 'die-drawings', 'quote-pdfs', 'dispatch-documents', 'reports')
    or not (select private.is_dealer_login()));

commit;
