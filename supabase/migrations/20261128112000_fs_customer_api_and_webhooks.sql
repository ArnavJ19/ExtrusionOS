begin;

create table private.fs_customer_api_keys (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  customer_id uuid not null,
  label text not null check(length(btrim(label)) between 1 and 80),
  key_prefix text not null check(length(key_prefix)=15),
  key_hash text unique not null check(key_hash ~ '^[0-9a-f]{64}$'),
  per_minute integer not null check(per_minute between 1 and 600),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid not null,
  window_start timestamptz,
  window_used integer not null default 0,
  unique(company_id,id),
  foreign key(company_id,customer_id) references public.customers(company_id,id),
  foreign key(company_id,created_by) references public.app_users(company_id,id)
);
create index fs_customer_keys_scope on private.fs_customer_api_keys(company_id,customer_id,created_at desc);

create table private.fs_customer_api_access (
  id bigint generated always as identity primary key,
  company_id uuid not null,
  key_id uuid not null,
  resource text not null,
  resource_id uuid,
  status int not null check(status in (200,404,429)),
  accessed_at timestamptz not null default clock_timestamp(),
  foreign key(company_id,key_id) references private.fs_customer_api_keys(company_id,id)
);
create index fs_customer_api_access_by_key on private.fs_customer_api_access(company_id,key_id,accessed_at desc);
create unique index fs_customer_api_access_throttle_minute on private.fs_customer_api_access (key_id, (date_trunc('minute',accessed_at at time zone 'UTC')))
  where status=429;

create table private.fs_customer_webhook_subscriptions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  customer_id uuid not null,
  destination text not null check(destination ~ '^[a-zA-Z0-9_.-]{1,80}$'),
  events text[] not null check(cardinality(events) between 1 and 2
    and events <@ array['dispatch.released','invoice.issued']::text[]),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  created_by uuid not null,
  unique(company_id,id),
  foreign key(company_id,customer_id) references public.customers(company_id,id),
  foreign key(company_id,created_by) references public.app_users(company_id,id)
);
create unique index fs_customer_webhook_active on private.fs_customer_webhook_subscriptions(company_id,customer_id,destination) where revoked_at is null;

create table private.fs_customer_webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  subscription_id uuid not null,
  event text not null,
  record_id uuid not null,
  data jsonb not null,
  status text not null default 'pending' check(status in ('pending','delivered','failed','cancelled')),
  attempts int not null default 0,
  next_attempt timestamptz not null default now(),
  last_attempt timestamptz,
  last_result text,
  lease_token uuid,
  lease_until timestamptz,
  created_at timestamptz not null default now(),
  unique(company_id,subscription_id,event,record_id),
  foreign key(company_id,subscription_id) references private.fs_customer_webhook_subscriptions(company_id,id)
);
create index fs_customer_webhook_delivery_due on private.fs_customer_webhook_deliveries(next_attempt,id) where status='pending';
create index fs_customer_webhook_delivery_subscription on private.fs_customer_webhook_deliveries(company_id,subscription_id,created_at desc);

