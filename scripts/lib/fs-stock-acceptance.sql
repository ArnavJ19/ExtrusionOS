-- Synthetic records for the disposable localhost stock acceptance project.
\set ON_ERROR_STOP on
begin;
set local session_replication_role=replica;

insert into public.companies(id,name,legal_name,gst_number,state,city,billing_address)
values ('91000000-0000-4000-8000-000000000001','Omalco Demo','Omalco Demo Extrusion','27AAACZ1234C1Z5','Maharashtra','Pune','Demo Works, Pune');
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,
  created_at,updated_at,confirmation_token,recovery_token,email_change_token_new,email_change,phone_change,phone_change_token,
  email_change_token_current,reauthentication_token)
select '00000000-0000-0000-0000-000000000000',id,'authenticated','authenticated',email,
  extensions.crypt('StockSynthetic2026!',extensions.gen_salt('bf')),now(),'{"provider":"email","providers":["email"]}','{}',now(),now(),'','','','','','','',''
from (values
  ('91000000-0000-4000-8000-000000000002'::uuid,'stock-owner@example.test'),
  ('91000000-0000-4000-8000-000000000003'::uuid,'stock-stores@example.test'),
  ('91000000-0000-4000-8000-000000000004'::uuid,'stock-viewer@example.test'),
  ('91000000-0000-4000-8000-000000000005'::uuid,'stock-accounts@example.test'),
  ('91000000-0000-4000-8000-000000000006'::uuid,'stock-supervisor@example.test'),
  ('91000000-0000-4000-8000-000000000007'::uuid,'stock-sales@example.test')) v(id,email);
insert into public.app_users(id,company_id,email,full_name,role,is_active)
select u.id,'91000000-0000-4000-8000-000000000001',u.email,v.name,v.role,true
from auth.users u join (values
  ('stock-owner@example.test','Demo Warehouse Owner','owner'),('stock-stores@example.test','Demo Storekeeper','inventory_manager'),
  ('stock-viewer@example.test','Demo Viewer','viewer'),('stock-accounts@example.test','Demo Accounts','accounts'),
  ('stock-supervisor@example.test','Demo Supervisor','factory_manager'),('stock-sales@example.test','Demo Sales','sales')) v(email,name,role) using(email);
insert into public.company_settings(company_id,default_gst_percent,default_quote_validity_days)
values ('91000000-0000-4000-8000-000000000001',18,15);
insert into public.customers(id,company_id,customer_name,company_name,customer_type,city,state,billing_address)
values ('91000000-0000-4000-8000-000000000010','91000000-0000-4000-8000-000000000001','Sahyadri Fabricators','Sahyadri Fabricators','fabricator','Pune','Maharashtra','Demo Trading Estate, Pune'),
  ('91000000-0000-4000-8000-000000000011','91000000-0000-4000-8000-000000000001','Pioneer Windows','Pioneer Windows','fabricator','Pune','Maharashtra','Demo Trading Estate, Pune');
insert into public.branches(id,company_id,branch_name,branch_type,city,state) values
  ('91000000-0000-4000-8000-000000000012','91000000-0000-4000-8000-000000000001','Pune Extrusion Plant','factory','Pune','Maharashtra'),
  ('91000000-0000-4000-8000-000000000013','91000000-0000-4000-8000-000000000001','Nashik Depot','depot','Nashik','Maharashtra');
insert into public.inventory_locations(id,company_id,branch_id,location_code,location_name,location_type) values
  ('91000000-0000-4000-8000-000000000020','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000012','A-01','Rack A-01','warehouse'),
  ('91000000-0000-4000-8000-000000000021','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000012','A-02','Rack A-02','warehouse'),
  ('91000000-0000-4000-8000-000000000022','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000013','N-01','Depot Rack N-01','warehouse'),
  ('91000000-0000-4000-8000-000000000023','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000012','S-01','Saw Offcut Rack','warehouse');
insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,base_rate_per_kg,weight_tolerance_percent,alloy,temper,hsn_code,billet_diameter_required_inch)
values ('91000000-0000-4000-8000-000000000024','91000000-0000-4000-8000-000000000001','OM-2045','Sliding track',0.95,280,2,'6063','T5','760421',7),
  ('91000000-0000-4000-8000-000000000025','91000000-0000-4000-8000-000000000001','OM-3110','Window mullion',1.2,315,2,'6063','T6','760421',7);
