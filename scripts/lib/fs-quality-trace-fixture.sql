\set ON_ERROR_STOP on
begin;
set local session_replication_role = replica;

insert into public.companies(id,name,legal_name,state,city,billing_address)
values ('92000000-0000-4000-8000-000000000001','Omalco Quality Demo','Omalco Extrusion Demo','Maharashtra','Pune','Demo Works, Pune'),
  ('92000000-0000-4000-8000-000000000009','Other Tenant Demo',null,'Maharashtra','Pune',null);
select exists (select 1 from information_schema.columns where table_schema='auth' and table_name='users' and column_name='instance_id') as supabase_auth \gset
\if :supabase_auth
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,
  created_at,updated_at,confirmation_token,recovery_token,email_change_token_new,email_change,phone_change,phone_change_token,
  email_change_token_current,reauthentication_token)
select '00000000-0000-0000-0000-000000000000',id,'authenticated','authenticated',email,
  extensions.crypt('QualitySynthetic2026!',extensions.gen_salt('bf')),now(),'{"provider":"email","providers":["email"]}','{}',now(),now(),'','','','','','','',''
from (values
  ('92000000-0000-4000-8000-000000000002'::uuid,'trace-owner@example.test'),
  ('92000000-0000-4000-8000-000000000003'::uuid,'trace-quality@example.test'),
  ('92000000-0000-4000-8000-000000000004'::uuid,'trace-viewer@example.test'),
  ('92000000-0000-4000-8000-000000000008'::uuid,'trace-other@example.test')
) v(id,email);
\else
insert into auth.users(id,email) values
  ('92000000-0000-4000-8000-000000000002','trace-owner@example.test'),
  ('92000000-0000-4000-8000-000000000003','trace-quality@example.test'),
  ('92000000-0000-4000-8000-000000000004','trace-viewer@example.test'),
  ('92000000-0000-4000-8000-000000000008','trace-other@example.test');
\endif
insert into public.app_users(id,company_id,full_name,email,role,is_active)
select u.id,case when v.role='owner' and v.email='trace-other@example.test' then '92000000-0000-4000-8000-000000000009'::uuid
  else '92000000-0000-4000-8000-000000000001'::uuid end,v.name,v.email,v.role,true
from auth.users u join (values
  ('trace-owner@example.test','Quality Demo Owner','owner'),('trace-quality@example.test','Meera Patil','quality'),
  ('trace-viewer@example.test','Demo Viewer','viewer'),('trace-other@example.test','Other Company Owner','owner')
) v(email,name,role) using(email);

insert into public.company_settings(company_id) values ('92000000-0000-4000-8000-000000000001'),('92000000-0000-4000-8000-000000000009');
insert into public.customers(id,company_id,customer_name,company_name,customer_type)
values ('92000000-0000-4000-8000-000000000010','92000000-0000-4000-8000-000000000001','Sahyadri Fabricators','Sahyadri Fabricators','fabricator');
insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,temper,hsn_code)
values ('92000000-0000-4000-8000-000000000011','92000000-0000-4000-8000-000000000001','OM-2045','Sliding window track',1,'6063','T6','760421');
insert into public.vendors(id,company_id,vendor_name,vendor_type)
values ('92000000-0000-4000-8000-000000000012','92000000-0000-4000-8000-000000000001','Deccan Powder Coaters','powder_coating');
insert into public.machines(id,company_id,machine_name,machine_type)
values ('92000000-0000-4000-8000-000000000013','92000000-0000-4000-8000-000000000001','Press 2','extrusion_press');
insert into public.dies(id,company_id,die_number,profile_id)
values ('92000000-0000-4000-8000-000000000014','92000000-0000-4000-8000-000000000001','DIE-2045','92000000-0000-4000-8000-000000000011');
insert into public.orders(id,company_id,order_number,customer_id,order_date,current_stage,requested_weight_kg,manufacturing_weight_kg,production_quantity_kg)
values ('92000000-0000-4000-8000-000000000020','92000000-0000-4000-8000-000000000001','SO-TRACE-042','92000000-0000-4000-8000-000000000010',
  private.business_today(),'packing',800,800,800);
