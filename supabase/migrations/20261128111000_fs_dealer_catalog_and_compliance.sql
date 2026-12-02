begin;

-- Keep dealer identities out of the plant's staff directory, including legacy dealer assignments.
create policy fs_service_staff_directory_boundary on public.app_users as restrictive for select to authenticated using (
  id=auth.uid() or (
    private.get_current_user_company_id()=company_id
    and case when private.get_current_user_dealer_id() is not null
      or private.get_current_user_role() in ('dealer_admin','dealer_staff')
      then dealer_id=private.get_current_user_dealer_id()
      else private.get_current_user_role() is not null end
  )
);

create table private.fs_dealer_service_accounts (
  company_id uuid not null,
  dealer_id uuid not null,
  customer_id uuid not null,
  slab_label text not null check(length(btrim(slab_label)) between 1 and 80),
  primary key(company_id,dealer_id),
  unique(company_id,customer_id),
  foreign key(company_id,dealer_id) references public.dealers(company_id,id),
  foreign key(company_id,customer_id) references public.customers(company_id,id)
);
create table private.fs_dealer_service_rates (
  company_id uuid not null,
  dealer_id uuid not null,
  profile_id uuid not null,
  rate numeric(12,2) not null check(rate>0 and rate::text <> 'NaN'),
  primary key(company_id,dealer_id,profile_id),
  foreign key(company_id,dealer_id) references private.fs_dealer_service_accounts(company_id,dealer_id),
  foreign key(company_id,profile_id) references public.aluminium_profiles(company_id,id)
);
create table private.fs_dealer_service_schemes (
  company_id uuid not null,
  dealer_id uuid not null,
  quarter_start date not null check(quarter_start=date_trunc('quarter',quarter_start)::date),
  target numeric(14,2) not null check(target>0 and target::text <> 'NaN'),
  turnover_discount numeric(5,2) not null check(turnover_discount between 0 and 100),
  slabs jsonb not null check(jsonb_typeof(slabs)='array' and jsonb_array_length(slabs) between 1 and 10),
  primary key(company_id,dealer_id,quarter_start),
  foreign key(company_id,dealer_id) references private.fs_dealer_service_accounts(company_id,dealer_id)
);
create table private.fs_dealer_service_favourites (
  company_id uuid not null,
  dealer_id uuid not null,
  profile_id uuid not null,
  staff_id uuid not null,
  primary key(company_id,dealer_id,staff_id,profile_id),
  foreign key(company_id,dealer_id,profile_id) references private.fs_dealer_service_rates(company_id,dealer_id,profile_id),
  foreign key(company_id,staff_id) references public.app_users(company_id,id)
);
create table private.fs_dealer_service_requests (
  company_id uuid not null,
  dealer_id uuid not null,
  request_id uuid not null,
  order_id uuid not null references public.dealer_orders(id),
  payload jsonb not null,
  pricing jsonb not null,
  primary key(company_id,dealer_id,request_id),
  foreign key(company_id,dealer_id) references private.fs_dealer_service_accounts(company_id,dealer_id)
);

