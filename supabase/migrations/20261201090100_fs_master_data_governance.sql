-- FS-81. Keep retired and historical records, and review changes to live master values.
begin;
set local lock_timeout = '5s';

create table private.fs_master_change_reviews (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete restrict,
  master_id uuid not null,
  field text not null check (field in ('gst_number', 'section_weight_kg_per_m', 'allowed_alloys', 'credit_limit')),
  previous_value jsonb not null,
  proposed_value jsonb not null,
  reason text not null check (length(reason) between 8 and 500),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  requested_by uuid not null references auth.users(id) on delete restrict,
  requested_at timestamptz not null default now(),
  reviewed_by uuid references auth.users(id) on delete restrict,
  reviewed_at timestamptz,
  approval_transaction xid8,
  check (reviewed_by is distinct from requested_by),
  check (previous_value <> proposed_value)
);
alter table private.fs_master_change_reviews enable row level security;
revoke all on private.fs_master_change_reviews from public, anon, authenticated;
create unique index fs_master_pending_field on private.fs_master_change_reviews(company_id, master_id, field) where status = 'pending';
create index fs_master_review_queue on private.fs_master_change_reviews(company_id, requested_at desc, id);

create function private.fs_master_gst(p_value text)
returns text language sql immutable strict set search_path = pg_catalog
as $$ select nullif(upper(regexp_replace(p_value, '[[:space:]]', '', 'g')), '') $$;

create function private.fs_master_phone(p_value text)
returns text language sql immutable strict set search_path = pg_catalog
as $$
  select case when digits ~ '^((0091|91|0)?[6-9][0-9]{9})$' then right(digits, 10) end
  from (select regexp_replace(p_value, '[^0-9]', '', 'g') as digits) clean
$$;

create function private.fs_master_name(p_value text)
returns text language sql immutable strict set search_path = pg_catalog
as $$ select nullif(lower(regexp_replace(p_value, '[^[:alnum:]]', '', 'g')), '') $$;

create index fs_customer_master_gst_idx on public.customers(company_id, private.fs_master_gst(gst_number)) where is_active and deleted_at is null;
create index fs_customer_master_phone_idx on public.customers(company_id, private.fs_master_phone(phone)) where is_active and deleted_at is null;
create index fs_customer_master_name_idx on public.customers(company_id, private.fs_master_name(customer_name)) where is_active and deleted_at is null;
create index fs_profile_master_code_idx on public.aluminium_profiles(company_id, lower(btrim(profile_code))) where is_active and deleted_at is null;

create function private.fs_master_duplicate_customer(p_company uuid, p_id uuid, p_name text, p_gst text, p_phone text,
  p_check_gst boolean, p_check_contact boolean)
returns boolean language sql stable set search_path = pg_catalog as $$
  select exists (
    select 1 from public.customers c
    where c.company_id = p_company and c.id is distinct from p_id and c.is_active and c.deleted_at is null
      and (
        (p_check_gst and private.fs_master_gst(c.gst_number) = private.fs_master_gst(p_gst))
        or (p_check_contact and private.fs_master_name(c.customer_name) = private.fs_master_name(p_name) and (
          private.fs_master_phone(c.phone) = private.fs_master_phone(p_phone)
          or (private.fs_master_gst(c.gst_number) is null and private.fs_master_gst(p_gst) is null
              and (private.fs_master_phone(c.phone) is null or private.fs_master_phone(p_phone) is null))
        ))
      )
  )
$$;

create function private.fs_guard_master_governance() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare
  changed_field text;
  before_row jsonb;
  after_row jsonb;
  starting_active boolean;
