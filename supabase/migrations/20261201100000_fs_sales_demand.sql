begin;

create unique index if not exists opportunities_company_id_key on public.opportunities(company_id, id);
alter table public.quotes add column if not exists opportunity_id uuid;
alter table public.quotes add constraint quotes_company_opportunity_fk
  foreign key (company_id, opportunity_id) references public.opportunities(company_id, id);
create index quotes_opportunity_idx on public.quotes(company_id, opportunity_id) where opportunity_id is not null;

alter table public.opportunities add column if not exists source_enquiry_id uuid references public.quote_enquiries(id);
create unique index opportunities_source_enquiry_idx on public.opportunities(company_id, source_enquiry_id);

create table public.sales_metal_references (
  company_id uuid primary key references public.companies(id),
  source_name text not null check (length(btrim(source_name)) between 3 and 80),
  updated_by uuid not null references public.app_users(id),
  updated_at timestamptz not null default clock_timestamp()
);
create table public.quote_metal_terms (
  company_id uuid not null references public.companies(id),
  quote_id uuid not null,
  revision_number integer not null check (revision_number > 0),
  source_name text not null,
  rate_id uuid not null references public.costing_rates(id),
  base_rate_per_kg numeric(14,4) not null check (base_rate_per_kg > 0),
  rate_date date not null,
  primary key (company_id, quote_id, revision_number),
  foreign key (company_id, quote_id) references public.quotes(company_id, id)
);
create index quote_metal_terms_rate_idx on public.quote_metal_terms(rate_id);

alter table public.sales_metal_references enable row level security;
alter table public.quote_metal_terms enable row level security;
revoke all on public.sales_metal_references, public.quote_metal_terms from public, anon, authenticated;
grant select (company_id, quote_id, revision_number, source_name, base_rate_per_kg, rate_date)
  on public.quote_metal_terms to authenticated;
create policy quote_metal_terms_read on public.quote_metal_terms for select to authenticated using (
  company_id = (select private.get_current_user_company_id())
  and exists (select 1 from public.quotes_authorized q where q.company_id = quote_metal_terms.company_id and q.id = quote_metal_terms.quote_id)
);

create function private.sales_metal_reference(p_company uuid, p_date date) returns jsonb
language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object('source_name', s.source_name, 'rate_id', r.id, 'rate', r.rate,
    'rate_date', r.effective_from, 'business_date', p_date)
  from public.sales_metal_references s
  left join lateral (
    select r.id, r.rate, r.effective_from from public.costing_rates r
    where r.company_id = s.company_id and r.rate_type = 'billet' and r.basis = 'per_kg'
      and r.customer_id is null and r.alloy is null and r.finishing_type is null and r.status = 'approved'
      and r.effective_from <= p_date and (r.effective_to is null or r.effective_to >= p_date)
    order by r.effective_from desc, r.approved_at desc nulls last, r.id limit 1
  ) r on true
  where s.company_id = p_company
$$;

create function private.check_sales_metal_terms(p_company uuid, p_quote uuid, p_revision integer)
returns void language plpgsql security definer set search_path = public, private as $$
declare
  t public.quote_metal_terms%rowtype;
  v_ref jsonb;
begin
  select * into t from public.quote_metal_terms
    where company_id = p_company and quote_id = p_quote and revision_number = p_revision;
  if not found then
    if exists (select 1 from public.quote_metal_terms where company_id = p_company and quote_id = p_quote) then
      raise exception 'Apply the current metal reference to the new quotation revision.';
    end if;
    return;
  end if;
  -- Serialize against a replacement of the priced reference during release.
  perform 1 from public.costing_rates where company_id = p_company and id = t.rate_id for share;
  perform 1 from public.sales_metal_references where company_id = p_company for share;
  v_ref := private.sales_metal_reference(p_company, private.ist_today());
  if (v_ref ->> 'rate')::numeric is distinct from t.base_rate_per_kg
      or v_ref ->> 'source_name' is distinct from t.source_name
      or exists (select 1 from public.quote_items i where i.company_id = p_company and i.quote_id = p_quote
        and (i.billet_rate_per_kg is distinct from t.base_rate_per_kg or coalesce(i.sales_price_override, 0) > 0)) then
    raise exception 'The metal reference has changed. Reprice and issue a new quotation revision.';
  end if;
