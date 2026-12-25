-- Dealer inventory system (8 of 8): daily service.
--   * The dealer's owner resets staff passwords. A shared counter computer switches people by PIN, with a real sign-in each time.
--   * Customers who agreed get documents, receipts and reminders on WhatsApp, on rules the dealer switches on.
--   * A counter can go on without a connection. Every offline sale reaches the server once: as a bill, or on a list a person settles.
--   * The search bar of ExtrusionOS finds dealer records, within the same rights as the pages.
begin;
set local lock_timeout = '5s';

alter table public.trade_customers add column whatsapp_ok boolean not null default false, add column whatsapp_ok_at timestamptz, add column whatsapp_ok_by uuid, add column whatsapp_ok_note text check (length(whatsapp_ok_note) <= 200);

-- A shared computer or tablet. It holds a random key; only its hash is stored.
create table public.trade_devices (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, name text not null check (length(btrim(name)) between 2 and 60), token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  lock_minutes integer not null default 5 check (lock_minutes between 1 and 60), created_by uuid not null, created_at timestamptz not null default clock_timestamp(), last_used_at timestamptz, revoked_at timestamptz, revoked_by uuid,
  foreign key (company_id, unit_id) references public.trade_units(company_id, id) on delete cascade);
create table public.trade_pins (
  user_id uuid primary key references public.app_users(id) on delete cascade, company_id uuid not null, unit_id uuid not null, pin_hash text not null, failed integer not null default 0, failed_total integer not null default 0,
  locked_until timestamptz, set_at timestamptz not null default clock_timestamp(), foreign key (company_id, unit_id) references public.trade_units(company_id, id) on delete cascade);

create table public.trade_message_rules (
  company_id uuid not null, unit_id uuid not null, kind text not null check (kind in ('quote', 'order', 'invoice', 'payment', 'reminder')), enabled boolean not null default false,
  template text check (template ~ '^[a-z0-9_]{1,120}$'), language text not null default 'en' check (language ~ '^[a-z]{2}(_[A-Z]{2})?$'), approved boolean not null default false, every_days integer not null default 7 check (every_days between 1 and 90),
  updated_by uuid, updated_at timestamptz not null default clock_timestamp(), primary key (unit_id, kind), check (not approved or template is not null), foreign key (company_id, unit_id) references public.trade_units(company_id, id) on delete cascade);
create table public.trade_outbox (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, kind text not null check (kind in ('quote', 'order', 'invoice', 'payment', 'reminder')), doc_id uuid references public.trade_docs(id), payment_id uuid references public.trade_payments(id), customer_id uuid,
  phone text not null check (phone ~ '^[0-9]{11,15}$'), party_name text, params jsonb, status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'cancelled')), attempts integer not null default 0,
  next_attempt_at timestamptz not null default clock_timestamp(), lease_until timestamptz, provider_ref text, error text, consent_note text, requested_by uuid, dedupe_key text not null, created_at timestamptz not null default clock_timestamp(), sent_at timestamptz, updated_at timestamptz not null default clock_timestamp(),
  unique (unit_id, dedupe_key), check (doc_id is not null or payment_id is not null), foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (unit_id, customer_id) references public.trade_customers(unit_id, id));
create index trade_outbox_due on public.trade_outbox(next_attempt_at) where status in ('queued', 'sending');
create index trade_outbox_list on public.trade_outbox(unit_id, created_at desc);
create index trade_outbox_ref on public.trade_outbox(provider_ref) where provider_ref is not null;

create table public.trade_offline_slips (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, site_id uuid not null, slip_no text not null check (length(slip_no) between 4 and 40), captured_by uuid not null, captured_at timestamptz not null, amount numeric(16,2) not null check (amount > 0),
  party_name text, payload jsonb not null, status text not null default 'review' check (status in ('review', 'posted', 'closed')), problem text, doc_id uuid references public.trade_docs(id), settled_by uuid, settled_at timestamptz, settle_note text, created_at timestamptz not null default clock_timestamp(),
  unique (unit_id, slip_no), check ((status = 'posted') = (doc_id is not null and settle_note is null)), foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (unit_id, site_id) references public.trade_sites(unit_id, id));
create index trade_offline_open on public.trade_offline_slips(unit_id, created_at desc);

-- ------------------------------------------------------------------ what every dealer starts with
create function private.trade_seed_service() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  insert into public.trade_message_rules(company_id, unit_id, kind) select new.company_id, new.id, k from unnest(array['quote', 'order', 'invoice', 'payment', 'reminder']) k on conflict do nothing;
  insert into public.trade_alert_rules(company_id, unit_id, event_key, label, roles, priority, escalate_roles) values
    (new.company_id, new.id, 'message_failed', 'WhatsApp message not delivered', array['sales_executive', 'sales_manager'], 'normal', array['sales_manager']),
    (new.company_id, new.id, 'offline_review', 'Offline sale needs a decision', array['sales_manager', 'store_supervisor', 'warehouse_manager'], 'high', array['director']) on conflict do nothing;
  return new;
end $$;
create trigger zzz_trade_seed_service after insert on public.trade_units for each row execute function private.trade_seed_service();
insert into public.trade_message_rules(company_id, unit_id, kind) select u.company_id, u.id, k from public.trade_units u cross join unnest(array['quote', 'order', 'invoice', 'payment', 'reminder']) k on conflict do nothing;
insert into public.trade_alert_rules(company_id, unit_id, event_key, label, roles, priority, escalate_roles) select u.company_id, u.id, 'message_failed', 'WhatsApp message not delivered', array['sales_executive', 'sales_manager'], 'normal', array['sales_manager'] from public.trade_units u
  union all select u.company_id, u.id, 'offline_review', 'Offline sale needs a decision', array['sales_manager', 'store_supervisor', 'warehouse_manager'], 'high', array['director'] from public.trade_units u on conflict do nothing;

-- ------------------------------------------------------------------ passwords and PINs
create function public.trade_staff_password_reset(p_user uuid) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare a record; t public.app_users;
begin
  select * into a from private.trade_who(); if a.role <> 'dealer_admin' then raise exception 'Only the dealer''s administrator resets its staff passwords' using errcode = '42501'; end if;
  select * into t from public.app_users where id = p_user and company_id = a.company_id and dealer_id = a.dealer_id and is_active;
  if not found then raise exception 'That person has no login at this dealer' using errcode = 'P0002'; end if;
  if t.id = a.actor_id then raise exception 'Change your own password from your account security page' using errcode = '42501'; end if;
  if t.role <> 'dealer_staff' then raise exception 'Omalco resets the password of a dealer administrator' using errcode = '42501'; end if;
  delete from public.trade_pins where user_id = t.id;   -- whoever knew the old password may know the PIN
  insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (a.company_id, a.actor_id, 'staff_password_reset', 'app_user', t.id, jsonb_build_object('username', t.username, 'role_key', t.role, 'actor_role', a.role));
  return jsonb_build_object('id', t.id, 'username', t.username);
