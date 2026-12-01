-- Synthetic company and historical shift for a disposable Supabase database.
\set ON_ERROR_STOP on
begin;
set local session_replication_role = replica;
create function pg_temp.fixture(n int) returns uuid language sql immutable as
$$ select ('87000000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid $$;

insert into public.companies(id,name,legal_name,state,city)
values (pg_temp.fixture(1),'Press Performance Demo','Press Performance Demo','Maharashtra','Pune'),
  (pg_temp.fixture(2),'Separate Demo Company','Separate Demo Company','Gujarat','Surat');
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,
  created_at,updated_at,confirmation_token,recovery_token,email_change_token_new,email_change,phone_change,email_change_token_current,reauthentication_token)
select '00000000-0000-0000-0000-000000000000',pg_temp.fixture(n),'authenticated','authenticated','press-'||account||'@example.test',
  extensions.crypt('PressSynthetic2026!',extensions.gen_salt('bf')),now(),'{"provider":"email","providers":["email"]}','{}',
  now(),now(),'','','','','','',''
from (values (3,'owner'),(4,'operator'),(5,'quality'),(6,'viewer'),(7,'other'),(8,'supervisor')) v(n,account);
insert into public.app_users(id,company_id,email,full_name,role,is_active)
select pg_temp.fixture(n),pg_temp.fixture(company),'press-'||account||'@example.test',name,role,true from (values
  (3,1,'owner','Demo Factory Owner','owner'),(4,1,'operator','Demo Press Operator','production'),
  (5,1,'quality','Demo Quality Reviewer','quality'),(6,1,'viewer','Demo Viewer','viewer'),(7,2,'other','Other Factory Owner','owner'),
  (8,1,'supervisor','Demo Incoming Supervisor','factory_manager')
) v(n,company,account,name,role);
insert into public.company_settings(company_id,default_gst_percent,default_quote_validity_days) values(pg_temp.fixture(1),18,15);

insert into public.customers(id,company_id,customer_name,company_name,customer_type,city,state)
values(pg_temp.fixture(10),pg_temp.fixture(1),'Hillview Systems','Hillview Systems','fabricator','Pune','Maharashtra');
insert into public.aluminium_profiles(id,company_id,profile_code,profile_name,section_weight_kg_per_m,alloy,temper,billet_diameter_required_inch,hardness_requirement)
values(pg_temp.fixture(11),pg_temp.fixture(1),'HP-181','Heavy sliding track',1.60,'6063','T5',7,'min 12 HW');
insert into public.machines(id,company_id,machine_name,machine_code,machine_type,is_active,status)
values (pg_temp.fixture(12),pg_temp.fixture(1),'Press 01 · 1,800 T','PR-01','extrusion_press',true,'active'),
  (pg_temp.fixture(13),pg_temp.fixture(1),'Ageing Oven 01','OV-01','aging_oven',true,'active'),
  (pg_temp.fixture(14),pg_temp.fixture(1),'Melting Furnace 01','MF-01','other',true,'active'),
  (pg_temp.fixture(15),pg_temp.fixture(1),'Compressor 01','CA-01','other',true,'active');
insert into public.dies(id,company_id,profile_id,die_number,die_status,die_type,die_life_tons,die_cost,die_manufacturer,rack_location)
values(pg_temp.fixture(16),pg_temp.fixture(1),pg_temp.fixture(11),'D-181','active','solid',0.65,8000,'Demo Tool Works','D-04');
insert into public.orders(id,company_id,order_number,customer_id,order_date,current_stage,production_die_id,production_profile_id,manufacturing_weight_kg)
values(pg_temp.fixture(18),pg_temp.fixture(1),'SO-PRESS-410',pg_temp.fixture(10),private.business_today()-4,'extrusion_planned',pg_temp.fixture(16),pg_temp.fixture(11),700),
  (pg_temp.fixture(19),pg_temp.fixture(1),'SO-PRESS-411',pg_temp.fixture(10),private.business_today()-2,'extrusion_planned',pg_temp.fixture(16),pg_temp.fixture(11),700);
insert into public.order_items(id,company_id,order_id,profile_id,quantity_pieces,length_per_piece_m,total_meters,quantity_kg,finishing_type)
values(pg_temp.fixture(20),pg_temp.fixture(1),pg_temp.fixture(18),pg_temp.fixture(11),100,3,300,480,'mill_finish'),
  (pg_temp.fixture(21),pg_temp.fixture(1),pg_temp.fixture(19),pg_temp.fixture(11),100,3,300,480,'mill_finish');
