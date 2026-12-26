-- What customers write to a dealer's own WhatsApp number or email address becomes an enquiry of that dealer, and one place to
-- read and answer it. The number or address a message was sent to decides the dealer; nothing inside the message can.
begin;
set local lock_timeout = '5s';

-- ------------------------------------------------------------------ the dealer's own number and address
create table public.trade_channels (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, site_id uuid not null, channel text not null check (channel in ('whatsapp', 'email')), address text not null, label text not null check (length(btrim(label)) between 3 and 80),
  is_active boolean not null default true, created_by uuid not null, created_at timestamptz not null default clock_timestamp(), closed_by uuid, closed_at timestamptz,
  unique (unit_id, id), check (case channel when 'whatsapp' then address ~ '^[0-9]{5,25}$' else address ~ '^[^[:space:]@A-Z]+@[^[:space:]@A-Z]+\.[^[:space:]@A-Z]+$' and length(address) <= 254 end), check (is_active = (closed_at is null)),
  foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (unit_id, site_id) references public.trade_sites(unit_id, id));
create unique index trade_channels_once on public.trade_channels(channel, address) where is_active;
create unique index trade_channels_one on public.trade_channels(unit_id, channel) where is_active;

-- One conversation per contact of a number or address.
create table public.trade_conversations (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, site_id uuid not null, channel_id uuid not null, channel text not null check (channel in ('whatsapp', 'email')), contact text not null check (length(contact) between 5 and 254), contact_name text check (length(contact_name) <= 160),
  customer_id uuid, enquiry_id uuid references public.trade_docs(id), thread_ref text check (length(thread_ref) <= 400), subject text check (length(subject) <= 200),
  handler text not null default 'ai' check (handler in ('ai', 'person')), taken_by uuid, taken_at timestamptz, reason text check (length(reason) <= 500),   -- "person": the AI stays silent
  waiting boolean not null default false, read_upto timestamptz, last_in_at timestamptz, last_out_at timestamptz, last_text text, stopped_at timestamptz, created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  unique (unit_id, id), unique (channel_id, contact), check (handler = 'person' or (taken_by is null and reason is null)),
  foreign key (company_id, unit_id) references public.trade_units(company_id, id), foreign key (unit_id, site_id) references public.trade_sites(unit_id, id), foreign key (unit_id, channel_id) references public.trade_channels(unit_id, id), foreign key (unit_id, customer_id) references public.trade_customers(unit_id, id));
create index trade_conversations_list on public.trade_conversations(unit_id, waiting, updated_at desc);

alter table public.trade_messages alter column doc_id drop not null, add column conversation_id uuid references public.trade_conversations(id), add column outbox_id uuid references public.trade_outbox(id), add column verified boolean not null default true,
  add constraint trade_messages_place check (doc_id is not null or conversation_id is not null);
create index trade_messages_talk on public.trade_messages(conversation_id, created_at) where conversation_id is not null;
create unique index trade_messages_outbox on public.trade_messages(outbox_id) where outbox_id is not null;
/* A message never changes. The one thing that may: which enquiry of the same conversation it belongs to. */
create function private.trade_guard_message() returns trigger language plpgsql set search_path = public, private as $$
begin
  if tg_op = 'UPDATE' and old.conversation_id is not null and to_jsonb(new) - 'doc_id' = to_jsonb(old) - 'doc_id' and exists (select 1 from public.trade_docs d where d.id = new.doc_id and d.unit_id = old.unit_id and d.doc_type = 'enquiry') then return new; end if;
  raise exception 'A message cannot be changed or deleted' using errcode = '42501';
end $$;
drop trigger a_trade_immutable on public.trade_messages;
create trigger a_trade_immutable before update or delete on public.trade_messages for each row execute function private.trade_guard_message();

-- What came with a message. "read": its text is here. "person": kept, but somebody has to look at it. Nothing is ever guessed from a file.
create table public.trade_message_files (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, message_id uuid not null references public.trade_messages(id), file_name text not null check (length(file_name) between 1 and 200), mime text not null check (length(mime) between 1 and 120), size_bytes integer check (size_bytes >= 0), source_ref text check (length(source_ref) <= 400),
  status text not null default 'waiting' check (status in ('waiting', 'read', 'person', 'refused', 'failed')), storage_path text unique, sha256 text check (sha256 ~ '^[a-f0-9]{64}$'), body text check (length(body) <= 12000), note text check (length(note) <= 300), created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  check ((status = 'read') = (body is not null)), foreign key (company_id, unit_id) references public.trade_units(company_id, id));
create index trade_message_files_of on public.trade_message_files(message_id);
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types) values ('trade-inbox', 'trade-inbox', false, 15728640, array['text/plain', 'text/csv', 'application/pdf', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'image/jpeg', 'image/png', 'image/webp', 'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr']) on conflict (id) do nothing;

-- Work done in the background: saved, leased, tried again, and each piece done once.
create table public.trade_jobs (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, kind text not null check (kind in ('file', 'read', 'paper', 'follow')), conversation_id uuid not null references public.trade_conversations(id), enquiry_id uuid references public.trade_docs(id), file_id uuid references public.trade_message_files(id),
  dedupe_key text not null, status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'cancelled')), run_at timestamptz not null default clock_timestamp(), attempts integer not null default 0, lease_until timestamptz, lease_key uuid, upto timestamptz, started_at timestamptz, result text check (length(result) <= 300), error text check (length(error) <= 500),
  created_at timestamptz not null default clock_timestamp(), finished_at timestamptz, unique (unit_id, dedupe_key), check (kind <> 'file' or file_id is not null), foreign key (company_id, unit_id) references public.trade_units(company_id, id));
create index trade_jobs_due on public.trade_jobs(run_at) where status in ('queued', 'running');
-- However many messages arrive together, one reading waits for them.
create unique index trade_jobs_one_read on public.trade_jobs(conversation_id) where kind = 'read' and status = 'queued';

-- ------------------------------------------------------------------ the outbox also carries written answers, email, proposals and doubt
alter table public.trade_message_rules drop constraint trade_message_rules_kind_check;
alter table public.trade_message_rules add constraint trade_message_rules_kind_check check (kind in ('quote', 'order', 'ready', 'invoice', 'payment', 'reminder', 'followup'));
insert into public.trade_message_rules(company_id, unit_id, kind) select company_id, id, 'followup' from public.trade_units on conflict do nothing;
alter table public.trade_outbox drop constraint trade_outbox_kind_check, drop constraint trade_outbox_status_check, drop constraint trade_outbox_check, alter column phone drop not null,
  add column channel text not null default 'whatsapp' check (channel in ('whatsapp', 'email')), add column email text check (length(email) <= 254), add column conversation_id uuid references public.trade_conversations(id), add column subject text check (length(subject) <= 200), add column body text check (length(body) between 1 and 4000),
  add column by_ai boolean not null default false, add column decided_by uuid, add column decided_at timestamptz,
  add constraint trade_outbox_kind_check check (kind in ('quote', 'order', 'ready', 'invoice', 'payment', 'reminder', 'followup', 'reply', 'ask', 'confirm')),
  -- held: waits for a person's approval. simulated: what the AI would have sent. unsure: it may have arrived; only a person decides.
  add constraint trade_outbox_status_check check (status in ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'cancelled', 'unsure', 'held', 'simulated')),
  add constraint trade_outbox_about check (doc_id is not null or payment_id is not null or conversation_id is not null), add constraint trade_outbox_to check (case channel when 'whatsapp' then phone is not null else email is not null and conversation_id is not null end), add constraint trade_outbox_talk check (conversation_id is null or body is not null);