insert into public.order_items(id,company_id,order_id,profile_id,die_id,item_description,quantity_kg,manufacturing_weight_kg,net_rate,gst_percent,hsn_code)
values ('92000000-0000-4000-8000-000000000021','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000020',
  '92000000-0000-4000-8000-000000000011','92000000-0000-4000-8000-000000000014','Sliding window track, RAL 9016',800,800,265,18,'760421');

insert into public.technical_drawings(id,company_id,drawing_number,title,related_entity_type,related_entity_id,storage_bucket,storage_path)
values ('92000000-0000-4000-8000-000000000024','92000000-0000-4000-8000-000000000001','DRW-2045','Track profile','profile',
  '92000000-0000-4000-8000-000000000011','technical-drawings','92000000-0000-4000-8000-000000000001/drawings/track-r04.pdf');
insert into public.drawing_revisions(id,company_id,drawing_id,profile_id,revision_label,file_sha256,customer_approval_required,registered_by)
values ('92000000-0000-4000-8000-000000000025','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000024',
  '92000000-0000-4000-8000-000000000011','R04',repeat('a',64),false,'92000000-0000-4000-8000-000000000003');
insert into public.drawing_revision_events(company_id,revision_id,event,evidence,recorded_by)
values ('92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000025','released','Synthetic approved track drawing',
  '92000000-0000-4000-8000-000000000002');
insert into public.inspection_plans(id,company_id,profile_id,version,status,sampling_instruction,created_by,approved_by,approved_by_name,approved_at,
  drawing_revision_id,standard_reference,temper,surface_class)
values ('92000000-0000-4000-8000-000000000026','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000011',4,'approved',
  'First piece, every fifth billet and last piece. Check flange and coating with calibrated instruments.',
  '92000000-0000-4000-8000-000000000003','92000000-0000-4000-8000-000000000002','Quality Demo Owner',now(),
  '92000000-0000-4000-8000-000000000025','Customer drawing DRW-2045 R04','T6','Class A exposed surface');
insert into public.inspection_plan_items(id,company_id,plan_id,seq,characteristic,unit,method,nominal,lower_limit,upper_limit,critical)
values ('92000000-0000-4000-8000-000000000027','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000026',
  1,'Flange width','mm','Digital calliper',32,31.8,32.2,true),
  ('92000000-0000-4000-8000-000000000028','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000026',
  2,'Coating thickness','micron','Coating gauge',70,60,85,true);

insert into public.production_jobs(id,company_id,order_id,profile_id,machine_id,die_id,job_number,status,planned_quantity_kg,actual_quantity_kg,actual_pieces,
  source_line_id,finishing_type,operator_name,drawing_revision,approved_drawing_revision_id,completed_at)
values ('92000000-0000-4000-8000-000000000030','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000020',
  '92000000-0000-4000-8000-000000000011','92000000-0000-4000-8000-000000000013','92000000-0000-4000-8000-000000000014',
  'EX-2045-042','completed',200,200,40,'92000000-0000-4000-8000-000000000021','powder_coating','Rohit Kale','R04',
  '92000000-0000-4000-8000-000000000025',now()-interval '4 days');
insert into public.foundry_batches(id,company_id,batch_number,heat_number,furnace_number,batch_sequence,alloy,temper,billet_diameter_mm,billet_length_mm,billet_count)
values ('92000000-0000-4000-8000-000000000031','92000000-0000-4000-8000-000000000001','CAST-042','HT-6063-042','Furnace 1',42,'6063','T6',177.8,750,1);
insert into public.foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,
  alloy,temper,weight_kg,measured_weight_kg,production_job_id,order_id,status)
values ('92000000-0000-4000-8000-000000000032','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000031',
  'BLT-042-01',1,7,177.8,750,'6063','T6',224,224,'92000000-0000-4000-8000-000000000030','92000000-0000-4000-8000-000000000020','consumed');