end $$;

-- Called by the server only. A PIN works on a registered device of the same dealer, for its staff, and never for an administrator.
create function public.trade_pin_worker(p_command text, p_payload jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare p jsonb := coalesce(p_payload, '{}'::jsonb); d public.trade_devices; k public.trade_pins; u public.app_users; v_unit uuid; v_pin text := coalesce(p ->> 'pin', ''); v_now timestamptz := clock_timestamp(); c private.trade_ctx;
begin
  if p_command = 'save' then
    select * into u from public.app_users where id = (p ->> 'user_id')::uuid and is_active; if u.id is null or u.role <> 'dealer_staff' then raise exception 'A PIN is for the staff of a dealer. Administrators sign in with their password.' using errcode = '42501'; end if;
    select id into v_unit from public.trade_units where dealer_id = u.dealer_id and is_active; if v_unit is null then raise exception 'The inventory system of this dealer is not open' using errcode = '42501'; end if;
    if v_pin !~ '^[0-9]{4,6}$' then raise exception 'The PIN must be 4 to 6 digits' using errcode = '22023'; end if;
    if v_pin ~ '^([0-9])\1+$' or position(v_pin in '01234567890123456789') > 0 or position(v_pin in '98765432109876543210') > 0 then raise exception 'Choose a PIN that is harder to guess, not 1111 or 1234' using errcode = '22023'; end if;
    insert into public.trade_pins(user_id, company_id, unit_id, pin_hash) values (u.id, u.company_id, v_unit, extensions.crypt(v_pin, extensions.gen_salt('bf', 8)))
    on conflict (user_id) do update set pin_hash = excluded.pin_hash, unit_id = excluded.unit_id, failed = 0, failed_total = 0, locked_until = null, set_at = v_now;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (u.company_id, u.id, 'trade_pin_set', 'app_user', u.id, '{}'::jsonb);
    return '{"message": "PIN saved"}'::jsonb;
  end if;
  select x.* into d from public.trade_devices x join public.trade_units t on t.id = x.unit_id and t.is_active where x.token_hash = p ->> 'token_hash' and x.revoked_at is null;
  if not found then return '{"device": null}'::jsonb; end if;
  if p_command = 'people' then
    return jsonb_build_object('device', jsonb_build_object('id', d.id, 'name', d.name, 'lock_minutes', d.lock_minutes, 'unit_id', d.unit_id, 'dealer', (select name from public.trade_units where id = d.unit_id)), 'people', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', coalesce(nullif(btrim(x.full_name), ''), x.username)) order by x.full_name), '[]'::jsonb)
      from public.trade_pins q join public.app_users x on x.id = q.user_id and x.is_active and x.role = 'dealer_staff' join public.trade_units t on t.id = q.unit_id and t.dealer_id = x.dealer_id where q.unit_id = d.unit_id));
  elsif p_command = 'enter' then
    select q.* into k from public.trade_pins q join public.app_users x on x.id = q.user_id and x.is_active and x.role = 'dealer_staff' join public.trade_units t on t.id = q.unit_id and t.dealer_id = x.dealer_id where q.user_id = (p ->> 'user_id')::uuid and q.unit_id = d.unit_id for update of q;
    if not found then return '{"ok": false, "message": "Sign in with your username and password."}'::jsonb; end if;
    if k.locked_until > v_now then return jsonb_build_object('ok', false, 'message', 'Too many wrong PINs. Try again after ' || to_char(k.locked_until at time zone 'Asia/Kolkata', 'HH24:MI') || ', or use your password.'); end if;
    if v_pin !~ '^[0-9]{4,6}$' or extensions.crypt(v_pin, k.pin_hash) <> k.pin_hash then
      -- Five wrong tries wait fifteen minutes; the fifteenth removes the PIN until the person signs in with the password.
      if k.failed_total >= 14 then
        delete from public.trade_pins where user_id = k.user_id; insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (d.company_id, null, 'trade_pin_removed', 'app_user', k.user_id, jsonb_build_object('device', d.name));
        return '{"ok": false, "message": "Too many wrong PINs. The PIN is removed: sign in with your password and set a new one."}'::jsonb; end if;
      update public.trade_pins set failed = case when failed >= 4 then 0 else failed + 1 end, failed_total = failed_total + 1, locked_until = case when failed >= 4 then v_now + interval '15 minutes' end where user_id = k.user_id returning * into k;
      insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (d.company_id, null, 'trade_pin_wrong', 'app_user', k.user_id, jsonb_build_object('device', d.name));
      return jsonb_build_object('ok', false, 'message', case when k.locked_until is null then 'Wrong PIN. ' || (5 - k.failed) || ' tries left.' else 'Too many wrong PINs. Wait 15 minutes, or use your password.' end);
    end if;
    update public.trade_pins set failed = 0, failed_total = 0, locked_until = null where user_id = k.user_id; update public.trade_devices set last_used_at = v_now where id = d.id;
    select * into u from public.app_users where id = k.user_id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (d.company_id, u.id, 'trade_pin_sign_in', 'app_user', u.id, jsonb_build_object('device', d.name));
    return jsonb_build_object('ok', true, 'email', u.email, 'user_id', u.id);
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ WhatsApp: what is queued, and when
create function private.trade_rupees(n numeric) returns text language sql immutable set search_path = pg_catalog as $$ select 'Rs ' || to_char(coalesce(n, 0), 'FM99,99,99,99,990.00') $$;
create function private.trade_doc_kind(p_type text) returns text language sql immutable set search_path = pg_catalog as $$ select case when p_type in ('quotation', 'proforma') then 'quote' when p_type in ('order', 'invoice') then p_type end $$;
create function private.trade_message_queue(p_kind text, d public.trade_docs, p_payment public.trade_payments, p_dedupe text, p_by uuid, p_phone text default null, p_consent text default null) returns uuid language plpgsql security definer set search_path = public, private as $$
declare r public.trade_message_rules; k public.trade_customers; v_customer uuid := coalesce(p_payment.customer_id, d.customer_id); v_unit uuid := coalesce(p_payment.unit_id, d.unit_id); v_phone text; v_id uuid;
begin
  select * into r from public.trade_message_rules where unit_id = v_unit and kind = p_kind; if not found or not r.approved then return null; end if;
  if p_by is null and not r.enabled then return null; end if;
  if v_customer is not null then select * into k from public.trade_customers where id = v_customer; if not k.whatsapp_ok then return null; end if; v_phone := private.fs_phone(coalesce(nullif(btrim(k.whatsapp_number), ''), k.phone));
  elsif p_consent is not null then v_phone := private.fs_phone(coalesce(p_phone, d.party_phone)); end if;
  if v_phone is null then return null; end if;
  insert into public.trade_outbox(company_id, unit_id, kind, doc_id, payment_id, customer_id, phone, party_name, consent_note, requested_by, dedupe_key)
  values (r.company_id, v_unit, p_kind, coalesce(p_payment.doc_id, d.id), p_payment.id, v_customer, v_phone, coalesce(d.party_name, p_payment.party_name, k.customer_name), p_consent, p_by, p_dedupe) on conflict (unit_id, dedupe_key) do nothing returning id into v_id;
  return v_id;