create function private.fs_dealer_service_stock(c uuid,d uuid,p_profile uuid) returns table(factory_kg numeric,held_kg numeric,review_batches bigint)
language sql stable set search_path=pg_catalog as $$
  with batches as (
    select b.dealer_id,b.status,b.qc_status,b.total_weight_kg,
      coalesce(a.id is not null and private.fs_stock_custody_balance(a,private.fs_finished_position(b))=private.fs_finished_amount(b)
        and private.fs_stock_custody_balance(a)=private.fs_finished_amount(b)
        and (v.request_id is not null or a.opening_snapshot->>'basis'='created_with_ledger'),false) reconciled,
      coalesce((select sum(greatest(r.reserved_weight_kg-coalesce((select sum(s.consumed_weight_kg)
        from public.profile_stock_consumptions s where (s.company_id,s.reservation_id)=(c,r.id)),0),0))
        from public.profile_stock_reservations r where (r.company_id,r.profile_stock_batch_id)=(c,b.id) and r.status='active'),0) reserved
    from public.profile_stock_batches b
    left join public.stock_ledger_accounts a on (a.company_id,a.profile_stock_batch_id)=(b.company_id,b.id)
    left join public.stock_opening_verifications v on (v.company_id,v.account_id)=(a.company_id,a.id)
    where (b.company_id,b.profile_id)=(c,p_profile) and (b.dealer_id is null or b.dealer_id=d)
      and b.status in ('available','reserved') and regexp_replace(lower(btrim(b.finish)),'[^a-z0-9]+','_','g')='mill_finish'
  ) select coalesce(sum(greatest(total_weight_kg-reserved,0))
      filter(where dealer_id is null and reconciled and qc_status in ('released','not_required')),0),
    coalesce(sum(total_weight_kg) filter(where dealer_id=d and reconciled),0),
    count(*) filter(where dealer_id=d and not reconciled)
  from batches;
$$;

