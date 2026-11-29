begin;

create or replace function private.business_date_of(p_at timestamptz)
returns date language sql stable set search_path = pg_catalog
as $$ select (p_at at time zone private.business_timezone())::date $$;

create or replace function private.business_today()
returns date language sql stable set search_path = pg_catalog
as $$ select private.business_date_of(now()) $$;

create or replace function private.ist_today()
returns date language sql stable set search_path = pg_catalog
as $$ select private.business_today() $$;

create function private.business_fiscal_start_year(p_date date)
returns int language sql immutable strict set search_path = pg_catalog
as $$ select extract(year from p_date)::int - (extract(month from p_date) < 4)::int $$;
revoke all on function private.business_fiscal_start_year(date) from public;
grant execute on function private.business_fiscal_start_year(date) to anon, authenticated, service_role;

create or replace function private.business_financial_year(p_date date default null)
returns jsonb language sql stable set search_path = pg_catalog
as $$
  select jsonb_build_object(
    'start_year', y, 'label', y::text || '-' || lpad(((y + 1) % 100)::text, 2, '0'),
    'starts_on', make_date(y, 4, 1), 'ends_on', make_date(y + 1, 3, 31))
  from (select private.business_fiscal_start_year(coalesce(p_date, private.business_today())) as y) fiscal
$$;

create or replace function private.ap_fy_start_year(p_date date)
returns int language sql immutable set search_path = pg_catalog
as $$ select private.business_fiscal_start_year(p_date) $$;

commit;