end $$;
create function private.trade_message_doc() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if new.customer_id is null or new.legacy_ref is not null or (tg_op = 'UPDATE' and new.status is not distinct from old.status) then return null; end if;
  if (new.doc_type in ('quotation', 'proforma') and new.status = 'approved') or (new.doc_type = 'order' and new.status = 'confirmed') or (new.doc_type = 'invoice' and new.status = 'posted') then
    perform private.trade_message_queue(private.trade_doc_kind(new.doc_type), new, null, 'auto:' || new.id, null); end if;
  return null;
end $$;
create trigger zzz_trade_message after insert or update of status on public.trade_docs for each row execute function private.trade_message_doc();
create function private.trade_message_payment() returns trigger language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs;
begin
  if new.kind <> 'receipt' or new.mode = 'credit_note' or new.customer_id is null then return null; end if;
  select * into d from public.trade_docs where id = new.doc_id; if d.created_at >= transaction_timestamp() then return null; end if;   -- paid with the bill: the bill says so
  perform private.trade_message_queue('payment', d, new, 'payment:' || new.id, null); return null;
end $$;
create trigger zzz_trade_message after insert on public.trade_payments for each row execute function private.trade_message_payment();
create function private.trade_message_params(o public.trade_outbox) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare d public.trade_docs; q public.trade_payments; v_dealer text; v_name text := left(coalesce(o.party_name, 'Customer'), 60);
begin
  select coalesce(e.legal_name, u.name) into v_dealer from public.trade_units u left join public.trade_legal_entities e on e.id = u.legal_entity_id where u.id = o.unit_id; select * into d from public.trade_docs where id = o.doc_id; select * into q from public.trade_payments where id = o.payment_id;
  return case o.kind when 'payment' then jsonb_build_array(v_name, private.trade_rupees(q.amount), coalesce(d.doc_no, 'your account'), v_dealer)
    when 'reminder' then jsonb_build_array(v_name, d.doc_no, private.trade_rupees(private.trade_due(d)), v_dealer)
    else jsonb_build_array(v_name, case d.doc_type when 'quotation' then 'Quotation ' when 'proforma' then 'Proforma ' when 'order' then 'Order ' else 'Invoice ' end || d.doc_no, private.trade_rupees(d.grand_total), v_dealer) end;
end $$;
/* A message is still true when it leaves: the document stands, the bill is still due. */
create function private.trade_message_stale(o public.trade_outbox) returns text language plpgsql stable security definer set search_path = public, private as $$
declare d public.trade_docs;
begin
  if not (select is_active from public.trade_units where id = o.unit_id) then return 'The dealer is closed'; end if;
  if o.customer_id is not null and not (select whatsapp_ok from public.trade_customers where id = o.customer_id) then return 'The customer does not want WhatsApp messages'; end if;
  if o.kind = 'payment' then return null; end if;
  select * into d from public.trade_docs where id = o.doc_id;
  if o.kind = 'quote' and (d.status not in ('approved', 'sent', 'accepted', 'converted') or d.valid_until < private.business_today()) then return 'The document is no longer valid'; end if;
  if o.kind = 'order' and d.status = 'cancelled' then return 'The order was cancelled'; end if;
  if o.kind in ('invoice', 'reminder') and d.status <> 'posted' then return 'The invoice was cancelled'; end if;
  if o.kind = 'reminder' and private.trade_due(d) <= 0 then return 'The invoice was paid'; end if;
  return null;
end $$;
create function private.trade_message_reminders() returns integer language plpgsql security definer set search_path = public, private as $$
declare r record; n integer := 0; d public.trade_docs;
begin
  if extract(hour from clock_timestamp() at time zone 'Asia/Kolkata') not between 10 and 18 then return 0; end if;
  for r in select x.id, m.every_days, private.business_today() - (x.due_at at time zone 'Asia/Kolkata')::date late from public.trade_message_rules m join public.trade_units u on u.id = m.unit_id and u.is_active join public.trade_docs x on x.unit_id = m.unit_id and x.doc_type = 'invoice' and x.status = 'posted' and x.due_at < now() and x.customer_id is not null
    join public.trade_customers k on k.id = x.customer_id and k.whatsapp_ok where m.kind = 'reminder' and m.enabled and m.approved and private.trade_due(x) > 0 loop
    if r.late / r.every_days < 1 then continue; end if; select * into d from public.trade_docs where id = r.id;
    if private.trade_message_queue('reminder', d, null, 'reminder:' || d.id || ':' || (r.late / r.every_days), null) is not null then n := n + 1; end if; end loop;
  return n;
