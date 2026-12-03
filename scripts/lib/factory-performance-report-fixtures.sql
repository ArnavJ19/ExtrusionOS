begin;

do $$
begin
  if current_database() <> 'fs_replay' or not exists (
    select 1 from public.companies where id = 'f5000000-0000-4000-8000-000000000001' and name = 'Factory Performance Lab'
  ) then raise exception 'Load the synthetic factory workload in the isolated fs_replay database first'; end if;
end $$;
set local session_replication_role = replica;

create temporary table lab_charges on commit drop as
select i.id as invoice_id, i.company_id, i.order_id, i.invoice_date, i.paid_date, i.amount_paid,
  o.manufacturing_weight_kg, row_number() over (order by i.invoice_date, i.id) as sequence
from public.invoices i join public.orders o on o.id = i.order_id and o.company_id = i.company_id
where i.company_id = 'f5000000-0000-4000-8000-000000000001' and i.invoice_number like 'LAB-INV-%' and i.paid_date is not null
order by i.invoice_date, i.id limit 2200;

insert into public.dispatches (id, company_id, order_id, dispatch_number, dispatch_date, number_of_bundles, total_weight_kg,
  vehicle_number, delivery_status, created_at, actual_dispatched_at, delivered_at)
select md5('fs-lab-dispatch-' || invoice_id)::uuid, company_id, order_id, 'LAB-DIS-' || sequence, invoice_date - 2,
  12, manufacturing_weight_kg, 'DL01LAB' || lpad((sequence % 1000)::text, 4, '0'), 'delivered', (invoice_date - 2)::timestamptz,
  (invoice_date - 2)::timestamptz, invoice_date::timestamptz from lab_charges on conflict (id) do nothing;

update public.invoices i set dispatch_id = md5('fs-lab-dispatch-' || c.invoice_id)::uuid
from lab_charges c where i.id = c.invoice_id and i.dispatch_id is null;

insert into public.payments (id, company_id, invoice_id, order_id, payment_date, amount, payment_method,
  payment_type, payment_status, reference_number, created_at)
select md5('fs-lab-payment-' || invoice_id)::uuid, company_id, invoice_id, order_id, paid_date, amount_paid,
  'bank_transfer', 'RECEIPT', 'PAID', 'LAB-NEFT-' || sequence, paid_date::timestamptz from lab_charges on conflict (id) do nothing;

insert into public.credit_notes (id, company_id, invoice_id, dispatch_id, credit_note_number, credit_date, reason,
  subtotal, tax_total, grand_total, idempotency_key, created_at)
select md5('fs-lab-credit-' || invoice_id)::uuid, company_id, invoice_id, md5('fs-lab-dispatch-' || invoice_id)::uuid,
  'LAB-CN-' || sequence, invoice_date + 1, 'Approved packing damage adjustment', 1000, 180, 1180,
  md5('fs-lab-credit-key-' || invoice_id)::uuid, (invoice_date + 1)::timestamptz
from lab_charges where sequence % 25 = 0 on conflict (id) do nothing;

insert into public.vendors (id, company_id, vendor_name, vendor_type, city, state, gst_registration)
select md5('fs-lab-vendor-' || n)::uuid, 'f5000000-0000-4000-8000-000000000001', 'Lab Packing Supply ' || n,
  'packing_supplier', 'Delhi', 'Delhi', 'unregistered' from generate_series(1, 24) n on conflict (id) do nothing;

insert into public.packaging_materials (id, company_id, material_code, material_name, material_type, unit, consumption_rate)
select md5('fs-lab-material-' || n)::uuid, 'f5000000-0000-4000-8000-000000000001', 'LAB-PM-' || n,
  'Stretch film grade ' || n, 'stretch_film', 'meter', 1.1 from generate_series(1, 6) n on conflict (id) do nothing;

insert into public.expense_ledger (id, company_id, expense_number, expense_category, vendor_id, vendor_name_snapshot,
  quantity, unit, rate, base_amount, tax_amount, total_amount, amount_paid, approval_status, payment_status, invoice_number,
  invoice_date, due_date, paid_date, created_at)
select md5('fs-lab-expense-' || invoice_id)::uuid, company_id, 'LAB-EXP-' || sequence, 'packaging',
  md5('fs-lab-vendor-' || (1 + sequence % 24))::uuid, 'Lab Packing Supply ' || (1 + sequence % 24),
  300, 'meter', 12, 3600, 648, 4248, 4248, 'paid', 'paid', 'LAB-PACK-' || sequence,
  invoice_date - 7, invoice_date + 23, invoice_date + 12, (invoice_date - 7)::timestamptz
from lab_charges on conflict (id) do nothing;

insert into public.expense_payments (id, company_id, expense_ledger_id, payment_date, amount_paid, payment_method, reference_number, created_at)
select md5('fs-lab-supplier-payment-' || invoice_id)::uuid, company_id, md5('fs-lab-expense-' || invoice_id)::uuid,
  invoice_date + 12, 4248, 'bank_transfer', 'LAB-SUP-NEFT-' || sequence, (invoice_date + 12)::timestamptz
from lab_charges on conflict (id) do nothing;

insert into public.packaging_material_purchases (id, company_id, purchase_number, material_id, vendor_id, received_date, quantity,
  rate, base_amount, tax_amount, total_amount, invoice_number, invoice_date, due_date, payment_status, expense_ledger_id, created_at)
select md5('fs-lab-purchase-' || invoice_id)::uuid, company_id, 'LAB-PUR-' || sequence, md5('fs-lab-material-' || (1 + sequence % 6))::uuid,
  md5('fs-lab-vendor-' || (1 + sequence % 24))::uuid, invoice_date - 7, 300, 12, 3600, 648, 4248, 'LAB-PACK-' || sequence,
  invoice_date - 7, invoice_date + 23, 'paid', md5('fs-lab-expense-' || invoice_id)::uuid, (invoice_date - 7)::timestamptz
from lab_charges on conflict (id) do nothing;

insert into public.scrap_records (id, company_id, order_id, production_job_id, profile_id, die_id, scrap_type, scrap_category,
  weight_kg, reason, recorded_date, recoverable, created_at)
select md5('fs-lab-scrap-' || j.id)::uuid, j.company_id, j.order_id, j.id, j.profile_id, j.die_id,
  'cutting_waste', 'saw_cut', 8.5, 'Saw cut recovery', j.planned_date, true, j.planned_date::timestamptz
from public.production_jobs j join lab_charges c on j.order_id = c.order_id and j.company_id = c.company_id
where j.status = 'completed' on conflict (id) do nothing;

set local session_replication_role = origin;
commit;

analyze public.dispatches;
analyze public.payments;
analyze public.credit_notes;
analyze public.expense_ledger;
analyze public.expense_payments;
analyze public.packaging_material_purchases;
analyze public.scrap_records;
analyze public.vendors;