end
$$;

create function private.guard_sales_quote_release() returns trigger
language plpgsql security definer set search_path = public, private as $$
begin
  if auth.uid() is null then return new; end if;
  if new.status in ('approved_for_sending', 'sent', 'customer_approved') and new.status is distinct from old.status then
    if new.valid_until < private.ist_today() then
      raise exception 'The quotation validity has ended. Reprice and issue a new quotation revision.';
    end if;
    perform private.check_sales_metal_terms(new.company_id, new.id, new.revision_number);
  end if;
  if old.status in ('approved_for_sending', 'sent', 'customer_approved', 'customer_rejected', 'expired')
    and new.revision_number = old.revision_number
    and exists (select 1 from public.quote_metal_terms where company_id = old.company_id and quote_id = old.id
      and revision_number = old.revision_number)
    and (new.valid_until is distinct from old.valid_until or new.quote_date is distinct from old.quote_date) then
    raise exception 'Issue a new quotation revision to change issued pricing dates.';
  end if;
  return new;
end
$$;
create trigger z_sales_quote_release before update on public.quotes
  for each row execute function private.guard_sales_quote_release();

create function private.guard_sales_order_quote() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare q public.quotes%rowtype;
begin
  if auth.uid() is null or new.quote_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.quote_id is not distinct from old.quote_id then return new; end if;
  select * into q from public.quotes where company_id = new.company_id and id = new.quote_id for update;
  if q.id is null then return new; end if;
  if q.valid_until < private.ist_today() then
    raise exception 'The quotation validity has ended. Reprice and issue a new quotation revision before conversion.';
  end if;
  perform private.check_sales_metal_terms(q.company_id, q.id, q.revision_number);
  return new;
end
$$;
create trigger sales_order_quote_validity before insert or update of quote_id on public.orders
  for each row execute function private.guard_sales_order_quote();

create function private.sales_sync_opportunity(p_company uuid, p_opportunity uuid) returns void
language plpgsql security definer set search_path = public, private as $$
declare
  v_stage text;
  v_value numeric;
  v_reason text;
begin
  if p_opportunity is null then return; end if;
  perform 1 from public.opportunities where company_id = p_company and id = p_opportunity for update;
  select x.stage, x.value, x.reason into v_stage, v_value, v_reason from (
    select q.id, q.updated_at, q.total_before_gst value, z.reason_code reason,
      case
        when exists (select 1 from public.orders o where o.company_id = q.company_id and o.quote_id = q.id
          and o.deleted_at is null and o.current_stage <> 'cancelled') then 'won'
        when z.id is not null or q.status in ('customer_rejected', 'expired', 'converted_to_order') then 'lost'
        when q.status = 'customer_approved' then 'approved'
        when q.status = 'sent' then 'quote_sent'
        else 'quote_preparation'
      end stage
    from public.quotes q
    left join public.quote_outcomes z on z.company_id = q.company_id and z.quote_id = q.id
      and z.status = 'active' and z.quote_revision = q.revision_number
    where q.company_id = p_company and q.opportunity_id = p_opportunity and q.deleted_at is null
  ) x order by array_position(array['won','approved','quote_sent','quote_preparation','lost'], x.stage),
    x.updated_at desc, x.id desc limit 1;
  update public.opportunities set stage = coalesce(v_stage, 'requirement_collected'),
    estimated_value = coalesce(v_value, 0), lost_reason = case when v_stage = 'lost' then v_reason end
  where company_id = p_company and id = p_opportunity
    and (stage, estimated_value, lost_reason) is distinct from
      (coalesce(v_stage, 'requirement_collected'), coalesce(v_value, 0), case when v_stage = 'lost' then v_reason end);