begin
  if tg_table_name = 'customers' then
    if new.is_active and new.deleted_at is null
      and (tg_op = 'INSERT' or row(new.customer_name,new.gst_number,new.phone,new.is_active,new.deleted_at)
          is distinct from row(old.customer_name,old.gst_number,old.phone,old.is_active,old.deleted_at)) then
      starting_active := tg_op = 'INSERT' or not old.is_active or old.deleted_at is not null;
      perform pg_advisory_xact_lock(hashtextextended('master:customers:' || new.company_id::text, 0));
      if private.fs_master_duplicate_customer(new.company_id,new.id,new.customer_name,new.gst_number,new.phone,
          starting_active or private.fs_master_gst(new.gst_number) is distinct from private.fs_master_gst(old.gst_number),
          starting_active or row(private.fs_master_name(new.customer_name),private.fs_master_phone(new.phone))
            is distinct from row(private.fs_master_name(old.customer_name),private.fs_master_phone(old.phone))) then
        raise exception 'A matching customer is already active. Review the existing identity in Master data.' using errcode = '23505';
      end if;
    end if;
  elsif tg_table_name = 'aluminium_profiles' then
    if new.is_active and new.deleted_at is null
      and (tg_op = 'INSERT' or row(new.profile_code,new.is_active,new.deleted_at)
          is distinct from row(old.profile_code,old.is_active,old.deleted_at)) then
      perform pg_advisory_xact_lock(hashtextextended('master:profiles:' || new.company_id::text, 0));
      if exists(select 1 from public.aluminium_profiles p where p.company_id = new.company_id
        and p.id <> new.id and p.is_active and p.deleted_at is null
        and lower(btrim(p.profile_code)) = lower(btrim(new.profile_code))) then
        raise exception 'This profile code is already active. Review the existing profile and its section weight.' using errcode = '23505';
      end if;
    end if;
  end if;

  if tg_table_name = 'dies' then
    if new.deleted_at is null and (tg_op = 'INSERT' or row(new.company_id,new.profile_id)
        is distinct from row(old.company_id,old.profile_id))
        and not exists(select 1 from public.aluminium_profiles p where p.id = new.profile_id
          and p.company_id = new.company_id and p.is_active and p.deleted_at is null) then
      raise exception 'Choose an active profile from this company for the die.' using errcode = '23514';
    end if;
    return new;
  end if;

  if tg_op = 'INSERT' or auth.uid() is null then return new; end if;
  before_row := to_jsonb(old);
  after_row := to_jsonb(new);
  foreach changed_field in array case tg_table_name
    when 'customers' then array['gst_number'] else array['section_weight_kg_per_m','allowed_alloys'] end
  loop
    if (before_row -> changed_field) is distinct from (after_row -> changed_field) and not exists (
      select 1 from private.fs_master_change_reviews r
      where r.company_id = old.company_id and r.master_id = old.id and r.field = changed_field
        and r.status = 'approved' and r.reviewed_by = auth.uid()
        and r.approval_transaction = pg_current_xact_id()
        and r.previous_value = before_row -> changed_field and r.proposed_value = after_row -> changed_field
    ) and not (
      changed_field = 'section_weight_kg_per_m' and exists (
        select 1 from private.profile_spec_change_authorizations a
        where a.transaction_id = txid_current() and a.profile_id = old.id and a.actor_id = auth.uid()
      )
    ) then
      raise exception 'Request an approved change for % in Master data.', replace(changed_field, '_', ' ') using errcode = '42501';
    end if;
  end loop;
  return new;
end
$$;
revoke all on function private.fs_master_gst(text), private.fs_master_phone(text), private.fs_master_name(text),
  private.fs_master_duplicate_customer(uuid,uuid,text,text,text,boolean,boolean), private.fs_guard_master_governance()
  from public, anon, authenticated;
-- Expression indexes are maintained under the calling role during direct writes.
grant execute on function private.fs_master_gst(text), private.fs_master_phone(text), private.fs_master_name(text)
  to authenticated, service_role;

create trigger zz_fs_customer_master_governance before insert or update of customer_name, gst_number, phone, is_active, deleted_at
on public.customers for each row execute function private.fs_guard_master_governance();
create trigger zz_fs_profile_master_governance before insert or update of profile_code, section_weight_kg_per_m, allowed_alloys, is_active, deleted_at
on public.aluminium_profiles for each row execute function private.fs_guard_master_governance();
create trigger fs_die_master_governance before insert or update of company_id, profile_id
on public.dies for each row execute function private.fs_guard_master_governance();

