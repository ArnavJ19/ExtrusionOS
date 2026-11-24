-- FS-06. Bind each signed snapshot to the quarter and the usable invitations.
begin;
set local lock_timeout = '5s';

create or replace function private.fs_access_snapshot(p_company uuid)
returns jsonb
language sql stable security definer set search_path = pg_catalog
as $$
  select jsonb_build_object(
    'version', 1,
    'quarter_start', date_trunc('quarter', private.business_today())::date,
    'users', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', id, 'name', full_name, 'email', email, 'role', role, 'is_active', is_active, 'dealer_id', dealer_id, 'department', department
      ) order by id)
      from public.app_users where company_id = p_company
    ), '[]'::jsonb),
    'pending_invitations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id, 'full_name', i.full_name, 'email', i.email, 'role_id', i.role_id, 'role_key', r.role_key,
        'dealer_id', i.dealer_id, 'expires_at', i.expires_at, 'redeemable', i.expires_at > statement_timestamp()
      ) order by i.id)
      from public.invitations i
      join public.roles r on r.id = i.role_id and r.company_id = i.company_id
      where i.company_id = p_company and i.status = 'pending'
    ), '[]'::jsonb)
  )
$$;

commit;