end $$;
create function public.trade_message_worker(p_command text, p_payload jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare p jsonb := coalesce(p_payload, '{}'::jsonb); o public.trade_outbox; d public.trade_docs; u public.trade_units; c private.trade_ctx; v_why text; v_out jsonb := '[]'::jsonb; v_params jsonb; v_final boolean; n integer;
begin
  if p_command = 'claim' then
    perform private.trade_message_reminders();
    update public.trade_outbox set status = 'queued', lease_until = null where status = 'sending' and lease_until < clock_timestamp();
    update public.trade_outbox set status = 'failed', error = 'Not sent within 48 hours. Check that WhatsApp is set up on the server.', updated_at = clock_timestamp() where status = 'queued' and created_at < now() - interval '48 hours';
    for o in select * from public.trade_outbox where status = 'queued' and next_attempt_at <= clock_timestamp() order by created_at limit greatest(1, least(coalesce((p ->> 'limit')::integer, 20), 50)) for update skip locked loop
      v_why := private.trade_message_stale(o); if v_why is not null then update public.trade_outbox set status = 'cancelled', error = v_why, updated_at = clock_timestamp() where id = o.id; continue; end if;
      v_params := private.trade_message_params(o); update public.trade_outbox set status = 'sending', attempts = attempts + 1, lease_until = clock_timestamp() + interval '5 minutes', params = v_params, updated_at = clock_timestamp() where id = o.id;
      select * into u from public.trade_units where id = o.unit_id; c.company_id := u.company_id; c.actor_id := u.created_by; c.actor_name := 'WhatsApp'; c.app_role := 'system'; c.super := true; c.hq := true; c.factory := false; c.unit_id := u.id; d := null; select * into d from public.trade_docs where id = o.doc_id;
      v_out := v_out || (select jsonb_build_object('id', o.id, 'phone', o.phone, 'template', m.template, 'language', m.language, 'params', v_params, 'document', case when o.kind in ('quote', 'order', 'invoice') then private.trade_doc_json(c, d) || jsonb_build_object('entity', private.trade_entity_json(u.id), 'unit', jsonb_build_object('id', u.id, 'name', u.name, 'code', u.code)) end) from public.trade_message_rules m where m.unit_id = o.unit_id and m.kind = o.kind);
    end loop;
    return v_out;
  elsif p_command = 'mark' then
    select * into o from public.trade_outbox where id = (p ->> 'id')::uuid and status = 'sending' for update; if not found then return '{"ok": false}'::jsonb; end if;
    if (p ->> 'ok')::boolean then
      update public.trade_outbox set status = 'sent', provider_ref = left(p ->> 'provider_ref', 200), sent_at = clock_timestamp(), lease_until = null, error = null, updated_at = clock_timestamp() where id = o.id;
      if o.kind = 'quote' then update public.trade_docs set status = case when status = 'approved' then 'sent' else status end, data = data || jsonb_build_object('communications', coalesce(data -> 'communications', '[]'::jsonb) || jsonb_strip_nulls(jsonb_build_object('channel', 'whatsapp', 'to', o.phone, 'provider_ref', p ->> 'provider_ref', 'by', o.requested_by, 'at', clock_timestamp())),
        'follow_up_on', coalesce(data ->> 'follow_up_on', (private.business_today() + coalesce(private.trade_setting(o.unit_id, 'follow_up_days')::text::integer, 2))::text)) where id = o.doc_id; end if;
    else
      v_final := coalesce((p ->> 'permanent')::boolean, false) or o.attempts >= 5;
      update public.trade_outbox set status = case when v_final then 'failed' else 'queued' end, error = left(p ->> 'error', 300), lease_until = null, next_attempt_at = clock_timestamp() + make_interval(mins => (2 ^ least(o.attempts, 6))::integer), updated_at = clock_timestamp() where id = o.id;
      if v_final then perform private.trade_message_alert(o.id); end if;
    end if;
    return '{"ok": true}'::jsonb;
  elsif p_command = 'status' then
    -- The provider reports in any order; a message never goes back to an earlier state.
    select * into o from public.trade_outbox where provider_ref = p ->> 'provider_message_id' for update; if not found then return '{"ok": false}'::jsonb; end if;
    if p ->> 'status' in ('delivered', 'read') and o.status in ('sent', 'delivered') then update public.trade_outbox set status = p ->> 'status', updated_at = clock_timestamp() where id = o.id;
    elsif p ->> 'status' = 'failed' and o.status = 'sent' then update public.trade_outbox set status = 'failed', error = left(coalesce(p ->> 'error', 'WhatsApp could not deliver the message'), 300), updated_at = clock_timestamp() where id = o.id; perform private.trade_message_alert(o.id); end if;
    return '{"ok": true}'::jsonb;
  elsif p_command = 'inbound' then
    if btrim(lower(coalesce(p ->> 'body', ''))) not in ('stop', 'unsubscribe', 'band karo', 'बंद करो', 'बंद') then return '{"ok": false}'::jsonb; end if;
    update public.trade_customers set whatsapp_ok = false, whatsapp_ok_at = clock_timestamp(), whatsapp_ok_by = null, whatsapp_ok_note = 'Customer replied STOP' where whatsapp_ok and private.fs_phone(coalesce(nullif(btrim(whatsapp_number), ''), phone)) = private.fs_phone(p ->> 'from'); get diagnostics n = row_count;
    return jsonb_build_object('ok', n > 0, 'stopped', n);
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;
create function private.trade_message_alert(p_id uuid) returns void language plpgsql security definer set search_path = public, private as $$
declare o public.trade_outbox; u public.trade_units; c private.trade_ctx;
begin
  select * into o from public.trade_outbox where id = p_id; select * into u from public.trade_units where id = o.unit_id; c.company_id := u.company_id; c.actor_id := u.created_by; c.actor_name := 'WhatsApp'; c.app_role := 'system'; c.super := true; c.hq := true; c.unit_id := u.id;
  perform private.trade_alert(c, 'message_failed', (select site_id from public.trade_docs where id = o.doc_id), o.doc_id, 'WhatsApp message to ' || coalesce(o.party_name, o.phone) || ' was not delivered', o.error, 'message:' || o.id);
end $$;

-- ------------------------------------------------------------------ offline sales
create function private.trade_offline_post(c private.trade_ctx, p_slip uuid) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare s public.trade_offline_slips; v_priced jsonb; v_out jsonb; v_text text;
begin
  select * into s from public.trade_offline_slips where id = p_slip for update;
  begin
    v_priced := private.trade_price_doc(c, (s.payload ->> 'customer_id')::uuid, s.site_id, s.payload -> 'lines', null);
    if (v_priced #>> '{totals,grand_total}')::numeric <> s.amount and jsonb_array_length(v_priced -> 'problems') = 0 then raise exception 'The bill comes to %, but % was taken', private.trade_rupees((v_priced #>> '{totals,grand_total}')::numeric), private.trade_rupees(s.amount) using errcode = '23514'; end if;
    v_out := private.trade_cmd_sale(c, 'sale.post', s.payload || jsonb_build_object('fingerprint', v_priced ->> 'fingerprint', 'note', 'Offline slip ' || s.slip_no || ', ' || to_char(s.captured_at at time zone 'Asia/Kolkata', 'DD Mon YYYY HH24:MI')));
    update public.trade_offline_slips set status = 'posted', doc_id = (v_out ->> 'id')::uuid, problem = null, settled_by = c.actor_id, settled_at = clock_timestamp() where id = s.id; perform private.trade_alert_clear(c.unit_id, 'offline:' || s.id);
    return jsonb_build_object('slip_id', s.id, 'status', 'posted', 'id', v_out ->> 'id', 'doc_no', v_out ->> 'doc_no', 'message', s.slip_no || ' is billed as ' || (v_out ->> 'doc_no'));
  exception when others then
    -- The material and the money have already changed hands, so the slip is kept and a person decides.
    v_text := left(sqlerrm, 300); update public.trade_offline_slips set problem = v_text where id = s.id;
    perform private.trade_alert(c, 'offline_review', s.site_id, null, 'Offline sale ' || s.slip_no || ' could not be billed', v_text, 'offline:' || s.id);
    return jsonb_build_object('slip_id', s.id, 'status', 'review', 'message', s.slip_no || ' reached the server but could not be billed: ' || v_text || '. It is on the offline list for a decision.');
  end;
end $$;

create function private.trade_cmd_service(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs; o public.trade_outbox; k public.trade_customers; s public.trade_sites; r public.trade_message_rules; f public.trade_offline_slips; v_id uuid; v_text text; v_kind text; v_at timestamptz; v_ok boolean;
begin
  if p_command = 'device.register' then
    if not c.super then raise exception 'Only the dealer''s administrator registers a shared computer' using errcode = '42501'; end if;
    if (select count(*) from public.trade_devices where unit_id = c.unit_id and revoked_at is null) >= 50 then raise exception 'This dealer already has 50 shared computers' using errcode = '23514'; end if;
    insert into public.trade_devices(company_id, unit_id, name, token_hash, lock_minutes, created_by) values (c.company_id, c.unit_id, private.trade_txt(p, 'name', 'Name', 2, 60), private.trade_txt(p, 'token_hash', 'Device key', 64, 64), coalesce(private.trade_num(p, 'lock_minutes', 'Lock after', 1, 60, false)::integer, 5), c.actor_id) returning id into v_id;
    return jsonb_build_object('id', v_id, 'message', 'This computer is now a shared counter');
  elsif p_command = 'device.revoke' then
    if not c.super then raise exception 'Only the dealer''s administrator removes a shared computer' using errcode = '42501'; end if;
    update public.trade_devices set revoked_at = clock_timestamp(), revoked_by = c.actor_id where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a computer') and revoked_at is null; if not found then raise exception 'That computer is already removed' using errcode = '23514'; end if;
    return '{"message": "Removed. PINs no longer work on it."}'::jsonb;
  elsif p_command = 'pin.clear' then
    v_id := coalesce(private.trade_uid(p, 'user_id', 'a person', false), c.actor_id); if v_id <> c.actor_id and not c.super then raise exception 'Only the dealer''s administrator removes another person''s PIN' using errcode = '42501'; end if;
    delete from public.trade_pins where unit_id = c.unit_id and user_id = v_id; if not found then raise exception 'No PIN is set' using errcode = '23514'; end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_pin_removed', 'app_user', v_id, '{}'::jsonb); return '{"message": "PIN removed"}'::jsonb;

  elsif p_command = 'message.consent' then
    perform private.trade_need(c, 'customer'); v_ok := coalesce((p ->> 'ok')::boolean, false); v_text := private.trade_txt(p, 'note', 'How the customer agreed', 3, 200, v_ok);
    select * into k from public.trade_customers where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a customer') for update; if not found then raise exception 'Choose a customer' using errcode = '42501'; end if;
    if v_ok and private.fs_phone(coalesce(nullif(btrim(k.whatsapp_number), ''), k.phone)) is null then raise exception 'Record a mobile number for this customer first' using errcode = '23514'; end if;
    update public.trade_customers set whatsapp_ok = v_ok, whatsapp_ok_at = clock_timestamp(), whatsapp_ok_by = c.actor_id, whatsapp_ok_note = v_text where id = k.id; return jsonb_build_object('id', k.id, 'message', case when v_ok then 'Messages on WhatsApp are allowed' else 'No more WhatsApp messages to this customer' end);
  elsif p_command = 'message.rule' then
    if not c.super then raise exception 'Only the dealer''s administrator changes messages' using errcode = '42501'; end if;
    select * into r from public.trade_message_rules where unit_id = c.unit_id and kind = private.trade_txt(p, 'kind', 'Message', 3, 20) for update; if not found then raise exception 'Choose a message' using errcode = '22023'; end if;
    if p ?| array['template', 'language', 'approved'] then
      if not c.hq then raise exception 'Omalco records which WhatsApp templates are approved' using errcode = '42501'; end if;
      r.template := lower(private.trade_txt(p, 'template', 'Template name', 1, 120, false)); r.language := coalesce(private.trade_txt(p, 'language', 'Language', 2, 5, false), 'en'); r.approved := r.template is not null and coalesce((p ->> 'approved')::boolean, false);
      if r.template !~ '^[a-z0-9_]+$' then raise exception 'A template name has small letters, digits and _ only' using errcode = '22023'; end if; if r.language !~ '^[a-z]{2}(_[A-Z]{2})?$' then raise exception 'Write the language as en, hi or en_US' using errcode = '22023'; end if; end if;
    if p ? 'enabled' then r.enabled := (p ->> 'enabled')::boolean; end if; if p ? 'every_days' then r.every_days := private.trade_num(p, 'every_days', 'Days', 1, 90)::integer; end if;
    if r.enabled and not r.approved then raise exception 'Omalco must record the approved WhatsApp template first' using errcode = '23514'; end if;
    update public.trade_message_rules set enabled = r.enabled, template = r.template, language = r.language, approved = r.approved, every_days = r.every_days, updated_by = c.actor_id, updated_at = clock_timestamp() where unit_id = c.unit_id and kind = r.kind; return '{"message": "Saved"}'::jsonb;
  elsif p_command = 'message.send' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'a document'), array['quotation', 'proforma', 'order', 'invoice']); v_kind := private.trade_doc_kind(d.doc_type); if coalesce((p ->> 'reminder')::boolean, false) then v_kind := 'reminder'; end if;
    perform private.trade_need(c, case v_kind when 'quote' then 'quote' when 'order' then 'order' when 'reminder' then 'payment' else 'sell' end, d.site_id);
    select * into r from public.trade_message_rules where unit_id = c.unit_id and kind = v_kind; if not r.approved then raise exception 'Omalco must record the approved WhatsApp template for this message first' using errcode = '23514'; end if;
    if d.customer_id is not null and not (select whatsapp_ok from public.trade_customers where id = d.customer_id) then raise exception 'Record that the customer agreed to WhatsApp messages first' using errcode = '23514', hint = 'consent'; end if;
    if d.customer_id is null and not coalesce((p ->> 'consent')::boolean, false) then raise exception 'Ask the customer first, then tick that they agreed' using errcode = '23514'; end if;
    if private.fs_phone(coalesce(p ->> 'phone', d.party_phone, (select coalesce(nullif(btrim(whatsapp_number), ''), phone) from public.trade_customers where id = d.customer_id))) is null then raise exception 'Enter a mobile number' using errcode = '22023'; end if;
    if exists (select 1 from public.trade_outbox where unit_id = c.unit_id and doc_id = d.id and kind = v_kind and status in ('queued', 'sending')) then raise exception 'This message is already on its way' using errcode = '23514'; end if;
    v_id := private.trade_message_queue(v_kind, d, null, 'asked:' || private.trade_uid(p, 'request_id', 'the request key'), c.actor_id, p ->> 'phone', 'Agreed at the counter'); select * into o from public.trade_outbox where id = v_id; v_text := private.trade_message_stale(o);
    if v_text is not null then raise exception '%', v_text using errcode = '23514'; end if; return jsonb_build_object('id', v_id, 'message', 'On its way by WhatsApp');
  elsif p_command in ('message.retry', 'message.cancel') then
    select * into o from public.trade_outbox where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a message') for update; if not found then raise exception 'Choose a message' using errcode = '42501'; end if;
    if not (private.trade_can(c, 'sell') or private.trade_can(c, 'quote') or private.trade_can(c, 'payment')) then raise exception 'Your role at this dealer does not allow this' using errcode = '42501'; end if;
    if p_command = 'message.cancel' then if o.status <> 'queued' then raise exception 'It has already left' using errcode = '23514'; end if; update public.trade_outbox set status = 'cancelled', error = 'Stopped by ' || c.actor_name, updated_at = clock_timestamp() where id = o.id; return '{"message": "Stopped"}'::jsonb; end if;
    if o.status <> 'failed' then raise exception 'Only a failed message is sent again' using errcode = '23514'; end if;
    update public.trade_outbox set status = 'queued', attempts = 0, error = null, created_at = clock_timestamp(), next_attempt_at = clock_timestamp(), updated_at = clock_timestamp(),
      phone = coalesce((select private.fs_phone(coalesce(nullif(btrim(whatsapp_number), ''), phone)) from public.trade_customers where id = o.customer_id), phone) where id = o.id; perform private.trade_alert_clear(c.unit_id, 'message:' || o.id); return '{"message": "On its way again"}'::jsonb;

  elsif p_command = 'offline.sale' then
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'the counter')); perform private.trade_need(c, 'sell', s.id); v_at := (p ->> 'captured_at')::timestamptz;
    if v_at is null or v_at > now() + interval '10 minutes' or v_at < now() - interval '15 days' then raise exception 'Check the clock of this device: the time of the slip is not possible' using errcode = '22023'; end if;
    if jsonb_typeof(p -> 'lines') is distinct from 'array' or jsonb_array_length(p -> 'lines') not between 1 and 200 then raise exception 'The slip has no lines' using errcode = '22023'; end if;
    insert into public.trade_offline_slips(company_id, unit_id, site_id, slip_no, captured_by, captured_at, amount, party_name, payload) values (c.company_id, c.unit_id, s.id, private.trade_txt(p, 'slip_no', 'Slip number', 4, 40), c.actor_id, v_at, private.trade_num(p, 'amount', 'Amount', 0.01, 100000000), coalesce((select customer_name from public.trade_customers where unit_id = c.unit_id and id = (p ->> 'customer_id')::uuid), left(p ->> 'party_name', 160)),
      jsonb_strip_nulls(jsonb_build_object('site_id', s.id, 'customer_id', p -> 'customer_id', 'party_name', p -> 'party_name', 'party_phone', p -> 'party_phone', 'lines', p -> 'lines', 'payments', p -> 'payments', 'sop', p -> 'sop'))) returning id into v_id;
    return private.trade_offline_post(c, v_id);
  elsif p_command in ('offline.retry', 'offline.close') then
    select * into f from public.trade_offline_slips where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'an offline sale') for update; if not found then raise exception 'Choose an offline sale' using errcode = '42501'; end if; perform private.trade_need(c, 'close_day', f.site_id);
    if f.status <> 'review' then raise exception '% is already settled', f.slip_no using errcode = '23514'; end if;
    if p_command = 'offline.retry' then v_kind := private.trade_offline_post(c, f.id)::text; if v_kind::jsonb ->> 'status' = 'review' then raise exception '%', v_kind::jsonb ->> 'message' using errcode = '23514'; end if; return v_kind::jsonb; end if;
    update public.trade_offline_slips set status = 'closed', settled_by = c.actor_id, settled_at = clock_timestamp(), settle_note = private.trade_txt(p, 'note', 'How it was settled', 5, 300) where id = f.id; perform private.trade_alert_clear(c.unit_id, 'offline:' || f.id);
    return jsonb_build_object('message', f.slip_no || ' is settled');
  end if;
  return null;
