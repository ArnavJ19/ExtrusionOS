-- Owner/admin-created staff logins (username + password) for the Omalco pilot.
--
-- 1. The permission catalogue and default roles are re-seeded. The 9 Nov 2026
--    wipe emptied them, and the old seed only knew 9 of the 15 supported roles,
--    so production, QC and dispatch staff could never be given access.
-- 2. app_users and invitations gain an optional unique username.
-- 3. create_staff_login records a short-lived, pre-authorised invitation for the
--    acting owner/admin; activate_staff_login (service role only) binds the new
--    auth identity through the existing credential-checked acceptance path.
-- 4. authorize_staff_password_reset checks and audits an owner/admin password
--    reset before the server changes the password through the Auth admin API.
-- Additive only: no table, column or row is dropped.
begin;
set local lock_timeout = '5s';

insert into public.permissions (key, module_name, description) values
  ('view_quotes','quotes','View quotations'), ('create_quotes','quotes','Create quotations'),
  ('edit_quotes','quotes','Edit quotations'), ('delete_quotes','quotes','Delete quotations'),
  ('approve_quotes','quotes','Approve quotations'),
  ('view_orders','orders','View orders'), ('create_orders','orders','Create orders'),
  ('edit_orders','orders','Edit orders'), ('cancel_orders','orders','Cancel orders'),
  ('approve_orders','orders','Approve orders'),
  ('view_inventory','inventory','View inventory'), ('edit_inventory','inventory','Edit inventory'),
  ('adjust_inventory','inventory','Adjust inventory'),
  ('approve_inventory_adjustments','inventory','Approve inventory adjustments'),
  ('view_dealer_inventory','dealer_inventory','View dealer inventory'),
  ('edit_dealer_inventory','dealer_inventory','Edit dealer inventory'),
  ('receive_dealer_inventory','dealer_inventory','Receive dealer inventory'),
  ('view_factory_inventory','inventory','View factory inventory'),
  ('manage_shipments','shipments','Manage shipments'),
  ('manage_users','security','Manage users'), ('manage_roles','security','Manage roles'),
  ('view_audit_logs','security','View audit logs'), ('export_reports','reports','Export reports'),
  ('manage_company_settings','settings','Manage company settings'),
  ('manage_tasks','tasks','Manage tasks'), ('manage_payments','payments','Manage payments')
on conflict (key) do update set module_name = excluded.module_name, description = excluded.description;

