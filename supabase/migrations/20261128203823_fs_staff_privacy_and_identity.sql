begin;
set local lock_timeout = '5s';

create table public.company_privacy_retention (
  company_id uuid primary key references public.companies(id) on delete restrict,
  operational_contact_days integer not null check (operational_contact_days between 30 and 365),
  enabled boolean not null default false,
  updated_by uuid not null references public.app_users(id) on delete restrict,
  updated_at timestamptz not null default now()
);
alter table public.company_privacy_retention enable row level security;
revoke all on public.company_privacy_retention from public, anon, authenticated;
grant select on public.company_privacy_retention to authenticated;
create policy privacy_retention_owner_read on public.company_privacy_retention for select to authenticated
  using (company_id = (select private.get_current_user_company_id()) and (select private.get_current_user_role()) = 'owner');

create function public.set_company_privacy_retention(p_days integer,p_enabled boolean,p_reason text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  previous jsonb;
begin
  select * into c from private.ap_ctx(array['owner']);
  if p_days is null or p_days not between 30 and 365 or p_enabled is null
    or length(btrim(coalesce(p_reason,''))) not between 10 and 300
  then raise exception 'Choose a retention window from 30 to 365 days and enter a reason' using errcode='23514'; end if;
  perform 1 from public.companies where id=c.company_id for update;
  select jsonb_build_object('days',d.operational_contact_days,'enabled',d.enabled) into previous
    from public.company_privacy_retention d where d.company_id=c.company_id;
  insert into public.company_privacy_retention(company_id,operational_contact_days,enabled,updated_by)
  values(c.company_id,p_days,p_enabled,c.actor_id)
  on conflict(company_id) do update set operational_contact_days=excluded.operational_contact_days,
    enabled=excluded.enabled,updated_by=excluded.updated_by,updated_at=now();
  insert into public.audit_logs_enterprise(company_id,actor_user_id,actor_name,actor_role,actor_company_id,
    action_type,module_name,entity_type,change_summary,previous_value,new_value,reason,status)
  values(c.company_id,c.actor_id,c.full_name,c.role,c.company_id,'privacy_retention_updated','privacy','company',
    'Operational contact retention changed',coalesce(previous,'{}'),jsonb_build_object('days',p_days,'enabled',p_enabled),
    btrim(p_reason),'success');
end;
$$;
revoke all on function public.set_company_privacy_retention(integer,boolean,text) from public, anon, authenticated;
grant execute on function public.set_company_privacy_retention(integer,boolean,text) to authenticated;

create table private.dispatch_privacy_authorizations (
  transaction_id bigint not null,
  dispatch_id uuid not null references public.dispatches(id) on delete restrict,
  primary key(transaction_id,dispatch_id)
);
revoke all on private.dispatch_privacy_authorizations from public, anon, authenticated;

create or replace function private.guard_dispatch_post_activation()
returns trigger language plpgsql set search_path = public, private
as $$
begin
  if new.delivery_status is distinct from old.delivery_status and current_user = 'authenticated' then
    raise exception 'Use the delivery workflow to change dispatch status' using errcode = '42501';
  end if;
  if old.delivery_status = 'pending' then return new; end if;
  if new.dispatch_date is distinct from old.dispatch_date then
    raise exception 'Dispatch date is frozen after activation' using errcode = '23514';
  end if;
  if current_user <> 'authenticated' then
    if exists (select 1 from private.dispatch_amendment_authorizations a
      where a.transaction_id = txid_current() and a.dispatch_id = old.id and a.actor_id = auth.uid())
    then return new; end if;
    if new.driver_name is null and new.driver_phone is null
      and (to_jsonb(new) - array['driver_name','driver_phone','updated_at']) =
          (to_jsonb(old) - array['driver_name','driver_phone','updated_at'])
      and exists (select 1 from private.dispatch_privacy_authorizations a
        where a.transaction_id=txid_current() and a.dispatch_id=old.id)
    then return new; end if;
  end if;
  if (nullif(btrim(coalesce(old.transporter_name, '')), '') is not null and new.transporter_name is distinct from old.transporter_name)
    or (nullif(btrim(coalesce(old.vehicle_number, '')), '') is not null and new.vehicle_number is distinct from old.vehicle_number)
    or (nullif(btrim(coalesce(old.driver_name, '')), '') is not null and new.driver_name is distinct from old.driver_name)
    or (nullif(btrim(coalesce(old.driver_phone, '')), '') is not null and new.driver_phone is distinct from old.driver_phone)
    or (nullif(btrim(coalesce(old.eway_bill_number, '')), '') is not null and new.eway_bill_number is distinct from old.eway_bill_number)
    or (nullif(btrim(coalesce(old.lr_number, '')), '') is not null and new.lr_number is distinct from old.lr_number)
  then raise exception 'Recorded transport documents are frozen after activation; record an amendment instead' using errcode='23514'; end if;
  return new;
end;
$$;

create function private.omit_driver_contacts_from_audit()
returns trigger language plpgsql set search_path = ''
as $$
begin
  if new.entity_type in ('dispatch','dispatches') then
    new.previous_value := new.previous_value - array['driver_name','driver_phone'];
    new.new_value := new.new_value - array['driver_name','driver_phone'];
  end if;
  return new;
end;
$$;
revoke all on function private.omit_driver_contacts_from_audit() from public,anon,authenticated;
create trigger fs_omit_driver_contacts_from_audit before insert on public.audit_logs_enterprise
  for each row execute function private.omit_driver_contacts_from_audit();

create function private.run_operational_privacy_retention()
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  policy public.company_privacy_retention%rowtype;
  cutoff timestamptz;
  changed_dispatches integer;
  changed_logins integer;
  changed_invites integer;
  processed integer := 0;
begin
  for policy in select * from public.company_privacy_retention where enabled order by company_id for share loop
    cutoff := now() - make_interval(days => policy.operational_contact_days);
    insert into private.dispatch_privacy_authorizations(transaction_id,dispatch_id)
    select txid_current(),d.id from public.dispatches d
    where d.company_id=policy.company_id and d.delivery_status='delivered' and d.delivered_at<cutoff
      and (d.driver_name is not null or d.driver_phone is not null)
    order by d.delivered_at,d.id limit 500 for update skip locked;
    update public.dispatches d set driver_name=null,driver_phone=null
      from private.dispatch_privacy_authorizations a where a.transaction_id=txid_current() and a.dispatch_id=d.id;
    get diagnostics changed_dispatches = row_count;
    delete from private.dispatch_privacy_authorizations where transaction_id=txid_current();

    update public.login_events e set ip_address=null,user_agent=null where e.company_id=policy.company_id
      and e.created_at<cutoff and (e.ip_address is not null or e.user_agent is not null);
    get diagnostics changed_logins = row_count;
    update public.invitations i set phone=null where i.company_id=policy.company_id and i.expires_at<cutoff
      and i.status in ('revoked','expired') and i.phone is not null;
    get diagnostics changed_invites = row_count;
    if changed_dispatches+changed_logins+changed_invites>0 then
      insert into public.audit_logs_enterprise(company_id,action_type,module_name,entity_type,change_summary,new_value,status)
      values(policy.company_id,'privacy_retention_run','privacy','company','Expired operational contact fields removed',
        jsonb_build_object('dispatches',changed_dispatches,'sign_ins',changed_logins,'invitations',changed_invites),'success');
    end if;
    processed := processed+changed_dispatches+changed_logins+changed_invites;
  end loop;
  return processed;
end;
$$;
revoke all on function private.run_operational_privacy_retention() from public,anon,authenticated;
do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    execute $schedule$select cron.schedule('fs-operational-privacy-retention','20 20 * * *',
      'select private.run_operational_privacy_retention()')$schedule$;
  end if;
end;
$$;

create function public.export_privacy_subject(p_kind text,p_value text,p_reason text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  identifier text := lower(btrim(coalesce(p_value,'')));
  result jsonb;
  name_count integer;
begin
  select * into c from private.ap_ctx(array['owner']);
  if p_kind='phone' then identifier := regexp_replace(identifier,'[^0-9]','','g'); end if;
  if p_kind is null or p_kind not in ('email','phone')
    or (p_kind='phone' and identifier !~ '^[0-9]{8,15}$')
    or (p_kind='email' and (length(identifier)>254 or identifier !~ '^[^[:space:]@]+@[^[:space:]@]+$'))
    or length(btrim(coalesce(p_reason,''))) not between 10 and 300
  then raise exception 'Enter the verified email or phone and the request reference' using errcode='23514'; end if;
  result := jsonb_build_object(
    'generated_at',now(),
    'staff',coalesce((select jsonb_agg(jsonb_build_object('name',u.full_name,'email',u.email,
      'phone',u.phone,'department',u.department,'role',u.role,'status',u.status))
      from public.app_users u where u.company_id=c.company_id and
        case p_kind when 'email' then lower(btrim(u.email)) else regexp_replace(u.phone,'[^0-9]','','g') end=identifier),'[]'),
    'invitations',coalesce((select jsonb_agg(jsonb_build_object('name',i.full_name,'email',i.email,
      'phone',i.phone,'status',i.status,'sent_at',i.created_at))
      from public.invitations i where i.company_id=c.company_id and
        case p_kind when 'email' then lower(btrim(i.email)) else regexp_replace(i.phone,'[^0-9]','','g') end=identifier),'[]'),
    'customer_contacts',coalesce((select jsonb_agg(jsonb_build_object('name',u.customer_name,
      'email',u.email,'phone',u.phone))
      from public.customers u where u.company_id=c.company_id and
        case p_kind when 'email' then lower(btrim(u.email)) else regexp_replace(u.phone,'[^0-9]','','g') end=identifier),'[]'),
    'driver_contacts',coalesce((select jsonb_agg(jsonb_build_object('name',d.driver_name,
      'phone',d.driver_phone,'dispatch_date',d.dispatch_date))
      from public.dispatches d where d.company_id=c.company_id and p_kind='phone'
        and regexp_replace(d.driver_phone,'[^0-9]','','g')=identifier),'[]'));
  select count(distinct lower(btrim(item->>'name'))) into name_count
  from jsonb_array_elements(result->'staff' || result->'invitations' ||
    result->'customer_contacts' || result->'driver_contacts') item
  where nullif(btrim(item->>'name'),'') is not null;
  if name_count>1 then
    raise exception 'More than one contact name matches. Verify an individual identifier before exporting' using errcode='23514';
  end if;
  insert into public.audit_logs_enterprise(company_id,actor_user_id,actor_name,actor_role,actor_company_id,
    action_type,module_name,entity_type,change_summary,reason,status)
  values(c.company_id,c.actor_id,c.full_name,c.role,c.company_id,'privacy_subject_exported',
    'privacy','company','Personal data export generated',btrim(p_reason),'success');
  return result;
end;
$$;
revoke all on function public.export_privacy_subject(text,text,text) from public,anon,authenticated;
grant execute on function public.export_privacy_subject(text,text,text) to authenticated;

-- Keep the recorded names while linking unambiguous legacy supplier references.
create index if not exists breakdown_vendor_company_idx on public.breakdown_logs(company_id,vendor_id) where vendor_id is not null;
create or replace function private.link_breakdown_vendor()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  candidates uuid[];
  supplier text;
begin
  if new.vendor_id is not null then
    select vendor_name into supplier from public.vendors where company_id=new.company_id and id=new.vendor_id;
    if not found then raise exception 'Choose a vendor in this company' using errcode='23514'; end if;
    new.vendor_name := coalesce(nullif(btrim(new.vendor_name),''),supplier);
  elsif nullif(btrim(new.vendor_name),'') is not null then
    select array_agg(v.id) into candidates from public.vendors v where v.company_id=new.company_id
      and lower(btrim(v.vendor_name))=lower(btrim(new.vendor_name));
    if cardinality(candidates)=1 then new.vendor_id := candidates[1]; end if;
  end if;
  return new;
end;
$$;
revoke all on function private.link_breakdown_vendor() from public,anon,authenticated;
create trigger fs_link_breakdown_vendor before insert or update of vendor_name,vendor_id,company_id on public.breakdown_logs
  for each row execute function private.link_breakdown_vendor();

with matched as (
  select b.id, (array_agg(v.id))[1] as vendor_id from public.breakdown_logs b
  join public.vendors v on v.company_id=b.company_id and lower(btrim(v.vendor_name))=lower(btrim(b.vendor_name))
  where b.vendor_id is null and nullif(btrim(b.vendor_name),'') is not null
  group by b.id having count(*)=1
)
update public.breakdown_logs b set vendor_id=m.vendor_id from matched m where m.id=b.id;

create function public.create_staff_invitation(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  c uuid := private.get_current_user_company_id();
  actor_id uuid := auth.uid();
  actor_role text := private.get_current_user_role();
  actor_dealer uuid := private.get_current_user_dealer_id();
  assigned public.roles%rowtype;
  invited public.invitations%rowtype;
  target_dealer uuid := nullif(p_payload->>'dealer_id','')::uuid;
  target_branch uuid := nullif(p_payload->>'branch_id','')::uuid;
  target_email text := lower(btrim(p_payload->>'email'));
  target_name text := btrim(p_payload->>'full_name');
  days integer := (p_payload->>'expires_in_days')::integer;
begin
  if c is null or actor_id is null or coalesce(actor_role,'') not in ('owner','dealer_admin')
    or (actor_role='dealer_admin' and (actor_dealer is null or target_dealer is distinct from actor_dealer))
  then raise exception 'You do not have permission to invite this user' using errcode='42501'; end if;
  if coalesce(length(target_name),0) not between 2 and 180 or coalesce(length(target_email),0) not between 3 and 254
    or target_email !~ '^[^[:space:]@]+@[^[:space:]@]+$' or days is null or days not between 1 and 30
    or coalesce(p_payload->>'token_hash','') !~ '^[a-f0-9]{64}$'
    or greatest(length(p_payload->>'phone'),length(p_payload->>'sales_region'),length(p_payload->>'department'))>180
  then raise exception 'Review the invitation details' using errcode='23514'; end if;
  perform 1 from public.companies where id=c for update;
  select * into assigned from public.roles where id=(p_payload->>'role_id')::uuid and company_id=c and is_system and is_active;
  if assigned.id is null or assigned.role_key not in ('owner','admin','sales_manager','sales','production_manager','production',
    'dispatch_manager','dispatch','accounts','quality','viewer','factory_manager','inventory_manager','dealer_admin','dealer_staff')
  then raise exception 'Custom roles cannot be assigned by invitation. Select an active default role.' using errcode='23514'; end if;
  if (assigned.role_key in ('dealer_admin','dealer_staff')) is distinct from (target_dealer is not null)
    or (actor_role='dealer_admin' and assigned.role_key <> 'dealer_staff')
    or (target_dealer is not null and not exists(select 1 from public.dealers where id=target_dealer and company_id=c and is_active))
    or (target_branch is not null and not exists(select 1 from public.branches where id=target_branch and company_id=c and is_active))
  then raise exception 'Choose an available role, dealership and branch' using errcode='23514'; end if;
  insert into public.invitations(company_id,role_id,dealer_id,branch_id,email,full_name,phone,token_hash,
    sales_region,department,invited_by,expires_at)
  values(c,assigned.id,target_dealer,target_branch,target_email,target_name,nullif(btrim(p_payload->>'phone'),''),
    p_payload->>'token_hash',nullif(btrim(p_payload->>'sales_region'),''),nullif(btrim(p_payload->>'department'),''),
    actor_id,now()+make_interval(days=>days)) returning * into invited;
  perform public.record_invite_notification(invited.id);
  insert into public.audit_logs_enterprise(company_id,actor_user_id,actor_name,actor_role,actor_company_id,
    actor_dealer_id,action_type,module_name,entity_type,entity_id,change_summary,new_value,status)
  select c,actor_id,u.full_name,actor_role,c,actor_dealer,'invite_created','access','invitation',invited.id,
    'Staff invitation created',jsonb_build_object('role',assigned.role_key,'status',invited.status,'expires_at',invited.expires_at),'success'
  from public.app_users u where u.id=actor_id;
  return jsonb_build_object('id',invited.id,'email',invited.email,'full_name',invited.full_name,'expires_at',invited.expires_at);
end;
$$;
revoke all on function public.create_staff_invitation(jsonb) from public,anon,authenticated;
grant execute on function public.create_staff_invitation(jsonb) to authenticated;
revoke insert, update, delete, truncate on public.invitations from public,anon,authenticated;

notify pgrst, 'reload schema';
commit;