end $$;

-- ------------------------------------------------------------------ reads
/* What a counter needs to go on without a connection. Rates are for quantity-free price rules only; anything else waits for the server. */
create function private.trade_offline_pack(c private.trade_ctx, p_sites uuid[]) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_day date := private.business_today(); v_sell boolean := private.trade_can(c, 'sell'); v_reg boolean := coalesce((select e.gst_registered from public.trade_units u join public.trade_legal_entities e on e.id = u.legal_entity_id where u.id = c.unit_id), false); v_single boolean := coalesce(private.trade_setting(c.unit_id, 'single_piece_always')::text::boolean, false);
begin
  return jsonb_build_object('at', clock_timestamp(), 'day', v_day, 'single_piece_always', v_single, 'lots', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'code', x.lot_code, 'token', (select token from public.trade_qr_tokens q where q.unit_id = c.unit_id and q.kind = 'lot' and q.ref_id = x.id and q.status = 'active' limit 1), 'product_id', x.product_id, 'site_id', x.site_id, 'length_mm', x.length_mm, 'free', x.qty - private.trade_open_reserved(x.id), 'status', x.status, 'location', t.code) order by x.lot_code), '[]'::jsonb)
      from (select * from public.trade_lots where unit_id = c.unit_id and site_id = any(p_sites) and qty > 0 order by updated_at desc limit 4000) x left join public.trade_locations t on t.id = x.location_id),
    'products', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'sku', q.sku, 'name', q.name, 'kind', q.kind, 'uom', case when q.kind = 'profile' then 'pcs' else q.uom end, 'finish', q.finish, 'colour', q.colour, 'series', q.series, 'kg_per_m', private.trade_kg_per_m(q), 'lengths', to_jsonb(q.standard_lengths_mm), 'pieces_per_bundle', q.pieces_per_bundle,
        'gst', case when not v_reg then 0 else q.gst_percent end, 'ready', not v_reg or (q.gst_percent is not null and q.hsn_code is not null), 'banded', exists (select 1 from public.trade_price_rules r where r.unit_id = c.unit_id and r.retired_at is null and v_day >= r.valid_from and (r.valid_to is null or v_day <= r.valid_to) and coalesce(r.min_kg, r.max_kg, r.min_qty, r.max_qty) is not null
          and (r.product_id is null or r.product_id = q.id) and (r.category is null or lower(r.category) = lower(coalesce(q.category, ''))) and (r.finish is null or lower(r.finish) = lower(coalesce(q.finish, '')))),
        'rates', case when v_sell then (select coalesce(jsonb_agg(jsonb_build_object('site_id', s.id, 'class', k, 'rate', z.p ->> 'rate', 'basis', z.p ->> 'basis')), '[]'::jsonb) from public.trade_sites s cross join unnest(array['retail', 'wholesale', 'dealer', 'project']) k cross join lateral (select private.trade_price(c.unit_id, null, k, s.id, q, 2, 2, v_day) p) z where s.unit_id = c.unit_id and s.id = any(p_sites) and s.can_sell and s.is_active and z.p ? 'rate' and not z.p ? 'problem') else '[]'::jsonb end) order by q.sku), '[]'::jsonb)
      from (select * from public.trade_products w where w.unit_id = c.unit_id and w.is_active order by exists (select 1 from public.trade_lots l where l.product_id = w.id and l.qty > 0) desc, w.sku limit 2000) q),
    'customers', case when v_sell then (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'name', coalesce(nullif(k.company_name, ''), k.customer_name), 'phone', k.phone, 'city', k.city, 'price_class', coalesce(t.price_class, 'retail'), 'special', exists (select 1 from public.trade_price_rules r where r.unit_id = c.unit_id and r.customer_id = k.id and r.retired_at is null)) order by k.customer_name), '[]'::jsonb)
      from (select * from public.trade_customers where unit_id = c.unit_id and is_active and deleted_at is null order by updated_at desc limit 2000) k left join public.trade_customer_terms t on t.unit_id = c.unit_id and t.customer_id = k.id) else '[]'::jsonb end,
    -- Work on paper-thin connections: the counts, receipts and orders somebody has to finish today.
    'open_docs', (select coalesce(jsonb_agg(z.id), '[]'::jsonb) from (select id from public.trade_docs where unit_id = c.unit_id and site_id = any(p_sites) and ((doc_type = 'count' and status in ('counting', 'recount') and private.trade_can(c, 'count')) or (doc_type = 'receipt' and status in ('expected', 'verifying') and private.trade_can(c, 'receive')) or (doc_type = 'order' and status in ('confirmed', 'partly_fulfilled') and private.trade_can(c, 'pick'))) order by coalesce(due_at, created_at) limit 25) z));