insert into public.orders(id,company_id,order_number,customer_id,order_date,current_stage) values
  ('91000000-0000-4000-8000-000000000040','91000000-0000-4000-8000-000000000001','SO-METAL-041','91000000-0000-4000-8000-000000000010',private.business_today(),'order_confirmed'),
  ('91000000-0000-4000-8000-000000000041','91000000-0000-4000-8000-000000000001','SO-WINDOW-042','91000000-0000-4000-8000-000000000011',private.business_today(),'order_confirmed');
insert into public.order_items(id,company_id,order_id,profile_id,quantity_pieces,length_per_piece_m,total_meters,quantity_kg,finishing_type,manufacturing_weight_kg,net_rate,hsn_code,gst_percent)
values ('91000000-0000-4000-8000-000000000042','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000040','91000000-0000-4000-8000-000000000024',10,6,60,57,'mill_finish',57,300,'760421',18),
  ('91000000-0000-4000-8000-000000000043','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000041','91000000-0000-4000-8000-000000000024',10,6,60,57,'mill_finish',57,280,'760421',18);
insert into public.production_jobs(id,company_id,order_id,profile_id,job_number,status,planned_quantity_kg,actual_quantity_kg,source_line_id)
values ('91000000-0000-4000-8000-000000000044','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000040','91000000-0000-4000-8000-000000000024','JOB-CM-041','completed',58,58,'91000000-0000-4000-8000-000000000042'),
  ('91000000-0000-4000-8000-000000000045','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000041','91000000-0000-4000-8000-000000000024','JOB-WINDOW-042','planned',57,0,'91000000-0000-4000-8000-000000000043');
set local session_replication_role=origin;

insert into public.profile_stock_batches(id,company_id,profile_id,branch_id,stock_location_id,finish,piece_length_m,length_m,quantity_pieces,total_weight_kg,bundle_number,status,origin_type,qc_status,alloy,temper,created_at,origin_reference)
select v.id,'91000000-0000-4000-8000-000000000001',v.profile,v.branch,v.rack,v.finish,v.length,v.length*v.pieces,v.pieces,v.kg,v.label,
  'available',v.origin,'released','6063',v.temper,now()-make_interval(days=>v.age),v.evidence
from (values
  ('91000000-0000-4000-8000-000000000030'::uuid,'91000000-0000-4000-8000-000000000024'::uuid,'91000000-0000-4000-8000-000000000012'::uuid,'91000000-0000-4000-8000-000000000020'::uuid,'mill_finish',6.000,10,58.250,'BND-2045-A','opening_balance','T5',16,'Synthetic bundle count'),
  ('91000000-0000-4000-8000-000000000031','91000000-0000-4000-8000-000000000025','91000000-0000-4000-8000-000000000012','91000000-0000-4000-8000-000000000020','anodized',5.500,24,161.200,'BND-3110-B','opening_balance','T6',96,'Synthetic bundle count'),
  ('91000000-0000-4000-8000-000000000032','91000000-0000-4000-8000-000000000024','91000000-0000-4000-8000-000000000013','91000000-0000-4000-8000-000000000022','mill_finish',6.000,32,183.400,'BND-2045-C','opening_balance','T5',204,'Synthetic bundle count'),
  ('91000000-0000-4000-8000-000000000033','91000000-0000-4000-8000-000000000024','91000000-0000-4000-8000-000000000012','91000000-0000-4000-8000-000000000023','mill_finish',1.550,1,1.530,'REM-2045-1550','cutting_remnant','T5',6,'91000000-0000-4000-8000-000000000055'),
  ('91000000-0000-4000-8000-000000000034','91000000-0000-4000-8000-000000000025','91000000-0000-4000-8000-000000000012','91000000-0000-4000-8000-000000000021','mill_finish',6.000,16,115.2,'BND-3110-D','opening_balance','T6',61,'Synthetic bundle count')
) v(id,profile,branch,rack,finish,length,pieces,kg,label,origin,temper,age,evidence);

