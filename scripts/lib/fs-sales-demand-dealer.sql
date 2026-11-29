begin;
set local session_replication_role = replica;
insert into auth.users(instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,
  created_at,updated_at,confirmation_token,recovery_token,email_change_token_new,email_change,phone_change,phone_change_token,
  email_change_token_current,reauthentication_token)
values ('00000000-0000-0000-0000-000000000000','10000000-0000-4000-8000-000000000015','authenticated','authenticated',
  'dealer-demo@example.test',extensions.crypt('SyntheticDealer2026!',extensions.gen_salt('bf')),now(),
  '{"provider":"email","providers":["email"]}','{}',now(),now(),'','','','','','','','');
insert into public.dealers(id,company_id,dealer_code,dealer_name)
values ('10000000-0000-4000-8000-000000000016','10000000-0000-4000-8000-000000000001','DEMO-DEALER','Demo Sliding Systems Dealer');
insert into public.customers(id,company_id,customer_name,customer_type,state,billing_address)
values ('10000000-0000-4000-8000-000000000017','10000000-0000-4000-8000-000000000001','Demo Sliding Systems Dealer','dealer','Maharashtra','Demo Dealer Address');
insert into public.app_users(id,company_id,full_name,email,role,dealer_id,organization_type,is_active)
values ('10000000-0000-4000-8000-000000000015','10000000-0000-4000-8000-000000000001','Demo Dealer Operator',
  'dealer-demo@example.test','dealer_admin','10000000-0000-4000-8000-000000000016','dealer',true);
insert into public.systems_order_settings(company_id,enabled,note,decided_by)
values ('10000000-0000-4000-8000-000000000001',true,'Synthetic dealer portal test','10000000-0000-4000-8000-000000000002');
set local session_replication_role = origin;
insert into public.system_profiles(id,company_id,series_id,profile_id,component_role,display_name,is_required,
  default_quantity_formula,default_length_formula,applies_to_system_types,sort_order)
values ('10000000-0000-4000-8000-000000000018','10000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000011',
  '10000000-0000-4000-8000-000000000004','outer_frame_top','Demo top frame',true,'Q','W',array['three_track_sliding_window'],1);
set local role authenticated;
select set_config('request.jwt.claim.sub','10000000-0000-4000-8000-000000000002',true);
select set_config('request.jwt.claims','{"sub":"10000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
select public.dealer_configurator_command('account.link','{"dealer_code":"DEMO-DEALER","customer_id":"10000000-0000-4000-8000-000000000017"}');
commit;