end $$;
create function private.trade_read_service(c private.trade_ctx, p_sites uuid[], p_view text, p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare v_page integer := greatest(1, least(coalesce((p ->> 'page')::integer, 1), 100000)); v_size integer := greatest(1, least(coalesce((p ->> 'size')::integer, 10), 100)); v_status text := nullif(p ->> 'status', ''); v_doc uuid := private.trade_uid(p, 'doc_id', 'a document', false); v_q text := lower(left(btrim(coalesce(p ->> 'search', '')), 80)); v_n bigint; r jsonb;
begin
  if p_view = 'logins' then
    if not c.super then raise exception 'Only the dealer''s administrator sees the logins' using errcode = '42501'; end if;
    return jsonb_build_object('rows', (select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'name', u.full_name, 'username', u.username, 'role', u.role, 'has_pin', q.user_id is not null, 'mine', u.id = c.actor_id) order by u.role, u.full_name), '[]'::jsonb) from public.app_users u left join public.trade_pins q on q.user_id = u.id where u.dealer_id = (select dealer_id from public.trade_units where id = c.unit_id) and u.is_active));
  elsif p_view = 'devices' then
    if not c.super then raise exception 'Only the dealer''s administrator sees the shared computers' using errcode = '42501'; end if;
    return jsonb_build_object('rows', (select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'lock_minutes', x.lock_minutes, 'created_at', x.created_at, 'last_used_at', x.last_used_at) order by x.name), '[]'::jsonb) from public.trade_devices x where x.unit_id = c.unit_id and x.revoked_at is null));
  elsif p_view = 'pin' then return jsonb_build_object('has_pin', exists (select 1 from public.trade_pins where user_id = c.actor_id), 'allowed', c.app_role = 'dealer_staff');
  elsif p_view = 'customer.consent' then perform private.trade_need(c, 'customer'); return (select jsonb_build_object('ok', k.whatsapp_ok, 'at', k.whatsapp_ok_at, 'note', k.whatsapp_ok_note, 'phone', private.fs_phone(coalesce(nullif(btrim(k.whatsapp_number), ''), k.phone))) from public.trade_customers k where k.unit_id = c.unit_id and k.id = private.trade_uid(p, 'id', 'a customer'));
  elsif p_view = 'message.rules' then return jsonb_build_object('rows', (select jsonb_agg(jsonb_build_object('kind', x.kind, 'enabled', x.enabled, 'template', x.template, 'language', x.language, 'approved', x.approved, 'every_days', x.every_days) order by array_position(array['quote', 'order', 'invoice', 'payment', 'reminder'], x.kind)) from public.trade_message_rules x where x.unit_id = c.unit_id));
  elsif p_view = 'outbox' then
    if not (private.trade_can(c, 'sell') or private.trade_can(c, 'quote') or private.trade_can(c, 'finance_view')) then raise exception 'Messages need a sales or finance role' using errcode = '42501'; end if;
    with g as (select x.*, d.doc_no, d.doc_type from public.trade_outbox x left join public.trade_docs d on d.id = x.doc_id where x.unit_id = c.unit_id and (d.id is null or d.site_id = any(p_sites)) and (v_doc is null or x.doc_id = v_doc) and (v_status is null or x.status = v_status) and (v_q = '' or strpos(lower(concat_ws(' ', x.party_name, x.phone, d.doc_no)), v_q) > 0))
    select (select count(*) from g), coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'kind', z.kind, 'doc_id', z.doc_id, 'doc_no', z.doc_no, 'party', z.party_name, 'phone', z.phone, 'status', z.status, 'error', z.error, 'auto', z.requested_by is null, 'at', z.created_at, 'sent_at', z.sent_at) order by z.created_at desc), '[]'::jsonb) into v_n, r from (select * from g order by created_at desc limit v_size offset (v_page - 1) * v_size) z;
    return jsonb_build_object('rows', r, 'total', v_n, 'page', v_page, 'size', v_size, 'counts', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) n from public.trade_outbox where unit_id = c.unit_id group by 1) y));
  elsif p_view = 'offline.slips' then
    if not private.trade_can(c, 'sell') and not private.trade_can(c, 'close_day') and not private.trade_can(c, 'finance_view') then raise exception 'Offline sales need a sales role' using errcode = '42501'; end if;
    with g as (select x.*, w.name site, u.full_name who, d.doc_no from public.trade_offline_slips x join public.trade_sites w on w.id = x.site_id left join public.app_users u on u.id = x.captured_by left join public.trade_docs d on d.id = x.doc_id where x.unit_id = c.unit_id and x.site_id = any(p_sites) and (v_status is null or x.status = v_status) and (v_q = '' or strpos(lower(concat_ws(' ', x.slip_no, x.party_name, d.doc_no)), v_q) > 0))
    select (select count(*) from g), coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'slip_no', z.slip_no, 'site', z.site, 'party', z.party_name, 'amount', z.amount, 'status', z.status, 'problem', z.problem, 'by', z.who, 'at', z.captured_at, 'doc_id', z.doc_id, 'doc_no', z.doc_no, 'note', z.settle_note, 'can_settle', z.status = 'review' and private.trade_can(c, 'close_day', z.site_id),
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('sku', q.sku, 'qty', y ->> 'qty', 'length_mm', y ->> 'length_mm')), '[]'::jsonb) from jsonb_array_elements(z.payload -> 'lines') y left join public.trade_products q on q.id::text = y ->> 'product_id' and q.unit_id = c.unit_id)) order by z.created_at desc), '[]'::jsonb) into v_n, r from (select * from g order by created_at desc limit v_size offset (v_page - 1) * v_size) z;
    return jsonb_build_object('rows', r, 'total', v_n, 'page', v_page, 'size', v_size, 'review', (select count(*) from public.trade_offline_slips where unit_id = c.unit_id and site_id = any(p_sites) and status = 'review'));
  elsif p_view = 'offline.pack' then return private.trade_offline_pack(c, p_sites);
  end if;
  raise exception 'Unknown view' using errcode = '22023';