insert into public.packaging_materials(id,company_id,material_code,material_name,material_type,unit,current_stock,consumption_rate)
values ('91000000-0000-4000-8000-000000000047','91000000-0000-4000-8000-000000000001','WRAP','Protective wrap','other','m',0,1);
insert into public.inventory_items(id,company_id,item_code,item_name,item_category,unit,current_stock)
select '91000000-0000-4000-8000-000000000046',company_id,'PKG-'||material_code,material_name,'packing_material','m',240
from public.packaging_materials where id='91000000-0000-4000-8000-000000000047';

insert into private.billet_batches(id,company_id,batch_number,alloy,temper,diameter_mm,length_mm,total_weight_kg,available_weight_kg,received_date,status)
values ('91000000-0000-4000-8000-000000000050','91000000-0000-4000-8000-000000000001','LEGACY-HEAT-6','6063','T5',177.8,750,82,82,private.business_today(),'available');
set local session_replication_role=replica;
insert into public.foundry_batches(id,company_id,batch_number,batch_sequence,furnace_number,alloy,temper,billet_diameter_mm,billet_length_mm,billet_count)
values ('91000000-0000-4000-8000-000000000051','91000000-0000-4000-8000-000000000001','HEAT-6063-06',6,'Furnace 1','6063','T5',177.8,750,2);
insert into public.foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status)
values ('91000000-0000-4000-8000-000000000052','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000051','HEAT-06-B01',1,7,177.8,750,'6063','T5',41,'cast'),
  ('91000000-0000-4000-8000-000000000053','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000051','HEAT-06-B02',2,7,177.8,750,'6063','T5',41,'cast');
set local session_replication_role=origin;
insert into public.stock_ledger_accounts(company_id,material_kind,material_id,unit,observed_opening_quantity,opening_position)
select company_id,kind,id,unit,quantity,placement
from private.fs_stock_sources where kind='foundry_billet' and company_id='91000000-0000-4000-8000-000000000001';

insert into public.toll_agreements(id,company_id,customer_id,revision,material_spec,alloy,permitted_mixing,allowed_loss_percent,conversion_rate_per_kg,billing_basis,status,created_by,approved_by,approved_at)
values ('91000000-0000-4000-8000-000000000060','91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000010',1,'Customer 6063 billet','6063',false,2,38,'output_kg','approved',
  '91000000-0000-4000-8000-000000000003','91000000-0000-4000-8000-000000000002',now());
insert into public.toll_receipts(id,company_id,receipt_number,customer_id,received_kg,challan_ref,heat_ref,alloy,location,quality_status,received_by)
values ('91000000-0000-4000-8000-000000000061','91000000-0000-4000-8000-000000000001','TOL-061','91000000-0000-4000-8000-000000000010',95,'INWARD-261','CUSTOMER-HEAT-26','6063','Rack A-01','accepted','91000000-0000-4000-8000-000000000003');
insert into public.toll_movements(id,company_id,customer_id,kind,receipt_id,production_job_id,quantity_kg,reference,note,recorded_by)
select m.id,'91000000-0000-4000-8000-000000000001','91000000-0000-4000-8000-000000000010',m.kind,m.receipt,
  '91000000-0000-4000-8000-000000000044',m.kg,'JOB-CM-041','Synthetic weighed job-work','91000000-0000-4000-8000-000000000003'
from (values ('91000000-0000-4000-8000-000000000062'::uuid,'issue','91000000-0000-4000-8000-000000000061'::uuid,60),
  ('91000000-0000-4000-8000-000000000063','output',null,58),('91000000-0000-4000-8000-000000000064','scrap',null,1),
  ('91000000-0000-4000-8000-000000000065','explained_loss',null,1)) m(id,kind,receipt,kg);
insert into public.toll_statements(id,company_id,statement_number,customer_id,agreement_id,model,status,created_by,settled_by,settled_at,settle_note)
values ('91000000-0000-4000-8000-000000000066','91000000-0000-4000-8000-000000000001','TST-0041','91000000-0000-4000-8000-000000000010',
  '91000000-0000-4000-8000-000000000060','{"jobs":[{"job_id":"91000000-0000-4000-8000-000000000044","issued_kg":60,"output_kg":58}],"charge_basis":"output_kg","charge_basis_kg":58,"conversion_charge_draft":2204,"totals":{"unexplained_kg":0}}',
  'agreed','91000000-0000-4000-8000-000000000003','91000000-0000-4000-8000-000000000002',now(),'Agreed synthetic weights');

commit;
notify pgrst,'reload schema';
