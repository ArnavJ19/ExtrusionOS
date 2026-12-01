begin;

create table public.customer_confirmations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id),
  quote_id uuid,
  dispatch_id uuid,
  contact_email text not null,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  source_version text not null,
  issued_by uuid not null,
  issued_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  code_hash text check (code_hash ~ '^[a-f0-9]{64}$'),
  code_sent_at timestamptz,
  code_expires_at timestamptz,
  code_send_count integer not null default 0,
  attempts integer not null default 0,
  confirmed_at timestamptz,
  confirmed_name text,
  foreign key (company_id, quote_id) references public.quotes(company_id, id),
  foreign key (company_id, dispatch_id) references public.dispatches(company_id, id),
  foreign key (company_id, issued_by) references public.app_users(company_id, id),
  check (num_nonnulls(quote_id, dispatch_id) = 1),
  check ((confirmed_at is null) = (confirmed_name is null))
);
create unique index customer_confirmation_quote_active on public.customer_confirmations(company_id, quote_id)
  where quote_id is not null and revoked_at is null;
create unique index customer_confirmation_dispatch_active on public.customer_confirmations(company_id, dispatch_id)
  where dispatch_id is not null and revoked_at is null;
alter table public.customer_confirmations enable row level security;
revoke all on public.customer_confirmations from public, anon, authenticated, service_role;

create function private.fs_confirmation_source(p_company uuid, p_quote uuid, p_dispatch uuid)
returns table(snapshot jsonb, source_version text, contact_email text)
language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if p_quote is not null then
    return query
      select jsonb_build_object('kind', 'quote', 'number', q.quote_number, 'revision', q.revision_number,
        'issuer', co.name, 'customer', cu.customer_name, 'valid_until', q.valid_until,
        'total', q.grand_total, 'payment_terms', q.payment_terms, 'delivery_terms', q.delivery_timeline,
        'terms', q.terms_and_conditions, 'lines', x.lines),
        md5(jsonb_build_array(q.revision_number, q.updated_at, q.valid_until, q.grand_total, x.lines)::text), lower(btrim(cu.email))
      from public.quotes q
      join public.customers cu on (cu.company_id, cu.id) = (q.company_id, q.customer_id)
      join public.companies co on co.id = q.company_id
      cross join lateral (
        select jsonb_agg(jsonb_build_object('description', coalesce(nullif(btrim(i.item_description), ''), p.profile_code, 'Profile'),
          'pieces', i.quantity_pieces, 'kg', coalesce(i.billing_weight_kg, i.total_weight_kg),
          'length_m', i.length_per_piece_m, 'finish', i.finishing_type,
          'taxable', i.line_total_before_gst) order by i.created_at, i.id) lines,
          bool_and(coalesce(i.costing_complete, false)) complete
        from public.quote_items i
        left join public.aluminium_profiles p on (p.company_id,p.id) = (i.company_id,i.profile_id)
        where (i.company_id, i.quote_id) = (q.company_id, q.id)
      ) x
      where (q.company_id, q.id, q.status) = (p_company, p_quote, 'sent') and q.deleted_at is null
        and (q.valid_until is null or q.valid_until >= private.business_today()) and x.lines is not null and x.complete;
  elsif p_dispatch is not null then
    return query
      select jsonb_build_object('kind', 'delivery', 'number', d.dispatch_number, 'issuer', co.name, 'customer', cu.customer_name,
        'order', o.order_number, 'vehicle', d.vehicle_number, 'bundles', d.number_of_bundles, 'kg', d.total_weight_kg),
        md5(jsonb_build_array(d.dispatch_number, d.vehicle_number, d.number_of_bundles, d.total_weight_kg, o.id)::text),
        lower(btrim(cu.email))
      from public.dispatches d
      join public.orders o on (o.company_id, o.id) = (d.company_id, d.order_id)
      join public.customers cu on (cu.company_id, cu.id) = (o.company_id, o.customer_id)
      join public.companies co on co.id = d.company_id
      where (d.company_id, d.id) = (p_company, p_dispatch) and d.delivery_status in ('in_transit','delivered');
  end if;
end;
$$;
revoke all on function private.fs_confirmation_source(uuid, uuid, uuid) from public, anon, authenticated, service_role;