insert into public.production_jobs(id,company_id,order_id,profile_id,die_id,machine_id,job_number,status,planned_date,planned_quantity_kg,actual_quantity_kg,actual_pieces,length_per_piece_m,source_line_id,completed_at,input_billet_weight)
values (pg_temp.fixture(22),pg_temp.fixture(1),pg_temp.fixture(18),pg_temp.fixture(11),pg_temp.fixture(16),pg_temp.fixture(12),'JOB-PRESS-410','completed',
    private.business_today()-1,480,456,95,3,pg_temp.fixture(20),((private.business_today()-1)+time '15:00') at time zone 'Asia/Kolkata',570),
  (pg_temp.fixture(23),pg_temp.fixture(1),pg_temp.fixture(19),pg_temp.fixture(11),pg_temp.fixture(16),pg_temp.fixture(12),'JOB-PRESS-411','in_progress',
    private.business_today(),480,0,0,3,pg_temp.fixture(21),null,null);
insert into public.production_plan_slots(id,company_id,production_job_id,machine_id,status,planned_start_at,planned_end_at)
values(pg_temp.fixture(24),pg_temp.fixture(1),pg_temp.fixture(23),pg_temp.fixture(12),'released',now()-interval '45 minutes',now()+interval '3 hours');
insert into public.factory_shift_capacities(company_id,machine_id,weekday,shift_name,starts_local,ends_local,capacity_kg,created_by)
select pg_temp.fixture(1),pg_temp.fixture(12),w,'Day shift',time '07:00',time '15:00',500,pg_temp.fixture(3) from generate_series(1,7) w;
insert into public.factory_shift_capacities(company_id,machine_id,weekday,shift_name,starts_local,ends_local,capacity_kg,created_by)
values(pg_temp.fixture(1),pg_temp.fixture(12),extract(isodow from private.business_today()-1),'Night shift',time '21:00',time '05:00',500,pg_temp.fixture(3));

insert into public.treatment_recipes(id,company_id,recipe_code,revision,name,process,alloys,target_temper,temp_min_c,temp_max_c,soak_min_minutes,soak_max_minutes,min_readings,status,created_by,approved_by,approved_at)
values(pg_temp.fixture(25),pg_temp.fixture(1),'t5_ageing',1,'6063 T5 ageing','artificial_ageing',array['6063'],'T5',175,185,45,120,1,'approved',pg_temp.fixture(4),pg_temp.fixture(5),now()-interval '4 days');
insert into public.press_recipe_revisions(id,company_id,profile_id,machine_id,revision,settings,standard_kg_per_hour,standard_recovery_percent,die_change_minutes,ageing_recipe_id,note,status,created_by,approved_by,approved_at)
values(pg_temp.fixture(26),pg_temp.fixture(1),pg_temp.fixture(11),pg_temp.fixture(12),1,
  '{"billet_length_mm":750,"ram_speed_mm_s":2.3,"exit_temperature_c":510,"quench_type":"air","puller_force_kn":5,"stretch_percent":1,"cut_plan":"3 m lengths"}',
  80,80,20,pg_temp.fixture(25),'Synthetic approved recipe','approved',pg_temp.fixture(4),pg_temp.fixture(3),now()-interval '4 days');
insert into public.press_recipe_runs(job_id,company_id,profile_id,machine_id,revision_id,started_at)
values(pg_temp.fixture(22),pg_temp.fixture(1),pg_temp.fixture(11),pg_temp.fixture(12),pg_temp.fixture(26),
  ((private.business_today()-1)+time '07:00') at time zone 'Asia/Kolkata'),
  (pg_temp.fixture(23),pg_temp.fixture(1),pg_temp.fixture(11),pg_temp.fixture(12),pg_temp.fixture(26),now()-interval '20 minutes');
insert into public.press_run_segments(company_id,production_job_id,machine_id,recipe_revision_id,standard_kg_per_hour,starts_at,ends_at)
select company_id,job_id,machine_id,revision_id,80,started_at,case when job_id=pg_temp.fixture(22) then started_at+interval '8 hours' end
from public.press_recipe_runs where company_id=pg_temp.fixture(1);
insert into public.factory_maintenance_blocks(company_id,machine_id,starts_at,ends_at,reason,created_by)
values(pg_temp.fixture(1),pg_temp.fixture(12),((private.business_today()-1)+time '09:00') at time zone 'Asia/Kolkata',
  ((private.business_today()-1)+time '09:30') at time zone 'Asia/Kolkata','Scheduled lubrication and lockout',pg_temp.fixture(3));
insert into public.breakdown_logs(id,company_id,machine_ref_id,machine_id,machine_type,breakdown_date,start_time,end_time,issue_description,status,failure_category,cost)
values(pg_temp.fixture(27),pg_temp.fixture(1),pg_temp.fixture(12),'PR-01','extrusion_press',private.business_today()-1,
  ((private.business_today()-1)+time '09:15') at time zone 'Asia/Kolkata',((private.business_today()-1)+time '09:45') at time zone 'Asia/Kolkata',
  'Hydraulic valve inspected and cleaned','resolved','hydraulic',0);