end
$$;

create function private.sales_opportunity_event() returns trigger
language plpgsql security definer set search_path = public, private as $$
declare v_opportunity uuid;
begin
  if tg_table_name = 'quotes' then
    v_opportunity := new.opportunity_id;
  else
    select opportunity_id into v_opportunity from public.quotes where company_id = new.company_id and id = new.quote_id;
  end if;
  perform private.sales_sync_opportunity(new.company_id, v_opportunity);
  return new;
end
$$;
create trigger zz_sales_quote_opportunity after insert or update of status, revision_number, total_before_gst, opportunity_id, deleted_at on public.quotes
  for each row execute function private.sales_opportunity_event();
create trigger zz_sales_order_opportunity after insert or update of current_stage, deleted_at on public.orders
  for each row execute function private.sales_opportunity_event();
create trigger sales_outcome_opportunity after insert or update of status on public.quote_outcomes
  for each row execute function private.sales_opportunity_event();

create function private.guard_sales_quote_opportunity() returns trigger
language plpgsql security definer set search_path = public, private as $$
begin
  if tg_op = 'UPDATE' and old.opportunity_id is not null and new.opportunity_id is distinct from old.opportunity_id then
    raise exception 'The linked opportunity is part of the quotation history.';
  end if;
  if new.opportunity_id is not null and not exists (
    select 1 from public.opportunities o
    where o.company_id = new.company_id and o.id = new.opportunity_id and o.customer_id = new.customer_id
  ) then
    raise exception 'The opportunity must belong to the same company and customer.';
  end if;
  return new;
end
$$;
create trigger sales_quote_opportunity_customer before insert or update of opportunity_id, customer_id on public.quotes
  for each row execute function private.guard_sales_quote_opportunity();

create function public.save_sales_demand_quote(
  p_quote_id uuid, p_quote jsonb, p_items jsonb, p_expected_revision integer,
  p_expected_updated_at timestamptz, p_revision_reason text,
  p_opportunity_id uuid, p_enquiry_id uuid, p_reference_rate_id uuid
) returns uuid language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  e public.quote_enquiries%rowtype;
  q public.quotes%rowtype;
  v_id uuid;
  v_opportunity uuid := p_opportunity_id;
  v_ref jsonb;
  v_today date := private.ist_today();
  v_linked_reference boolean;