end $$;

-- The search bar: every dealer the person may open, each within the person's sites and rights there.
create function public.trade_search(p_query text, p_limit integer default 12) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare w record; u record; c private.trade_ctx; v_sites uuid[]; v_q text := lower(left(btrim(coalesce(p_query, '')), 80)); v_norm text := private.trade_norm(left(coalesce(p_query, ''), 80)); v_out jsonb := '[]'::jsonb; v_max integer := greatest(1, least(coalesce(p_limit, 12), 30)); v_party boolean;
begin
  if length(v_q) < 2 then return v_out; end if; begin select * into w from private.trade_who(); exception when insufficient_privilege then return v_out; end;
  for u in select x.id, x.name, x.code from public.trade_units x where x.company_id = w.company_id and x.is_active and (x.dealer_id = w.dealer_id or (w.dealer_id is null and (w.role in ('owner', 'admin') or exists (select 1 from public.trade_staff s where s.unit_id = x.id and s.user_id = w.actor_id and s.is_active)))) order by x.name loop
    begin c := private.trade_context(u.id); exception when insufficient_privilege then continue; end; v_sites := private.trade_sites_visible(c); v_party := private.trade_can(c, 'customer') or private.trade_can(c, 'finance_view') or private.trade_can(c, 'sell');
    v_out := v_out || (select coalesce(jsonb_agg(to_jsonb(z) || jsonb_build_object('unit_id', u.id, 'unit', u.name)), '[]'::jsonb) from (
      select * from (select 'document' kind, d.id, d.doc_no number, d.doc_type type, d.status, case when d.customer_id is null or v_party then d.party_name end detail, case when private.trade_norm(d.doc_no) = v_norm then 0 when length(v_norm) >= 2 and strpos(private.trade_norm(d.doc_no), v_norm) > 0 then 1 else 2 end rank from public.trade_docs d where d.unit_id = u.id and (d.site_id = any(v_sites) or d.to_site_id = any(v_sites))
        and ((length(v_norm) >= 2 and strpos(private.trade_norm(d.doc_no), v_norm) > 0) or (length(v_norm) >= 3 and strpos(private.trade_norm(d.source_ref), v_norm) > 0) or (v_party and strpos(lower(coalesce(d.party_name, '')), v_q) > 0)) order by 7, d.created_at desc limit v_max) a
      union all select * from (select 'bundle', l.id, l.lot_code, null::text, l.status, q.sku || ' ' || q.name, case when private.trade_norm(l.lot_code) = v_norm then 0 else 1 end from public.trade_lots l join public.trade_products q on q.id = l.product_id where l.unit_id = u.id and l.site_id = any(v_sites) and length(v_norm) >= 3 and strpos(private.trade_norm(l.lot_code), v_norm) > 0 order by 7, l.created_at desc limit 6) b
      union all select * from (select 'product', q.id, q.sku, null::text, case when q.is_active then 'active' else 'inactive' end, concat_ws(' ', q.name, q.finish, q.colour), case when private.trade_norm(q.sku) = v_norm then 0 else 1 end from public.trade_products q where q.unit_id = u.id and ((length(v_norm) >= 2 and strpos(private.trade_norm(q.sku), v_norm) > 0) or strpos(lower(q.name), v_q) > 0) order by 7, q.sku limit 6) e
      union all select * from (select 'customer', k.id, coalesce(nullif(k.company_name, ''), k.customer_name), null::text, 'active', concat_ws(' ', k.phone, k.city, k.gst_number), 1 from public.trade_customers k where v_party and k.unit_id = u.id and k.is_active and k.deleted_at is null and (strpos(lower(concat_ws(' ', k.customer_name, k.company_name, k.gst_number, k.city)), v_q) > 0 or (v_q ~ '^[0-9 +-]{6,}$' and strpos(regexp_replace(coalesce(k.phone, ''), '[^0-9]', '', 'g'), right(regexp_replace(v_q, '[^0-9]', '', 'g'), 10)) > 0)) order by k.customer_name limit 6) g) z);
  end loop;
  return (select coalesce(jsonb_agg(x order by (x ->> 'rank')::integer, n), '[]'::jsonb) from (select x, n from jsonb_array_elements(v_out) with ordinality y(x, n) order by (x ->> 'rank')::integer, n limit v_max) z);
