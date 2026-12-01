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
update public.dispatches set vehicle_number = 'MH12AB4242', total_tare_weight_kg = 1
where id = '92000000-0000-4000-8000-000000000045';

insert into public.loading_sessions(company_id, order_id, status, vehicle_number, started_by, completed_by, completed_at, dispatch_id, require_release_evidence)
select company_id, order_id, 'completed', vehicle_number, '92000000-0000-4000-8000-000000000002',
  '92000000-0000-4000-8000-000000000002', now(), id, true
from public.dispatches where id = '92000000-0000-4000-8000-000000000045';

insert into public.weighing_sessions(id, company_id, session_number, vehicle_registration, movement_kind, dispatch_id,
  instrument_ref, calibration_valid_until, tolerance_kg, opened_by)
values ('92000000-0000-4000-8000-000000000090', '92000000-0000-4000-8000-000000000001', 'WB-042', 'MH12AB4242', 'dispatch',
  '92000000-0000-4000-8000-000000000045', 'Synthetic scale', private.business_today() + 30, 2, '92000000-0000-4000-8000-000000000002');

insert into public.weighing_readings(id, company_id, session_id, kind, weight_value, unit, weight_kg, read_at, source,
  slip_ref, stable, vehicle_registration_read, recorded_by)
select v.id, w.company_id, w.id, v.kind, v.kg, 'kg', v.kg, now() - v.elapsed, 'device',
  'WB-042-' || v.kind, true, w.vehicle_registration, w.opened_by
from public.weighing_sessions w cross join (values
  ('92000000-0000-4000-8000-000000000091'::uuid, 'gross', 9081, interval '0 minutes'),
  ('92000000-0000-4000-8000-000000000092'::uuid, 'tare', 9000, interval '10 minutes')
) v(id, kind, kg, elapsed)
where w.id = '92000000-0000-4000-8000-000000000090';

update public.weighing_sessions set status = 'finalized', gross_reading_id = '92000000-0000-4000-8000-000000000091',
  tare_reading_id = '92000000-0000-4000-8000-000000000092', net_kg = 81, expected_kg = 81, difference_kg = 0,
  finalized_at = now(), finalized_by = opened_by
where id = '92000000-0000-4000-8000-000000000090';
commit;