create function public.fs_dealer_service(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  c uuid:=private.get_current_user_company_id();
  d uuid:=private.get_current_user_dealer_id();
  r text:=private.get_current_user_role();
  who uuid:=auth.uid();
  q date:=date_trunc('quarter',private.ist_today())::date;
  a private.fs_dealer_service_accounts;
  s private.fs_dealer_service_schemes;
  prior private.fs_dealer_service_requests;
  p_profile uuid:=(p_payload->>'profile')::uuid;
  p_request uuid:=(p_payload->>'id')::uuid;
  p_page int:=coalesce((p_payload->>'page')::int,1);
  p_search text:=left(coalesce(p_payload->>'search',''),80);
  rows jsonb; catalog jsonb; pricing jsonb; orders jsonb; input_line jsonb;
  turnover numeric:=0; discount numeric:=0; volume numeric:=0; available numeric; amount numeric;
  v_rate numeric; v_code text; v_name text; parts jsonb; result jsonb;
begin
  if c is null or d is null or who is null or r not in ('dealer_admin','dealer_staff')
    or not exists(select 1 from public.dealers where (company_id,id)=(c,d) and is_active) then
    raise exception 'An active dealer account is required' using errcode='42501';
  end if;
  if p_page not between 1 and 10000 then raise exception 'Invalid page' using errcode='22023'; end if;
  select * into a from private.fs_dealer_service_accounts where (company_id,dealer_id)=(c,d);
  select * into s from private.fs_dealer_service_schemes where (company_id,dealer_id,quarter_start)=(c,d,q);
  if r='dealer_admin' and a.customer_id is not null then
    select coalesce(sum(greatest(i.grand_total-i.credited_amount,0)),0) into turnover from public.invoices i
    where (i.company_id,i.customer_id)=(c,a.customer_id) and private.fs_service_issued_invoice(i)
      and i.invoice_date>=q and i.invoice_date<(q+interval '3 months')::date;
  end if;
  if p_command='home' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.favourite desc,x.profile_code,x.profile_id),'[]'::jsonb) into catalog from (
      select p.id profile_id,p.profile_code,p.profile_name,rr.rate,
        f.profile_id is not null favourite,stock.factory_kg,stock.held_kg,stock.review_batches
      from private.fs_dealer_service_rates rr
      join public.aluminium_profiles p on (p.company_id,p.id)=(rr.company_id,rr.profile_id)
      left join private.fs_dealer_service_favourites f
        on (f.company_id,f.dealer_id,f.staff_id,f.profile_id)=(c,d,who,p.id)
      cross join lateral private.fs_dealer_service_stock(c,d,p.id) stock
      where (rr.company_id,rr.dealer_id)=(c,d) and p.is_active and p.deleted_at is null and p.application_category<>'custom'
        and (p_search='' or position(lower(p_search) in lower(p.profile_code||' '||p.profile_name))>0)
        and (not coalesce((p_payload->>'favourites_only')::boolean,false) or f.profile_id is not null)
      order by favourite desc,p.profile_code,p.id limit 10 offset (p_page-1)*10
    ) x;
    select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc,x.id),'[]'::jsonb) into orders from (
      select o.id,o.order_number,o.status,coalesce(o.factory_committed_date,o.expected_delivery_date) expected_delivery_date,o.created_at,
        (select jsonb_agg(to_jsonb(sh) order by sh.id) from (
          select sh0.id,sh0.shipment_number,sh0.status from public.shipments sh0
          where (sh0.company_id,sh0.dealer_id,sh0.dealer_order_id)=(c,d,o.id)
          order by sh0.created_at desc,sh0.id limit 10
        ) sh) shipments, x.pricing
      from public.dealer_orders o left join private.fs_dealer_service_requests x
      on (x.company_id,x.dealer_id,x.order_id)=(c,d,o.id)
      where (o.company_id,o.dealer_id)=(c,d) and o.status not in ('closed','cancelled','rejected_by_factory')
      order by o.created_at desc,o.id limit 10
    ) x;
    return jsonb_build_object('slab',a.slab_label,'catalog',catalog,'orders',orders,
      'account_access',r='dealer_admin' and a.customer_id is not null,
      'scheme',case when s.quarter_start is not null then jsonb_build_object('quarter_start',q,'slabs',s.slabs,
        'target',case when r='dealer_admin' then s.target end,'turnover',case when r='dealer_admin' then turnover end,
        'earned_percent',case when r='dealer_admin' then case when turnover>=s.target then s.turnover_discount else 0 end end) end);
  elsif p_command='favourite' then
    if not exists(select 1 from private.fs_dealer_service_rates where (company_id,dealer_id,profile_id)=(c,d,p_profile)) then
      raise exception 'Profile unavailable' using errcode='P0002';
    end if;
    if (p_payload->>'saved')::boolean then
      insert into private.fs_dealer_service_favourites(company_id,dealer_id,profile_id,staff_id)
      values(c,d,p_profile,who) on conflict do nothing;
    else
      delete from private.fs_dealer_service_favourites where (company_id,dealer_id,profile_id,staff_id)=(c,d,p_profile,who);
    end if;
    return jsonb_build_object('id',p_profile);
  elsif p_command in ('statement','statement.export','invoice') then
    if r<>'dealer_admin' or a.customer_id is null or not exists(select 1 from public.customers
      where (company_id,id)=(c,a.customer_id) and deleted_at is null and is_active) then
      raise exception 'Dealer account access is unavailable' using errcode='42501';
    end if;
    if p_command='statement.export' then
      return private.fs_service_statement_export(c,a.customer_id,(p_payload->>'from')::date,(p_payload->>'to')::date);
    end if;
    return private.fs_service_download(c,a.customer_id,null,p_command,p_request,p_page);
  elsif p_command='order' then
    select * into a from private.fs_dealer_service_accounts where (company_id,dealer_id)=(c,d) for update;
    if not found or p_request is null or jsonb_typeof(p_payload->'items') is distinct from 'array' then
      raise exception 'Choose catalogue lines for this account' using errcode='22023';
    end if;
    select * into prior from private.fs_dealer_service_requests where (company_id,dealer_id,request_id)=(c,d,p_request);
    if found then
      if prior.payload<>p_payload then raise exception 'This request already has different details' using errcode='22023'; end if;
      return jsonb_build_object('id',prior.order_id,'pricing',prior.pricing);
    end if;
    if jsonb_array_length(p_payload->'items') not between 1 and 20 or
      (select count(distinct l->>'profile') from jsonb_array_elements(p_payload->'items') l)<>jsonb_array_length(p_payload->'items') then
      raise exception 'Choose up to 20 different catalogue profiles' using errcode='22023';
    end if;
    rows:='[]'; parts:='[]';
    for input_line in select value from jsonb_array_elements(p_payload->'items') loop
      p_profile:=(input_line->>'profile')::uuid; amount:=(input_line->>'kg')::numeric;
      select rr.rate,p.profile_code,p.profile_name,stock.factory_kg into v_rate,v_code,v_name,available
      from private.fs_dealer_service_rates rr
      join public.aluminium_profiles p on (p.company_id,p.id)=(rr.company_id,rr.profile_id)
      cross join lateral private.fs_dealer_service_stock(c,d,p.id) stock
      where (rr.company_id,rr.dealer_id,rr.profile_id)=(c,d,p_profile)
        and p.is_active and p.deleted_at is null and p.application_category<>'custom';
      if not found or amount is null or amount::text in ('NaN','Infinity','-Infinity') or amount<=0 or amount<>round(amount,3)
        or amount>available then raise exception 'A quantity exceeds current catalogue availability' using errcode='22023'; end if;
      volume:=volume+amount;
      rows:=rows||jsonb_build_array(jsonb_build_object('item_type','profile','item_description',v_code||' - '||v_name,
        'quantity',amount,'unit','kg','finish','mill_finish'));
      parts:=parts||jsonb_build_array(jsonb_build_object('profile_id',p_profile,'code',v_code,'kg',amount,'rate',v_rate));
    end loop;
    select coalesce((select (sl->>'discount')::numeric from jsonb_array_elements(s.slabs) sl
      where (sl->>'kg')::numeric<=volume order by (sl->>'kg')::numeric desc limit 1),0) into discount;
    select sum(round((x->>'kg')::numeric*(x->>'rate')::numeric*(1-discount/100),2)) into amount from jsonb_array_elements(parts) x;
    pricing:=jsonb_build_object('slab',a.slab_label,'lines',parts,'quantity_discount',discount,'estimated_subtotal',amount);
    result:=private.create_dealer_order_atomic(d,'normal',null,null,'Standard catalogue request',rows);
    insert into private.fs_dealer_service_requests(company_id,dealer_id,request_id,order_id,payload,pricing)
    values(c,d,p_request,(result->>'id')::uuid,p_payload,pricing);
    return result||jsonb_build_object('pricing',pricing);
  end if;
  raise exception 'Unsupported dealer request' using errcode='22023';