create index trade_outbox_talk_list on public.trade_outbox(conversation_id, created_at) where conversation_id is not null;

create function private.trade_inbox_rules(p_company uuid, p_unit uuid) returns void language sql security definer set search_path = public, private as $$
  insert into public.trade_alert_rules(company_id, unit_id, event_key, label, roles, priority, escalate_roles) values
    (p_company, p_unit, 'customer_message', 'A customer wrote again', array['sales_executive', 'sales_manager'], 'normal', array['sales_manager']),
    (p_company, p_unit, 'message_unsure', 'A message may not have arrived', array['sales_executive', 'sales_manager'], 'high', array['sales_manager']) on conflict do nothing $$;
create function private.trade_seed_inbox() returns trigger language plpgsql security definer set search_path = public, private as $$ begin perform private.trade_inbox_rules(new.company_id, new.id); return new; end $$;
create trigger zzz_trade_seed_inbox after insert on public.trade_units for each row execute function private.trade_seed_inbox();
select private.trade_inbox_rules(company_id, id) from public.trade_units;

-- ------------------------------------------------------------------ small rules in one place
/* WhatsApp lets a business write freely for 24 hours after the customer's last message. Ten minutes are kept back so that nothing leaves too late. */
create function private.trade_talk_until(v public.trade_conversations) returns timestamptz language sql immutable set search_path = pg_catalog as $$ select case when v.channel = 'whatsapp' then v.last_in_at + interval '23 hours 50 minutes' end $$;
create function private.trade_talk_open(v public.trade_conversations) returns boolean language sql stable set search_path = public, private as $$ select v.channel = 'email' or coalesce(private.trade_talk_until(v) > clock_timestamp(), false) $$;
create function private.trade_is_stop(p text) returns boolean language sql immutable set search_path = pg_catalog as $$ select btrim(lower(coalesce(p, '')), E' .!\n\t') in ('stop', 'unsubscribe', 'band karo', 'बंद करो', 'बंद') $$;
create function private.trade_is_start(p text) returns boolean language sql immutable set search_path = pg_catalog as $$ select btrim(lower(coalesce(p, '')), E' .!\n\t') in ('start', 'subscribe', 'shuru karo', 'chalu karo', 'शुरू करो', 'शुरू', 'चालू करो') $$;
create function private.trade_dealer_name(p_unit uuid) returns text language sql stable security definer set search_path = public, private as $$ select coalesce(e.legal_name, u.name) from public.trade_units u left join public.trade_legal_entities e on e.id = u.legal_entity_id where u.id = p_unit $$;
/* The one saved customer with this number or address. Two hits are nobody: a person decides. */
create function private.trade_customer_by(p_unit uuid, p_channel text, p_contact text) returns uuid language sql stable security definer set search_path = public, private as $$
  select case when count(*) = 1 then (array_agg(x.id))[1] end from public.trade_customers x where x.unit_id = p_unit and x.is_active and x.deleted_at is null
    and case when p_channel = 'email' then lower(btrim(x.email)) = p_contact else p_contact in (private.fs_phone(x.whatsapp_number), private.fs_phone(x.phone)) end $$;
/* Everything the customer wrote for one enquiry, with the text of the files. */
create function private.trade_said(p_enquiry uuid) returns text language sql stable security definer set search_path = public, private as $$
  select string_agg(m.body || coalesce(E'\n' || (select string_agg(x.body, E'\n') from public.trade_message_files x where x.message_id = m.id and x.status = 'read'), ''), E'\n' order by m.created_at) from public.trade_messages m where m.doc_id = p_enquiry and m.direction = 'in' $$;
create function private.trade_files_json(p_message uuid) returns jsonb language sql stable security definer set search_path = public, private as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.file_name, 'mime', x.mime, 'size', x.size_bytes, 'status', x.status, 'text', x.body, 'note', x.note, 'kept', x.storage_path is not null) order by x.created_at, x.file_name), '[]'::jsonb) from public.trade_message_files x where x.message_id = p_message $$;
/* The enquiry a new message belongs to: the one in work, unless it is finished or a month has passed. */
create function private.trade_talk_enquiry(v public.trade_conversations) returns public.trade_docs language plpgsql stable security definer set search_path = public, private as $$
declare d public.trade_docs; q public.trade_docs;
begin
  select * into d from public.trade_docs where id = v.enquiry_id; if not found or d.status in ('converted', 'lost', 'cancelled') or v.last_in_at < now() - interval '30 days' then return null; end if;
  if d.status = 'quoted' then select * into q from public.trade_docs where parent_id = d.id and doc_type in ('quotation', 'proforma') order by created_at desc limit 1; if q.status in ('rejected', 'cancelled', 'expired', 'converted') then return null; end if; end if;
  return d;
end $$;
/* Filled in by the AI sales migration: a message arrived, or an answer left. */
create function private.trade_sales_heard(v public.trade_conversations, d public.trade_docs) returns boolean language sql security definer set search_path = public, private as $$ select false $$;
create function private.trade_sales_sent(o public.trade_outbox) returns void language sql security definer set search_path = public, private as $$ select null::void $$;

-- ------------------------------------------------------------------ sending
create function private.trade_talk_send(v public.trade_conversations, p_kind text, p_doc uuid, p_body text, p_by uuid, p_key text, p_ai boolean default false, p_status text default 'queued') returns uuid language plpgsql security definer set search_path = public, private as $$
declare v_id uuid;
begin
  insert into public.trade_outbox(company_id, unit_id, kind, doc_id, customer_id, phone, email, channel, conversation_id, party_name, subject, body, status, by_ai, requested_by, dedupe_key)
  values (v.company_id, v.unit_id, p_kind, p_doc, v.customer_id, case when v.channel = 'whatsapp' then v.contact end, case when v.channel = 'email' then v.contact end, v.channel, v.id, coalesce(v.contact_name, v.contact), case when v.channel = 'email' then left('Re: ' || coalesce(nullif(regexp_replace(v.subject, '^(\s*re:\s*)+', '', 'i'), ''), 'Your enquiry to ' || private.trade_dealer_name(v.unit_id)), 200) end, p_body, p_status, p_ai, p_by, p_key)
  on conflict (unit_id, dedupe_key) do nothing returning id into v_id; return v_id;
