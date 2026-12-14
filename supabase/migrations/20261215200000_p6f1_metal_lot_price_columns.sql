-- P6-F1: purchase prices on aluminium scrap and external aluminium lots were readable by every signed-in role.
--
-- The tables' read policy is company-wide, and the six price columns (rate, base_amount, tax_amount, freight_amount,
-- discount_amount, total_amount) were granted table-wide, so production, quality, viewer and the other foundry roles
-- could read them through the API even though no foundry screen shows them. Accounts enters them on the metal-bill
-- screen through ap_scrap_receipt, which already returns them only to finance roles.
--
-- Same pattern as quotes/orders (20261008010000_access_projection_integrity):
-- 1. <table>_authorized views carry every column; the price columns are null unless the reader is owner, admin or
--    accounts (the Phase 6 cost roles). get_operation_database_page already reads a <table>_authorized view when one
--    exists, so the generic database page keeps working for every role.
-- 2. The table-wide SELECT grant becomes a column grant without the price columns. Every screen and lookup already
--    selects named non-price columns; definer functions are unaffected.
-- Record history already stores these fields as confidential (owner, admin, accounts only). Writes are unchanged.
-- Additive: no data changes. Column lists are read from the catalogue, so a column added later stays readable by
-- default unless it is one of the six price columns.
do $p6f1$
declare
  t text; projected text; safe text;
  price constant text[] := array['rate','base_amount','tax_amount','freight_amount','discount_amount','total_amount'];
begin
  foreach t in array array['foundry_aluminium_scrap', 'foundry_external_aluminium_sources'] loop
    select string_agg(case when a.attname = any(price)
               then format('case when private.get_current_user_role() in (''owner'',''admin'',''accounts'') then s.%1$I end as %1$I', a.attname)
               else format('s.%I', a.attname) end, ', ' order by a.attnum),
           string_agg(format('%I', a.attname), ', ' order by a.attnum) filter (where not (a.attname = any(price)))
      into projected, safe
      from pg_attribute a
     where a.attrelid = format('public.%I', t)::regclass and a.attnum > 0 and not a.attisdropped;
    if (select count(*) from pg_attribute a where a.attrelid = format('public.%I', t)::regclass and a.attname = any(price) and not a.attisdropped) <> 6 then
      raise exception 'P6-F1: % does not have the six expected price columns', t;
    end if;

    execute format('create view public.%1$I with (security_barrier = true) as select %2$s from public.%3$I s '
      'where auth.uid() is not null and s.company_id = private.get_current_user_company_id()', t || '_authorized', projected, t);
    execute format('comment on view public.%I is %L', t || '_authorized',
      'P6-F1: every column of ' || t || '; purchase price columns only for owner, admin and accounts.');
    execute format('revoke all on public.%I from public, anon, authenticated', t || '_authorized');
    execute format('grant select on public.%I to authenticated', t || '_authorized');

    execute format('revoke select on public.%I from public, anon, authenticated', t);
    execute format('grant select (%s) on public.%I to authenticated', safe, t);
  end loop;
end
$p6f1$;