end $$;

create function public.fs_dealer_service_admin(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare
  c uuid:=private.commercial_actor(array['owner','admin','sales_manager']);
  d uuid:=(p_payload->>'dealer')::uuid; k uuid:=(p_payload->>'customer')::uuid;
  p_profile uuid:=(p_payload->>'profile')::uuid; slab jsonb:=p_payload->'slabs';
  p_page int:=least(10000,greatest(1,coalesce((p_payload->>'page')::int,1)));
begin
  if p_command='options' then
    return jsonb_build_object('dealers',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select id,dealer_code,dealer_name from public.dealers where company_id=c and is_active order by dealer_name,id limit 100
    ) x),'[]'::jsonb),'customers',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select id,coalesce(company_name,customer_name) name from public.customers where company_id=c and is_active and deleted_at is null
        and customer_type='dealer' order by name,id limit 100
    ) x),'[]'::jsonb),'profiles',coalesce((select jsonb_agg(to_jsonb(x)) from (
      select id,profile_code,profile_name from public.aluminium_profiles where company_id=c and is_active and deleted_at is null
        and application_category<>'custom' and position(lower(left(coalesce(p_payload->>'search',''),80)) in lower(profile_code||' '||profile_name))>0
      order by profile_code,id limit 100
    ) x),'[]'::jsonb));
  end if;
  if not exists(select 1 from public.dealers where (company_id,id)=(c,d) and is_active) then
    raise exception 'Dealer unavailable' using errcode='P0002';
  end if;
  if p_command='detail' then
    return jsonb_build_object('account',(select jsonb_build_object('customer_id',customer_id,'slab_label',slab_label)
      from private.fs_dealer_service_accounts where (company_id,dealer_id)=(c,d)),
      'rates',coalesce((select jsonb_agg(to_jsonb(x)) from (select p.profile_code,p.profile_name,rr.rate
        from private.fs_dealer_service_rates rr join public.aluminium_profiles p on (p.company_id,p.id)=(rr.company_id,rr.profile_id)
        where (rr.company_id,rr.dealer_id)=(c,d) order by p.profile_code,p.id limit 10 offset (p_page-1)*10) x),'[]'::jsonb),
      'schemes',coalesce((select jsonb_agg(to_jsonb(x)) from (select quarter_start,target,turnover_discount,slabs
        from private.fs_dealer_service_schemes where (company_id,dealer_id)=(c,d) order by quarter_start desc limit 10) x),'[]'::jsonb));
  elsif p_command='account' then
    if private.get_current_user_role() not in ('owner','admin') then raise exception 'Owner or admin access required' using errcode='42501'; end if;
    if not exists(select 1 from public.customers where (company_id,id)=(c,k) and customer_type='dealer' and is_active and deleted_at is null) then
      raise exception 'Select the active dealer customer account' using errcode='22023';
    end if;
    insert into private.fs_dealer_service_accounts(company_id,dealer_id,customer_id,slab_label)
    values(c,d,k,btrim(p_payload->>'slab')) on conflict(company_id,dealer_id) do update
      set customer_id=excluded.customer_id,slab_label=excluded.slab_label;
  elsif p_command='rate' then
    if not exists(select 1 from public.aluminium_profiles where (company_id,id)=(c,p_profile)
      and application_category<>'custom' and is_active and deleted_at is null) then raise exception 'Standard profile unavailable' using errcode='22023'; end if;
    insert into private.fs_dealer_service_rates(company_id,dealer_id,profile_id,rate)
    values(c,d,p_profile,(p_payload->>'rate')::numeric) on conflict(company_id,dealer_id,profile_id) do update set rate=excluded.rate;
  elsif p_command='scheme' then
    if jsonb_typeof(slab) is distinct from 'array' then raise exception 'Enter quantity slabs' using errcode='22023'; end if;
    if exists(select 1 from jsonb_array_elements(slab) l where jsonb_typeof(l->'kg') is distinct from 'number'
      or jsonb_typeof(l->'discount') is distinct from 'number' or (l->>'kg')::numeric<=0
      or (l->>'discount')::numeric not between 0 and 100) or
      (select count(distinct (l->>'kg')::numeric) from jsonb_array_elements(slab) l)<>jsonb_array_length(slab) then
      raise exception 'Enter distinct positive quantity thresholds and percentages from 0 to 100' using errcode='22023';
    end if;
    insert into private.fs_dealer_service_schemes(company_id,dealer_id,quarter_start,target,turnover_discount,slabs)
    values(c,d,(p_payload->>'quarter')::date,(p_payload->>'target')::numeric,(p_payload->>'discount')::numeric,slab)
    on conflict(company_id,dealer_id,quarter_start) do update
      set target=excluded.target,turnover_discount=excluded.turnover_discount,slabs=excluded.slabs;
  else raise exception 'Unsupported dealer administration' using errcode='22023';
  end if;
  perform private.fs_service_audit(c,'dealer_'||p_command||'_recorded','dealer',d,
    jsonb_build_object('customer_id',k,'profile_id',p_profile,'quarter',p_payload->>'quarter'));
  return jsonb_build_object('id',d);