begin
  select * into c from private.ap_ctx(array['owner','admin']);
  if p_enquiry_id is not null then
    if p_quote_id is not null then raise exception 'Start a new quotation from the enquiry.'; end if;
    select * into e from public.quote_enquiries where company_id = c.company_id and id = p_enquiry_id for update;
    if e.id is null or e.customer_id is null or e.customer_id is distinct from (p_quote ->> 'customer_id')::uuid then
      raise exception 'Select the verified enquiry customer before pricing the quotation.';
    end if;
    if e.status = 'quoted' then return e.quote_id; end if;
    if e.status <> 'draft' then raise exception 'This enquiry is closed.'; end if;
    if v_opportunity is null then
      insert into public.opportunities(company_id, customer_id, source_enquiry_id, opportunity_name, assigned_to)
        values (c.company_id, e.customer_id, e.id, e.enquiry_number, e.created_by)
        on conflict (company_id, source_enquiry_id) do update set source_enquiry_id = excluded.source_enquiry_id
        returning id into v_opportunity;
    end if;
  end if;

  if p_quote_id is not null then
    select * into q from public.quotes where company_id = c.company_id and id = p_quote_id for update;
    select exists (select 1 from public.quote_metal_terms t where t.company_id = c.company_id
      and t.quote_id = q.id and t.revision_number = q.revision_number) into v_linked_reference;
    if v_linked_reference and p_reference_rate_id is null then
      raise exception 'Apply the current metal reference before saving this quotation.';
    end if;
  end if;
  if p_reference_rate_id is not null then
    v_ref := private.sales_metal_reference(c.company_id, v_today);
    if (v_ref ->> 'rate_id')::uuid is distinct from p_reference_rate_id
      or (p_quote ->> 'quote_date')::date is distinct from v_today
      or coalesce((p_quote ->> 'valid_until')::date, v_today - 1) < v_today then
      raise exception 'Load today''s reference and enter a current validity date before saving.';
    end if;
    if exists (select 1 from jsonb_array_elements(p_items) i
      where (i ->> 'billet_rate_per_kg')::numeric is distinct from (v_ref ->> 'rate')::numeric
        or coalesce((i ->> 'sales_price_override')::numeric, 0) > 0) then
      raise exception 'Apply the approved metal reference with calculated selling prices on each line.';
    end if;
  end if;
  v_id := public.save_quote_atomic(p_quote_id, p_quote, p_items, p_expected_revision, p_expected_updated_at, p_revision_reason);
  if v_opportunity is not null then
    update public.quotes set opportunity_id = v_opportunity where company_id = c.company_id and id = v_id;
  end if;
  if p_reference_rate_id is not null then
    insert into public.quote_metal_terms(company_id, quote_id, revision_number, source_name, rate_id, base_rate_per_kg, rate_date)
      select c.company_id, v_id, q1.revision_number, v_ref ->> 'source_name', p_reference_rate_id,
        (v_ref ->> 'rate')::numeric, (v_ref ->> 'rate_date')::date
      from public.quotes q1 where q1.company_id = c.company_id and q1.id = v_id
      on conflict (company_id, quote_id, revision_number) do update set
        source_name = excluded.source_name, rate_id = excluded.rate_id,
        base_rate_per_kg = excluded.base_rate_per_kg, rate_date = excluded.rate_date;
  end if;
  if p_enquiry_id is not null then
    perform public.ap_enquiry('link_quote', jsonb_build_object('id', p_enquiry_id, 'quote_id', v_id));
  end if;
  return v_id;
end
$$;

