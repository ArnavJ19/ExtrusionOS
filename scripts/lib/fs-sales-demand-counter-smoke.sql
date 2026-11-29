-- Native PostgreSQL acceptance against the synthetic local dataset. All writes below roll back.
begin;
set local session_replication_role = replica;
insert into public.profile_stock_batches(id,company_id,profile_id,finish,length_m,piece_length_m,quantity_pieces,total_weight_kg,bundle_number,
  status,origin_type,qc_status,alloy,temper,origin_reference)
values ('10000000-0000-4000-8000-000000000077','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000004',
  'mill_finish',600,6,100,570,'STOCK-2045-SMOKE','available','opening_balance','released','6063','T5','Synthetic measured bundle');
set local session_replication_role = origin;
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000002","role":"authenticated"}',true);

do $$
declare
  v_fields jsonb := '{"customer_id":"10000000-0000-4000-8000-000000000003","batch_id":"10000000-0000-4000-8000-000000000077","discount_percent":2}';
  v_post jsonb;
  v_sale jsonb;
  v_replay jsonb;
  v_price jsonb;
begin
  v_price := public.counter_sale_command('preview', v_fields || '{"discount_percent":20}');
  if v_price ->> 'reason' <> 'The discount exceeds your role limit.' then raise exception 'Expected role discount limit'; end if;
  v_price := public.counter_sale_command('preview', v_fields);
  if (v_price ->> 'kg')::numeric is distinct from 570::numeric or (v_price ->> 'rate')::numeric is distinct from 294::numeric then
    raise exception 'Unexpected stock price %', v_price;
  end if;
  v_post := v_fields || jsonb_build_object('fingerprint', v_price ->> 'fingerprint', 'vehicle_number', 'MH12AB1234',
    'request_id', '10000000-0000-4000-8000-000000000088');
  begin
    perform public.counter_sale_command('post', v_post || '{"fingerprint":"00000000000000000000000000000000"}');
    raise exception 'Expected quote fingerprint check';
  exception when others then
    if sqlerrm not like '%Price or availability changed%' then raise; end if;
  end;
  begin
    perform public.counter_sale_command('post', v_post);
    raise exception 'Expected e-way gate hold';
  exception when others then
    if sqlerrm not like '%e-way bill%' then raise; end if;
  end;
  if (public.counter_sale_command('preview', v_fields) ->> 'kg')::numeric is distinct from 570::numeric then
    raise exception 'Failed gate burned the bundle';
  end if;
  v_post := v_post || '{"eway_bill_number":"123456789012"}';
  v_sale := public.counter_sale_command('post', v_post);
  v_replay := public.counter_sale_command('post', v_post);
  if v_replay ->> 'replayed' <> 'true' or v_replay ->> 'invoice_id' is distinct from v_sale ->> 'invoice_id' then
    raise exception 'Counter sale retried as a different transaction';
  end if;
  perform set_config('test.sales_demand_order', v_sale ->> 'order_id', true);
  perform set_config('test.sales_demand_invoice', v_sale ->> 'invoice_id', true);
  if public.counter_sale_command('gate_pass', jsonb_build_object('dispatch_id', v_sale ->> 'dispatch_id')) ->> 'id'
    is distinct from v_sale ->> 'gate_exit_id' then raise exception 'Gate pass was not linked'; end if;
end
$$;

reset role;
do $$
declare
  v_order uuid := current_setting('test.sales_demand_order')::uuid;
  v_invoice uuid := current_setting('test.sales_demand_invoice')::uuid;
begin
  if exists (select 1 from public.order_billet_requirements where order_id = v_order)
    or exists (select 1 from public.factory_load_consolidations where order_id = v_order)
    or exists (select 1 from private.counter_stock_intents) then raise exception 'Counter sale left a manufacturing requirement'; end if;
  if not exists (select 1 from public.invoices where id = v_invoice and order_id = v_order and grand_total = 197744.40)
    or not exists (select 1 from public.profile_stock_batches where id = '10000000-0000-4000-8000-000000000077' and quantity_pieces = 0) then
    raise exception 'Invoice totals or posted stock do not reconcile';
  end if;
end
$$;
select 'PASS: stale price, discount limit, gate rollback, idempotency, invoice, stock and no manufacturing queue';
rollback;