insert into public.foundry_chemistry_tests(id,company_id,foundry_batch_id,sample_stage,spectrometer_reference,composition,result,tested_by,tested_at,approved_by,approved_at)
values ('92000000-0000-4000-8000-000000000033','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000031',
  'cast','SPEC-042','{"Si":0.42,"Fe":0.19,"Mg":0.54,"Cu":0.02}','pass','92000000-0000-4000-8000-000000000003',now()-interval '5 days',
  '92000000-0000-4000-8000-000000000002',now()-interval '5 days');
insert into public.finishing_jobs(id,company_id,order_id,production_job_id,finishing_type,color_code,shade_name,vendor_id,sent_date,received_date,
  input_weight_kg,output_weight_kg,rejection_weight_kg,status)
values ('92000000-0000-4000-8000-000000000034','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000020',
  '92000000-0000-4000-8000-000000000030','powder_coating','RAL 9016','Traffic white','92000000-0000-4000-8000-000000000012',
  private.business_today()-4,private.business_today()-2,150,148,1,'completed'),
  ('92000000-0000-4000-8000-000000000035','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000020',
  '92000000-0000-4000-8000-000000000030','powder_coating','RAL 9016','Traffic white','92000000-0000-4000-8000-000000000012',
  private.business_today()-1,null,50,0,0,'sent_to_vendor');
insert into public.packaging_jobs(id,company_id,order_id,production_job_id,finishing_job_id,packaging_number,profile_weight_kg,status)
values ('92000000-0000-4000-8000-000000000036','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000020',
  '92000000-0000-4000-8000-000000000030','92000000-0000-4000-8000-000000000034','PK-042',120,'completed');
insert into public.profile_stock_batches(id,company_id,profile_id,production_job_id,packaging_job_id,finish,length_m,quantity_pieces,total_weight_kg,
  bundle_number,location,origin_type,status,qc_status,alloy,temper)
values ('92000000-0000-4000-8000-000000000040','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000011',
  '92000000-0000-4000-8000-000000000030','92000000-0000-4000-8000-000000000036','powder_coating',80,16,80,'BN-042-A','Customer shipment','production_surplus','dispatched','released','6063','T6'),
  ('92000000-0000-4000-8000-000000000041','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000011',
  '92000000-0000-4000-8000-000000000030','92000000-0000-4000-8000-000000000036','powder_coating',40,8,40,'BN-042-B','Rack A-03','production_surplus','available','released','6063','T6');
insert into public.quality_inspections(id,company_id,production_job_id,profile_id,finishing_job_id,inspection_date,batch_number,quantity_checked_kg,
  weight_per_meter_actual,hardness_webster,surface_finish_ok,status,inspector_name,profile_stock_batch_id,die_id,press_id,inspector_user_id,inspection_plan_id,specification_revision_id,subject_captured_at)
values ('92000000-0000-4000-8000-000000000042','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000030',
  '92000000-0000-4000-8000-000000000011','92000000-0000-4000-8000-000000000034',private.business_today()-1,'BN-042-A',80,1,13.2,true,'approved','Meera Patil',
  '92000000-0000-4000-8000-000000000040','92000000-0000-4000-8000-000000000014','92000000-0000-4000-8000-000000000013',
  '92000000-0000-4000-8000-000000000003','92000000-0000-4000-8000-000000000026','92000000-0000-4000-8000-000000000025',now()-interval '1 day'),
  ('92000000-0000-4000-8000-000000000043','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000030',
  '92000000-0000-4000-8000-000000000011','92000000-0000-4000-8000-000000000034',private.business_today()-1,'RW-042',20,1,13.1,false,'rework','Meera Patil',
  null,'92000000-0000-4000-8000-000000000014','92000000-0000-4000-8000-000000000013',
  '92000000-0000-4000-8000-000000000003','92000000-0000-4000-8000-000000000026','92000000-0000-4000-8000-000000000025',now()-interval '1 day');
insert into public.inspection_results(company_id,inspection_id,plan_id,item_id,observed,outcome,recorded_by,recorded_by_name)
select i.company_id,'92000000-0000-4000-8000-000000000042',i.plan_id,i.id,case i.seq when 1 then 32.04 else 72 end,'pass',
  '92000000-0000-4000-8000-000000000003','Meera Patil'