create function public.fs_master_duplicate_candidates(p_entity text, p_search text, p_page integer)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.get_current_user_company_id(); result jsonb;
begin
  if c is null or private.get_current_user_dealer_id() is not null
      or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then
    raise exception 'Only active owners and administrators can compare masters' using errcode = '42501';
  end if;
  if p_entity is null or p_entity not in ('customers','aluminium_profiles') or p_page is null or p_page not between 1 and 10000
      or p_search is null or length(p_search) > 80 then
    raise exception 'Invalid master comparison filter' using errcode = '22023';
  end if;
  with masters as materialized (
    select id, customer_name as name, private.fs_master_name(customer_name) as name_key,
      private.fs_master_gst(gst_number) as govt_key, private.fs_master_phone(phone) as phone_key,
      null::text as code_key, null::numeric as section_weight
    from public.customers where p_entity = 'customers' and company_id = c and is_active and deleted_at is null
    union all
    select id, profile_name, private.fs_master_name(profile_name), null, null, lower(btrim(profile_code)), section_weight_kg_per_m
    from public.aluminium_profiles where p_entity = 'aluminium_profiles' and company_id = c and is_active and deleted_at is null
  ), candidates as (
    select a.id as source_id, b.id as target_id, a.name as source_name, b.name as target_name,
      case when a.govt_key = b.govt_key then 'Matching GSTIN'
           when a.phone_key = b.phone_key then 'Matching phone'
           when a.code_key = b.code_key then 'Matching profile code'
           when a.section_weight = b.section_weight then 'Similar name and matching section weight'
           else 'Similar name' end as match_basis
    from masters a join masters b on a.id < b.id and (
      a.govt_key = b.govt_key or a.phone_key = b.phone_key or a.code_key = b.code_key
      or a.name_key = b.name_key or (
        least(length(a.name_key),length(b.name_key)) >= 6
        and (starts_with(a.name_key,b.name_key) or starts_with(b.name_key,a.name_key))
      )
    )
    where position(lower(btrim(p_search)) in lower(a.name || ' ' || b.name)) > 0
    order by a.name,a.id,b.id limit 11 offset (p_page - 1) * 10
  )
  select jsonb_build_object('kind','duplicates','items',coalesce(
    (select jsonb_agg(x order by x.source_name,x.source_id,x.target_id) from (select * from candidates limit 10) x),'[]'),
    'has_more', (select count(*) > 10 from candidates)) into result;
  return result;
end
$$;

create function public.fs_master_data_health(p_entity text, p_search text, p_page integer, p_incomplete boolean)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare c uuid := private.get_current_user_company_id(); result jsonb;
begin
  if c is null or private.get_current_user_dealer_id() is not null
      or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then
    raise exception 'Only active owners and administrators can inspect master data' using errcode = '42501';
  end if;
  if p_entity is null or p_entity not in ('customers','vendors','aluminium_profiles','dies')
      or p_page is null or p_page not between 1 and 10000 or p_incomplete is null
      or p_search is null or length(p_search) > 80 then
    raise exception 'Invalid master data filter' using errcode = '22023';
  end if;
  with source as (
    select x.id, x.customer_name as label, null::text as reference, 4 as required,
      array[case when nullif(btrim(x.customer_name),'') is null then 'Customer name' end,
            case when nullif(btrim(x.phone),'') is null and nullif(btrim(x.email),'') is null then 'Phone or email' end,
            case when nullif(btrim(x.state),'') is null then 'State' end,
            case when x.gst_registration = 'registered' and private.fs_master_gst(x.gst_number) is null then 'GSTIN' end] as missing
    from public.customers x where p_entity = 'customers' and x.company_id = c and x.is_active and x.deleted_at is null
    union all
    select x.id,x.vendor_name,null,3,array[case when nullif(btrim(x.vendor_name),'') is null then 'Vendor name' end,
      case when nullif(btrim(x.phone),'') is null and nullif(btrim(x.email),'') is null then 'Phone or email' end,
      case when nullif(btrim(x.state),'') is null then 'State' end]
    from public.vendors x where p_entity = 'vendors' and x.company_id = c and x.is_active
    union all
    select x.id,x.profile_name,x.profile_code,4,array[case when nullif(btrim(x.profile_name),'') is null then 'Profile name' end,
      case when nullif(btrim(x.profile_code),'') is null then 'Profile code' end,
      case when coalesce(x.section_weight_kg_per_m,0) <= 0 then 'Section weight' end,
      case when x.alloy_id is null and nullif(btrim(x.alloy),'') is null then 'Alloy' end]
    from public.aluminium_profiles x where p_entity = 'aluminium_profiles'
      and x.company_id = c and x.is_active and x.deleted_at is null
    union all
    select x.id,x.die_number,x.die_code,3,array[case when nullif(btrim(x.die_number),'') is null then 'Die number' end,
      case when p.id is null then 'Active profile' end,
      case when coalesce(nullif(btrim(x.rack_location),''),nullif(btrim(x.storage_bin),'')) is null then 'Storage location' end]
    from public.dies x left join public.aluminium_profiles p
      on (p.company_id,p.id) = (x.company_id,x.profile_id) and p.is_active and p.deleted_at is null
    where p_entity = 'dies' and x.company_id = c and x.deleted_at is null
      and x.die_status not in ('retired','scrapped','inactive','dead')
  ), rated as materialized (
    select id,label,reference, array_remove(missing,null) as missing,
      round(100.0 * (required - cardinality(array_remove(missing,null))) / required)::integer as completeness
    from source where position(lower(btrim(p_search)) in lower(coalesce(label,'') || ' ' || coalesce(reference,'') || ' ' || id::text)) > 0
  ), filtered as (
    select * from rated where not p_incomplete or completeness < 100
  ), items as (
    select * from filtered order by completeness,label,id limit 10 offset (p_page - 1) * 10
  )
  select jsonb_build_object('items',coalesce((select jsonb_agg(x order by x.completeness,x.label,x.id) from items x),'[]'),
    'total',(select count(*) from filtered),'active',(select count(*) from rated),
    'incomplete',(select count(*) from rated where completeness < 100)) into result;
  return result;