create function public.fs_customer_integration_admin(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare c uuid:=private.commercial_actor(array['owner','admin']);
  k uuid:=(p_payload->>'customer')::uuid; p_id uuid:=(p_payload->>'id')::uuid;
  p_expires timestamptz:=(p_payload->>'expires_at')::timestamptz; p_events text[];
begin
  if p_command='customers' then
    return coalesce((select jsonb_agg(to_jsonb(x)) from (
      select id,coalesce(company_name,customer_name) name from public.customers where company_id=c and deleted_at is null and is_active
        and position(lower(left(coalesce(p_payload->>'search',''),80)) in lower(coalesce(company_name,'')||' '||customer_name))>0
      order by name,id limit 100
    ) x),'[]'::jsonb);
  end if;
  if not exists(select 1 from public.customers where (company_id,id)=(c,k) and deleted_at is null) then
    raise exception 'Customer unavailable' using errcode='P0002';
  end if;
  if p_command='list' then
    return jsonb_build_object('keys',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select id,label,key_prefix,per_minute,expires_at,revoked_at,created_at from private.fs_customer_api_keys
      where (company_id,customer_id)=(c,k) order by created_at desc,id limit 30
    ) x),'[]'::jsonb),
    'access',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select a.id,a.resource,a.resource_id,a.status,a.accessed_at,key.label from private.fs_customer_api_access a join private.fs_customer_api_keys key
      on (key.company_id,key.id)=(a.company_id,a.key_id) where (key.company_id,key.customer_id)=(c,k)
      order by a.accessed_at desc,a.id desc limit 30
    ) x),'[]'::jsonb),
    'subscriptions',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select id,destination,events,revoked_at,created_at from private.fs_customer_webhook_subscriptions
      where (company_id,customer_id)=(c,k) order by created_at desc,id limit 30
    ) x),'[]'::jsonb),
    'deliveries',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select d.id,d.event,d.status,d.attempts,d.last_result,d.created_at from private.fs_customer_webhook_deliveries d
      join private.fs_customer_webhook_subscriptions s on (s.company_id,s.id)=(d.company_id,d.subscription_id)
      where (s.company_id,s.customer_id)=(c,k) order by d.created_at desc,d.id limit 30
    ) x),'[]'::jsonb));
  elsif p_command='key.create' then
    if p_expires is null or p_expires<=now() or p_expires>now()+interval '1 year'
      or not exists(select 1 from public.customers where (company_id,id)=(c,k) and is_active) then
      raise exception 'Choose an active customer and an expiry within one year' using errcode='22023';
    end if;
    insert into private.fs_customer_api_keys(company_id,customer_id,label,key_prefix,key_hash,per_minute,expires_at,created_by)
    values(c,k,btrim(p_payload->>'label'),p_payload->>'prefix',p_payload->>'hash',(p_payload->>'limit')::int,p_expires,auth.uid())
    returning id into p_id;
  elsif p_command='key.revoke' then
    update private.fs_customer_api_keys set revoked_at=now() where (company_id,customer_id,id)=(c,k,p_id) and revoked_at is null;
    if not found then raise exception 'Active key unavailable' using errcode='P0002'; end if;
  elsif p_command='webhook.subscribe' then
    select array(select distinct jsonb_array_elements_text(p_payload->'events')) into p_events;
    if not exists(select 1 from public.customers where (company_id,id)=(c,k) and is_active) then
      raise exception 'Choose an active customer' using errcode='22023';
    end if;
    insert into private.fs_customer_webhook_subscriptions(company_id,customer_id,destination,events,created_by)
    values(c,k,p_payload->>'destination',p_events,auth.uid()) returning id into p_id;
  elsif p_command='webhook.revoke' then
    update private.fs_customer_webhook_subscriptions set revoked_at=now()
    where (company_id,customer_id,id)=(c,k,p_id) and revoked_at is null;
    if not found then raise exception 'Active subscription unavailable' using errcode='P0002'; end if;
    update private.fs_customer_webhook_deliveries set status='cancelled',lease_token=null,lease_until=null
    where (company_id,subscription_id)=(c,p_id) and status='pending';
  else raise exception 'Unsupported integration operation' using errcode='22023';
  end if;
  perform private.fs_service_audit(c,'integration_'||replace(p_command,'.','_'),'customer_integration',p_id,jsonb_build_object('customer_id',k));
  return jsonb_build_object('id',p_id);
end $$;

create function public.fs_customer_api_request(p_hash text,p_resource text,p_id uuid,p_doc uuid,p_page int) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare k private.fs_customer_api_keys; status int:=200; reply jsonb;
  now_at timestamptz:=clock_timestamp(); window_at timestamptz:=date_trunc('minute',now_at);
  retry int:=greatest(1,ceil(extract(epoch from (window_at+interval '1 minute'-now_at)))::int);