create function public.fs_begin_customer_confirmation(p_company uuid, p_actor uuid, p_kind text, p_id uuid, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  employee public.app_users;
  source record;
  q uuid;
  d uuid;
begin
  select * into employee from public.app_users
    where (company_id, id) = (p_company, p_actor) and is_active and dealer_id is null;
  if not found then raise exception 'Not permitted' using errcode = '42501'; end if;
  if p_kind = 'quote' and employee.role in ('owner','admin','sales_manager','sales') then
    q := p_id;
    perform 1 from public.quotes where (company_id, id) = (p_company, q) for update;
    if employee.role = 'sales' and exists (select 1 from public.quotes where (company_id,id) = (p_company,q) and low_margin_approval_required) then
      raise exception 'AP: Ask an owner, admin or sales manager to send this low-margin quotation.';
    end if;
  elsif p_kind = 'delivery' and employee.role = any(private.ap4_gate_roles()) then
    d := p_id;
    perform 1 from public.dispatches where (company_id, id) = (p_company, d) for update;
  else
    raise exception 'Not permitted' using errcode = '42501';
  end if;

  select * into source from private.fs_confirmation_source(p_company, q, d);
  if not found then raise exception 'AP: Send the current valid quotation or release the dispatch before inviting confirmation.'; end if;
  if coalesce(source.contact_email, '') !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'AP: Add a valid registered email on the customer record.';
  end if;
  if exists (select 1 from public.customer_confirmations x where x.company_id = p_company
    and (x.quote_id = q or x.dispatch_id = d) and
    (x.issued_at > clock_timestamp() - interval '60 seconds' or (d is not null and x.confirmed_at is not null))) then
    raise exception 'AP: A link was sent recently or the customer already confirmed this delivery.';
  end if;

  update public.customer_confirmations x set revoked_at = clock_timestamp()
    where x.company_id = p_company and (x.quote_id = q or x.dispatch_id = d) and x.revoked_at is null;
  insert into public.customer_confirmations(company_id, quote_id, dispatch_id, contact_email, token_hash,
    snapshot, source_version, issued_by, expires_at)
  values (p_company, q, d, source.contact_email, p_token_hash, source.snapshot, source.source_version, p_actor,
    clock_timestamp() + interval '48 hours');
  return jsonb_build_object('email', source.contact_email, 'number', source.snapshot ->> 'number');
end;
$$;
revoke all on function public.fs_begin_customer_confirmation(uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.fs_begin_customer_confirmation(uuid, uuid, text, uuid, text) to service_role;

create function public.fs_customer_confirmation(p_command text, p_token_hash text, p_code_hash text default null, p_name text default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  request public.customer_confirmations;
  source record;
  confirmed timestamptz;
  receiver text;
begin
  select * into request from public.customer_confirmations
    where token_hash = p_token_hash;
  if not found then return jsonb_build_object('state','unavailable'); end if;

  if p_command in ('send_code','confirm') then
    -- Keep the same source-then-invitation lock order as issuance.
    if request.quote_id is not null then
      perform 1 from public.quotes where (company_id,id) = (request.company_id,request.quote_id) for update;
    else
      perform 1 from public.dispatches where (company_id,id) = (request.company_id,request.dispatch_id) for update;
    end if;
    select * into request from public.customer_confirmations where id = request.id for update;
  elsif p_command <> 'view' then
    raise exception 'Not permitted' using errcode = '42501';
  end if;
  if request.revoked_at is not null or request.expires_at <= clock_timestamp() then
    return jsonb_build_object('state','unavailable');
  end if;
  if request.confirmed_at is not null then
    return jsonb_build_object('state','confirmed','snapshot',request.snapshot,'confirmed_at',request.confirmed_at);
  end if;
  select * into source from private.fs_confirmation_source(request.company_id, request.quote_id, request.dispatch_id);
  if not found or source.source_version is distinct from request.source_version or source.contact_email is distinct from request.contact_email then
    return jsonb_build_object('state','changed');
  end if;
  if p_command = 'view' then
    return jsonb_build_object('state','open','snapshot',request.snapshot);
  elsif p_command = 'send_code' then
    if request.attempts >= 5 or request.code_send_count >= 5 then return jsonb_build_object('state','locked'); end if;
    if request.code_sent_at > clock_timestamp() - interval '60 seconds' then return jsonb_build_object('state','wait'); end if;
    if coalesce(p_code_hash,'') !~ '^[a-f0-9]{64}$' then raise exception 'Invalid code'; end if;
    update public.customer_confirmations set code_hash = p_code_hash, code_sent_at = clock_timestamp(),
      code_expires_at = clock_timestamp() + interval '10 minutes', code_send_count = code_send_count + 1
      where id = request.id;
    return jsonb_build_object('state','code_ready','email',request.contact_email,'number',request.snapshot ->> 'number');
  end if;

  if request.attempts >= 5 then return jsonb_build_object('state','locked'); end if;
  if request.code_hash is null or request.code_expires_at <= clock_timestamp() then return jsonb_build_object('state','code_expired'); end if;
  if request.code_hash is distinct from p_code_hash then
    update public.customer_confirmations set attempts = attempts + 1 where id = request.id;
    return jsonb_build_object('state','wrong_code');
  end if;
  receiver := private.ap_text(p_name, 'Name', 2, 100);
  confirmed := clock_timestamp();
  if not exists (select 1 from public.app_users u where (u.company_id,u.id) = (request.company_id,request.issued_by)
    and u.is_active and u.dealer_id is null and (case when request.quote_id is not null
      then u.role in ('owner','admin','sales_manager','sales') else u.role = any(private.ap4_gate_roles()) end)) then
    return jsonb_build_object('state','unavailable');
  end if;
  perform set_config('request.jwt.claim.sub', request.issued_by::text, true);
  update public.customer_confirmations set confirmed_at = confirmed, confirmed_name = receiver, code_hash = null
    where id = request.id;
  if request.quote_id is not null then
    update public.quotes set status = 'customer_approved', customer_decision_at = confirmed, updated_at = confirmed
      where (company_id,id) = (request.company_id,request.quote_id);
  elsif exists (select 1 from public.dispatches where (company_id,id,delivery_status) = (request.company_id,request.dispatch_id,'in_transit')) then
    perform private.transition_dispatch_delivery_atomic(request.dispatch_id, 'delivered', null, null);
  end if;
  insert into public.audit_logs(company_id,actor_id,action,entity_type,entity_id,metadata_json)
  values (request.company_id,request.issued_by,'customer_email_confirmed',case when request.quote_id is not null then 'quote' else 'dispatch' end,
    coalesce(request.quote_id,request.dispatch_id),jsonb_build_object('confirmation_id',request.id,'at',confirmed,'revision',request.snapshot -> 'revision'));
  return jsonb_build_object('state','confirmed','snapshot',request.snapshot,'confirmed_at',confirmed);
end;
$$;
revoke all on function public.fs_customer_confirmation(text, text, text, text) from public, anon, authenticated;
grant execute on function public.fs_customer_confirmation(text, text, text, text) to service_role;

create function public.fs_customer_confirmation_status(p_kind text, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  actor record;
  evidence public.customer_confirmations;
begin
  select * into actor from private.ap_ctx(private.ap4_gate_roles() || array['sales_manager','sales','accounts']);
  select * into evidence from public.customer_confirmations x
    where x.company_id = actor.company_id and ((p_kind = 'quote' and x.quote_id = p_id) or (p_kind = 'delivery' and x.dispatch_id = p_id))
    order by (x.confirmed_at is not null) desc, x.issued_at desc limit 1;
  if not found then return null; end if;
  return jsonb_build_object('issued_at',evidence.issued_at,'expires_at',evidence.expires_at,'confirmed_at',evidence.confirmed_at,
    'confirmed_name',evidence.confirmed_name,'revision',evidence.snapshot -> 'revision');
end;
$$;
revoke all on function public.fs_customer_confirmation_status(text, uuid) from public, anon;
grant execute on function public.fs_customer_confirmation_status(text, uuid) to authenticated;

create or replace function public.validate_dispatch_transition()
returns trigger language plpgsql security definer set search_path = pg_catalog as $$
begin
  if tg_op = 'INSERT' then
    if new.delivery_status not in ('pending','dispatched') then
      raise exception 'New dispatches must start as pending or dispatched' using errcode = '23514';
    end if;
    new.last_status_changed_at := now();
  else
    if new.company_id <> old.company_id or new.order_id <> old.order_id then
      raise exception 'Dispatch company and order cannot be changed after creation' using errcode = '23514';
    end if;
    if old.delivery_status <> 'pending' and (new.total_weight_kg is distinct from old.total_weight_kg
      or new.number_of_bundles is distinct from old.number_of_bundles) then
      raise exception 'Activated dispatch weight and packing totals are immutable' using errcode = '23514';
    end if;
    if not private.is_valid_delivery_transition(old.delivery_status, new.delivery_status) then
      raise exception 'Invalid delivery transition from % to %', old.delivery_status, new.delivery_status using errcode = '23514';
    end if;
    if new.delivery_status is distinct from old.delivery_status then new.last_status_changed_at := now(); end if;
  end if;

  if new.delivery_status = 'delivered' then
    if coalesce(btrim(new.proof_of_delivery_url), '') = '' then
      if not exists (select 1 from public.customer_confirmations c where (c.company_id,c.dispatch_id) = (new.company_id,new.id)
        and c.confirmed_at is not null and c.revoked_at is null) then
        raise exception 'Proof of delivery is required before marking a shipment delivered' using errcode = '23514';
      end if;
    elsif btrim(new.proof_of_delivery_url) not like new.company_id::text || '/dispatches/' || new.id::text || '/proof-of-delivery/%'
      or not exists (select 1 from public.technical_documents document where (document.company_id,document.linked_entity_id) = (new.company_id,new.id)
        and document.linked_entity_type = 'dispatch' and document.document_type = 'proof_of_delivery'
        and document.storage_bucket = 'documents' and document.storage_path = btrim(new.proof_of_delivery_url)) then
      raise exception 'Proof of delivery must be a durable file stored for this company and dispatch' using errcode = '23514';
    end if;
    new.delivered_at := coalesce(new.delivered_at, now());
  elsif tg_op = 'UPDATE' and new.delivery_status is distinct from old.delivery_status then
    new.delivered_at := null;
  end if;
  return new;
end;
$$;

commit;