end
$$;

create function private.fs_credit_limit_snapshot(p_company uuid, p_customer uuid)
returns jsonb language sql stable set search_path = pg_catalog as $$
  select coalesce((
    select jsonb_build_object('record_id',id,'credit_limit',credit_limit,'credit_days',credit_days,'grace_days',grace_days)
    from public.customer_credit_limits where company_id=p_company and customer_id=p_customer and status='active'
  ),'null'::jsonb)
$$;
revoke all on function private.fs_credit_limit_snapshot(uuid,uuid) from public, anon, authenticated;

alter function public.ap_credit(text,jsonb) set schema private;
alter function private.ap_credit(text,jsonb) rename to fs_apply_credit_command;
revoke all on function private.fs_apply_credit_command(text,jsonb) from public, anon, authenticated, service_role;

create function public.ap_credit(p_command text,p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog as $$
declare
  c record;
  customer uuid;
  note text;
  previous_terms jsonb;
  next_terms jsonb := 'null';
  request_id uuid;
begin
  if p_command is null or p_command not in ('set_limit','remove_limit') then
    return private.fs_apply_credit_command(p_command,p_payload);
  end if;
  select * into c from private.ap_ctx(private.ap3_accounts_roles());
  perform private.ap_keys(p_payload,array['customer_id','credit_limit','credit_days','grace_days','reason']);
  customer := private.ap_uuid(p_payload,'customer_id');
  perform 1 from public.customers where company_id=c.company_id and id=customer and is_active and deleted_at is null for update;
  if not found then raise exception 'Active customer not found' using errcode='22023'; end if;
  note := private.ap_text(p_payload ->> 'reason','Reason',8,300);
  previous_terms := private.fs_credit_limit_snapshot(c.company_id,customer);
  if p_command = 'set_limit' then
    next_terms := jsonb_build_object(
      'credit_limit',round(private.ap2_num(p_payload,'credit_limit','Credit limit',0,99999999999.99),2),
      'credit_days',private.ap2_num(p_payload,'credit_days','Credit days',0,365,false)::integer,
      'grace_days',coalesce(private.ap2_num(p_payload,'grace_days','Grace days',0,180,false),0)::integer);
  end if;
  if (previous_terms = 'null'::jsonb and next_terms = 'null'::jsonb)
      or (jsonb_typeof(previous_terms) = 'object' and previous_terms - 'record_id' = next_terms) then
    raise exception 'The requested credit terms are already current' using errcode='22023';
  end if;
  insert into private.fs_master_change_reviews(company_id,master_id,field,previous_value,proposed_value,reason,requested_by)
    values(c.company_id,customer,'credit_limit',previous_terms,next_terms,note,c.actor_id) returning id into request_id;
  return jsonb_build_object('customer_id',customer,'review_id',request_id,'status','pending',
    'exposure',private.ap3_exposure(c.company_id,customer,0,null));
end
$$;
revoke all on function public.ap_credit(text,jsonb) from public, anon;
grant execute on function public.ap_credit(text,jsonb) to authenticated;

create function public.fs_master_change_review(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  company uuid := private.get_current_user_company_id();
  actor uuid := auth.uid();
  review private.fs_master_change_reviews;
  record_id uuid;
  field_name text;
  record_table text;
  previous_value jsonb;
  next_value jsonb;
  note text;
  locked_master uuid;
  result jsonb;
  review_page integer;
begin
  if actor is null or company is null or private.get_current_user_dealer_id() is not null
      or coalesce(private.get_current_user_role(),'') not in ('owner','admin') then
    raise exception 'Only active owners and administrators can review master changes' using errcode = '42501';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object' then raise exception 'Invalid review payload' using errcode = '22023'; end if;
  if p_command = 'list' then
    review_page := coalesce((p_payload ->> 'page')::integer,1);
    if review_page not between 1 and 10000 then raise exception 'Invalid review page' using errcode = '22023'; end if;
    select coalesce(jsonb_agg(to_jsonb(x) order by (x.status <> 'pending'),x.requested_at desc,x.id),'[]') into result
    from (
      select r.id,r.master_id,r.field,r.previous_value,r.proposed_value,r.reason,r.status,r.requested_by,r.reviewed_by,
        r.requested_at,r.reviewed_at,coalesce(c.customer_name,p.profile_name,r.master_id::text) as master_name
      from private.fs_master_change_reviews r
      left join public.customers c on r.field in ('gst_number','credit_limit') and (c.company_id,c.id) = (r.company_id,r.master_id)
      left join public.aluminium_profiles p on r.field in ('section_weight_kg_per_m','allowed_alloys') and (p.company_id,p.id) = (r.company_id,r.master_id)
      where r.company_id = company order by (r.status <> 'pending'),r.requested_at desc,r.id limit 10 offset (review_page - 1) * 10
    ) x;
    return jsonb_build_object('items',result);
  end if;
  if p_command in ('approve','reject') then
    select * into review from private.fs_master_change_reviews
    where company_id = company and id = (p_payload ->> 'id')::uuid for update;
    if not found then raise exception 'Review record not found' using errcode = '22023'; end if;
    if review.requested_by = actor then raise exception 'A different administrator must review this change' using errcode = '42501'; end if;
    if review.status <> 'pending' then
      if (p_command = 'approve' and review.status = 'approved') or (p_command = 'reject' and review.status = 'rejected') then
        return jsonb_build_object('id',review.id,'status',review.status);
      end if;
      raise exception 'This request already has a different decision' using errcode = '23514';
    end if;
    if p_command = 'reject' then
      update private.fs_master_change_reviews set status = 'rejected', reviewed_by = actor, reviewed_at = clock_timestamp() where id = review.id;
      return jsonb_build_object('id',review.id,'status','rejected');
    end if;
    record_id := review.master_id;
    field_name := review.field;
    next_value := review.proposed_value;
  elsif p_command = 'request' then
    record_id := (p_payload ->> 'master_id')::uuid;
    field_name := p_payload ->> 'field';
    next_value := p_payload -> 'value';
    note := btrim(p_payload ->> 'reason');
    if note is null or length(note) not between 10 and 500 then
      raise exception 'Enter a reason of 10 to 500 characters' using errcode = '22023';
    end if;
  else
    raise exception 'Unknown master review command' using errcode = '22023';
  end if;
  case field_name
    when 'gst_number' then
      record_table := 'customers';
      if jsonb_typeof(next_value) = 'string' and private.fs_master_gst(next_value #>> '{}') ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][A-Z0-9]Z[A-Z0-9]$' then
        next_value := to_jsonb(private.fs_master_gst(next_value #>> '{}'));
      elsif next_value is distinct from 'null'::jsonb then
        raise exception 'Enter a valid GSTIN or clear the registration number' using errcode = '22023';
      end if;
    when 'section_weight_kg_per_m' then
      record_table := 'aluminium_profiles';
      if jsonb_typeof(next_value) is distinct from 'number' or (next_value #>> '{}')::numeric not between 0.0001 and 10000 then
        raise exception 'Enter a section weight from 0.0001 to 10000 kg/m' using errcode = '22023';
      end if;
      if (next_value #>> '{}')::numeric <> round((next_value #>> '{}')::numeric,4) then
        raise exception 'Use at most four decimal places for section weight' using errcode = '22023';
      end if;
    when 'allowed_alloys' then
      record_table := 'aluminium_profiles';
      if jsonb_typeof(next_value) is distinct from 'array' then raise exception 'Enter the list of allowed alloys' using errcode = '22023'; end if;
      if jsonb_array_length(next_value) > 30 or exists (
        select 1 from jsonb_array_elements(next_value) a where jsonb_typeof(a) <> 'string' or (a #>> '{}') !~ '^[A-Z0-9 -]{2,20}$'
      ) then raise exception 'Invalid allowed alloys' using errcode = '22023'; end if;
    when 'credit_limit' then
      if p_command = 'request' then raise exception 'Request changes in the customer credit panel' using errcode='22023'; end if;
      record_table := 'customers';
    else
      raise exception 'Unknown governed master field' using errcode = '22023';
  end case;
  if field_name = 'credit_limit' then
    select id into locked_master from public.customers where company_id = company and id = record_id and is_active and deleted_at is null for update;
    previous_value := private.fs_credit_limit_snapshot(company,record_id);
  else
    execute format('select id, coalesce(to_jsonb(%I), ''null''::jsonb) from public.%I
      where company_id = $1 and id = $2 and is_active and deleted_at is null for update',field_name,record_table)
      into locked_master,previous_value using company,record_id;
  end if;
  if locked_master is null then raise exception 'Active master record not found' using errcode = '22023'; end if;
  if p_command = 'request' then
    if previous_value = next_value then raise exception 'The requested value is already current' using errcode = '22023'; end if;
    insert into private.fs_master_change_reviews(company_id,master_id,field,previous_value,proposed_value,reason,requested_by)
    values(company,record_id,field_name,previous_value,next_value,note,actor) returning * into review;
    return jsonb_build_object('id',review.id,'status','pending');
  end if;

  if previous_value is distinct from review.previous_value then
    raise exception 'The master value changed after this request. Reject it and request a fresh review.' using errcode = '40001';
  end if;
  update private.fs_master_change_reviews set status = 'approved', reviewed_by = actor, reviewed_at = clock_timestamp(),
    approval_transaction = pg_current_xact_id() where id = review.id;
  case field_name
    when 'gst_number' then
      update public.customers set gst_number = next_value #>> '{}',
        gst_registration = case when next_value = 'null'::jsonb then 'unregistered' else 'registered' end
        where company_id = company and id = record_id;
    when 'section_weight_kg_per_m' then
      perform private.approve_profile_spec_change(record_id,jsonb_build_object(field_name,next_value),review.reason);
    when 'allowed_alloys' then
      update public.aluminium_profiles set allowed_alloys = array(select jsonb_array_elements_text(next_value)) where company_id = company and id = record_id;
    when 'credit_limit' then
      perform private.fs_apply_credit_command(case when next_value = 'null'::jsonb then 'remove_limit' else 'set_limit' end,
        jsonb_build_object('customer_id',record_id,'reason',review.reason)
        || case when next_value = 'null'::jsonb then '{}'::jsonb else next_value end);
  end case;
  return jsonb_build_object('id',review.id,'status','approved');
end
$$;

revoke all on function public.fs_master_data_health(text,text,integer,boolean), public.fs_master_duplicate_candidates(text,text,integer),
  public.fs_master_change_review(text,jsonb) from public, anon;
grant execute on function public.fs_master_data_health(text,text,integer,boolean), public.fs_master_duplicate_candidates(text,text,integer),
  public.fs_master_change_review(text,jsonb) to authenticated;

-- The steward has already checked the independent reviewer and the source revision.
do $steward$
declare
  definition text := pg_get_functiondef('private.coordination_apply(uuid,uuid,uuid,jsonb,jsonb)'::regprocedure);
  update_weight constant text := 'update public.aluminium_profiles set section_weight_kg_per_m=cr.proposed_weight,updated_at=now() where company_id=p_company and id=cr.profile_id;';
begin
  if strpos(definition, update_weight) = 0 then raise exception 'Review the installed steward correction procedure'; end if;
  execute replace(definition, update_weight,
    'insert into private.profile_spec_change_authorizations(transaction_id,profile_id,actor_id)
       values(txid_current(),cr.profile_id,p_actor) on conflict do nothing;' || E'\n        ' || update_weight ||
    E'\n        delete from private.profile_spec_change_authorizations where transaction_id=txid_current() and profile_id=cr.profile_id and actor_id=p_actor;');
end
$steward$;

commit;