end $$;

-- ------------------------------------------------------------------ the two gateways learn the new commands and views; the sender wakes for them
do $$
declare x text[]; v_def text; v_hits integer;
begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'    when split_part(p_command, ''.'', 1) = ''import'' then', E'    when split_part(p_command, ''.'', 1) in (''device'', ''pin'', ''message'', ''offline'') then private.trade_cmd_service(c, p_command, p)\n    when split_part(p_command, ''.'', 1) = ''import'' then'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view in (''logins'', ''devices'', ''pin'', ''message.rules'', ''customer.consent'', ''outbox'', ''offline.slips'', ''offline.pack'') then return private.trade_read_service(c, v_sites, p_view, p); end if;\n  case p_view\n  when ''context'' then'],
    ['private.fs_comms_poke', E'     and not exists (select 1 from public.report_schedule_runs where state = ''queued'') then', E'     and not exists (select 1 from public.report_schedule_runs where state = ''queued'')\n     and not exists (select 1 from public.trade_outbox where status = ''queued'' and next_attempt_at <= clock_timestamp()) then']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The gateway % is not the expected one (%)', x[1], v_hits; end if; execute replace(v_def, x[2], x[3]); end loop;
end $$;

do $$ declare t text; f record; r record; begin
  foreach t in array array['trade_devices', 'trade_pins', 'trade_message_rules', 'trade_outbox', 'trade_offline_slips'] loop execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from public, anon, authenticated, service_role', t); end loop;
  -- PINs and device keys never enter the change log; setting and removing them is logged by name above.
  foreach t in array array['trade_message_rules', 'trade_offline_slips'] loop execute format('create trigger zz_trade_history after insert or update or delete on public.%I for each row execute function private.audit_row_change(''trade'')', t); end loop;
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name like 'trade\_%' order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
revoke all on function public.trade_staff_password_reset(uuid), public.trade_pin_worker(text, jsonb), public.trade_message_worker(text, jsonb), public.trade_search(text, integer) from public, anon, authenticated, service_role;
grant execute on function public.trade_staff_password_reset(uuid), public.trade_search(text, integer) to authenticated;
grant execute on function public.trade_pin_worker(text, jsonb), public.trade_message_worker(text, jsonb) to service_role;
commit;