end $$;
/* Why an answer in a conversation must not leave any more. */
create function private.trade_talk_stale(o public.trade_outbox) returns text language plpgsql stable security definer set search_path = public, private as $$
declare v public.trade_conversations; d public.trade_docs;
begin
  select * into v from public.trade_conversations where id = o.conversation_id;
  if v.stopped_at is not null then return 'The customer asked for no messages'; end if;
  if not exists (select 1 from public.trade_channels where id = v.channel_id and is_active) then return 'This number or address is no longer used'; end if;
  if o.kind = 'quote' then select * into d from public.trade_docs where id = o.doc_id; if d.status not in ('approved', 'sent', 'accepted', 'converted') or d.valid_until < private.business_today() then return 'The document is no longer valid'; end if; end if;
  if o.by_ai and v.handler = 'person' and o.decided_by is null then return 'A person took the conversation over'; end if;
  if o.by_ai and o.kind in ('ask', 'confirm', 'followup') and v.last_in_at > o.created_at then return 'The customer wrote again before this left'; end if;
  return null;
end $$;
/* Takes one answer out of the queue. Inside 24 hours it is written freely; later WhatsApp needs an approved template and a customer who agreed. */
create function private.trade_talk_claim(o public.trade_outbox) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v public.trade_conversations; h public.trade_channels; r public.trade_message_rules; d public.trade_docs; c private.trade_ctx := private.trade_system_ctx(o.unit_id); v_doc jsonb; v_params jsonb;
begin
  select * into v from public.trade_conversations where id = o.conversation_id; select * into h from public.trade_channels where id = v.channel_id;
  if o.kind = 'quote' then select * into d from public.trade_docs where id = o.doc_id; v_doc := private.trade_doc_json(c, d) || jsonb_build_object('entity', private.trade_entity_json(o.unit_id), 'unit', (select jsonb_build_object('id', id, 'name', name, 'code', code) from public.trade_units where id = o.unit_id)); end if;
  if not private.trade_talk_open(v) then
    select * into r from public.trade_message_rules where unit_id = o.unit_id and kind = o.kind and approved;
    if r.kind is null or not coalesce((select whatsapp_ok from public.trade_customers where id = v.customer_id), false) then
      update public.trade_outbox set status = case when o.kind = 'followup' then 'cancelled' else 'failed' end, error = 'The customer last wrote more than 24 hours ago, so WhatsApp does not take this message. Call the customer, or wait until they write.', updated_at = clock_timestamp() where id = o.id;
      if o.kind <> 'followup' then perform private.trade_message_alert(o.id); end if; return null; end if;
    v_params := private.trade_message_params(o);
  end if;
  update public.trade_outbox set status = 'sending', attempts = attempts + 1, lease_until = clock_timestamp() + interval '5 minutes', params = v_params, updated_at = clock_timestamp() where id = o.id;
  return jsonb_strip_nulls(jsonb_build_object('id', o.id, 'channel', o.channel, 'phone', o.phone, 'email', o.email, 'from', h.address, 'dealer', private.trade_dealer_name(o.unit_id), 'subject', o.subject, 'thread', v.thread_ref, 'text', case when v_params is null then o.body end, 'template', r.template, 'language', r.language, 'params', v_params, 'document', v_doc));
end $$;
/* It left: the conversation, the enquiry and what the AI may read next know it. */
create function private.trade_talk_sent(o public.trade_outbox) returns void language plpgsql security definer set search_path = public, private as $$
declare v public.trade_conversations;
begin
  if o.conversation_id is null then return; end if; select * into v from public.trade_conversations where id = o.conversation_id for update;
  insert into public.trade_messages(company_id, unit_id, doc_id, conversation_id, outbox_id, direction, channel, body, sender, recorded_by) values (o.company_id, o.unit_id, v.enquiry_id, v.id, o.id, 'out', o.channel, o.body, case when o.by_ai then 'AI sales' else (select full_name from public.app_users where id = o.requested_by) end, coalesce(o.decided_by, o.requested_by)) on conflict do nothing;
  update public.trade_conversations set last_out_at = clock_timestamp(), last_text = left(o.body, 200), waiting = case when v.last_in_at > o.created_at then waiting else false end, updated_at = clock_timestamp() where id = v.id;
  perform private.trade_alert_clear(o.unit_id, 'talk:' || v.id); perform private.trade_sales_sent(o);
end $$;
create function private.trade_unsure(p_id uuid, p_why text) returns void language plpgsql security definer set search_path = public, private as $$
declare o public.trade_outbox;
begin
  update public.trade_outbox set status = 'unsure', error = left(coalesce(p_why, 'The connection broke while it was sent. It may have arrived.'), 300), lease_until = null, updated_at = clock_timestamp() where id = p_id and status = 'sending' returning * into o; if not found then return; end if;
  perform private.trade_alert(private.trade_system_ctx(o.unit_id), 'message_unsure', coalesce((select site_id from public.trade_docs where id = o.doc_id), (select site_id from public.trade_conversations where id = o.conversation_id)), o.doc_id, 'Did the message reach ' || coalesce(o.party_name, o.phone, o.email) || '?', 'It is not sent again by itself. Ask the customer, then record what is true.', 'unsure:' || o.id);
end $$;
/* The sender stopped in the middle: the message may be out. It is never sent a second time by itself. */
create function private.trade_unsure_late() returns void language plpgsql security definer set search_path = public, private as $$
declare r record; begin for r in select id from public.trade_outbox where status = 'sending' and lease_until < clock_timestamp() for update skip locked loop perform private.trade_unsure(r.id, null); end loop; end $$;

