-- Synthetic fixtures for the disposable local stack used by capture-fs-sales-demand.mjs.
begin;
set local session_replication_role = replica;

insert into public.companies(id,name,legal_name,gst_number,state,city,billing_address)
values ('10000000-0000-4000-8000-000000000001','Omalco Demo','Omalco Demo Extrusion','27AAACZ1234C1Z5','Maharashtra','Pune','Demo Works, Pune');
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,
  created_at,updated_at,confirmation_token,recovery_token,email_change_token_new,email_change,phone_change,phone_change_token,
  email_change_token_current,reauthentication_token)
values ('00000000-0000-0000-0000-000000000000','10000000-0000-4000-8000-000000000002','authenticated','authenticated',
  'sales-demo@example.test',extensions.crypt('SyntheticSales2026!',extensions.gen_salt('bf')),now(),
  '{"provider":"email","providers":["email"]}','{}',now(),now(),'','','','','','','','');
insert into public.app_users(id,company_id,full_name,email,role,is_active)
values ('10000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','Sales Demo Owner','sales-demo@example.test','owner',true);
insert into public.company_settings(company_id,default_gst_percent,default_quote_validity_days,default_conversion_charge_per_kg)
values ('10000000-0000-4000-8000-000000000001',18,15,35);
insert into public.customers(id,company_id,customer_name,company_name,customer_type,city,state,billing_address)
values ('10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','Sahyadri Fabricators','Sahyadri Fabricators','fabricator','Pune','Maharashtra','Demo Trading Estate, Pune');
insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,temper,hsn_code,
  billet_diameter_required_inch,drawing_approval_status,drawing_revision,product_family)
values ('10000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000001','OM-2045','Sliding track',0.95,'6063','T5','760421',7,'approved','DEMO-A','Sliding doors');
insert into public.costing_rates(id,company_id,rate_type,basis,rate,effective_from,status,created_by,created_by_name,approved_by,approved_by_name,approved_at)
values ('10000000-0000-4000-8000-000000000005','10000000-0000-4000-8000-000000000001','billet','per_kg',245,private.ist_today(),
  'approved','10000000-0000-4000-8000-000000000002','Sales Demo Owner','10000000-0000-4000-8000-000000000002','Sales Demo Owner',now()),
  ('10000000-0000-4000-8000-000000000006','10000000-0000-4000-8000-000000000001','conversion','per_kg',35,private.ist_today(),
  'approved','10000000-0000-4000-8000-000000000002','Sales Demo Owner','10000000-0000-4000-8000-000000000002','Sales Demo Owner',now());
insert into public.sales_metal_references(company_id,source_name,updated_by)
values ('10000000-0000-4000-8000-000000000001','Demo domestic billet index','10000000-0000-4000-8000-000000000002');
insert into public.counter_price_classes(company_id,price_class,surcharge_per_kg,updated_by)
values ('10000000-0000-4000-8000-000000000001','fabricator',20,'10000000-0000-4000-8000-000000000002');
insert into public.counter_discount_limits(company_id,staff_role,limit_percent,updated_by)
values ('10000000-0000-4000-8000-000000000001','owner',5,'10000000-0000-4000-8000-000000000002');
insert into public.profile_stock_batches(id,company_id,profile_id,finish,length_m,piece_length_m,quantity_pieces,total_weight_kg,bundle_number,location,
  status,origin_type,qc_status,alloy,temper,origin_reference)
values ('10000000-0000-4000-8000-000000000007','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000004',
  'mill_finish',60,6,10,57,'STOCK-2045-A','Rack A-12','available','opening_balance','released','6063','T5','Synthetic counted opening bundle');
insert into public.leads(id,company_id,lead_name,company_name,customer_type,status,assigned_to)
values ('10000000-0000-4000-8000-000000000008','10000000-0000-4000-8000-000000000001','Warehouse sliding tracks','Sahyadri Fabricators',
  'fabricator','qualified','10000000-0000-4000-8000-000000000002');
insert into public.opportunities(id,company_id,lead_id,customer_id,opportunity_name,stage,assigned_to)
values ('10000000-0000-4000-8000-000000000009','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000008',
  '10000000-0000-4000-8000-000000000003','Warehouse sliding tracks','requirement_collected','10000000-0000-4000-8000-000000000002');
insert into public.orders(id,company_id,order_number,customer_id,order_date,current_stage,created_by)
values ('10000000-0000-4000-8000-000000000010','10000000-0000-4000-8000-000000000001','DEMO-METAL-601',
  '10000000-0000-4000-8000-000000000003',private.ist_today(),'order_confirmed','10000000-0000-4000-8000-000000000002');
insert into public.order_items(company_id,order_id,profile_id,item_description,quantity_pieces,length_per_piece_m,total_meters,quantity_kg,
  finishing_type,manufacturing_weight_kg,net_rate,hsn_code,gst_percent)
values ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000010','10000000-0000-4000-8000-000000000004',
  'Warehouse track production',240,6,1440,1200,'mill_finish',1200,300,'760421',18);
insert into private.billet_batches(company_id,batch_number,alloy,temper,total_weight_kg,available_weight_kg,rate_per_kg,received_date,status)
values ('10000000-0000-4000-8000-000000000001','DEMO-SUPPLY-1','6063','T5',300,300,240,private.ist_today(),'available');
insert into public.system_series(id,company_id,series_code,series_name,system_type)
values ('10000000-0000-4000-8000-000000000011','10000000-0000-4000-8000-000000000001','DEMO-3T','Three-track demo','three_track_sliding_window');
insert into public.system_templates(id,company_id,series_id,template_code,template_name,system_type,formula_version,formula_json)
values ('10000000-0000-4000-8000-000000000012','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000011',
  'DEMO-3T','Three-track sliding window','three_track_sliding_window',3,
  '{"profileRules":[{"componentRole":"outer_frame_top","quantityFormula":"Q","lengthFormula":"W"}]}');
insert into public.system_configurations(id,company_id,series_id,customer_id,template_id,configuration_number,project_name,system_type,
  width_mm,height_mm,no_of_panels,finish_type,status,created_by)
values ('10000000-0000-4000-8000-000000000013','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000011',
  '10000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000012','DEMO-3T-100','Warehouse office window',
  'three_track_sliding_window',1400,1200,3,'mill_finish','calculated','10000000-0000-4000-8000-000000000002');
insert into public.system_profile_cuts(company_id,configuration_id,profile_id,component_role,profile_code,profile_name,cut_length_mm,quantity,stock_length_mm)
values ('10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000013','10000000-0000-4000-8000-000000000004',
  'outer_frame_top','OM-2045','Sliding track',1400,4,6000);
insert into public.remnant_lots(id,company_id,lot_number,profile_id,alloy,temper,finish,length_mm,pieces,original_pieces,weight_per_piece_kg,
  origin_type,location,measured_by)
values ('10000000-0000-4000-8000-000000000014','10000000-0000-4000-8000-000000000001','REM-2045-16','10000000-0000-4000-8000-000000000004',
  '6063','T5','mill_finish',1600,2,2,1.52,'cutting_remnant','Offcut Rack B','10000000-0000-4000-8000-000000000002');
insert into public.sales_forecast_settings(company_id,probability_unsent_percent,probability_sent_percent,reason,updated_by)
values ('10000000-0000-4000-8000-000000000001',25,60,'Synthetic forecast example','10000000-0000-4000-8000-000000000002');

commit;
notify pgrst, 'reload schema';
