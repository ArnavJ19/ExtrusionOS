-- Disposable local acceptance data. The values are synthetic and are not an alloy standard.
begin;
set local session_replication_role = replica;
insert into public.companies(id,name,legal_name,state,city)
values ('60000000-0000-4000-8000-000000000001','Omalco Foundry Demo','Omalco Foundry Demo','Maharashtra','Pune');

insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,
  created_at,updated_at,confirmation_token,recovery_token,email_change_token_new,email_change,phone_change,phone_change_token,
  email_change_token_current,reauthentication_token)
select '00000000-0000-0000-0000-000000000000',id,'authenticated','authenticated',email,
  extensions.crypt('SyntheticFoundry2026!',extensions.gen_salt('bf')),now(),
  '{"provider":"email","providers":["email"]}','{}',now(),now(),'','','','','','','',''
from (values
  ('60000000-0000-4000-8000-000000000002'::uuid,'foundry-owner@example.test'),
  ('60000000-0000-4000-8000-000000000003'::uuid,'foundry-operator@example.test'),
  ('60000000-0000-4000-8000-000000000004'::uuid,'foundry-quality@example.test'),
  ('60000000-0000-4000-8000-000000000005'::uuid,'foundry-sales@example.test')
) u(id,email);
insert into public.app_users(id,company_id,full_name,email,role,is_active)
values
  ('60000000-0000-4000-8000-000000000002','60000000-0000-4000-8000-000000000001','Demo Plant Owner','foundry-owner@example.test','owner',true),
  ('60000000-0000-4000-8000-000000000003','60000000-0000-4000-8000-000000000001','Demo Foundry Operator','foundry-operator@example.test','production_manager',true),
  ('60000000-0000-4000-8000-000000000004','60000000-0000-4000-8000-000000000001','Demo Quality Reviewer','foundry-quality@example.test','quality',true),
  ('60000000-0000-4000-8000-000000000005','60000000-0000-4000-8000-000000000001','Demo Sales User','foundry-sales@example.test','sales',true);
insert into public.company_settings(company_id) values('60000000-0000-4000-8000-000000000001');
insert into public.machines(id,company_id,machine_name,machine_type,is_active)
values ('60000000-0000-4000-8000-000000000010','60000000-0000-4000-8000-000000000001','Demo Homogenising Oven 1','aging_oven',true);
insert into public.treatment_recipes(id,company_id,recipe_code,revision,name,process,alloys,target_temper,temp_min_c,temp_max_c,
  soak_min_minutes,soak_max_minutes,min_readings,status,created_by,approved_by,approved_at)
values ('60000000-0000-4000-8000-000000000011','60000000-0000-4000-8000-000000000001','demo6063',1,
  'Demo 6063 soak','homogenising',array['6063'],'T5',550,580,15,90,2,'approved',
  '60000000-0000-4000-8000-000000000003','60000000-0000-4000-8000-000000000004',now());
insert into public.costing_rates(id,company_id,rate_type,basis,rate,effective_from,status,created_by,created_by_name,approved_by,approved_by_name,approved_at)
values ('60000000-0000-4000-8000-000000000017','60000000-0000-4000-8000-000000000001','billet','per_kg',250,date_trunc('month',private.ist_today())::date,'approved',
  '60000000-0000-4000-8000-000000000003','Demo Foundry Operator','60000000-0000-4000-8000-000000000002','Demo Plant Owner',now());
set local session_replication_role = origin;

insert into public.foundry_batches(id,company_id,furnace_number,furnace_name,batch_sequence,production_date,alloy,temper,alloy_density_kg_m3,
  billet_length_mm,billet_diameter_mm,billet_diameter_inch,billet_count,status,charge_basis,created_by,notes)
values ('60000000-0000-4000-8000-000000000012','60000000-0000-4000-8000-000000000001','F1','Demo Furnace 1',1,private.ist_today(),'6063','T5',2700,
  1000,101.6,4,3,'planned','weighed','60000000-0000-4000-8000-000000000003','Synthetic foundry acceptance heat');
insert into public.foundry_aluminium_scrap(id,company_id,scrap_number,scrap_source,weight_kg,scrap_quality,status,received_date,alloy,scrap_category,bin_label,origin_reference,created_by)
values
  ('60000000-0000-4000-8000-000000000013','60000000-0000-4000-8000-000000000001','DEMO-BUTT-01','in_house',40,'clean','available',
   private.ist_today(),'6063','butt_end','Yard A-03','Demo press butt ends','60000000-0000-4000-8000-000000000003'),
  ('60000000-0000-4000-8000-000000000014','60000000-0000-4000-8000-000000000001','DEMO-SAW-01','in_house',25,'clean','available',
   private.ist_today(),'6063','saw_cut','Yard A-04','Demo weighed saw pieces','60000000-0000-4000-8000-000000000003'),
  ('60000000-0000-4000-8000-000000000015','60000000-0000-4000-8000-000000000001','DEMO-6082-01','in_house',10,'clean','available',
   private.ist_today(),'6082','butt_end','Yard B-01','Demo alloy segregation check','60000000-0000-4000-8000-000000000003');
insert into public.foundry_external_aluminium_sources(id,company_id,source_number,item_type,weight_kg,quantity,source_origin,received_date,alloy,status,created_by)
values ('60000000-0000-4000-8000-000000000016','60000000-0000-4000-8000-000000000001','DEMO-INGOT-01','aluminum_ingot',160,10,
  'Demo supplier delivery',private.ist_today(),'1050','available','60000000-0000-4000-8000-000000000003');

select set_config('request.jwt.claim.sub','60000000-0000-4000-8000-000000000002',true);
select public.approve_metal_balance_tolerance('melting',0.5,0,'Demo melt tolerance SOP');
select public.approve_metal_balance_tolerance('plant',1,0,'Demo plant tolerance SOP');
select public.record_foundry_lot_assay('scrap','60000000-0000-4000-8000-000000000013','{"Mg":0.60,"Si":0.40}','Demo certificate B01');
select public.record_foundry_lot_assay('scrap','60000000-0000-4000-8000-000000000014','{"Mg":0.50,"Si":0.50}','Demo certificate S01');
select public.record_foundry_lot_assay('external','60000000-0000-4000-8000-000000000016','{"Mg":0.20,"Si":0.20}','Demo certificate I01');
commit;