-- ------------------------------------------------------------------ receiving: only the server, after it checked the signature or the secret
create function private.trade_inbox_receive(p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare h public.trade_channels; u public.trade_units; v public.trade_conversations; d public.trade_docs; m public.trade_messages; c private.trade_ctx; x jsonb; v_from text; v_ref text := left(btrim(p ->> 'id'), 300); v_body text := btrim(coalesce(p ->> 'body', '')); v_rest text; v_at timestamptz; v_files jsonb := case when jsonb_typeof(p -> 'files') = 'array' then p -> 'files' else '[]'::jsonb end; v_name text := nullif(left(btrim(p ->> 'name'), 160), ''); v_id uuid; v_new boolean := false; v_out jsonb := '[]'::jsonb; v_read boolean;
begin
  select * into h from public.trade_channels where channel = p ->> 'channel' and address = lower(btrim(p ->> 'to')) and is_active; if not found then return '{"known": false}'::jsonb; end if;
  select * into u from public.trade_units where id = h.unit_id; if not u.is_active then return '{"known": true, "refused": "closed"}'::jsonb; end if;
  v_from := case h.channel when 'email' then lower(btrim(p ->> 'from')) else private.fs_phone(p ->> 'from') end;
  if v_from is null or v_ref is null or v_ref = '' or (h.channel = 'email' and (v_from !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' or length(v_from) > 254 or v_from = h.address)) then return '{"known": true, "refused": "sender"}'::jsonb; end if;
  perform pg_advisory_xact_lock(hashtextextended('trade_talk:' || h.id || ':' || v_from, 0));
  select * into m from public.trade_messages where unit_id = u.id and provider_message_id = v_ref;
  if found then return jsonb_build_object('known', true, 'repeat', true, 'message_id', m.id, 'unit_id', u.id, 'files', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', file_name, 'mime', mime, 'ref', source_ref) order by created_at), '[]'::jsonb) from public.trade_message_files where message_id = m.id and status = 'waiting')); end if;
  c := private.trade_system_ctx(u.id); c.actor_name := coalesce(v_name, v_from); v_at := least(coalesce((p ->> 'at')::timestamptz, clock_timestamp()), clock_timestamp());
  insert into public.trade_conversations(company_id, unit_id, site_id, channel_id, channel, contact, contact_name) values (u.company_id, u.id, h.site_id, h.id, h.channel, v_from, v_name) on conflict (channel_id, contact) do nothing;
  select * into v from public.trade_conversations where channel_id = h.id and contact = v_from for update;
  if (select count(*) from public.trade_messages where conversation_id = v.id and direction = 'in' and created_at > now() - interval '1 hour') >= 200 then return '{"known": true, "refused": "too_many"}'::jsonb; end if;
  if v.customer_id is null then v.customer_id := private.trade_customer_by(u.id, h.channel, v_from); end if;
  if h.channel = 'email' and nullif(btrim(p ->> 'subject'), '') is not null then v.subject := left(btrim(p ->> 'subject'), 200); if v_body !~* '^\s*(stop|unsubscribe|confirm)' then v_body := 'Subject: ' || v.subject || E'\n\n' || v_body; end if; end if;
  if length(v_body) > 8000 then v_rest := left(substr(v_body, 8001), 12000); v_body := left(v_body, 8000); end if;
  if v_body = '' then v_body := coalesce('Sent a file: ' || (select string_agg(left(coalesce(y ->> 'name', 'file'), 100), ', ') from (select y from jsonb_array_elements(v_files) y limit 10) z), 'Sent something this system cannot show'); end if;

  if private.trade_is_stop(v_body) or private.trade_is_start(v_body) then
    insert into public.trade_messages(company_id, unit_id, doc_id, conversation_id, direction, channel, body, sender, provider_message_id) values (u.company_id, u.id, v.enquiry_id, v.id, 'in', h.channel, v_body, coalesce(v_name, v_from), v_ref);
    update public.trade_conversations set stopped_at = case when private.trade_is_stop(v_body) then clock_timestamp() end, customer_id = v.customer_id, last_in_at = v_at, last_text = v_body, updated_at = clock_timestamp() where id = v.id;
    if private.trade_is_stop(v_body) then
      if h.channel = 'whatsapp' then update public.trade_customers set whatsapp_ok = false, whatsapp_ok_at = clock_timestamp(), whatsapp_ok_by = null, whatsapp_ok_note = 'Customer replied STOP' where unit_id = u.id and whatsapp_ok and private.fs_phone(coalesce(nullif(btrim(whatsapp_number), ''), phone)) = v_from; end if;
      update public.trade_outbox set status = 'cancelled', error = 'The customer asked for no messages', updated_at = clock_timestamp() where conversation_id = v.id and status in ('queued', 'held'); end if;
    return jsonb_build_object('known', true, 'stopped', private.trade_is_stop(v_body), 'files', '[]'::jsonb);
  end if;

  d := private.trade_talk_enquiry(v);
  if d.id is null then
    v_new := true; d := private.trade_doc_new(c, 'enquiry', h.site_id, 'received', jsonb_strip_nulls(jsonb_build_object('customer_id', v.customer_id, 'party_name', coalesce((select coalesce(nullif(company_name, ''), customer_name) from public.trade_customers where id = v.customer_id), v_name, v_from), 'party_phone', case when h.channel = 'whatsapp' then v_from end, 'source_kind', h.channel, 'data', jsonb_build_object('entry', 'message', 'conversation_id', v.id))));
  end if;
  insert into public.trade_messages(company_id, unit_id, doc_id, conversation_id, direction, channel, body, sender, provider_message_id, verified) values (u.company_id, u.id, d.id, v.id, 'in', h.channel, v_body, coalesce(v_name, v_from), v_ref, coalesce((p ->> 'verified')::boolean, h.channel = 'whatsapp')) returning * into m;
  if v_rest is not null then insert into public.trade_message_files(company_id, unit_id, message_id, file_name, mime, status, body) values (u.company_id, u.id, m.id, 'Rest of the message', 'text/plain', 'read', v_rest); end if;
  for x in select value from jsonb_array_elements(v_files) limit 10 loop
    insert into public.trade_message_files(company_id, unit_id, message_id, file_name, mime, size_bytes, source_ref) values (u.company_id, u.id, m.id, left(coalesce(nullif(btrim(x ->> 'name'), ''), 'file'), 200), left(coalesce(nullif(lower(btrim(x ->> 'mime')), ''), 'unknown'), 120), (x ->> 'size')::integer, left(x ->> 'ref', 400)) returning id into v_id;
    v_out := v_out || jsonb_build_object('id', v_id, 'name', x ->> 'name', 'mime', x ->> 'mime', 'ref', x ->> 'ref');
    if x ->> 'ref' is not null then insert into public.trade_jobs(company_id, unit_id, kind, conversation_id, enquiry_id, file_id, dedupe_key) values (u.company_id, u.id, 'file', v.id, d.id, v_id, 'file:' || v_id); end if;
  end loop;
  update public.trade_conversations set customer_id = v.customer_id, contact_name = coalesce(v_name, contact_name), enquiry_id = d.id, subject = v.subject, thread_ref = coalesce(left(p ->> 'thread', 400), thread_ref), waiting = true, last_in_at = greatest(coalesce(last_in_at, v_at), v_at), last_text = left(v_body, 200), stopped_at = null, updated_at = clock_timestamp() where id = v.id returning * into v;
  v_read := private.trade_sales_heard(v, d);
  if v_new then perform private.trade_alert(c, 'enquiry_received', d.site_id, d.id, d.doc_no || ' from ' || d.party_name, left(v_body, 300), 'enquiry:' || d.id);
  elsif not v_read then perform private.trade_alert(c, 'customer_message', d.site_id, d.id, coalesce(v.contact_name, v.contact) || ' wrote again', left(v_body, 300), 'talk:' || v.id); end if;
  return jsonb_build_object('known', true, 'unit_id', u.id, 'conversation_id', v.id, 'enquiry_id', d.id, 'doc_no', d.doc_no, 'message_id', m.id, 'new', v_new, 'files', v_out);
end $$;

/* The background worker of the server. It holds no right of a person; every command names a job it leased or a file that waits. */
create function public.trade_inbox_worker(p_command text, p_payload jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare p jsonb := coalesce(p_payload, '{}'::jsonb); j public.trade_jobs; x public.trade_message_files; v_out jsonb := '[]'::jsonb; v_final boolean;
begin
  if p_command = 'receive' then return private.trade_inbox_receive(p);
  elsif p_command = 'claim' then
    update public.trade_jobs set status = 'queued', lease_until = null, lease_key = null where kind = 'file' and status = 'running' and lease_until < clock_timestamp();   -- fetching a file twice does no harm
    for j in select * from public.trade_jobs where kind = 'file' and status = 'queued' and run_at <= clock_timestamp() order by run_at limit greatest(1, least(coalesce((p ->> 'limit')::integer, 10), 30)) for update skip locked loop
      update public.trade_jobs set status = 'running', attempts = attempts + 1, lease_until = clock_timestamp() + interval '3 minutes', lease_key = gen_random_uuid(), started_at = clock_timestamp() where id = j.id returning * into j; select * into x from public.trade_message_files where id = j.file_id;
      v_out := v_out || jsonb_build_object('id', j.id, 'lease', j.lease_key, 'kind', 'file', 'unit_id', j.unit_id, 'company_id', j.company_id, 'file', jsonb_build_object('id', x.id, 'name', x.file_name, 'mime', x.mime, 'ref', x.source_ref)); end loop;
    return v_out;
  elsif p_command = 'file' then
    -- What became of a file. A second report of the same file changes nothing.
    update public.trade_message_files set status = p ->> 'status', storage_path = p ->> 'path', sha256 = p ->> 'sha256', size_bytes = coalesce((p ->> 'size')::integer, size_bytes), mime = coalesce(left(p ->> 'mime', 120), mime), body = case when p ->> 'status' = 'read' then left(p ->> 'text', 12000) end, note = left(p ->> 'note', 300), updated_at = clock_timestamp() where id = (p ->> 'id')::uuid and status = 'waiting' and p ->> 'status' in ('read', 'person', 'refused', 'failed') returning * into x;
    if not found then return '{"ok": false}'::jsonb; end if;
    update public.trade_jobs set status = 'done', finished_at = clock_timestamp(), lease_until = null, result = x.status where file_id = x.id and status in ('queued', 'running'); return '{"ok": true}'::jsonb;
  elsif p_command = 'retry' then
    select * into j from public.trade_jobs where id = (p ->> 'id')::uuid and status = 'running' and lease_key = (p ->> 'lease')::uuid for update; if not found then return '{"ok": false}'::jsonb; end if; v_final := j.attempts >= 5;
    update public.trade_jobs set status = case when v_final then 'failed' else 'queued' end, error = left(p ->> 'error', 500), lease_until = null, lease_key = null, run_at = clock_timestamp() + make_interval(mins => (2 ^ least(j.attempts, 6))::integer), finished_at = case when v_final then clock_timestamp() end where id = j.id;
    if v_final and j.file_id is not null then update public.trade_message_files set status = 'failed', note = 'The file could not be fetched. Ask the customer to send it again.', updated_at = clock_timestamp() where id = j.file_id and status = 'waiting'; end if;
    return '{"ok": true}'::jsonb;
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ what people do
create function private.trade_chat_row(c private.trade_ctx, p_id uuid, p_lock boolean default true) returns public.trade_conversations language plpgsql security definer set search_path = public, private as $$
declare v public.trade_conversations;
begin
  if p_lock then select * into v from public.trade_conversations where unit_id = c.unit_id and id = p_id for update; else select * into v from public.trade_conversations where unit_id = c.unit_id and id = p_id; end if;
  if not found or not v.site_id = any(private.trade_sites_visible(c)) then raise exception 'That conversation is not available to you' using errcode = '42501'; end if; perform private.trade_need(c, 'quote', v.site_id); return v;
end $$;
create function private.trade_cmd_chat(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v public.trade_conversations; h public.trade_channels; k public.trade_customers; d public.trade_docs; o public.trade_outbox; s public.trade_sites; v_text text; v_id uuid; v_why text;
begin
  if p_command in ('channel.save', 'channel.close') then
    if not c.hq then raise exception 'Omalco records the numbers and addresses of the dealers' using errcode = '42501'; end if;
    if p_command = 'channel.close' then
      update public.trade_channels set is_active = false, closed_by = c.actor_id, closed_at = clock_timestamp() where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a number or address') and is_active; if not found then raise exception 'It is already closed' using errcode = '23514'; end if;
      return '{"message": "Closed. New messages to it are no longer taken; the conversations stay."}'::jsonb; end if;
    s := private.trade_site_row(c, private.trade_uid(p, 'site_id', 'the site')); v_text := p ->> 'channel'; if v_text is null or v_text not in ('whatsapp', 'email') then raise exception 'Choose WhatsApp or email' using errcode = '22023'; end if;
    h.address := lower(private.trade_txt(p, 'address', case v_text when 'email' then 'Email address' else 'Phone number ID' end, 5, 254));
    if v_text = 'whatsapp' and h.address !~ '^[0-9]{5,25}$' then raise exception 'Enter the phone number ID from the WhatsApp account: digits only, not the phone number' using errcode = '22023'; end if;
    if v_text = 'email' and h.address !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'Enter a complete email address' using errcode = '22023'; end if;
    if exists (select 1 from public.trade_channels where channel = v_text and address = h.address and is_active) then raise exception 'This number or address already belongs to a dealer' using errcode = '23505'; end if;
    if exists (select 1 from public.trade_channels where channel = v_text and unit_id = c.unit_id and is_active) then raise exception 'Close the present one first' using errcode = '23514'; end if;
    insert into public.trade_channels(company_id, unit_id, site_id, channel, address, label, created_by) values (c.company_id, c.unit_id, s.id, v_text, h.address, private.trade_txt(p, 'label', 'What customers see', 3, 80), c.actor_id) returning id into v_id;
    return jsonb_build_object('id', v_id, 'message', 'Messages to it now become enquiries of this dealer');
  elsif p_command = 'message.arrived' then
    select * into o from public.trade_outbox where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a message') for update; if not found then raise exception 'Choose a message' using errcode = '42501'; end if;
    if not (private.trade_can(c, 'sell') or private.trade_can(c, 'quote') or private.trade_can(c, 'payment')) then raise exception 'Your role at this dealer does not allow this' using errcode = '42501'; end if;
    if o.status <> 'unsure' then raise exception 'Nothing is in doubt about this message' using errcode = '23514'; end if;
    update public.trade_outbox set status = 'sent', sent_at = coalesce(sent_at, updated_at), decided_by = c.actor_id, decided_at = clock_timestamp(), error = 'Confirmed by ' || c.actor_name, updated_at = clock_timestamp() where id = o.id returning * into o;
    if o.kind = 'quote' then update public.trade_docs set status = case when status = 'approved' then 'sent' else status end, data = data || jsonb_build_object('communications', coalesce(data -> 'communications', '[]'::jsonb) || jsonb_build_object('channel', o.channel, 'to', coalesce(o.phone, o.email), 'by', c.actor_id, 'at', clock_timestamp())) where id = o.doc_id; elsif o.kind = 'ready' then perform private.trade_told(o.doc_id, 'whatsapp', c.actor_id); end if;
    perform private.trade_talk_sent(o); perform private.trade_alert_clear(c.unit_id, 'unsure:' || o.id); return '{"message": "Recorded as sent"}'::jsonb;
  end if;

  v := private.trade_chat_row(c, private.trade_uid(p, 'id', 'a conversation'));
  if p_command in ('chat.reply', 'chat.paper') then
    if v.stopped_at is not null then raise exception 'The customer asked for no messages. Call instead.' using errcode = '23514'; end if;
    if not private.trade_talk_open(v) then raise exception 'The customer last wrote more than 24 hours ago, so WhatsApp takes no written answer. Call the customer, or wait until they write.' using errcode = '23514', hint = 'window'; end if;
    if p_command = 'chat.paper' then
      d := private.trade_doc_row(c, private.trade_uid(p, 'doc_id', 'a document'), array['quotation', 'proforma']); if not (d.customer_id = v.customer_id or exists (select 1 from public.trade_messages m where m.conversation_id = v.id and m.doc_id = d.parent_id)) is true then raise exception 'This document is for another customer' using errcode = '23514'; end if;
      if d.status not in ('approved', 'sent') or d.valid_until < private.business_today() then raise exception '% is not approved for sending', d.doc_no using errcode = '23514'; end if;
    end if;
    v_text := coalesce(private.trade_txt(p, 'text', 'Answer', 1, case p_command when 'chat.paper' then 1000 else 4000 end, p_command = 'chat.reply'), 'Namaste, please find ' || d.doc_no || ' attached. Regards, ' || private.trade_dealer_name(c.unit_id));
    v_id := private.trade_talk_send(v, case p_command when 'chat.paper' then 'quote' else 'reply' end, d.id, v_text, c.actor_id, 'talk:' || private.trade_uid(p, 'request_id', 'the request key')); select * into o from public.trade_outbox where id = v_id;
    v_why := private.trade_talk_stale(o); if v_why is not null then raise exception '%', v_why using errcode = '23514'; end if;
    -- Whoever answers has the conversation: the customer must not get two different answers.
    update public.trade_outbox set status = 'cancelled', error = 'A person took the conversation over', updated_at = clock_timestamp() where conversation_id = v.id and by_ai and status in ('queued', 'held');
    update public.trade_conversations set handler = 'person', taken_by = c.actor_id, taken_at = clock_timestamp(), reason = null, waiting = false, updated_at = clock_timestamp() where id = v.id; perform private.trade_alert_clear(c.unit_id, 'talk:' || v.id); perform private.trade_alert_clear(c.unit_id, 'person:' || v.id);
    return jsonb_build_object('id', v.id, 'message', 'On its way');
  elsif p_command = 'chat.take' then
    if v.handler = 'person' and v.taken_by = c.actor_id then raise exception 'You already have this conversation' using errcode = '23514'; end if;
    update public.trade_outbox set status = 'cancelled', error = 'A person took the conversation over', updated_at = clock_timestamp() where conversation_id = v.id and by_ai and status in ('queued', 'held');
    update public.trade_conversations set handler = 'person', taken_by = c.actor_id, taken_at = clock_timestamp(), reason = null, updated_at = clock_timestamp() where id = v.id; perform private.trade_alert_clear(c.unit_id, 'person:' || v.id);
    return jsonb_build_object('id', v.id, 'message', 'The conversation is yours. The AI stays silent.');
  elsif p_command = 'chat.release' then
    if v.handler = 'ai' then raise exception 'Nobody has taken this conversation over' using errcode = '23514'; end if;
    update public.trade_conversations set handler = 'ai', taken_by = null, taken_at = null, reason = null, read_upto = case when waiting then null else read_upto end, updated_at = clock_timestamp() where id = v.id returning * into v; perform private.trade_alert_clear(c.unit_id, 'person:' || v.id);
    if v.waiting then select * into d from public.trade_docs where id = v.enquiry_id; if d.id is not null then perform private.trade_sales_heard(v, d); end if; end if;
    return jsonb_build_object('id', v.id, 'message', 'Given back');
  elsif p_command = 'chat.done' then
    update public.trade_conversations set waiting = false, updated_at = clock_timestamp() where id = v.id; perform private.trade_alert_clear(c.unit_id, 'talk:' || v.id); perform private.trade_alert_clear(c.unit_id, 'person:' || v.id); return jsonb_build_object('id', v.id, 'message', 'No answer is needed');
  elsif p_command = 'chat.allow' then
    if v.stopped_at is null then raise exception 'This customer did not stop the messages' using errcode = '23514'; end if; v_text := private.trade_txt(p, 'note', 'How the customer agreed', 3, 200);
    update public.trade_conversations set stopped_at = null, updated_at = clock_timestamp() where id = v.id; insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_talk.allowed', 'trade_conversations', v.id, jsonb_build_object('note', v_text)); return jsonb_build_object('id', v.id, 'message', 'Messages are allowed again');
  elsif p_command = 'chat.customer' then
    k := private.trade_customer_check(c, private.trade_uid(p, 'customer_id', 'a customer')); update public.trade_conversations set customer_id = k.id, updated_at = clock_timestamp() where id = v.id;
    update public.trade_docs set customer_id = k.id, party_name = coalesce(nullif(k.company_name, ''), k.customer_name) where id = v.enquiry_id and doc_type = 'enquiry' and status in ('received', 'reading', 'clarification', 'ready', 'approval', 'stock_exception') and customer_id is distinct from k.id;
    return jsonb_build_object('id', v.id, 'message', 'Customer linked');
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ what people see
create function private.trade_read_chat(c private.trade_ctx, p_sites uuid[], p_view text, p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
#variable_conflict use_column
declare v public.trade_conversations; v_page integer := greatest(1, least(coalesce((p ->> 'page')::integer, 1), 100000)); v_size integer := greatest(1, least(coalesce((p ->> 'size')::integer, 10), 50)); v_q text := lower(left(btrim(coalesce(p ->> 'search', '')), 80)); v_tab text := coalesce(nullif(p ->> 'status', ''), 'all'); v_mine uuid[]; r jsonb; n bigint; x record;
begin
  if p_view = 'channels' then
    if not c.super then raise exception 'Only the dealer''s administrator sees this' using errcode = '42501'; end if;
    return jsonb_build_object('rows', (select coalesce(jsonb_agg(jsonb_build_object('id', h.id, 'channel', h.channel, 'address', case when c.hq or h.channel = 'email' then h.address end, 'label', h.label, 'site', s.name, 'active', h.is_active, 'since', h.created_at, 'closed_at', h.closed_at, 'talks', (select count(*) from public.trade_conversations y where y.channel_id = h.id)) order by h.is_active desc, h.channel desc, h.created_at desc), '[]'::jsonb) from public.trade_channels h join public.trade_sites s on s.id = h.site_id where h.unit_id = c.unit_id));
  end if;
  perform private.trade_need(c, 'quote'); select coalesce(array_agg(y), '{}') into v_mine from unnest(p_sites) y where private.trade_can(c, 'quote', y);
  if p_view = 'chat.file' then
    select f.storage_path, f.mime, f.file_name into x from public.trade_message_files f join public.trade_messages m on m.id = f.message_id join public.trade_conversations y on y.id = m.conversation_id where f.unit_id = c.unit_id and f.id = private.trade_uid(p, 'id', 'a file') and y.site_id = any(v_mine) and f.storage_path is not null;
    if not found then raise exception 'That file is not available to you' using errcode = '42501'; end if; return jsonb_build_object('path', x.storage_path, 'mime', x.mime, 'name', x.file_name);
  elsif p_view = 'chats' then
    if v_tab not in ('all', 'waiting', 'person', 'held') then raise exception 'Choose a listed state' using errcode = '22023'; end if;
    with z as (select y.*, k.customer_name, k.company_name, exists (select 1 from public.trade_outbox o where o.conversation_id = y.id and o.status in ('held', 'unsure', 'failed') and (o.status <> 'failed' or o.created_at > coalesce(y.last_out_at, '-infinity'))) held from public.trade_conversations y left join public.trade_customers k on k.id = y.customer_id where y.unit_id = c.unit_id and y.site_id = any(v_mine) and (v_q = '' or strpos(lower(concat_ws(' ', y.contact, y.contact_name, k.customer_name, k.company_name, y.last_text, (select doc_no from public.trade_docs where id = y.enquiry_id))), v_q) > 0)),
      w as (select * from z where v_tab = 'all' or (v_tab = 'waiting' and waiting) or (v_tab = 'person' and handler = 'person') or (v_tab = 'held' and held))
    select (select count(*) from w), jsonb_build_object('counts', (select jsonb_build_object('waiting', count(*) filter (where waiting), 'person', count(*) filter (where handler = 'person'), 'held', count(*) filter (where held)) from z), 'rows', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'channel', q.channel, 'contact', q.contact, 'name', coalesce(nullif(q.company_name, ''), q.customer_name, q.contact_name), 'saved', q.customer_id is not null, 'text', q.last_text, 'at', greatest(q.last_in_at, q.last_out_at), 'waiting', q.waiting, 'handler', q.handler, 'reason', q.reason, 'by', (select full_name from public.app_users where id = q.taken_by), 'stopped', q.stopped_at is not null, 'held', q.held,
        'enquiry', (select jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'status', d.status) from public.trade_docs d where d.id = q.enquiry_id)) order by q.waiting desc, q.updated_at desc), '[]'::jsonb) from (select * from w order by waiting desc, updated_at desc limit v_size offset (v_page - 1) * v_size) q)) into n, r;
    return r || jsonb_build_object('total', n, 'page', v_page, 'size', v_size, 'open', exists (select 1 from public.trade_channels where unit_id = c.unit_id and is_active));
  elsif p_view = 'chat.get' then
    v := private.trade_chat_row(c, private.trade_uid(p, 'id', 'a conversation'), false); v_size := 30;
    -- Both directions in one line: what was received, what was recorded by hand, and every message of the outbox to this person, with its state.
    with z as (
      select m.id, m.created_at as at, m.direction, m.body, m.sender, null::text status, null::text error, null::text kind, false by_ai, m.doc_id, private.trade_files_json(m.id) files, m.verified, null::text decided from public.trade_messages m where m.conversation_id = v.id and m.outbox_id is null
      union all select o.id, coalesce(o.sent_at, o.created_at), 'out', o.body, case when o.by_ai then null else (select full_name from public.app_users where id = o.requested_by) end, o.status, o.error, o.kind, o.by_ai, o.doc_id, '[]'::jsonb, true, (select full_name from public.app_users where id = o.decided_by) from public.trade_outbox o where o.unit_id = v.unit_id and (o.conversation_id = v.id or (o.conversation_id is null and v.channel = 'whatsapp' and (o.phone = v.contact or (o.customer_id is not null and o.customer_id = v.customer_id)))))
    select (select count(*) from z), coalesce(jsonb_agg(to_jsonb(y) || jsonb_build_object('doc_no', (select doc_no from public.trade_docs where id = y.doc_id)) order by y.at, y.id), '[]'::jsonb) into n, r from (select * from z order by at desc, id desc limit v_size offset (v_page - 1) * v_size) y;
    return jsonb_build_object('id', v.id, 'unit_id', v.unit_id, 'channel', v.channel, 'contact', v.contact, 'name', v.contact_name, 'handler', v.handler, 'reason', v.reason, 'taken_by', (select full_name from public.app_users where id = v.taken_by), 'mine', v.taken_by = c.actor_id, 'taken_at', v.taken_at, 'waiting', v.waiting, 'stopped', v.stopped_at is not null, 'can_write', v.stopped_at is null and private.trade_talk_open(v) and exists (select 1 from public.trade_channels where id = v.channel_id and is_active), 'until', private.trade_talk_until(v), 'channel_open', exists (select 1 from public.trade_channels where id = v.channel_id and is_active), 'site', (select name from public.trade_sites where id = v.site_id), 'number', (select label from public.trade_channels where id = v.channel_id),
      'customer', (select jsonb_build_object('id', k.id, 'name', coalesce(nullif(k.company_name, ''), k.customer_name)) from public.trade_customers k where k.id = v.customer_id), 'enquiry', (select jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'status', d.status) from public.trade_docs d where d.id = v.enquiry_id),
      'papers', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'doc_no', d.doc_no, 'doc_type', d.doc_type, 'status', d.status, 'total', d.grand_total, 'valid_until', d.valid_until) order by d.created_at desc), '[]'::jsonb) from (select * from public.trade_docs d where d.unit_id = v.unit_id and d.doc_type in ('quotation', 'proforma') and (d.customer_id = v.customer_id or d.parent_id in (select m.doc_id from public.trade_messages m where m.conversation_id = v.id)) and d.status in ('approved', 'sent', 'accepted') and d.site_id = any(p_sites) order by d.created_at desc limit 5) d),
      'messages', r, 'total', n, 'page', v_page, 'size', v_size);
  end if;
  raise exception 'Unknown view' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ connections