create function public.sales_demand_command(p_command text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  v_id uuid;
  v_source text;
  v_rows jsonb;
begin
  select * into c from private.ap_ctx(array['owner','admin','sales_manager','sales','accounts']);
  if p_command = 'reference' then
    perform private.ap_keys(p_payload, array[]::text[]);
    return coalesce(private.sales_metal_reference(c.company_id, private.ist_today()),
      jsonb_build_object('business_date', private.ist_today()));
  elsif p_command = 'reference.save' then
    perform private.ap4_need(c.role, array['owner','admin']);
    perform private.ap_keys(p_payload, array['source_name']);
    v_source := private.ap_text(p_payload ->> 'source_name', 'Market reference', 3, 80);
    insert into public.sales_metal_references(company_id, source_name, updated_by)
      values(c.company_id, v_source, c.actor_id)
      on conflict (company_id) do update set source_name = excluded.source_name,
        updated_by = excluded.updated_by, updated_at = clock_timestamp();
    return private.sales_metal_reference(c.company_id, private.ist_today());
  elsif p_command = 'opportunity.create' then
    perform private.ap4_need(c.role, array['owner','admin','sales_manager','sales']);
    perform private.ap_keys(p_payload, array['lead_id','customer_id','name']);
    v_id := private.ap_uuid(p_payload, 'customer_id');
    if not exists (select 1 from public.customers where company_id = c.company_id and id = v_id and is_active and deleted_at is null)
      or not exists (select 1 from public.leads where company_id = c.company_id and id = private.ap_uuid(p_payload, 'lead_id')) then
      raise exception 'Select an active customer and a lead from this company.';
    end if;
    insert into public.opportunities(company_id, lead_id, customer_id, opportunity_name, assigned_to, stage)
      values(c.company_id, private.ap_uuid(p_payload, 'lead_id'), v_id, private.ap_text(p_payload ->> 'name', 'Opportunity', 2, 100),
        c.actor_id, 'requirement_collected') returning id into v_id;
    return jsonb_build_object('id', v_id);
  elsif p_command = 'opportunities' then
    perform private.ap4_need(c.role, array['owner','admin','sales_manager','sales']);
    perform private.ap_keys(p_payload, array['id', 'page', 'stage']);
    v_id := private.ap_uuid(p_payload, 'id', false);
    select coalesce(jsonb_agg(to_jsonb(r) order by r.updated_at desc, r.id), '[]') into v_rows from (
      select o.id, o.lead_id, o.customer_id, o.source_enquiry_id, o.opportunity_name, o.stage, o.updated_at,
        o.estimated_value, o.probability_percent, o.expected_close_date,
        coalesce(nullif(btrim(cu.company_name), ''), cu.customer_name, l.company_name, l.lead_name) company_name,
        q.id quote_id, q.quote_number, q.revision_number, a.id order_id, a.order_number, count(*) over () total_count
      from public.opportunities o
      left join public.customers cu on cu.company_id = o.company_id and cu.id = o.customer_id
      left join public.leads l on l.company_id = o.company_id and l.id = o.lead_id
      left join lateral (
        select k.id, k.quote_number, k.revision_number from public.quotes k
        where k.company_id = o.company_id and k.opportunity_id = o.id and k.deleted_at is null
        order by (k.status = 'converted_to_order') desc, k.updated_at desc, k.id desc limit 1
      ) q on true
      left join lateral (
        select k.id, k.order_number from public.orders k where k.company_id = o.company_id and k.quote_id = q.id
          and k.deleted_at is null and k.current_stage <> 'cancelled' order by k.order_date desc, k.id desc limit 1
      ) a on true
      where o.company_id = c.company_id and (v_id is null or o.id = v_id)
        and (coalesce(p_payload ->> 'stage', 'all') = 'all' or o.stage = p_payload ->> 'stage')
      order by o.updated_at desc, o.id limit 10 offset ((private.ap3_page(p_payload) - 1) * 10)
    ) r;
    return v_rows;
  elsif p_command = 'opportunity.metrics' then
    perform private.ap4_need(c.role, array['owner','admin','sales_manager','sales']);
    perform private.ap_keys(p_payload, array[]::text[]);
    return (select jsonb_build_object(
      'pipeline', coalesce(sum(estimated_value) filter (where stage not in ('won','lost')), 0),
      'weighted', coalesce(sum(estimated_value * probability_percent / 100) filter (where stage not in ('won','lost')), 0),
      'won', count(*) filter (where stage = 'won'), 'decided', count(*) filter (where stage in ('won','lost')))
      from public.opportunities where company_id = c.company_id);
  elsif p_command = 'quote.opportunity' then
    perform private.ap_keys(p_payload, array['quote_id']);
    return (select jsonb_build_object('id', o.id, 'name', o.opportunity_name, 'stage', o.stage,
      'enquiry_id', o.source_enquiry_id) from public.quotes q join public.opportunities o
      on o.company_id = q.company_id and o.id = q.opportunity_id
      where q.company_id = c.company_id and q.id = private.ap_uuid(p_payload, 'quote_id') and q.deleted_at is null);
  end if;
  raise exception 'Unknown sales demand command.';
end
$$;

revoke all on function private.sales_metal_reference(uuid,date), private.check_sales_metal_terms(uuid,uuid,integer),
  private.guard_sales_quote_release(), private.guard_sales_order_quote(), private.sales_sync_opportunity(uuid,uuid),
  private.sales_opportunity_event(), private.guard_sales_quote_opportunity() from public, anon, authenticated;
revoke all on function public.save_sales_demand_quote(uuid,jsonb,jsonb,integer,timestamptz,text,uuid,uuid,uuid),
  public.sales_demand_command(text,jsonb) from public, anon;
grant execute on function public.save_sales_demand_quote(uuid,jsonb,jsonb,integer,timestamptz,text,uuid,uuid,uuid),
  public.sales_demand_command(text,jsonb) to authenticated;

commit;