begin
  if p_page is null or p_page not between 1 and 10000 or p_resource is null or
    p_resource not in ('orders','order','dispatches','invoice','packing','file') then return jsonb_build_object('status',400); end if;
  select a.* into k from private.fs_customer_api_keys a join public.customers c on (c.company_id,c.id)=(a.company_id,a.customer_id)
  where a.key_hash=p_hash and a.revoked_at is null and a.expires_at>now_at and c.is_active and c.deleted_at is null for update of a;
  if not found then return jsonb_build_object('status',401); end if;
  if k.window_start=window_at and k.window_used>=k.per_minute then
    insert into private.fs_customer_api_access(company_id,key_id,resource,resource_id,status,accessed_at)
    values(k.company_id,k.id,p_resource,coalesce(p_doc,p_id),429,now_at) on conflict do nothing;
    return jsonb_build_object('status',429,'retry_after',retry);
  end if;
  update private.fs_customer_api_keys set window_start=window_at,window_used=case when k.window_start=window_at then k.window_used+1 else 1 end
  where id=k.id;
  begin
    if p_resource='orders' then
      select jsonb_build_object('page',p_page,'items',coalesce(jsonb_agg(to_jsonb(x) order by x.order_date desc,x.id),'[]'::jsonb)) into reply
      from (
        select id,order_number,order_date,current_stage stage,expected_dispatch_date from public.orders
        where (company_id,customer_id)=(k.company_id,k.customer_id) and deleted_at is null
        order by order_date desc,id limit 10 offset (p_page-1)*10
      ) x;
    elsif p_resource='dispatches' then
      select jsonb_build_object('page',p_page,'items',coalesce(jsonb_agg(to_jsonb(x) order by x.dispatch_date desc,x.id),'[]'::jsonb)) into reply
      from (
        select d.id,d.order_id,d.dispatch_number,d.dispatch_date,d.delivery_status,d.total_weight_kg weight_kg,d.actual_dispatched_at departed_at
        from public.dispatches d join public.orders o on (o.company_id,o.id)=(d.company_id,d.order_id)
        where (o.company_id,o.customer_id)=(k.company_id,k.customer_id) and o.deleted_at is null and d.actual_dispatched_at is not null
        order by d.dispatch_date desc,d.id limit 10 offset (p_page-1)*10
      ) x;
    elsif p_resource='order' then reply:=private.fs_service_tracking(k.company_id,k.customer_id,p_id);
    else
      perform private.fs_service_order(k.company_id,k.customer_id,p_id);
      reply:=private.fs_service_download(k.company_id,k.customer_id,p_id,p_resource,p_doc,1);
    end if;
  exception when no_data_found then
    status:=404;
  end;
  insert into private.fs_customer_api_access(company_id,key_id,resource,resource_id,status,accessed_at)
  values(k.company_id,k.id,p_resource,coalesce(p_doc,p_id),status,now_at);
  return jsonb_build_object('status',status,'data',reply);
end $$;

create function private.fs_customer_queue_webhooks() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare
  o public.orders; p_event text; p_data jsonb; k uuid;
begin
  if tg_table_name='dispatches' then
    if new.actual_dispatched_at is null then return null; end if;
    if tg_op='UPDATE' and old.actual_dispatched_at is not null then return null; end if;
    select * into o from public.orders where (company_id,id)=(new.company_id,new.order_id) and deleted_at is null;
    if not found then return null; end if;
    k:=o.customer_id;
    p_event:='dispatch.released';
    p_data:=jsonb_build_object('id',new.id,'order_id',new.order_id,'dispatch_number',new.dispatch_number,
      'departed_at',new.actual_dispatched_at,'delivery_status',new.delivery_status,'weight_kg',new.total_weight_kg);
  else
    if not private.fs_service_issued_invoice(new) then return null; end if;
    if tg_op='UPDATE' and private.fs_service_issued_invoice(old) then return null; end if;
    k:=new.customer_id;
    p_event:='invoice.issued';
    p_data:=jsonb_build_object('id',new.id,'order_id',new.order_id,'invoice_number',new.invoice_number,
      'invoice_date',new.invoice_date);
  end if;
  insert into private.fs_customer_webhook_deliveries(company_id,subscription_id,event,record_id,data)
  select s.company_id,s.id,p_event,new.id,p_data from private.fs_customer_webhook_subscriptions s
  where (s.company_id,s.customer_id)=(new.company_id,k) and s.revoked_at is null and p_event=any(s.events)
  on conflict(company_id,subscription_id,event,record_id) do nothing;
  return null;