do $$ declare x text[]; v_def text; v_hits integer; begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'    when split_part(p_command, ''.'', 1) = ''dealer'' then', E'    when split_part(p_command, ''.'', 1) in (''chat'', ''channel'') or p_command = ''message.arrived'' then private.trade_cmd_chat(c, p_command, p)\n    when split_part(p_command, ''.'', 1) = ''dealer'' then'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view in (''chats'', ''chat.get'', ''chat.file'', ''channels'') then return private.trade_read_chat(c, v_sites, p_view, p); end if;\n  case p_view\n  when ''context'' then'],
    -- A link to a conversation or its file opens it at its own dealer, like a document does.
    ['public.trade_read', E' elsif p_view = ''lot.get'' then v_unit :=', E' elsif p_view = ''chat.get'' then v_unit := coalesce((select unit_id from public.trade_conversations where id = v_id), v_unit); elsif p_view = ''chat.file'' then v_unit := coalesce((select unit_id from public.trade_message_files where id = v_id), v_unit); elsif p_view = ''lot.get'' then v_unit :='],
    ['private.trade_doc_json', E'''body'', g.body, ''sender'', g.sender, ''at'', g.created_at)', E'''body'', g.body, ''sender'', g.sender, ''at'', g.created_at, ''conversation_id'', g.conversation_id, ''files'', private.trade_files_json(g.id))'],
    ['private.trade_cmd_enquiry', E'    select string_agg(body, E''\\n'') into v_all from public.trade_messages where doc_id = d.id and direction = ''in'';', E'    v_all := private.trade_said(d.id);'],
    ['private.trade_seed_service', E'''invoice'', ''payment'', ''reminder'']', E'''invoice'', ''payment'', ''reminder'', ''followup'']'],
    ['private.trade_read_service', E'''invoice'', ''payment'', ''reminder'']', E'''invoice'', ''payment'', ''reminder'', ''followup'']'],
    -- The outbox.
    ['private.trade_message_params', E'    when ''reminder'' then jsonb_build_array(', E'    when ''followup'' then jsonb_build_array(v_name, case when d.doc_type = ''enquiry'' then ''your enquiry'' else coalesce(d.doc_no, ''your enquiry'') end, case when d.valid_until is not null then ''valid until '' || to_char(d.valid_until, ''DD Mon YYYY'') else ''waiting for your answer'' end, v_dealer)\n    when ''reminder'' then jsonb_build_array('],
    ['private.trade_message_stale', E'  if o.customer_id is not null and not (', E'  if o.conversation_id is not null then return private.trade_talk_stale(o); end if;\n  if o.customer_id is not null and not ('],
    ['private.trade_message_alert', E'(select site_id from public.trade_docs where id = o.doc_id), o.doc_id, ''WhatsApp message to '' || coalesce(o.party_name, o.phone)', E'coalesce((select site_id from public.trade_docs where id = o.doc_id), (select site_id from public.trade_conversations where id = o.conversation_id)), o.doc_id, case o.channel when ''email'' then ''Email to '' else ''WhatsApp message to '' end || coalesce(o.party_name, o.phone, o.email)'],
    ['public.trade_message_worker', E'update public.trade_outbox set status = ''queued'', lease_until = null where status = ''sending'' and lease_until < clock_timestamp();', E'perform private.trade_unsure_late();'],
    ['public.trade_message_worker', E'where status = ''queued'' and next_attempt_at <= clock_timestamp() order by', E'where status = ''queued'' and next_attempt_at <= clock_timestamp() and channel in (select jsonb_array_elements_text(coalesce(p -> ''channels'', ''["whatsapp"]''::jsonb))) order by'],
    ['public.trade_message_worker', E'      v_params := private.trade_message_params(o); update public.trade_outbox set status = ''sending''', E'      if o.conversation_id is not null then v_out := v_out || coalesce(private.trade_talk_claim(o), ''[]''::jsonb); continue; end if;\n      v_params := private.trade_message_params(o); update public.trade_outbox set status = ''sending'''],
    ['public.trade_message_worker', E'jsonb_build_object(''id'', o.id, ''phone'', o.phone, ''template'',', E'jsonb_build_object(''id'', o.id, ''phone'', o.phone, ''from'', (select h.address from public.trade_channels h where h.unit_id = o.unit_id and h.channel = ''whatsapp'' and h.is_active), ''template'','],
    ['public.trade_message_worker', E'      if o.kind = ''quote'' then update public.trade_docs set status =', E'      perform private.trade_talk_sent(o);\n      if o.kind = ''quote'' then update public.trade_docs set status ='],
    ['public.trade_message_worker', E'''channel'', ''whatsapp'', ''to'', o.phone', E'''channel'', o.channel, ''to'', coalesce(o.phone, o.email)'],
    ['public.trade_message_worker', E'      v_final := coalesce(', E'      if coalesce((p ->> ''uncertain'')::boolean, false) then perform private.trade_unsure(o.id, p ->> ''error''); return ''{"ok": true}''::jsonb; end if;\n      v_final := coalesce('],
    ['public.trade_message_worker', E'get diagnostics n = row_count;\n    return', E'get diagnostics n = row_count;\n    update public.trade_conversations set stopped_at = coalesce(stopped_at, clock_timestamp()), updated_at = clock_timestamp() where channel = ''whatsapp'' and contact = private.fs_phone(p ->> ''from'');\n    return'],
    ['private.trade_cmd_service', E'if o.status <> ''failed'' then raise exception ''Only a failed message is sent again''', E'if o.status not in (''failed'', ''unsure'') then raise exception ''Only a failed message is sent again'''],
    ['private.trade_cmd_service', E'      phone = coalesce((select private.fs_phone(coalesce(nullif(btrim(whatsapp_number), ''''), phone)) from public.trade_customers where id = o.customer_id), phone) where id = o.id; perform private.trade_alert_clear(c.unit_id, ''message:'' || o.id);', E'      by_ai = false, decided_by = c.actor_id, decided_at = clock_timestamp(), phone = case when o.conversation_id is not null then phone else coalesce((select private.fs_phone(coalesce(nullif(btrim(whatsapp_number), ''''), phone)) from public.trade_customers where id = o.customer_id), phone) end where id = o.id; perform private.trade_alert_clear(c.unit_id, ''message:'' || o.id); perform private.trade_alert_clear(c.unit_id, ''unsure:'' || o.id);'],
    ['private.fs_comms_poke', E'     and not exists (select 1 from public.trade_outbox where', E'     and not exists (select 1 from public.trade_jobs where status = ''queued'' and run_at <= clock_timestamp())\n     and not exists (select 1 from public.trade_outbox where'],
    -- A file whose content never came is not waited for.
    ['private.trade_sweep_unit', E'  for r in select a.*, q.escalate_roles from public.trade_alerts a', E'  update public.trade_message_files x set status = ''failed'', note = ''The file did not arrive completely. Ask the customer to send it again.'', updated_at = clock_timestamp() where x.unit_id = u.id and x.status = ''waiting'' and x.created_at < now() - interval ''1 hour'' and not exists (select 1 from public.trade_jobs j where j.file_id = x.id and j.status in (''queued'', ''running''));\n  for r in select a.*, q.escalate_roles from public.trade_alerts a'],
    ['private.trade_dealer_used', E'if exists (select 1 from public.trade_docs where unit_id = p_unit)', E'if exists (select 1 from public.trade_conversations where unit_id = p_unit) then return ''It has messages of customers''; end if;\n  if exists (select 1 from public.trade_docs where unit_id = p_unit)'],
    ['private.trade_cmd_dealer', E'''trade_report_runs'', ''trade_report_schedules'',', E'''trade_channels'', ''trade_report_runs'', ''trade_report_schedules'',']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%): %', x[1], v_hits, left(x[2], 80); end if; execute replace(v_def, x[2], x[3]); end loop; end $$;

do $$ declare t text; f record; r record; begin
  foreach t in array array['trade_channels', 'trade_conversations', 'trade_message_files', 'trade_jobs'] loop execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from public, anon, authenticated, service_role', t); end loop;
  foreach t in array array['trade_channels', 'trade_conversations'] loop execute format('create trigger zz_trade_history after insert or update or delete on public.%I for each row execute function private.audit_row_change(''trade'')', t); end loop;
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name like 'trade\_%' order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
revoke all on function public.trade_inbox_worker(text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.trade_inbox_worker(text, jsonb) to service_role;
commit;
