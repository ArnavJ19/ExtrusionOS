begin;
set local lock_timeout = '5s';

create function private.staff_session_status()
returns text language plpgsql stable security definer set search_path = ''
as $$
declare
  actor public.app_users%rowtype;
  claims jsonb := auth.jwt();
  session_key uuid;
  session_created timestamptz;
  session_refreshed timestamptz;
  session_deadline timestamptz;
  session_aal text;
begin
  select * into actor from public.app_users where id = auth.uid();
  if not found then return 'no_staff'; end if;
  if not actor.is_active then return 'inactive'; end if;
  session_key := nullif(claims->>'session_id', '')::uuid;
  if session_key is null then return 'revoked'; end if;
  select s.created_at, s.refreshed_at at time zone 'UTC', s.not_after, s.aal::text
    into session_created, session_refreshed, session_deadline, session_aal
    from auth.sessions s where s.id = session_key and s.user_id = actor.id;
  if not found then return 'revoked'; end if;
  if coalesce(session_deadline, 'infinity') <= now()
    or session_created <= now() - interval '24 hours'
    or coalesce(session_refreshed, session_created) <= now() - interval '8 hours'
  then return 'expired'; end if;
  if actor.role in ('owner', 'admin', 'accounts') and
    (claims->>'aal' is distinct from 'aal2' or session_aal is distinct from 'aal2')
  then return 'mfa_required'; end if;
  return 'active';
end;
$$;
revoke all on function private.staff_session_status() from public, anon, authenticated;

create function public.get_staff_session_status()
returns text language sql stable security definer set search_path = ''
as $$ select private.staff_session_status(); $$;
revoke all on function public.get_staff_session_status() from public, anon, authenticated;
grant execute on function public.get_staff_session_status() to authenticated;

create function public.get_staff_session_profile()
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('status',private.staff_session_status(),'role',u.role,'company_id',u.company_id)
  from (select auth.uid() id) identity
  left join public.app_users u on u.id=identity.id;
$$;
revoke all on function public.get_staff_session_profile() from public, anon, authenticated;
grant execute on function public.get_staff_session_profile() to authenticated;

create function private.require_staff_session()
returns void language plpgsql stable security definer set search_path = ''
as $$
declare state text;
begin
  if auth.uid() is null or auth.jwt()->>'role' is distinct from 'authenticated'
    or current_setting('request.path', true) in ('/rpc/get_staff_session_status','/rpc/get_staff_session_profile')
  then return; end if;
  state := private.staff_session_status();
  if state not in ('active', 'no_staff') then
    raise exception 'Complete staff session verification' using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.require_staff_session() from public;
grant usage on schema private to authenticator, service_role;
grant execute on function private.require_staff_session() to authenticator, anon, authenticated, service_role;
alter role authenticator set pgrst.db_pre_request = 'private.require_staff_session';
notify pgrst, 'reload config';

-- Realtime and Storage evaluate RLS outside the Data API request hook.
create function private.staff_session_allows_rls()
returns boolean language sql stable security definer set search_path = ''
as $$
  select case when nullif(auth.jwt()->>'session_id', '') is null then true
    else private.staff_session_status() = 'active' end;
$$;
revoke all on function private.staff_session_allows_rls() from public;

create or replace function private.get_current_user_company_id()
returns uuid language sql stable security definer set search_path = ''
as $$
  select company_id from public.app_users where id = auth.uid() and is_active
    and (select private.staff_session_allows_rls());
$$;
create or replace function private.get_current_user_role()
returns text language sql stable security definer set search_path = ''
as $$
  select role from public.app_users where id = auth.uid() and is_active
    and (select private.staff_session_allows_rls());
$$;
create or replace function private.get_current_user_dealer_id()
returns uuid language sql stable security definer set search_path = ''
as $$
  select dealer_id from public.app_users where id = auth.uid() and is_active
    and (select private.staff_session_allows_rls());
$$;