end $$;

create trigger fs_customer_webhook_dispatch after insert or update of actual_dispatched_at,delivery_status on public.dispatches
for each row execute function private.fs_customer_queue_webhooks();
create trigger fs_customer_webhook_invoice after insert or update of status,invoice_number on public.invoices
for each row execute function private.fs_customer_queue_webhooks();

create function public.fs_customer_webhook_worker(p_command text,p_id uuid,p_lease uuid,p_result text) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare v_rows jsonb;
begin
  if p_command='claim' then
    update private.fs_customer_webhook_deliveries set status='failed',last_result='lease_expired',lease_token=null,lease_until=null
    where status='pending' and attempts>=8 and coalesce(lease_until,'-infinity')<now();
    with next_rows as (
      select d.id from private.fs_customer_webhook_deliveries d join private.fs_customer_webhook_subscriptions s
      on (s.company_id,s.id)=(d.company_id,d.subscription_id)
      join public.customers c on (c.company_id,c.id)=(s.company_id,s.customer_id)
      where d.status='pending' and d.next_attempt<=now() and coalesce(d.lease_until,'-infinity')<now()
        and s.revoked_at is null and d.attempts<8 and c.is_active and c.deleted_at is null
      order by d.next_attempt,d.id limit 10 for update of d skip locked
    ), claimed as (
      update private.fs_customer_webhook_deliveries d
      set attempts=d.attempts+1,last_attempt=now(),lease_until=now()+interval '2 minutes',lease_token=gen_random_uuid()
      from next_rows n where d.id=n.id returning d.*
    )
    select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'company',d.company_id,'customer',s.customer_id,
      'subscription',s.id,'destination',s.destination,'event',d.event,'data',d.data,'created_at',d.created_at,'lease',d.lease_token)),'[]'::jsonb)
    into v_rows from claimed d join private.fs_customer_webhook_subscriptions s on (s.company_id,s.id)=(d.company_id,d.subscription_id);
    return v_rows;
  elsif p_command='finish' and p_result in ('delivered','http_error','network_error','configuration_unavailable') then
    update private.fs_customer_webhook_deliveries
    set status=case when p_result='delivered' then 'delivered' when attempts>=8 then 'failed' else 'pending' end,
      last_result=p_result,lease_token=null,lease_until=null,next_attempt=now()+make_interval(mins=>least(1440,(2^attempts)::int))
    where id=p_id and lease_token=p_lease and status='pending';
    return jsonb_build_object('confirmed',found);
  end if;
  raise exception 'Unsupported delivery operation' using errcode='22023';
end $$;

alter table private.fs_customer_api_keys enable row level security;
alter table private.fs_customer_api_access enable row level security;
alter table private.fs_customer_webhook_subscriptions enable row level security;
alter table private.fs_customer_webhook_deliveries enable row level security;
revoke all on private.fs_customer_api_keys,private.fs_customer_api_access,private.fs_customer_webhook_subscriptions,
  private.fs_customer_webhook_deliveries from public,anon,authenticated,service_role;
revoke all on function private.fs_customer_queue_webhooks() from public,anon,authenticated,service_role;
revoke all on function public.fs_customer_integration_admin(text,jsonb) from public,anon;
grant execute on function public.fs_customer_integration_admin(text,jsonb) to authenticated;
revoke all on function public.fs_customer_api_request(text,text,uuid,uuid,int),public.fs_customer_webhook_worker(text,uuid,uuid,text)
  from public,anon,authenticated;
grant execute on function public.fs_customer_api_request(text,text,uuid,uuid,int),public.fs_customer_webhook_worker(text,uuid,uuid,text)
  to service_role;

commit;