insert into public.press_stops(id,company_id,machine_id,production_job_id,reason,starts_at,ends_at,opened_by,closed_by)
values(pg_temp.fixture(28),pg_temp.fixture(1),pg_temp.fixture(12),pg_temp.fixture(22),'die_change',
  ((private.business_today()-1)+time '13:00') at time zone 'Asia/Kolkata',((private.business_today()-1)+time '13:30') at time zone 'Asia/Kolkata',pg_temp.fixture(4),pg_temp.fixture(4));
insert into public.production_push_events(id,company_id,production_job_id,machine_id,die_id,kind,source,seq,operator_id,billet_kg,billet_kg_basis,event_at)
select pg_temp.fixture(n+30),pg_temp.fixture(1),pg_temp.fixture(22),pg_temp.fixture(12),pg_temp.fixture(16),'push','tap',n,
  pg_temp.fixture(4),190,'estimated',((private.business_today()-1)+t) at time zone 'Asia/Kolkata'
from (values(1,time '08:00'),(2,time '11:00'),(3,time '14:00')) v(n,t);
insert into public.press_push_measurements(push_id,company_id,billet_length_mm,breakthrough_bar,ram_speed_mm_s,runout_length_m,butt_kg,gross_kg,good_kg,recorded_by)
select pg_temp.fixture(n+30),pg_temp.fixture(1),750,160,2.3,98,15,160,152,pg_temp.fixture(4) from generate_series(1,3) n;
insert into public.press_meter_readings(id,company_id,machine_id,shift_day,shift_name,opening_kwh,closing_kwh,window_start,window_end,opened_by,closed_by,closed_at)
values(pg_temp.fixture(34),pg_temp.fixture(1),pg_temp.fixture(12),private.business_today()-1,'Day shift',9000,9360,
  ((private.business_today()-1)+time '07:00') at time zone 'Asia/Kolkata',((private.business_today()-1)+time '15:00') at time zone 'Asia/Kolkata',
  pg_temp.fixture(4),pg_temp.fixture(4),now()-interval '10 hours');
insert into public.maintenance_spare_parts(id,company_id,machine_type,part_code,part_name,current_stock,reorder_level,unit,is_critical)
values(pg_temp.fixture(35),pg_temp.fixture(1),'extrusion_press','HYD-F120','Hydraulic return filter',1,2,'pcs',true);
insert into public.expense_ledger(id,company_id,expense_number,expense_category,base_amount,total_amount,balance_amount,machine_id,source_table,source_record_id,invoice_date,approval_status)
values(pg_temp.fixture(36),pg_temp.fixture(1),'DEMO-MNT-001','maintenance',4800,4800,4800,pg_temp.fixture(12),'breakdown_logs',pg_temp.fixture(27),private.business_today()-1,'approved');
insert into public.foundry_batches(id,company_id,batch_number,batch_sequence,furnace_number,alloy,temper,billet_diameter_mm,billet_length_mm,billet_count)
values(pg_temp.fixture(37),pg_temp.fixture(1),'HEAT-DEMO-6063',1,'MF-01','6063','T5',177.8,750,1);
insert into public.foundry_aluminium_scrap(id,company_id,scrap_number,scrap_source,weight_kg,scrap_quality,alloy,bin_label)
values(pg_temp.fixture(38),pg_temp.fixture(1),'HEAT-DEMO-SCRAP','in_house',240,'clean','6063','SCR-6063');
insert into public.foundry_external_aluminium_sources(id,company_id,source_number,item_type,weight_kg,quantity,source_origin)
values(pg_temp.fixture(39),pg_temp.fixture(1),'HEAT-DEMO-INGOT','aluminum_ingot',360,360,'purchased');
insert into public.foundry_charge_sheets(id,company_id,heat_id,alloy,charged_kg,predicted_chemistry,weighed_lots,reviewed_fingerprint,posted_by)
values(pg_temp.fixture(40),pg_temp.fixture(1),pg_temp.fixture(37),'6063',600,'{}','[]','synthetic',pg_temp.fixture(4));
insert into public.foundry_charge_lines(company_id,sheet_id,scrap_lot_id,external_lot_id,source_label,charge_kg,weight_reference)
values(pg_temp.fixture(1),pg_temp.fixture(40),pg_temp.fixture(38),null,'Clean 6063 process scrap',240,'WT-DEMO-240'),
  (pg_temp.fixture(1),pg_temp.fixture(40),null,pg_temp.fixture(39),'Primary ingot',360,'WT-DEMO-360');
insert into public.foundry_billets(id,company_id,foundry_batch_id,billet_code,billet_number,billet_diameter_inch,billet_diameter_mm,billet_length_mm,alloy,temper,weight_kg,status,production_job_id,order_id)
values(pg_temp.fixture(41),pg_temp.fixture(1),pg_temp.fixture(37),'B-6063-041',1,7,177.8,750,'6063','T5',48,'issued',pg_temp.fixture(23),pg_temp.fixture(19));

set local session_replication_role = origin;
select private.refresh_die_usage(pg_temp.fixture(1),pg_temp.fixture(16));
select private.fs_refresh_die_health(pg_temp.fixture(16));
commit;