create function public.list_staff_devices(p_user_id uuid)
returns table(signed_in_at timestamptz, refreshed_at timestamptz, user_agent text, current_device boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare
  company uuid := private.get_current_user_company_id();
  actor_role text := private.get_current_user_role();
begin
  if company is null or not exists (
    select 1 from public.app_users u where u.id = p_user_id and u.company_id = company
      and (u.id = auth.uid() or actor_role = 'owner' or (actor_role = 'admin' and u.role not in ('owner','admin')))
  ) then raise exception 'Staff devices are unavailable' using errcode = '42501'; end if;
  return query select s.created_at, s.refreshed_at at time zone 'UTC', left(s.user_agent, 180),
    s.id::text = auth.jwt()->>'session_id'
    from auth.sessions s where s.user_id = p_user_id
      and coalesce(s.not_after, 'infinity') > now()
      and s.created_at > now() - interval '24 hours'
      and coalesce(s.refreshed_at at time zone 'UTC', s.created_at) > now() - interval '8 hours'
    order by s.created_at desc, s.id limit 50;
end;
$$;
revoke all on function public.list_staff_devices(uuid) from public, anon, authenticated;
grant execute on function public.list_staff_devices(uuid) to authenticated;

create function public.manage_staff_account_security(p_user_id uuid, p_action text, p_reason text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  company uuid := private.get_current_user_company_id();
  actor public.app_users%rowtype;
  staff public.app_users%rowtype;
  sessions_removed integer;
  factors_removed integer := 0;
begin
  if company is null or private.get_current_user_role() not in ('owner', 'admin') then
    raise exception 'Only an active owner or admin can manage account security' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('sign_out_all', 'reset_mfa')
    or length(btrim(coalesce(p_reason, ''))) not between 10 and 2000
  then raise exception 'Choose an account security action and enter a reason' using errcode = '23514'; end if;

  perform 1 from public.companies where id = company for update;
  select * into actor from public.app_users where id = auth.uid() and company_id = company and is_active for share;
  select * into staff from public.app_users where id = p_user_id and company_id = company for update;
  if actor.id is null or actor.role not in ('owner','admin') or staff.id is null or staff.id = actor.id
    or (actor.role <> 'owner' and staff.role in ('owner','admin'))
  then raise exception 'This staff account requires a different owner or admin' using errcode = '42501'; end if;

  delete from auth.sessions where user_id = staff.id;
  get diagnostics sessions_removed = row_count;
  if p_action = 'reset_mfa' then
    delete from auth.mfa_factors where user_id = staff.id;
    get diagnostics factors_removed = row_count;
  end if;

  insert into public.audit_logs_enterprise(company_id, actor_user_id, actor_name, actor_role,
    actor_company_id, action_type, module_name, entity_type, entity_id, change_summary, previous_value, new_value, status)
  values(company, actor.id, actor.full_name, actor.role, company, 'staff_' || p_action,
    'access', 'app_users', staff.id,
    case p_action when 'reset_mfa' then 'Staff authenticator reset' else 'Staff sessions revoked' end,
    jsonb_build_object('sessions', sessions_removed) ||
      case when p_action='reset_mfa' then jsonb_build_object('authenticators',factors_removed) else '{}' end,
    jsonb_build_object('sessions', 0, 'reason', btrim(p_reason)) ||
      case when p_action='reset_mfa' then jsonb_build_object('authenticators',0) else '{}' end, 'success');
  return jsonb_build_object('sessions', sessions_removed, 'factors', factors_removed);
end;
$$;
revoke all on function public.manage_staff_account_security(uuid,text,text) from public, anon, authenticated;
grant execute on function public.manage_staff_account_security(uuid,text,text) to authenticated;

revoke insert, update, delete, truncate on public.login_events, public.sensitive_action_logs from public, anon, authenticated;
revoke execute on function public.record_current_login_event(text) from public, anon, authenticated;
create index if not exists login_events_staff_recent_idx on public.login_events(user_id, event_type, created_at desc);

create function private.capture_staff_login()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.login_events(company_id, user_id, event_type, ip_address, user_agent)
    select u.company_id, u.id, 'login_success', host(new.ip), left(new.user_agent, 300)
    from public.app_users u where u.id = new.user_id and u.company_id is not null;
  return new;
end;
$$;
revoke all on function private.capture_staff_login() from public, anon, authenticated;
create trigger fs_capture_staff_login after insert on auth.sessions
  for each row execute function private.capture_staff_login();

create function public.record_staff_login_failure(p_email text, p_ip text, p_agent text)
returns void language sql security definer set search_path = ''
as $$
  insert into public.login_events(company_id, user_id, event_type, ip_address, user_agent)
    select u.company_id, u.id, 'login_failed', left(p_ip, 64), left(p_agent, 300)
    from public.app_users u where lower(u.email) = lower(p_email) and u.company_id is not null;
$$;
revoke all on function public.record_staff_login_failure(text,text,text) from public, anon, authenticated;
grant execute on function public.record_staff_login_failure(text,text,text) to service_role;

update storage.buckets set file_size_limit = coalesce(file_size_limit, case
  when id in ('reports','technical-drawings','die-drawings','profile-drawings') then 26214400 else 10485760 end),
  allowed_mime_types = coalesce(allowed_mime_types, case
    when id = 'company-assets' then array['image/png','image/jpeg','image/webp','image/svg+xml']
    when id in ('die-drawings','profile-drawings') then array['application/pdf','image/png','image/jpeg',
      'image/webp','image/vnd.dwg','image/vnd.dxf','application/octet-stream']
    when id = 'reports' then array['application/pdf','text/csv','application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
    else array['application/pdf','image/png','image/jpeg','image/webp'] end)
where id in ('documents','technical-drawings','maintenance-bills','reports','company-assets',
  'die-drawings','profile-drawings','dispatch-documents','quote-pdfs');

notify pgrst, 'reload schema';
commit;
