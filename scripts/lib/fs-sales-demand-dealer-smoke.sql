\if :{?project_name}
\else
  \set project_name 'Demo dealer window package'
\endif
begin;
select set_config('eos_demo.dealer_project_name', :'project_name', true);
select set_config('eos_demo.other_quote', (select id::text from public.quotes
  where company_id = '10000000-0000-4000-8000-000000000001' and dealer_id is null and deleted_at is null
  order by created_at, id limit 1), true);
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000015', true);
select set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000015","role":"authenticated"}', true);

do $$
declare
  q record;
  v_order uuid;
  v_repeat uuid;
  v_other_quote uuid := nullif(current_setting('eos_demo.other_quote'), '')::uuid;
  v_project_name text := current_setting('eos_demo.dealer_project_name');
  v_workspace jsonb := public.dealer_configurator_command('workspace','{"page":1}');
  v_business_date date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select * into strict q from public.quotes_authorized where id = (
    select (project ->> 'quote_id')::uuid from jsonb_array_elements(v_workspace -> 'projects') project
    where project ->> 'project_name' = v_project_name and (project ->> 'drawings_approved')::boolean
  );
  if q.status <> 'customer_approved' then raise exception 'Issue and accept the synthetic dealer quotation first'; end if;
  if v_other_quote is null then raise exception 'Create the separate synthetic factory quotation first'; end if;

  begin
    insert into public.orders(company_id,dealer_id,customer_id,quote_id,order_number,order_date)
    values(q.company_id,q.dealer_id,q.customer_id,q.id,'TEST-DEALER-DIRECT',v_business_date);
    raise exception 'A direct insert bypassed the conversion workflow';
  exception when insufficient_privilege then null;
  end;

  begin
    perform public.create_order_from_quote_with_dealer_workflow_atomic(v_other_quote,null,
      v_business_date,null,'normal',0,null,'queue',null,q.revision_number,q.updated_at);
    raise exception 'The dealer converted an unrelated company quotation';
  exception when insufficient_privilege then null;
  end;

  v_order := public.create_order_from_quote_with_dealer_workflow_atomic(q.id,null,
    v_business_date,null,'normal',0,null,'queue',null,q.revision_number,q.updated_at);
  v_repeat := public.create_order_from_quote_with_dealer_workflow_atomic(q.id,null,
    v_business_date,null,'normal',0,null,'queue',null,q.revision_number,q.updated_at);
  if v_repeat is distinct from v_order then raise exception 'Conversion retry created a different order'; end if;

  v_workspace := public.dealer_configurator_command('workspace','{"page":1}');
  if not exists (select from jsonb_array_elements(v_workspace -> 'projects') project
    where (project ->> 'order_id')::uuid = v_order and (project ->> 'quote_id')::uuid = q.id
      and (project ->> 'width_mm')::numeric = 1500) then
    raise exception 'The order did not retain the original dealer project';
  end if;
  if not exists (select from public.order_items_authorized i where i.order_id = v_order and i.drawing_revision = 'DEMO-A') then
    raise exception 'The order did not retain the quoted drawing revision';
  end if;
end;
$$;
rollback;
select 'PASS: dealer scope, original project, drawing revision and repeat conversion';