from public.inspection_plan_items i where i.plan_id='92000000-0000-4000-8000-000000000026';

insert into public.dispatches(id,company_id,order_id,dispatch_number,dispatch_date,number_of_bundles,total_weight_kg,delivery_status,actual_dispatched_at)
values ('92000000-0000-4000-8000-000000000045','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000020',
  'DSP-042',private.business_today(),1,80,'dispatched',now()),
  ('92000000-0000-4000-8000-000000000046','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000020',
  'DSP-043',private.business_today(),1,40,'pending',null);
insert into public.profile_stock_reservations(id,company_id,profile_stock_batch_id,profile_id,order_id,reserved_weight_kg,reserved_length_m,reserved_pieces,status)
values ('92000000-0000-4000-8000-000000000050','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000040',
  '92000000-0000-4000-8000-000000000011','92000000-0000-4000-8000-000000000020',80,80,16,'consumed');
insert into public.packing_list_items(id,company_id,dispatch_id,profile_id,bundle_number,number_of_pieces,gross_weight_kg,tare_weight_kg,
  source_kind,source_record_id,source_line_id,reservation_id,profile_stock_batch_id,order_item_id,net_rate,net_length_m,hsn_code,gst_percent)
values ('92000000-0000-4000-8000-000000000047','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000045',
  '92000000-0000-4000-8000-000000000011','BN-042-A',16,81,1,'reservation','92000000-0000-4000-8000-000000000020',
  '92000000-0000-4000-8000-000000000050','92000000-0000-4000-8000-000000000050','92000000-0000-4000-8000-000000000040',
  '92000000-0000-4000-8000-000000000021',265,80,'760421',18);
insert into public.invoices(id,company_id,customer_id,order_id,dispatch_id,invoice_number,invoice_date,status,subtotal,tax_total,grand_total,issued_at)
values ('92000000-0000-4000-8000-000000000048','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000010',
  '92000000-0000-4000-8000-000000000020','92000000-0000-4000-8000-000000000045','INV-TRACE-042',private.business_today(),'generated',21200,3816,25016,now());
insert into public.invoice_items(id,company_id,invoice_id,source_record_id,source_line_id,order_item_id,profile_id,item_description,quantity,line_kind,unit_rate,line_total)
values ('92000000-0000-4000-8000-000000000049','92000000-0000-4000-8000-000000000001','92000000-0000-4000-8000-000000000048',
  '92000000-0000-4000-8000-000000000045','92000000-0000-4000-8000-000000000047','92000000-0000-4000-8000-000000000021',
  '92000000-0000-4000-8000-000000000011','Sliding window track, RAL 9016',80,'goods',265,21200);

-- Rebuild exact keys for the synthetic historical rows using the migration's sources.
insert into public.production_job_lines select company_id,order_id,id,source_line_id,planned_quantity_kg
from public.production_jobs where id='92000000-0000-4000-8000-000000000030';
insert into public.invoice_packing_links select company_id,source_record_id,invoice_id,id,source_line_id
from public.invoice_items where id='92000000-0000-4000-8000-000000000049';
insert into public.lineage_edges select * from private.fs_trace_source_edges where company_id='92000000-0000-4000-8000-000000000001';
insert into private.fs_finishing_custody_events(company_id,finishing_id,vendor_id,phase,document_number,movement_date,sent_kg,good_kg,rejected_kg)
select company_id,id,vendor_id,phase,'JW-042-' || right(id::text,2),movement_date,input_weight_kg,good,rejected
from public.finishing_jobs f cross join lateral (values
  ('sent_to_vendor',f.sent_date,null::numeric,null::numeric),('completed',f.received_date,f.output_weight_kg,f.rejection_weight_kg)
) e(phase,movement_date,good,rejected)
where f.company_id='92000000-0000-4000-8000-000000000001' and movement_date is not null;
set local session_replication_role = origin;
select private.fs_post_vendor_ledger_balance(company_id,id,'vendor_opening',private.business_today())
from private.fs_vendor_ledger_sources where company_id='92000000-0000-4000-8000-000000000001';
commit;