end $$;

create table private.fs_compliance_obligations (
  company_id uuid not null references public.companies(id),
  id uuid not null default gen_random_uuid(),
  title text not null check(length(btrim(title)) between 1 and 160),
  owner_id uuid not null,
  lead_days integer not null default 60 check(lead_days between 1 and 365),
  primary key(company_id,id),
  foreign key(company_id,owner_id) references public.app_users(company_id,id)
);
create table private.fs_compliance_versions (
  company_id uuid not null,
  obligation_id uuid not null,
  version integer not null,
  reference text not null check(length(btrim(reference)) between 1 and 120),
  expires_on date not null check(isfinite(expires_on)),
  path text not null unique,
  recorded_by uuid not null,
  recorded_at timestamptz not null default now(),
  primary key(company_id,obligation_id,version),
  foreign key(company_id,obligation_id) references private.fs_compliance_obligations(company_id,id),
  foreign key(company_id,recorded_by) references public.app_users(company_id,id)
);
create table private.fs_compliance_reminders (
  company_id uuid not null,
  obligation_id uuid not null,
  version integer not null,
  days integer not null,
  sent_at timestamptz not null default now(),
  primary key(company_id,obligation_id,version,days),
  foreign key(company_id,obligation_id,version) references private.fs_compliance_versions(company_id,obligation_id,version)
);

