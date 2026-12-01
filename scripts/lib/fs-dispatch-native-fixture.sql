\set ON_ERROR_STOP on
\ir fs-quality-trace-fixture.sql

begin;
set local session_replication_role = replica;
update public.invoices set
  supplier_snapshot = '{"legal_name":"Omalco Extrusion Demo","billing_address":"Demo Works, Pune","state":"Maharashtra","city":"Pune","gst_number":"27ABCDE1234F1Z0"}',
  customer_snapshot = '{"company_name":"Sahyadri Fabricators","billing_address":"Demo receiving works, Pune"}',
  supplier_state_code = '27',
  place_of_supply_state_code = '27',
  cgst_amount = 1908,
  sgst_amount = 1908,
  igst_amount = 0
where id = '92000000-0000-4000-8000-000000000048';
update public.invoice_items set hsn_code = '760421', gst_percent = 18
where id = '92000000-0000-4000-8000-000000000049';
update public.dispatches set vehicle_number = 'MH12AB4242'
where id = '92000000-0000-4000-8000-000000000045';
commit;
