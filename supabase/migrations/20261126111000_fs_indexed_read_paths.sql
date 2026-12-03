begin;

-- The three commercial projections keep their exact columns and visibility rules.
-- An uncorrelated scalar subquery resolves the caller once across a tenant scan.
do $migration$
declare
  view_name text;
  definition text;
  helper text;
begin
  foreach view_name in array array['orders_authorized', 'quotes_authorized', 'production_jobs_authorized']
  loop
    select pg_get_viewdef(('public.' || view_name)::regclass, false) into definition;
    if strpos(definition, 'private.get_current_user_company_id()') = 0
      or strpos(definition, 'private.get_current_user_role()') = 0 then
      raise exception 'Expected scoped role predicates in %', view_name;
    end if;
    foreach helper in array array['private.get_current_user_company_id()', 'private.get_current_user_role()',
      'private.get_current_user_dealer_id()', 'auth.uid()']
    loop
      definition := replace(definition, helper, '(select ' || helper || ')');
    end loop;
    execute format('create or replace view public.%I with (security_barrier = true) as %s', view_name, definition);
  end loop;
end;
$migration$;

alter policy invoices_finance_read on public.invoices using (
  company_id = (select public.get_current_user_company_id())
  and (select public.get_current_user_role()) in ('owner', 'admin', 'accounts')
);

alter policy "inventory_items tenant read" on public.inventory_items using (
  company_id = (select public.get_current_user_company_id())
  and (select public.get_current_user_dealer_id()) is null
);

create index if not exists orders_company_stage_due_idx
  on public.orders (company_id, current_stage, expected_dispatch_date, id);
create index if not exists invoices_company_invoice_date_idx
  on public.invoices (company_id, invoice_date desc, id desc);
create index if not exists invoices_company_paid_timing_idx
  on public.invoices (company_id, paid_date desc, id)
  where status = 'paid' and credited_amount = 0 and deleted_at is null and due_date is not null;
create index if not exists stock_movements_company_date_idx
  on public.stock_movements (company_id, occurred_on desc, id desc);

-- Keep the established search/filter manifest, response shape and invoker grants.
-- Allow the planner to count rows without building their final response objects.
do $migration$
declare
  target regprocedure := 'public.get_operation_database_page(text,text,jsonb,text,text,integer,date,date)'::regprocedure;
  definition text := pg_get_functiondef(target);
  old_where constant text := $old$v_where := 't.company_id=$1 and (to_jsonb(t)->>''deleted_at'') is null';$old$;
  new_where constant text := $new$v_where := 't.company_id=$1';
  if exists (select 1 from pg_attribute where attrelid=to_regclass(format('public.%I',v_relation))
      and attname='deleted_at' and attnum>0 and not attisdropped) then
    v_where := v_where || ' and t.deleted_at is null';
  end if;$new$;
begin
  if (select prosecdef from pg_proc where oid = target)
    or strpos(definition, 'with matched as materialized (') = 0
    or strpos(definition, old_where) = 0
    or strpos(definition, 'jsonb_agg(jsonb_strip_nulls(row_data))') = 0 then
    raise exception 'Operation database page changed before installing indexed reads';
  end if;
  definition := replace(definition, old_where, new_where);
  definition := replace(definition, 'with matched as materialized (', 'with matched as not materialized (');
  execute definition;
end;
$migration$;

commit;