create function public.fs_compliance_vault(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
declare c uuid:=private.get_current_user_company_id();
  can_manage boolean:=coalesce(private.get_current_user_role() in ('owner','admin','quality'),false);
  p_id uuid:=(p_payload->>'id')::uuid; p_owner uuid:=(p_payload->>'owner')::uuid;
  p_page int:=coalesce((p_payload->>'page')::int,1); p_version int:=(p_payload->>'version')::int;
  v_rows jsonb; f private.fs_compliance_versions;
begin
  if c is null or auth.uid() is null or private.get_current_user_dealer_id() is not null
    or private.get_current_user_role() in ('dealer_admin','dealer_staff') then
    raise exception 'Staff access required' using errcode='42501';
  end if;
  if p_page not between 1 and 10000 then raise exception 'Invalid page' using errcode='22023'; end if;
  if p_command='list' then
    select coalesce(jsonb_agg(to_jsonb(x) order by x.expires_on,x.id),'[]'::jsonb) into v_rows from (
      select o.id,o.title,o.owner_id,u.full_name owner_name,o.lead_days,v.expires_on,v.reference,v.version,
        v.expires_on-private.ist_today() days_remaining,
        (select min(days) from private.fs_compliance_reminders r
         where (r.company_id,r.obligation_id,r.version)=(c,o.id,v.version)) last_reminder
      from private.fs_compliance_obligations o
      join public.app_users u on (u.company_id,u.id)=(o.company_id,o.owner_id)
      cross join lateral (select * from private.fs_compliance_versions v0
        where (v0.company_id,v0.obligation_id)=(c,o.id) order by v0.version desc limit 1) v
      where o.company_id=c and (p_id is null or p_id=o.id) and (can_manage or o.owner_id=auth.uid())
        and position(lower(left(coalesce(p_payload->>'search',''),80)) in lower(o.title||' '||v.reference))>0
      order by v.expires_on,o.id limit 10 offset (p_page-1)*10
    ) x;
    return jsonb_build_object('rows',v_rows);
  elsif p_command='owners' then
    if not can_manage then raise exception 'Compliance management access required' using errcode='42501'; end if;
    return coalesce((select jsonb_agg(to_jsonb(x)) from (
      select id,full_name from public.app_users where company_id=c and is_active and dealer_id is null
      order by full_name,id limit 200
    ) x),'[]'::jsonb);
  elsif p_command='history' then
    if not exists(select 1 from private.fs_compliance_obligations o where (o.company_id,o.id)=(c,p_id)
      and (can_manage or o.owner_id=auth.uid())) then raise exception 'Obligation unavailable' using errcode='P0002'; end if;
    return coalesce((select jsonb_agg(to_jsonb(x) order by x.version desc) from (
      select v.version,v.reference,v.expires_on,v.recorded_at,u.full_name recorded_by from private.fs_compliance_versions v
      join public.app_users u on (u.company_id,u.id)=(v.company_id,v.recorded_by)
      where (v.company_id,v.obligation_id)=(c,p_id) order by v.version desc limit 10 offset (p_page-1)*10
    ) x),'[]'::jsonb);
  elsif p_command='download' then
    if not exists(select 1 from private.fs_compliance_obligations o where (o.company_id,o.id)=(c,p_id)
      and (can_manage or o.owner_id=auth.uid())) then raise exception 'Obligation unavailable' using errcode='P0002'; end if;
    select * into f from private.fs_compliance_versions where (company_id,obligation_id,version)=(c,p_id,p_version);
    if not found then raise exception 'Certificate unavailable' using errcode='P0002'; end if;
    return jsonb_build_object('path',f.path,'label',f.reference);
  elsif p_command in ('prepare','save') then
    if not can_manage then raise exception 'Compliance management access required' using errcode='42501'; end if;
    if p_id is null or not exists(select 1 from public.app_users where (company_id,id)=(c,p_owner) and is_active and dealer_id is null) then
      raise exception 'Choose an active staff owner' using errcode='22023';
    end if;
    if p_command='prepare' then return jsonb_build_object('company',c,'scope',p_id); end if;
    if not private.fs_service_file_exists(c,p_payload->>'path','compliance/'||p_id) then
      raise exception 'Upload the obligation certificate' using errcode='22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(c::text||':'||p_id::text,0));
    select * into f from private.fs_compliance_versions where (company_id,obligation_id)=(c,p_id) order by version desc limit 1;
    if f.path=p_payload->>'path' then return jsonb_build_object('id',p_id); end if;
    if coalesce(f.version,0) is distinct from p_version then
      raise exception 'Reload the current certificate before recording a new version' using errcode='22023';
    end if;
    insert into private.fs_compliance_obligations(company_id,id,title,owner_id,lead_days)
    values(c,p_id,btrim(p_payload->>'title'),p_owner,(p_payload->>'lead_days')::int)
    on conflict(company_id,id) do update set title=excluded.title,owner_id=excluded.owner_id,lead_days=excluded.lead_days;
    insert into private.fs_compliance_versions(company_id,obligation_id,version,reference,expires_on,path,recorded_by)
    values(c,p_id,coalesce(f.version,0)+1,btrim(p_payload->>'reference'),(p_payload->>'expires_on')::date,p_payload->>'path',auth.uid());
    perform private.fs_service_audit(c,'compliance_certificate_recorded','compliance_obligation',p_id,
      jsonb_build_object('version',coalesce(f.version,0)+1,'expires_on',p_payload->>'expires_on','owner',p_owner));
    return jsonb_build_object('id',p_id);
  end if;
  raise exception 'Unsupported compliance request' using errcode='22023';
end $$;

create function private.fs_compliance_send_reminders(c uuid,p_today date) returns int
language sql volatile set search_path=pg_catalog as $$
  with due as (
    select o.company_id,o.id,v.version,o.title,v.expires_on,
      case when u.is_active and u.dealer_id is null then u.id
      else (select a.id from public.app_users a where a.company_id=c and a.is_active and a.dealer_id is null
        and a.role in ('owner','admin') order by (a.role='owner') desc,a.id limit 1) end recipient,
      (select min(t) from unnest(array[o.lead_days,60,30,7,0]) t where v.expires_on-p_today<=t) days
    from private.fs_compliance_obligations o join public.app_users u on (u.company_id,u.id)=(o.company_id,o.owner_id)
    cross join lateral (select * from private.fs_compliance_versions v where (v.company_id,v.obligation_id)=(c,o.id)
      order by v.version desc limit 1) v
    where o.company_id=c
  ), reserved as (
    insert into private.fs_compliance_reminders(company_id,obligation_id,version,days)
    select company_id,id,version,days from due d where days is not null and recipient is not null
      and not exists(select 1 from private.fs_compliance_reminders r
        where (r.company_id,r.obligation_id,r.version)=(c,d.id,d.version) and r.days<=d.days)
    on conflict do nothing returning *
  ), sent as (
    insert into public.notifications(company_id,recipient_user_id,notification_type,severity,title,body,related_entity_type,related_entity_id,action_link)
    select c,d.recipient,'compliance_renewal',case when r.days<=7 then 'warning' else 'info' end,'Renew '||d.title,
      'Certificate expiry: '||to_char(d.expires_on,'YYYY-MM-DD'),'compliance_obligation',d.id,'/compliance/renewals?id='||d.id
    from reserved r join due d on (d.id,d.version)=(r.obligation_id,r.version) returning id
  ) select count(*)::int from sent;
$$;

alter function private.ap_job_registry() rename to ap_job_registry_before_compliance_vault;
create function private.ap_job_registry() returns table(job_key text,schedule text,label text,description text)
language sql immutable set search_path=pg_catalog as $$
  select * from private.ap_job_registry_before_compliance_vault()
  union all select 'compliance.renewals','nightly','Check compliance renewals','Remind the accountable owner before a certificate expires.';
$$;
alter function private.ap_job_execute(uuid,text,uuid) rename to ap_job_execute_before_compliance_vault;
create function private.ap_job_execute(p_company uuid,p_job text,p_run uuid) returns jsonb
language plpgsql security definer set search_path=pg_catalog as $$
begin
  if p_job='compliance.renewals' then
    return jsonb_build_object('examined',1,'proposals',0,'alerts',private.fs_compliance_send_reminders(p_company,private.ist_today()));
  end if;
  return private.ap_job_execute_before_compliance_vault(p_company,p_job,p_run);
end $$;

alter table private.fs_dealer_service_accounts enable row level security;
alter table private.fs_dealer_service_rates enable row level security;
alter table private.fs_dealer_service_schemes enable row level security;
alter table private.fs_dealer_service_favourites enable row level security;
alter table private.fs_dealer_service_requests enable row level security;
alter table private.fs_compliance_obligations enable row level security;
alter table private.fs_compliance_versions enable row level security;
alter table private.fs_compliance_reminders enable row level security;
revoke all on private.fs_dealer_service_accounts,private.fs_dealer_service_rates,private.fs_dealer_service_schemes,
  private.fs_dealer_service_favourites,private.fs_dealer_service_requests,private.fs_compliance_obligations,
  private.fs_compliance_versions,private.fs_compliance_reminders from public,anon,authenticated,service_role;
revoke all on function private.fs_dealer_service_stock(uuid,uuid,uuid),private.fs_compliance_send_reminders(uuid,date),
  private.ap_job_registry(),private.ap_job_execute(uuid,text,uuid),private.ap_job_registry_before_compliance_vault(),
  private.ap_job_execute_before_compliance_vault(uuid,text,uuid) from public,anon,authenticated,service_role;
revoke all on function public.fs_dealer_service(text,jsonb),public.fs_dealer_service_admin(text,jsonb),
  public.fs_compliance_vault(text,jsonb) from public,anon;
grant execute on function public.fs_dealer_service(text,jsonb),public.fs_dealer_service_admin(text,jsonb),
  public.fs_compliance_vault(text,jsonb) to authenticated;

create function private.fs_run_nightly_compliance_vault() returns void
language plpgsql set search_path=pg_catalog as $$
declare c uuid;
begin
  for c in select id from public.companies order by id loop
    perform private.ap_job_once(c,'compliance.renewals',private.ap_job_window('nightly',now()),'cron',null);
  end loop;
end $$;
revoke all on function private.fs_run_nightly_compliance_vault() from public,anon,authenticated,service_role;
do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    if exists(select 1 from cron.job where jobname='autopilot-nightly' and database=current_database()
      and active and command like '%private.ap_jobs_run%nightly%') then return; end if;
    execute $sql$select cron.schedule('fs-compliance-renewals','0 19 * * *','select private.fs_run_nightly_compliance_vault()')$sql$;
  end if;
end $$;

commit;