-- Each list is the union of lib/auth/permissions.ts defaultRolePermissions and
-- the grants the earlier database seed gave, so no existing role loses a grant.
create or replace function public.seed_default_roles_for_company(target_company_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  role_record record;
begin
  for role_record in select * from (values
    ('owner','Super Admin / Owner','Full system access', array['view_quotes','create_quotes','edit_quotes','delete_quotes','approve_quotes','view_orders','create_orders','edit_orders','cancel_orders','approve_orders','view_inventory','edit_inventory','adjust_inventory','approve_inventory_adjustments','view_dealer_inventory','edit_dealer_inventory','receive_dealer_inventory','view_factory_inventory','manage_shipments','manage_users','manage_roles','view_audit_logs','export_reports','manage_company_settings','manage_tasks','manage_payments']),
    ('admin','Admin','Full operational access except critical company settings', array['view_quotes','create_quotes','edit_quotes','delete_quotes','approve_quotes','view_orders','create_orders','edit_orders','cancel_orders','approve_orders','view_inventory','edit_inventory','adjust_inventory','approve_inventory_adjustments','view_dealer_inventory','edit_dealer_inventory','receive_dealer_inventory','view_factory_inventory','manage_shipments','manage_users','manage_roles','view_audit_logs','export_reports','manage_tasks','manage_payments']),
    ('factory_manager','Factory Manager','Production and dispatch operations', array['view_orders','edit_orders','view_inventory','edit_inventory','view_factory_inventory','manage_shipments']),
    ('production_manager','Production Manager','Production, foundry, dies, packaging and quality', array['view_orders','edit_orders','view_inventory','edit_inventory','view_factory_inventory','manage_shipments']),
    ('production','Production / Press Staff','Press, foundry and packaging entry', array['view_orders','edit_orders','view_inventory','view_factory_inventory']),
    ('quality','Quality / QC','Inspections, NCRs and quality records', array['view_orders','edit_orders','view_inventory']),
    ('inventory_manager','Inventory Manager','Factory stock and approved adjustments', array['view_inventory','edit_inventory','adjust_inventory','view_factory_inventory','manage_shipments']),
    ('dispatch_manager','Dispatch Manager','Dispatch planning, orders and packaging', array['view_orders','edit_orders','view_inventory','manage_shipments']),
    ('dispatch','Dispatch Staff','Dispatch and packaging entry', array['view_orders','view_inventory','manage_shipments']),
    ('sales_manager','Sales Manager','Quotations, approvals, customers and orders', array['view_quotes','create_quotes','edit_quotes','approve_quotes','view_orders','create_orders','edit_orders','view_inventory','export_reports']),
    ('sales','Sales Team','Customer, quote, and order access', array['view_quotes','create_quotes','edit_quotes','view_orders','create_orders','view_inventory']),
    ('accounts','Accountant / Finance','Invoices, payments, ledgers, and reports', array['view_orders','view_quotes','export_reports','manage_payments']),
    ('viewer','Read-Only / Auditor','Selected read-only access and audit logs', array['view_quotes','view_orders','view_inventory','view_dealer_inventory','view_audit_logs']),
    ('dealer_admin','Dealer Admin','Dealer quotes, orders, and dealer inventory control', array['view_quotes','create_quotes','edit_quotes','view_orders','create_orders','edit_orders','view_inventory','edit_inventory','adjust_inventory','view_dealer_inventory','edit_dealer_inventory','receive_dealer_inventory','view_audit_logs']),
    ('dealer_staff','Dealer Staff','Dealer quotes, orders, inventory updates, and receipt counting', array['view_quotes','create_quotes','view_orders','create_orders','view_inventory','edit_inventory','view_dealer_inventory','edit_dealer_inventory','receive_dealer_inventory'])
  ) as t(role_key, name, description, permissions)
  loop
    insert into public.roles(company_id, role_key, name, description, is_system)
    values (target_company_id, role_record.role_key, role_record.name, role_record.description, true)
    on conflict (company_id, role_key) do update set name = excluded.name, description = excluded.description, is_system = true;

    insert into public.role_permissions(role_id, permission_key)
    select r.id, unnest(role_record.permissions::text[]) from public.roles r where r.company_id = target_company_id and r.role_key = role_record.role_key
    on conflict do nothing;
  end loop;
end;
$$;

do $$
declare company_row record;
begin
  for company_row in select id from public.companies loop
    perform public.seed_default_roles_for_company(company_row.id);
  end loop;
end $$;

-- Usernames: lowercase, 3-32 characters, letters/digits and . _ - only.
alter table public.app_users add column if not exists username text;
alter table public.invitations add column if not exists username text;
alter table public.app_users drop constraint if exists app_users_username_format;
alter table public.app_users add constraint app_users_username_format
  check (username is null or username ~ '^[a-z0-9][a-z0-9._-]{2,31}$');
alter table public.invitations drop constraint if exists invitations_username_format;
alter table public.invitations add constraint invitations_username_format
  check (username is null or username ~ '^[a-z0-9][a-z0-9._-]{2,31}$');
create unique index if not exists app_users_username_unique on public.app_users (username) where username is not null;
create unique index if not exists invitations_pending_username_unique on public.invitations (username)
  where username is not null and status = 'pending';

-- A user still cannot change their own sign-in name or security scope.
create or replace function private.guard_self_app_user_security_fields()
returns trigger
language plpgsql
set search_path = public, private
as $$
begin
  if auth.uid() = old.id and (
    new.id is distinct from old.id
    or new.company_id is distinct from old.company_id
    or new.role is distinct from old.role
    or new.dealer_id is distinct from old.dealer_id
    or new.branch_id is distinct from old.branch_id
    or new.is_active is distinct from old.is_active
    or new.status is distinct from old.status
    or new.organization_type is distinct from old.organization_type
    or new.invited_by is distinct from old.invited_by
    or new.invited_at is distinct from old.invited_at
    or new.role_changed_by is distinct from old.role_changed_by
    or new.role_changed_at is distinct from old.role_changed_at
    or new.deactivated_by is distinct from old.deactivated_by
    or new.deactivated_at is distinct from old.deactivated_at
    or new.username is distinct from old.username
  ) then
    raise exception 'Users cannot modify their own access scope or security status'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

create or replace function public.create_staff_login(p_payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  c uuid := private.get_current_user_company_id();
  actor_id uuid := auth.uid();
  actor_role text := private.get_current_user_role();
  assigned public.roles%rowtype;
  created public.invitations%rowtype;
  target_dealer uuid := nullif(p_payload->>'dealer_id', '')::uuid;
  target_name text := btrim(coalesce(p_payload->>'full_name', ''));
  target_username text := lower(btrim(coalesce(p_payload->>'username', '')));
  target_email text := lower(btrim(coalesce(p_payload->>'email', '')));
begin
  if c is null or actor_id is null or coalesce(actor_role, '') not in ('owner', 'admin') then
    raise exception 'Only an owner or admin can create staff logins' using errcode = '42501';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object'
    or length(target_name) not between 2 and 180
    or target_username !~ '^[a-z0-9][a-z0-9._-]{2,31}$'
    or length(target_email) not between 3 and 254
    or target_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or coalesce(p_payload->>'token_hash', '') !~ '^[a-f0-9]{64}$'
    or greatest(length(p_payload->>'phone'), length(p_payload->>'department'), length(p_payload->>'sales_region')) > 180
  then
    raise exception 'Review the login details' using errcode = '23514';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(c::text || ':fs-access-review', 0));

  select * into assigned from public.roles
  where id = nullif(p_payload->>'role_id', '')::uuid and company_id = c and is_system and is_active;
  if assigned.id is null or assigned.role_key not in ('owner','admin','sales_manager','sales','production_manager','production',
    'dispatch_manager','dispatch','accounts','quality','viewer','factory_manager','inventory_manager','dealer_admin','dealer_staff')
  then
    raise exception 'Select an active default role' using errcode = '23514';
  end if;
  if actor_role = 'admin' and assigned.role_key in ('owner', 'admin') then
    raise exception 'Only an owner can create owner or admin logins' using errcode = '42501';
  end if;
  if (assigned.role_key in ('dealer_admin', 'dealer_staff')) is distinct from (target_dealer is not null)
    or (target_dealer is not null and not exists (
      select 1 from public.dealers where id = target_dealer and company_id = c and is_active))
  then
    raise exception 'Dealer roles need an active dealership; factory roles must not have one' using errcode = '23514';
  end if;

  if exists (select 1 from public.app_users where username = target_username)
    or exists (select 1 from public.invitations where username = target_username and status = 'pending')
  then
    raise exception 'That username is already taken' using errcode = '23505';
  end if;
  if exists (select 1 from public.app_users where lower(btrim(email)) = target_email)
    or exists (select 1 from auth.users where lower(btrim(email)) = target_email)
    or exists (select 1 from public.invitations where lower(btrim(email)) = target_email and status = 'pending')
  then
    raise exception 'That email already has a login or pending invitation' using errcode = '23505';
  end if;

  insert into public.invitations(company_id, role_id, dealer_id, email, username, full_name, phone, token_hash,
    sales_region, department, invited_by, expires_at)
  values (c, assigned.id, target_dealer, target_email, target_username, target_name,
    nullif(btrim(p_payload->>'phone'), ''), p_payload->>'token_hash',
    nullif(btrim(p_payload->>'sales_region'), ''), nullif(btrim(p_payload->>'department'), ''),
    actor_id, now() + interval '15 minutes')
  returning * into created;

  insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
  values (c, actor_id, 'staff_login_requested', 'invitation', created.id,
    jsonb_build_object('username', target_username, 'role_key', assigned.role_key, 'actor_role', actor_role));

  return jsonb_build_object('id', created.id, 'email', created.email, 'username', created.username,
    'full_name', created.full_name, 'role_key', assigned.role_key);
end;
$$;
revoke all on function public.create_staff_login(jsonb) from public, anon, authenticated;
grant execute on function public.create_staff_login(jsonb) to authenticated;

-- Service role only: the server calls this after creating the auth identity.
create or replace function public.activate_staff_login(p_invitation uuid, p_user uuid, p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  login public.invitations%rowtype;
  result jsonb;
begin
  select * into login from public.invitations where id = p_invitation;
  if login.id is null or login.username is null then
    return jsonb_build_object('status', 'not_found');
  end if;
  result := public.accept_invitation_credential_atomic(p_invitation, p_user, p_token_hash);
  if result->>'status' = 'accepted' then
    update public.app_users set username = login.username where id = p_user and company_id = login.company_id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (login.company_id, login.invited_by, 'staff_login_created', 'app_user', p_user,
      jsonb_build_object('username', login.username, 'role_key', result->>'role_key', 'invitation_id', login.id));
  end if;
  return result;
end;
$$;
revoke all on function public.activate_staff_login(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.activate_staff_login(uuid, uuid, text) to service_role;

create or replace function public.authorize_staff_password_reset(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, private
as $$
declare
  c uuid := private.get_current_user_company_id();
  actor_id uuid := auth.uid();
  actor_role text := private.get_current_user_role();
  target public.app_users%rowtype;
begin
  if c is null or actor_id is null or coalesce(actor_role, '') not in ('owner', 'admin') then
    raise exception 'Only an owner or admin can reset staff passwords' using errcode = '42501';
  end if;
  select * into target from public.app_users where id = p_user and company_id = c;
  if target.id is null then
    raise exception 'Staff member not found' using errcode = 'P0002';
  end if;
  if target.id = actor_id then
    raise exception 'Change your own password from your account security page' using errcode = '42501';
  end if;
  if actor_role = 'admin' and target.role in ('owner', 'admin') then
    raise exception 'Only an owner can reset an owner or admin password' using errcode = '42501';
  end if;
  insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
  values (c, actor_id, 'staff_password_reset', 'app_user', target.id,
    jsonb_build_object('username', target.username, 'role_key', target.role, 'actor_role', actor_role));
  return jsonb_build_object('id', target.id, 'username', target.username);
end;
$$;
revoke all on function public.authorize_staff_password_reset(uuid) from public, anon, authenticated;
grant execute on function public.authorize_staff_password_reset(uuid) to authenticated;

notify pgrst, 'reload schema';
commit;
