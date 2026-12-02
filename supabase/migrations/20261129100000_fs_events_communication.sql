-- FABLE_SUGGESTIONS workstream "Events and communication" (FS-13, FS-36, FS-48, FS-78, FS-86, FS-127).
--
-- * FS-13 event backbone: public.domain_events is an outbox written by triggers in the same transaction as the business
--   change (order confirmed, quotation sent, approval requested, job completed, inspection failed, machine breakdown,
--   truck gated out, invoice issued, payment received) plus a daily scan (invoice overdue, die due for nitriding). Each
--   event gets one delivery row per subscriber (tasks, notifications, whatsapp, schedule, analytics). A worker run by
--   pg_cron every two minutes delivers them; every subscriber is idempotent (one delivery per event and subscriber,
--   and each checks the record it would create), retries with back-off and shows its failures on /events.
-- * FS-86 levels: every notification now carries an urgency: act now, today or FYI (derived from severity unless the
--   writer says otherwise). Each person picks channels per level within what their role requires, quiet hours and the
--   daily digest hour. An unacknowledged "act now" goes to the supervisor after a set time, then to the manager.
--   A monthly review shows which notification types are never opened, and an owner can send a type to the digest only
--   or switch it off.
-- * FS-127 real channels: the worker fans each new notification out to its recipients' channels (push, email,
--   WhatsApp, daily digest) in public.notification_deliveries; the server delivery route sends them and records the
--   result. Quiet hours hold a message until they end.
-- * FS-48 WhatsApp Business: message types (order confirmation, dispatch notice with tracking link, payment reminder,
--   payment receipt, quotation sent, die ready, owner brief, approval request, staff alert, scheduled report) each
--   linked to an approved template and each switchable. Customers must opt in. Status callbacks and replies arrive by
--   webhook; replies land on the customer record, STOP opts out, and an approver can approve or reject with a button
--   (one-time token bound to the approver's phone, decided through the existing approval inbox as that approver).
-- * FS-78 scheduled reports: any database list (module + saved view) can be sent daily, weekly or monthly as an Excel
--   file by email or WhatsApp. Permission is checked as each recipient at send time, not when the schedule was saved.
-- * FS-36: the new screens are live; their tables are added to the Realtime publication.
--
-- Additive only. Company and actor come from the session (public.fs_comms) or from verified server callers
-- (public.fs_comms_worker, service role only). Messages meant for people start 'AP: '.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '120s';

-- ---------------------------------------------------------------------------------------------------------------
-- FS-13 tables
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.domain_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  event_type text not null check (event_type in ('order.confirmed', 'quote.sent', 'approval.requested', 'job.completed', 'inspection.failed', 'machine.breakdown',
    'dispatch.gated_out', 'invoice.issued', 'payment.received', 'invoice.overdue', 'die.due_for_nitriding', 'die.ready', 'brief.ready')),
  entity_type text not null,
  entity_id uuid,
  entity_label text not null,
  summary text not null,
  payload jsonb not null default '{}'::jsonb,
  dedupe_key text not null,
  actor_id uuid,
  occurred_at timestamptz not null default clock_timestamp(),
  unique (company_id, dedupe_key)
);
create index if not exists domain_events_company_time_idx on public.domain_events(company_id, occurred_at desc);
create index if not exists domain_events_type_idx on public.domain_events(company_id, event_type, occurred_at desc);
create index if not exists domain_events_entity_idx on public.domain_events(company_id, entity_type, entity_id);

create table if not exists public.domain_event_subscribers (
  company_id uuid not null references public.companies(id) on delete cascade,
  subscriber text not null check (subscriber in ('tasks', 'notifications', 'whatsapp', 'schedule', 'analytics')),
  is_enabled boolean not null default true,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key (company_id, subscriber)
);

create table if not exists public.domain_event_deliveries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  event_id uuid not null references public.domain_events(id) on delete cascade,
  subscriber text not null check (subscriber in ('tasks', 'notifications', 'whatsapp', 'schedule', 'analytics')),
  state text not null default 'pending' check (state in ('pending', 'done', 'skipped', 'failed')),
  attempts integer not null default 0 check (attempts between 0 and 10),
  next_attempt_at timestamptz not null default now(),
  last_error text,
  result jsonb not null default '{}'::jsonb,
  delivered_at timestamptz,
  created_at timestamptz not null default now(),
  unique (event_id, subscriber)
);
create index if not exists domain_event_deliveries_due_idx on public.domain_event_deliveries(next_attempt_at) where state = 'pending';
create index if not exists domain_event_deliveries_company_idx on public.domain_event_deliveries(company_id, state, subscriber);

-- An event that could not be written never blocks the business change; the failure is kept here and shown on /events.
create table if not exists public.domain_event_emit_errors (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references public.companies(id) on delete cascade,
  source_table text not null,
  source_id uuid,
  error text not null,
  occurred_at timestamptz not null default clock_timestamp()
);
create index if not exists domain_event_emit_errors_company_idx on public.domain_event_emit_errors(company_id, occurred_at desc);

create table if not exists public.domain_event_daily_counts (
  company_id uuid not null references public.companies(id) on delete cascade,
  day date not null,
  event_type text not null,
  event_count integer not null default 0,
  primary key (company_id, day, event_type)
);

-- ---------------------------------------------------------------------------------------------------------------
-- FS-86 / FS-127 tables
-- ---------------------------------------------------------------------------------------------------------------
alter table public.notifications
  add column if not exists urgency text,
  add column if not exists acknowledged_at timestamptz,
  add column if not exists acknowledged_by uuid,
  add column if not exists suppressed boolean not null default false,
  add column if not exists fanned_out_at timestamptz,
  add column if not exists domain_event_id uuid;
alter table public.notifications drop constraint if exists notifications_urgency_check;
-- Follow-up tasks raised by an event point back to it (the task trigger-rule columns belong to the rule engine).
alter table public.tasks add column if not exists domain_event_id uuid;
create index if not exists tasks_domain_event_idx on public.tasks(domain_event_id) where domain_event_id is not null;
alter table public.notifications add constraint notifications_urgency_check check (urgency is null or urgency in ('act_now', 'today', 'fyi'));
create index if not exists notifications_fanout_idx on public.notifications(created_at) where fanned_out_at is null and urgency is not null;
create index if not exists notifications_act_now_idx on public.notifications(company_id, created_at) where urgency = 'act_now' and acknowledged_at is null and resolved_at is null;

alter table public.notification_preferences
  add column if not exists act_now_channels text[] not null default array['push', 'whatsapp'],
  add column if not exists today_channels text[] not null default '{}',
  add column if not exists fyi_channels text[] not null default array['digest'],
  add column if not exists email_enabled boolean not null default true,
  add column if not exists whatsapp_opt_in boolean not null default false,
  add column if not exists whatsapp_phone text;
alter table public.notification_preferences drop constraint if exists notification_preferences_fs_channels_check;
alter table public.notification_preferences add constraint notification_preferences_fs_channels_check check (
  act_now_channels <@ array['push', 'email', 'whatsapp'] and today_channels <@ array['push', 'email', 'whatsapp'] and fyi_channels <@ array['digest', 'email']
  and (whatsapp_phone is null or whatsapp_phone ~ '^[0-9]{11,15}$'));

alter table public.notification_digests add column if not exists kind text not null default 'record_events';

create table if not exists public.notification_channel_rules (
  company_id uuid not null references public.companies(id) on delete cascade,
  role text not null,
  urgency text not null check (urgency in ('act_now', 'today', 'fyi')),
  required_channels text[] not null default '{}' check (required_channels <@ array['push', 'email', 'whatsapp', 'digest']),
  bypass_quiet_hours boolean not null default false,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key (company_id, role, urgency)
);

create table if not exists public.notification_type_settings (
  company_id uuid not null references public.companies(id) on delete cascade,
  notification_type text not null check (notification_type ~ '^[a-z0-9_.:-]{1,80}$'),
  mode text not null default 'active' check (mode in ('active', 'digest_only', 'off')),
  note text check (note is null or length(note) <= 300),
  changed_by uuid references auth.users(id),
  changed_at timestamptz not null default now(),
  primary key (company_id, notification_type)
);

create table if not exists public.notification_escalation_settings (
  company_id uuid primary key references public.companies(id) on delete cascade,
  enabled boolean not null default true,
  level1_minutes integer not null default 30 check (level1_minutes between 5 and 480),
  level2_minutes integer not null default 60 check (level2_minutes between 10 and 1440),
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  check (level2_minutes > level1_minutes)
);

create table if not exists public.notification_escalations (
  notification_id uuid not null references public.notifications(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  level smallint not null check (level in (1, 2)),
  roles text[] not null,
  escalated_at timestamptz not null default clock_timestamp(),
  escalation_notification_ids uuid[] not null default '{}',
  primary key (notification_id, level)
);
create index if not exists notification_escalations_company_idx on public.notification_escalations(company_id, escalated_at desc);

create table if not exists public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  notification_id uuid not null references public.notifications(id) on delete cascade,
  user_id uuid not null references public.app_users(id) on delete cascade,
  channel text not null check (channel in ('push', 'email', 'whatsapp', 'digest')),
  state text not null default 'queued' check (state in ('queued', 'held', 'sending', 'sent', 'failed', 'skipped')),
  reason text,
  attempts integer not null default 0 check (attempts between 0 and 10),
  next_attempt_at timestamptz not null default now(),
  lease_until timestamptz,
  provider_ref text,
  digest_id uuid,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  unique (notification_id, user_id, channel)
);
create index if not exists notification_deliveries_due_idx on public.notification_deliveries(next_attempt_at) where state in ('queued', 'held');
create index if not exists notification_deliveries_user_idx on public.notification_deliveries(company_id, user_id, created_at desc);
create index if not exists notification_deliveries_company_idx on public.notification_deliveries(company_id, created_at desc);

create table if not exists public.web_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null references public.app_users(id) on delete cascade,
  endpoint text not null unique check (endpoint ~ '^https://' and length(endpoint) <= 1000),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{80,100}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{16,32}$'),
  user_agent text check (user_agent is null or length(user_agent) <= 300),
  created_at timestamptz not null default now(),
  last_success_at timestamptz,
  failure_count integer not null default 0,
  disabled_at timestamptz
);
create index if not exists web_push_subscriptions_user_idx on public.web_push_subscriptions(company_id, user_id) where disabled_at is null;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-48 tables
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.customer_whatsapp_consents (
  customer_id uuid primary key references public.customers(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  opted_in boolean not null,
  phone text check (phone is null or phone ~ '^[0-9]{11,15}$'),
  source text not null check (source in ('staff_recorded', 'whatsapp_reply', 'portal')),
  note text check (note is null or length(note) <= 300),
  recorded_by uuid references auth.users(id),
  recorded_at timestamptz not null default now(),
  opted_out_at timestamptz
);
create index if not exists customer_whatsapp_consents_company_idx on public.customer_whatsapp_consents(company_id);

create table if not exists public.whatsapp_message_types (
  company_id uuid not null references public.companies(id) on delete cascade,
  message_type text not null check (message_type in ('order_confirmation', 'quote_sent', 'dispatch_notice', 'payment_receipt', 'payment_reminder', 'die_ready', 'owner_brief',
    'approval_request', 'staff_alert', 'scheduled_report')),
  is_enabled boolean not null default true,
  template_id uuid references public.whatsapp_templates(id) on delete set null,
  updated_by uuid references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key (company_id, message_type)
);

alter table public.outbound_messages
  add column if not exists message_type text,
  add column if not exists domain_event_id uuid references public.domain_events(id) on delete set null,
  add column if not exists recipient_user_id uuid references public.app_users(id) on delete set null,
  add column if not exists payload jsonb not null default '{}'::jsonb,
  add column if not exists attempts integer not null default 0,
  add column if not exists next_attempt_at timestamptz,
  add column if not exists lease_until timestamptz,
  add column if not exists provider_status text,
  add column if not exists notification_delivery_id uuid,
  add column if not exists report_run_id uuid;
create unique index if not exists outbound_messages_event_recipient_unique on public.outbound_messages(domain_event_id, recipient_phone) where domain_event_id is not null;
create unique index if not exists outbound_messages_provider_id_unique on public.outbound_messages(provider_message_id) where provider_message_id is not null and channel = 'whatsapp';
create index if not exists outbound_messages_due_idx on public.outbound_messages(next_attempt_at) where status = 'queued';
create index if not exists outbound_messages_company_time_idx on public.outbound_messages(company_id, created_at desc);

-- outbound_messages keeps its older tenant insert/update policies (the manual WhatsApp log writes 'manually_logged'
-- rows). Now that a worker sends queued messages, people must not be able to queue, re-address or edit a message the
-- system sends: only definer functions (the subscribers and the worker gateway) may write system message rows.
create or replace function private.fs_outbound_guard()
returns trigger language plpgsql set search_path = public, private as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' and (new.message_type is not null or new.domain_event_id is not null or new.recipient_user_id is not null
        or new.status in ('queued', 'sending') or new.notification_delivery_id is not null or new.report_run_id is not null) then
      raise exception 'AP: WhatsApp messages are queued by ExtrusionOS only; use the manual log for messages sent by hand.' using errcode = '42501';
    elsif tg_op = 'UPDATE' and (old.message_type is not null or old.domain_event_id is not null or new.message_type is not null or new.domain_event_id is not null
        or new.status in ('queued', 'sending') or new.payload is distinct from old.payload or new.recipient_user_id is distinct from old.recipient_user_id) then
      raise exception 'AP: Messages sent by ExtrusionOS cannot be edited.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.fs_outbound_guard() from public, anon, authenticated;
drop trigger if exists a_fs_outbound_guard on public.outbound_messages;
create trigger a_fs_outbound_guard before insert or update on public.outbound_messages for each row execute function private.fs_outbound_guard();

create table if not exists public.whatsapp_inbound_messages (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  provider_message_id text not null unique,
  from_phone text not null,
  customer_id uuid references public.customers(id) on delete set null,
  app_user_id uuid references public.app_users(id) on delete set null,
  message_kind text not null check (message_kind in ('text', 'button', 'interactive', 'media', 'other')),
  body text check (body is null or length(body) <= 4096),
  button_payload text check (button_payload is null or length(button_payload) <= 256),
  context_message_id text,
  outbound_message_id uuid references public.outbound_messages(id) on delete set null,
  handled text,
  received_at timestamptz not null default now()
);
create index if not exists whatsapp_inbound_company_idx on public.whatsapp_inbound_messages(company_id, received_at desc);
create index if not exists whatsapp_inbound_customer_idx on public.whatsapp_inbound_messages(customer_id, received_at desc);

create table if not exists public.whatsapp_action_tokens (
  token_hash text primary key,
  company_id uuid not null references public.companies(id) on delete cascade,
  user_id uuid not null references public.app_users(id) on delete cascade,
  phone text not null,
  source_type text not null check (source_type in ('quote', 'expense')),
  source_id uuid not null,
  domain_event_id uuid references public.domain_events(id) on delete set null,
  expires_at timestamptz not null,
  used_at timestamptz,
  outcome text
);
create index if not exists whatsapp_action_tokens_source_idx on public.whatsapp_action_tokens(company_id, source_type, source_id);

-- ---------------------------------------------------------------------------------------------------------------
-- FS-78 tables
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.report_schedules (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  owner_id uuid not null references public.app_users(id),
  name text not null check (length(btrim(name)) between 3 and 80),
  module text not null check (module ~ '^[a-z][a-z0-9_]{1,59}$'),
  view_query text not null default '' check (length(view_query) <= 1500 and view_query ~ '^[A-Za-z0-9_.~%&=+-]*$'),
  frequency text not null check (frequency in ('daily', 'weekly', 'monthly')),
  send_hour smallint not null check (send_hour between 0 and 23),
  weekday smallint check (weekday between 1 and 7),
  monthday smallint check (monthday between 1 and 28),
  channel text not null check (channel in ('email', 'whatsapp')),
  recipient_ids uuid[] not null check (cardinality(recipient_ids) between 1 and 20),
  is_active boolean not null default true,
  next_run_at timestamptz not null,
  last_run_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((frequency = 'weekly') = (weekday is not null)),
  check ((frequency = 'monthly') = (monthday is not null))
);
create index if not exists report_schedules_due_idx on public.report_schedules(next_run_at) where is_active;
create index if not exists report_schedules_company_idx on public.report_schedules(company_id, created_at desc);

create table if not exists public.report_schedule_runs (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  schedule_id uuid not null references public.report_schedules(id) on delete cascade,
  recipient_id uuid not null references public.app_users(id) on delete cascade,
  window_key text not null,
  state text not null default 'queued' check (state in ('queued', 'sending', 'sent', 'failed', 'skipped')),
  reason text,
  row_count integer,
  attempts integer not null default 0,
  lease_until timestamptz,
  file_path text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (schedule_id, recipient_id, window_key)
);
create index if not exists report_schedule_runs_due_idx on public.report_schedule_runs(created_at) where state = 'queued';
create index if not exists report_schedule_runs_schedule_idx on public.report_schedule_runs(schedule_id, created_at desc);

-- ---------------------------------------------------------------------------------------------------------------
-- RLS: no direct writes. Reads only where a live screen needs Realtime; everything else goes through the gateway.
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['domain_events', 'domain_event_subscribers', 'domain_event_deliveries', 'domain_event_emit_errors', 'domain_event_daily_counts',
    'notification_channel_rules', 'notification_type_settings', 'notification_escalation_settings', 'notification_escalations', 'notification_deliveries',
    'web_push_subscriptions', 'customer_whatsapp_consents', 'whatsapp_message_types', 'whatsapp_inbound_messages', 'whatsapp_action_tokens',
    'report_schedules', 'report_schedule_runs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
  end loop;
end $$;
grant select on public.domain_events, public.domain_event_deliveries, public.notification_deliveries, public.whatsapp_inbound_messages to authenticated;
drop policy if exists domain_events_read on public.domain_events;
create policy domain_events_read on public.domain_events for select to authenticated
  using (company_id = public.get_current_user_company_id() and public.get_current_user_role() in ('owner', 'admin', 'factory_manager'));
drop policy if exists domain_event_deliveries_read on public.domain_event_deliveries;
create policy domain_event_deliveries_read on public.domain_event_deliveries for select to authenticated
  using (company_id = public.get_current_user_company_id() and public.get_current_user_role() in ('owner', 'admin', 'factory_manager'));
drop policy if exists notification_deliveries_read on public.notification_deliveries;
create policy notification_deliveries_read on public.notification_deliveries for select to authenticated
  using (company_id = public.get_current_user_company_id() and (user_id = auth.uid() or public.get_current_user_role() in ('owner', 'admin')));
drop policy if exists whatsapp_inbound_read on public.whatsapp_inbound_messages;
create policy whatsapp_inbound_read on public.whatsapp_inbound_messages for select to authenticated
  using (company_id = public.get_current_user_company_id() and public.get_current_user_role() in ('owner', 'admin', 'sales_manager', 'sales', 'accounts'));

-- ---------------------------------------------------------------------------------------------------------------
-- Defaults per company: subscribers on, message types on, templates waiting for provider approval, escalation on,
-- and act-now alerts must reach a phone for the people who run the floor.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.fs_comms_seed(p_company uuid)
returns void language plpgsql security definer set search_path = public, private as $$
declare t record; v_template uuid;
begin
  insert into public.domain_event_subscribers(company_id, subscriber)
    select p_company, s from unnest(array['tasks', 'notifications', 'whatsapp', 'schedule', 'analytics']) s on conflict do nothing;
  insert into public.notification_escalation_settings(company_id) values (p_company) on conflict do nothing;
  insert into public.notification_channel_rules(company_id, role, urgency, required_channels)
    select p_company, r, 'act_now', array['push'] from unnest(array['owner', 'admin', 'factory_manager', 'production_manager', 'quality', 'dispatch_manager']) r on conflict do nothing;
  for t in select * from (values
      ('order_confirmation', 'exos_order_confirmation', 'Dear {{1}}, your order {{2}} for {{3}} kg is confirmed. Expected dispatch: {{4}}. - Omalco Extrusion'),
      ('quote_sent', 'exos_quote_sent', 'Dear {{1}}, quotation {{2}} for INR {{3}} has been sent to you. It is valid until {{4}}. - Omalco Extrusion'),
      ('dispatch_notice', 'exos_dispatch_notice', 'Dear {{1}}, dispatch {{2}} for order {{3}} left our gate on vehicle {{4}} ({{5}}), {{6}} kg. Track it and download the documents: {{7}}'),
      ('payment_receipt', 'exos_payment_receipt', 'Dear {{1}}, we have received INR {{2}} against invoice {{3}}. Balance due: INR {{4}}. Thank you. - Omalco Extrusion'),
      ('payment_reminder', 'exos_payment_reminder', 'Dear {{1}}, invoice {{2}} has INR {{3}} due since {{4}} ({{5}} days). Please arrange payment or reply to this message. - Omalco Extrusion'),
      ('die_ready', 'exos_die_ready', 'Dear {{1}}, die {{2}} for profile {{3}} is ready for production. - Omalco Extrusion'),
      ('owner_brief', 'exos_owner_brief', 'Good morning {{1}}. Omalco brief for {{2}}: {{3}}'),
      ('approval_request', 'exos_approval_request', 'Hello {{1}}, {{2}} is waiting for your approval (raised by {{3}}). Reply with a button below.'),
      ('staff_alert', 'exos_staff_alert', 'ExtrusionOS: {{1}}. {{2}} Open: {{3}}'),
      ('scheduled_report', 'exos_scheduled_report', 'Hello {{1}}, your scheduled report "{{2}}" ({{3}} rows) is ready: {{4}}')
    ) x(message_type, template_name, body) loop
    select id into v_template from public.whatsapp_templates where company_id = p_company and template_name = t.template_name limit 1;
    if v_template is null then
      insert into public.whatsapp_templates(company_id, template_name, template_category, language, body, variables_json, approval_status, is_active)
        values (p_company, t.template_name, t.message_type, 'en', t.body,
          (select coalesce(jsonb_agg(m[1] order by m[1]::int), '[]'::jsonb) from regexp_matches(t.body, '\{\{([0-9]+)\}\}', 'g') m), 'pending_provider', true)
        returning id into v_template;
    end if;
    insert into public.whatsapp_message_types(company_id, message_type, template_id) values (p_company, t.message_type, v_template) on conflict do nothing;
  end loop;
end;
$$;
revoke all on function private.fs_comms_seed(uuid) from public, anon, authenticated;
do $$ declare v uuid; begin for v in select id from public.companies loop perform private.fs_comms_seed(v); end loop; end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------------------------------------------------
-- Indian phone numbers to WhatsApp digits (country code, no plus); null when it cannot be a phone number.
create or replace function private.fs_phone(p text)
returns text language sql immutable set search_path = public, private as $$
  select case
    when d is null then null
    when length(d) = 10 and d ~ '^[6-9]' then '91' || d
    when length(d) = 11 and d ~ '^0[6-9]' then '91' || substr(d, 2)
    when length(d) = 12 and d ~ '^91[6-9]' then d
    when length(d) between 11 and 15 and d !~ '^0' then d
    else null end
  from (select nullif(regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g'), '') d) x
$$;

-- The next moment the IST clock shows hour p_hour, after p_at.
create or replace function private.fs_next_hour(p_hour integer, p_at timestamptz)
returns timestamptz language sql immutable set search_path = public, private as $$
  select case when t > p_at then t else t + interval '1 day' end
  from (select ((p_at at time zone 'Asia/Kolkata')::date + make_interval(hours => p_hour)) at time zone 'Asia/Kolkata' t) x
$$;

-- The next send time of a report schedule after p_after (IST calendar).
create or replace function private.fs_report_next(p_frequency text, p_hour integer, p_weekday integer, p_monthday integer, p_after timestamptz)
returns timestamptz language plpgsql immutable set search_path = public, private as $$
declare d date := (p_after at time zone 'Asia/Kolkata')::date; v timestamptz; i integer;
begin
  for i in 0..62 loop
    v := ((d + i) + make_interval(hours => p_hour)) at time zone 'Asia/Kolkata';
    if v > p_after and (p_frequency = 'daily' or (p_frequency = 'weekly' and extract(isodow from d + i) = p_weekday)
      or (p_frequency = 'monthly' and extract(day from d + i) = p_monthday)) then return v; end if;
  end loop;
  raise exception 'AP: No send date found for this schedule.';
end;
$$;

create or replace function private.fs_staff_roles()
returns text[] language sql immutable set search_path = public, private as $$
  select array['owner', 'admin', 'production_manager', 'production', 'factory_manager', 'quality', 'inventory_manager', 'dispatch_manager', 'dispatch', 'sales_manager', 'sales', 'accounts', 'viewer']
$$;

-- Who an unacknowledged act-now alert goes to next: level 1 the supervisor, level 2 the manager.
create or replace function private.fs_escalation_roles(p_role text, p_level integer)
returns text[] language sql immutable set search_path = public, private as $$
  select case when p_level = 1 then case
      when p_role in ('production', 'quality', 'inventory_manager') then array['production_manager', 'factory_manager']
      when p_role in ('production_manager') then array['factory_manager']
      when p_role in ('dispatch') then array['dispatch_manager']
      when p_role in ('dispatch_manager') then array['factory_manager']
      when p_role in ('sales') then array['sales_manager']
      when p_role in ('sales_manager', 'accounts', 'factory_manager') then array['owner']
      else array['owner'] end
    else case when p_role in ('owner') then array['admin'] else array['owner'] end end
$$;

-- Event catalogue: label, subscribers and the WhatsApp message type each event produces.
create or replace function private.fs_event_catalog()
returns table(event_type text, label text, subscribers text[], message_type text)
language sql immutable set search_path = public, private as $$
  values
    ('order.confirmed', 'Order confirmed', array['notifications', 'whatsapp', 'analytics'], 'order_confirmation'),
    ('quote.sent', 'Quotation sent', array['whatsapp', 'analytics'], 'quote_sent'),
    ('approval.requested', 'Approval requested', array['notifications', 'whatsapp', 'analytics'], 'approval_request'),
    ('job.completed', 'Production job completed', array['notifications', 'analytics'], null),
    ('inspection.failed', 'Inspection failed', array['tasks', 'notifications', 'analytics'], null),
    ('machine.breakdown', 'Machine breakdown', array['tasks', 'notifications', 'schedule', 'analytics'], null),
    ('dispatch.gated_out', 'Truck gated out', array['notifications', 'whatsapp', 'analytics'], 'dispatch_notice'),
    ('invoice.issued', 'Invoice issued', array['notifications', 'analytics'], null),
    ('payment.received', 'Payment received', array['notifications', 'whatsapp', 'analytics'], 'payment_receipt'),
    ('invoice.overdue', 'Invoice overdue', array['notifications', 'whatsapp', 'analytics'], 'payment_reminder'),
    ('die.due_for_nitriding', 'Die due for nitriding', array['tasks', 'notifications', 'analytics'], null),
    ('die.ready', 'Die ready', array['notifications', 'whatsapp', 'analytics'], 'die_ready'),
    ('brief.ready', 'Owner daily brief ready', array['whatsapp', 'analytics'], 'owner_brief')
$$;

create or replace function private.fs_num(p numeric, p_scale integer default 2)
returns text language sql immutable set search_path = public, private as $$
  select case when p is null then '-' else to_char(round(p, p_scale), 'FM99,99,99,99,990' || case when p_scale > 0 then '.' || repeat('0', p_scale) else '' end) end
$$;

-- Runs the following statements as another employee (auth.uid() becomes p_user) inside this transaction. Callers are
-- service-role-only paths that have verified the employee first; the caller restores the claims with fs_claims_restore.
create or replace function private.fs_claims_as(p_user uuid)
returns jsonb language plpgsql set search_path = public, private as $$
declare v_prev jsonb := jsonb_build_object('sub', current_setting('request.jwt.claim.sub', true), 'claims', current_setting('request.jwt.claims', true),
  'role', current_setting('request.jwt.claim.role', true));
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  return v_prev;
end;
$$;
create or replace function private.fs_claims_restore(p_prev jsonb)
returns void language plpgsql set search_path = public, private as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_prev ->> 'sub', ''), true);
  perform set_config('request.jwt.claim.role', coalesce(p_prev ->> 'role', ''), true);
  perform set_config('request.jwt.claims', coalesce(p_prev ->> 'claims', ''), true);
end;
$$;
-- Whether this employee may decide the approval, using the company's authority matrix when one is configured (the
-- matrix reads the actor and company from the session, which the worker does not have, so it is asked as them).
create or replace function private.fs_can_approve(p_user uuid, p_role text, p_type text, p_low_margin boolean, p_amount numeric)
returns boolean language plpgsql security definer set search_path = public, private as $$
declare v_prev jsonb; v boolean;
begin
  v_prev := private.fs_claims_as(p_user);
  begin
    v := private.approval_role_allowed(p_role, p_type, p_low_margin, p_amount);
  exception when others then
    perform private.fs_claims_restore(v_prev);
    raise;
  end;
  perform private.fs_claims_restore(v_prev);
  return coalesce(v, false);
end;
$$;
revoke all on function private.fs_phone(text), private.fs_next_hour(integer, timestamptz), private.fs_report_next(text, integer, integer, integer, timestamptz),
  private.fs_staff_roles(), private.fs_escalation_roles(text, integer), private.fs_event_catalog(), private.fs_num(numeric, integer),
  private.fs_claims_as(uuid), private.fs_claims_restore(jsonb), private.fs_can_approve(uuid, text, text, boolean, numeric) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-13 emission
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.fs_emit(p_company uuid, p_type text, p_entity_type text, p_entity_id uuid, p_label text, p_summary text, p_payload jsonb, p_dedupe text)
returns uuid language plpgsql security definer set search_path = public, private as $$
declare v_id uuid; v_subscribers text[];
begin
  if p_company is null then return null; end if;
  select subscribers into v_subscribers from private.fs_event_catalog() where event_type = p_type;
  if v_subscribers is null then raise exception 'Unknown event type %', p_type; end if;
  insert into public.domain_events(company_id, event_type, entity_type, entity_id, entity_label, summary, payload, dedupe_key, actor_id)
    values (p_company, p_type, p_entity_type, p_entity_id, left(coalesce(nullif(btrim(p_label), ''), p_entity_type), 120), left(p_summary, 300), coalesce(p_payload, '{}'::jsonb),
      left(p_dedupe, 200), auth.uid())
    on conflict (company_id, dedupe_key) do nothing returning id into v_id;
  if v_id is null then return null; end if;
  insert into public.domain_event_deliveries(company_id, event_id, subscriber) select p_company, v_id, s from unnest(v_subscribers) s;
  return v_id;
end;
$$;
revoke all on function private.fs_emit(uuid, text, text, uuid, text, text, jsonb, text) from public, anon, authenticated;

create or replace function private.fs_event_from_source()
returns trigger language plpgsql security definer set search_path = public, private as $$
declare v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) else '{}'::jsonb end; v_new jsonb := to_jsonb(new); v_label text; v_customer uuid; v_order text;
begin
  begin
    if tg_table_name = 'orders' then
      if tg_op = 'INSERT' and v_new ->> 'current_stage' <> 'cancelled' and v_new ->> 'deleted_at' is null then
        perform private.fs_emit(new.company_id, 'order.confirmed', 'order', new.id, 'Order ' || new.order_number,
          format('Order %s confirmed: %s kg, expected dispatch %s', new.order_number, private.fs_num(coalesce(new.manufacturing_weight_kg, new.requested_weight_kg), 0), coalesce(to_char(new.expected_dispatch_date, 'DD Mon YYYY'), 'to be confirmed')),
          jsonb_build_object('customer_id', new.customer_id, 'kg', coalesce(new.manufacturing_weight_kg, new.requested_weight_kg), 'expected_dispatch_date', new.expected_dispatch_date, 'link', '/orders/' || new.id),
          'order.confirmed:' || new.id);
      end if;
    elsif tg_table_name = 'quotes' then
      if v_new ->> 'status' is distinct from v_old ->> 'status' and new.status = 'sent' then
        perform private.fs_emit(new.company_id, 'quote.sent', 'quote', new.id, 'Quotation ' || new.quote_number,
          format('Quotation %s sent: INR %s, valid until %s', new.quote_number, private.fs_num(new.grand_total), coalesce(to_char(new.valid_until, 'DD Mon YYYY'), '-')),
          jsonb_build_object('customer_id', new.customer_id, 'grand_total', new.grand_total, 'valid_until', new.valid_until, 'link', '/quotes/' || new.id),
          'quote.sent:' || new.id || ':' || coalesce(new.revision_number::text, '0'));
      elsif v_new ->> 'status' is distinct from v_old ->> 'status' and new.status = 'internal_review' then
        perform private.fs_emit(new.company_id, 'approval.requested', 'quote', new.id, 'Quotation ' || new.quote_number,
          format('Quotation %s (INR %s) needs approval', new.quote_number, private.fs_num(new.grand_total)),
          jsonb_build_object('source_type', 'quote', 'amount', new.grand_total, 'low_margin', coalesce(new.low_margin_approval_required, false), 'requested_by', new.created_by,
            'customer_id', new.customer_id, 'link', '/tasks/approvals'),
          'approval.requested:quote:' || new.id || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS'));
      end if;
    elsif tg_table_name = 'expense_ledger' then
      if new.approval_status = 'pending_approval' and (tg_op = 'INSERT' or v_old ->> 'approval_status' is distinct from 'pending_approval') then
        perform private.fs_emit(new.company_id, 'approval.requested', 'expense', new.id, 'Expense ' || new.expense_number,
          format('Expense %s (INR %s) needs approval', new.expense_number, private.fs_num(new.total_amount)),
          jsonb_build_object('source_type', 'expense', 'amount', new.total_amount, 'low_margin', false, 'requested_by', new.created_by, 'link', '/tasks/approvals'),
          'approval.requested:expense:' || new.id || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS'));
      end if;
    elsif tg_table_name = 'production_jobs' then
      if v_new ->> 'status' is distinct from v_old ->> 'status' and new.status = 'completed' then
        perform private.fs_emit(new.company_id, 'job.completed', 'production_job', new.id, 'Job ' || coalesce(new.job_number, left(new.id::text, 8)),
          format('Job %s completed: %s kg', coalesce(new.job_number, '-'), private.fs_num(new.actual_quantity_kg, 0)),
          jsonb_build_object('order_id', new.order_id, 'kg', new.actual_quantity_kg, 'machine_id', new.machine_id, 'link', '/production/' || new.id),
          'job.completed:' || new.id || ':' || coalesce(to_char(new.completed_at, 'YYYYMMDDHH24MISS'), to_char(clock_timestamp(), 'YYYYMMDDHH24MISS')));
      end if;
    elsif tg_table_name = 'quality_inspections' then
      if v_new ->> 'status' is distinct from v_old ->> 'status' and new.status in ('rejected', 'rework') then
        perform private.fs_emit(new.company_id, 'inspection.failed', 'quality_inspection', new.id, 'Inspection' || coalesce(' batch ' || new.batch_number, ''),
          format('Inspection%s %s: %s kg checked', coalesce(' of batch ' || new.batch_number, ''), new.status, private.fs_num(new.quantity_checked_kg, 0)),
          jsonb_build_object('status', new.status, 'production_job_id', new.production_job_id, 'kg', new.quantity_checked_kg, 'link', '/quality/' || new.id),
          'inspection.failed:' || new.id || ':' || new.status);
      end if;
    elsif tg_table_name = 'breakdown_logs' then
      if tg_op = 'INSERT' then
        select m.machine_name into v_label from public.machines m where m.id = new.machine_ref_id and m.company_id = new.company_id;
        perform private.fs_emit(new.company_id, 'machine.breakdown', 'breakdown', new.id, coalesce(v_label, new.machine_id, 'Machine') || ' breakdown',
          format('%s stopped: %s', coalesce(v_label, new.machine_id, 'Machine'), left(coalesce(new.issue_description, 'no description'), 160)),
          jsonb_build_object('machine_id', new.machine_ref_id, 'machine', coalesce(v_label, new.machine_id), 'issue', new.issue_description, 'link', '/maintenance'),
          'machine.breakdown:' || new.id);
      end if;
    elsif tg_table_name = 'dispatches' then
      if new.actual_dispatched_at is not null and (tg_op = 'INSERT' or v_old ->> 'actual_dispatched_at' is null) then
        select o.order_number, o.customer_id into v_order, v_customer from public.orders o where o.id = new.order_id and o.company_id = new.company_id;
        perform private.fs_emit(new.company_id, 'dispatch.gated_out', 'dispatch', new.id, 'Dispatch ' || coalesce(new.dispatch_number, left(new.id::text, 8)),
          format('Dispatch %s for order %s gated out on %s, %s kg', coalesce(new.dispatch_number, '-'), coalesce(v_order, '-'), coalesce(new.vehicle_number, 'vehicle not recorded'), private.fs_num(new.total_weight_kg, 0)),
          jsonb_build_object('order_id', new.order_id, 'order_number', v_order, 'customer_id', v_customer, 'vehicle', new.vehicle_number, 'lr_number', new.lr_number,
            'transporter', new.transporter_name, 'kg', new.total_weight_kg, 'link', '/dispatches/' || new.id),
          'dispatch.gated_out:' || new.id);
      end if;
    elsif tg_table_name = 'invoices' then
      if new.issued_at is not null and (tg_op = 'INSERT' or v_old ->> 'issued_at' is null) then
        perform private.fs_emit(new.company_id, 'invoice.issued', 'invoice', new.id, 'Invoice ' || new.invoice_number,
          format('Invoice %s issued: INR %s, due %s', new.invoice_number, private.fs_num(new.grand_total), coalesce(to_char(new.due_date, 'DD Mon YYYY'), '-')),
          jsonb_build_object('customer_id', new.customer_id, 'grand_total', new.grand_total, 'due_date', new.due_date, 'link', '/invoices/' || new.id),
          'invoice.issued:' || new.id);
      end if;
    elsif tg_table_name = 'payments' then
      if new.payment_status = 'PAID' and coalesce(new.payment_type, '') not in ('REFUND', 'ADJUSTMENT') and coalesce(new.payment_method, '') <> 'credit_note'
         and (tg_op = 'INSERT' or v_old ->> 'payment_status' is distinct from 'PAID') then
        select i.invoice_number, i.customer_id into v_label, v_customer from public.invoices i where i.id = new.invoice_id and i.company_id = new.company_id;
        perform private.fs_emit(new.company_id, 'payment.received', 'payment', new.id, 'Payment ' || coalesce(new.reference_number, private.fs_num(new.amount)),
          format('INR %s received%s', private.fs_num(new.amount), coalesce(' against invoice ' || v_label, '')),
          jsonb_build_object('invoice_id', new.invoice_id, 'invoice_number', v_label, 'customer_id', v_customer, 'amount', new.amount, 'link', '/payments/' || new.id),
          'payment.received:' || new.id);
      end if;
    elsif tg_table_name = 'dies' then
      if v_new ->> 'die_status' is distinct from v_old ->> 'die_status' and new.die_status = 'active'
         and v_old ->> 'die_status' in ('trial', 'under_trial', 'correction', 'under_correction', 'nitriding', 'under_maintenance', 'approved', 'received') then
        perform private.fs_emit(new.company_id, 'die.ready', 'die', new.id, 'Die ' || new.die_number,
          format('Die %s is ready for production (was %s)', new.die_number, replace(v_old ->> 'die_status', '_', ' ')),
          jsonb_build_object('customer_id', case when new.ownership_type = 'customer_owned' then new.customer_id end, 'profile_id', new.profile_id, 'link', '/dies/' || new.id),
          'die.ready:' || new.id || ':' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISS'));
      end if;
    elsif tg_table_name = 'owner_daily_digests' then
      perform private.fs_emit(new.company_id, 'brief.ready', 'owner_brief', new.id, 'Owner brief ' || to_char(new.digest_date, 'DD Mon YYYY'),
        left(coalesce(new.message, 'Morning brief ready'), 280), jsonb_build_object('digest_date', new.digest_date, 'link', '/command-center'),
        'brief.ready:' || new.digest_date);
    end if;
  exception when others then
    insert into public.domain_event_emit_errors(company_id, source_table, source_id, error) values ((v_new ->> 'company_id')::uuid, tg_table_name, (v_new ->> 'id')::uuid, left(sqlerrm, 500));
  end;
  return null;
end;
$$;
revoke all on function private.fs_event_from_source() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['orders', 'quotes', 'expense_ledger', 'production_jobs', 'quality_inspections', 'breakdown_logs', 'dispatches', 'invoices', 'payments', 'dies', 'owner_daily_digests'] loop
    if to_regclass('public.' || t) is not null then
      execute format('drop trigger if exists zzzzz_fs_domain_events on public.%I', t);
      execute format('create trigger zzzzz_fs_domain_events after insert or update on public.%I for each row execute function private.fs_event_from_source()', t);
    end if;
  end loop;
end $$;

-- Daily scans for conditions that become true with time rather than with a write. One event per invoice per week and
-- per die per due date (the dedupe key), so a repeated scan adds nothing.
create or replace function private.fs_events_scan(p_company uuid)
returns integer language plpgsql security definer set search_path = public, private as $$
declare r record; v_today date := private.business_today(); v_count integer := 0;
begin
  for r in select i.id, i.invoice_number, i.customer_id, i.balance_due, i.due_date from public.invoices i
      where i.company_id = p_company and i.deleted_at is null and i.issued_at is not null and coalesce(i.balance_due, 0) > 0 and i.due_date < v_today
        and i.status not in ('paid', 'cancelled', 'credited', 'draft') loop
    if private.fs_emit(p_company, 'invoice.overdue', 'invoice', r.id, 'Invoice ' || r.invoice_number,
        format('Invoice %s overdue %s days: INR %s due', r.invoice_number, v_today - r.due_date, private.fs_num(r.balance_due)),
        jsonb_build_object('customer_id', r.customer_id, 'balance_due', r.balance_due, 'due_date', r.due_date, 'days_overdue', v_today - r.due_date, 'link', '/invoices/' || r.id),
        'invoice.overdue:' || r.id || ':' || to_char(v_today, 'IYYY-IW')) is not null then v_count := v_count + 1; end if;
  end loop;
  if to_regclass('public.die_health_metrics') is not null then
    for r in select d.id, d.die_number, h.next_nitriding_due_date, h.kg_since_nitriding from public.die_health_metrics h join public.dies d on d.id = h.die_id and d.company_id = p_company
        where h.company_id = p_company and h.next_nitriding_due_date is not null and h.next_nitriding_due_date <= v_today + 2
          and d.deleted_at is null and d.die_status not in ('retired', 'scrapped', 'dead', 'nitriding') loop
      if private.fs_emit(p_company, 'die.due_for_nitriding', 'die', r.id, 'Die ' || r.die_number,
          format('Die %s is due for nitriding on %s (%s kg since the last nitriding)', r.die_number, to_char(r.next_nitriding_due_date, 'DD Mon YYYY'), private.fs_num(r.kg_since_nitriding, 0)),
          jsonb_build_object('due_date', r.next_nitriding_due_date, 'kg_since', r.kg_since_nitriding, 'link', '/dies/' || r.id),
          'die.due_for_nitriding:' || r.id || ':' || r.next_nitriding_due_date) is not null then v_count := v_count + 1; end if;
    end loop;
  end if;
  return v_count;
end;
$$;
revoke all on function private.fs_events_scan(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-13 subscribers. Each returns {state: done|skipped, ...}; an exception makes the dispatcher retry.
-- ---------------------------------------------------------------------------------------------------------------
-- The active employee of a role with the fewest open tasks (a fair, deterministic owner for a follow-up).
create or replace function private.fs_pick_user(p_company uuid, p_roles text[])
returns uuid language sql stable security definer set search_path = public, private as $$
  select u.id from public.app_users u where u.company_id = p_company and u.is_active and u.dealer_id is null and u.role = any(p_roles)
  order by array_position(p_roles, u.role), (select count(*) from public.tasks t where t.assigned_to = u.id and t.status in ('open', 'in_progress')), u.created_at, u.id limit 1
$$;
revoke all on function private.fs_pick_user(uuid, text[]) from public, anon, authenticated;

create or replace function private.fs_sub_tasks(e public.domain_events)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_title text; v_desc text; v_priority text; v_roles text[]; v_user uuid; v_id uuid; v_due date := private.business_today();
begin
  if e.event_type = 'inspection.failed' then
    v_title := 'Review failed inspection: ' || e.entity_label; v_priority := 'high'; v_roles := array['quality', 'production_manager'];
    v_desc := e.summary || '. Decide containment, rework or scrap and record the disposition.';
  elsif e.event_type = 'machine.breakdown' then
    v_title := 'Attend breakdown: ' || e.entity_label; v_priority := 'urgent'; v_roles := array['factory_manager', 'production_manager'];
    v_desc := e.summary || '. Record the root cause and the action taken on the breakdown log.';
  elsif e.event_type = 'die.due_for_nitriding' then
    v_title := 'Send for nitriding: ' || e.entity_label; v_priority := 'normal'; v_roles := array['production_manager', 'factory_manager'];
    v_desc := e.summary || '.'; v_due := coalesce((e.payload ->> 'due_date')::date, v_due);
  else
    return jsonb_build_object('state', 'skipped', 'reason', 'No task for this event type');
  end if;
  -- Never a second follow-up for the same record while one is still open (another module may already have raised it).
  select t.id into v_id from public.tasks t where t.company_id = e.company_id and t.related_entity_id = e.entity_id and t.status in ('open', 'in_progress') limit 1;
  if v_id is not null then return jsonb_build_object('state', 'skipped', 'reason', 'An open task already covers this record', 'task_id', v_id); end if;
  v_user := private.fs_pick_user(e.company_id, v_roles);
  insert into public.tasks(company_id, task_type, title, description, priority, status, assigned_to, due_date, related_entity_type, related_entity_id, domain_event_id)
    values (e.company_id, 'event_followup', left(v_title, 200), left(v_desc, 1000), v_priority, 'open', v_user, v_due, e.entity_type, e.entity_id, e.id)
    returning id into v_id;
  return jsonb_build_object('state', 'done', 'task_id', v_id, 'assigned_to', v_user);
end;
$$;
revoke all on function private.fs_sub_tasks(public.domain_events) from public, anon, authenticated;

-- The record an order exception is about (null when the exception register, OLO Phase 8, is not installed here).
create or replace function private.fs_olo_exception_source(p_exception uuid, p_company uuid)
returns uuid language plpgsql stable security definer set search_path = public, private as $$
declare v uuid;
begin
  if to_regclass('public.olo_exceptions') is null then return null; end if;
  execute 'select source_id from public.olo_exceptions where id = $1 and company_id = $2' into v using p_exception, p_company;
  return v;
end;
$$;
revoke all on function private.fs_olo_exception_source(uuid, uuid) from public, anon, authenticated;

create or replace function private.fs_sub_notifications(e public.domain_events)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_roles text[]; v_urgency text; v_severity text; v_title text; v_role text; v_ids uuid[] := '{}'; v_id uuid; v_skipped text[] := '{}';
begin
  case e.event_type
    when 'order.confirmed' then v_roles := array['production_manager']; v_urgency := 'today'; v_title := 'New order: ' || e.entity_label;
    when 'approval.requested' then
      v_roles := array(select r from unnest(array['owner', 'admin', 'sales_manager', 'accounts']) r
        where exists (select 1 from public.app_users u where u.company_id = e.company_id and u.role = r and u.is_active and u.dealer_id is null
          and u.id is distinct from (e.payload ->> 'requested_by')::uuid
          and private.fs_can_approve(u.id, r, e.payload ->> 'source_type', coalesce((e.payload ->> 'low_margin')::boolean, false), (e.payload ->> 'amount')::numeric)));
      v_urgency := 'today'; v_title := 'Approval needed: ' || e.entity_label;
    when 'job.completed' then v_roles := array['quality']; v_urgency := 'today'; v_title := 'Inspection due: ' || e.entity_label || ' completed';
    when 'inspection.failed' then v_roles := array['quality', 'production_manager']; v_urgency := 'act_now'; v_title := 'Inspection failed: ' || e.entity_label;
    when 'machine.breakdown' then v_roles := array['factory_manager', 'production_manager']; v_urgency := 'act_now'; v_title := e.entity_label;
    when 'dispatch.gated_out' then v_roles := array['sales_manager']; v_urgency := 'fyi'; v_title := 'Gated out: ' || e.entity_label;
    when 'invoice.issued' then v_roles := array['accounts']; v_urgency := 'fyi'; v_title := 'Invoice issued: ' || e.entity_label;
    when 'payment.received' then v_roles := array['accounts', 'sales_manager']; v_urgency := 'fyi'; v_title := 'Payment received: ' || e.entity_label;
    when 'invoice.overdue' then v_roles := array['accounts']; v_urgency := 'today'; v_title := 'Overdue: ' || e.entity_label;
    when 'die.due_for_nitriding' then v_roles := array['production_manager']; v_urgency := 'today'; v_title := 'Nitriding due: ' || e.entity_label;
    when 'die.ready' then v_roles := array['production_manager', 'sales_manager']; v_urgency := 'fyi'; v_title := 'Die ready: ' || e.entity_label;
    else return jsonb_build_object('state', 'skipped', 'reason', 'No notification for this event type');
  end case;
  v_severity := case v_urgency when 'act_now' then 'critical' when 'today' then 'warning' else 'info' end;
  foreach v_role in array v_roles loop
    -- Another module may already have told this role about the same record a moment ago; do not say it twice.
    -- (The order exception register alerts about its exception, whose source is this record.)
    if exists (select 1 from public.notifications n where n.company_id = e.company_id and n.recipient_role = v_role
        and n.created_at >= e.occurred_at - interval '10 minutes' and n.domain_event_id is distinct from e.id
        and (n.related_entity_id = e.entity_id or (n.related_entity_type = 'olo_exception' and private.fs_olo_exception_source(n.related_entity_id, e.company_id) = e.entity_id))) then
      v_skipped := v_skipped || v_role; continue;
    end if;
    select n.id into v_id from public.notifications n where n.company_id = e.company_id and n.condition_key = 'evt:' || e.id || ':' || v_role;
    if v_id is null then
      insert into public.notifications(company_id, recipient_role, notification_type, severity, urgency, title, body, action_link, related_entity_type, related_entity_id,
          entity_reference, condition_key, domain_event_id, created_by)
        values (e.company_id, v_role, 'event.' || e.event_type, v_severity, v_urgency, left(v_title, 200), e.summary, e.payload ->> 'link',
          case when e.entity_type in ('order', 'quote', 'invoice', 'dispatch', 'production_job', 'quality_inspection', 'payment', 'die') then e.entity_type end,
          e.entity_id, 'evt:' || e.event_type, 'evt:' || e.id || ':' || v_role, e.id, e.actor_id)
        returning id into v_id;
    end if;
    v_ids := v_ids || v_id;
  end loop;
  if cardinality(v_ids) = 0 then return jsonb_build_object('state', 'skipped', 'reason', 'Already notified by another module', 'roles', v_skipped); end if;
  return jsonb_build_object('state', 'done', 'notification_ids', v_ids, 'urgency', v_urgency, 'already_notified', v_skipped);
end;
$$;
revoke all on function private.fs_sub_notifications(public.domain_events) from public, anon, authenticated;

-- Fills a template body's {{n}} placeholders.
create or replace function private.fs_render(p_body text, p_params text[])
returns text language plpgsql immutable set search_path = public, private as $$
declare v text := p_body; i integer;
begin
  for i in 1..coalesce(cardinality(p_params), 0) loop v := replace(v, '{{' || i || '}}', coalesce(p_params[i], '-')); end loop;
  return v;
end;
$$;

-- Queues one WhatsApp message for an event recipient (idempotent per event and phone).
create or replace function private.fs_wa_queue(e public.domain_events, p_type text, p_phone text, p_customer uuid, p_user uuid, p_params text[], p_extra jsonb default '{}'::jsonb)
returns uuid language plpgsql security definer set search_path = public, private as $$
declare t public.whatsapp_templates%rowtype; v_id uuid;
begin
  select w.* into t from public.whatsapp_message_types m join public.whatsapp_templates w on w.id = m.template_id where m.company_id = e.company_id and m.message_type = p_type;
  insert into public.outbound_messages(company_id, customer_id, related_entity_type, related_entity_id, channel, template_id, message_body, recipient_phone, status, message_type,
      domain_event_id, recipient_user_id, payload, next_attempt_at, created_by)
    values (e.company_id, p_customer, e.entity_type, e.entity_id, 'whatsapp', t.id, private.fs_render(coalesce(t.body, e.summary), p_params), p_phone, 'queued', p_type, e.id, p_user,
      jsonb_build_object('params', to_jsonb(p_params)) || coalesce(p_extra, '{}'::jsonb), now(), null)
    on conflict (domain_event_id, recipient_phone) where domain_event_id is not null do nothing
    returning id into v_id;
  return v_id;
end;
$$;
revoke all on function private.fs_render(text, text[]), private.fs_wa_queue(public.domain_events, text, text, uuid, uuid, text[], jsonb) from public, anon, authenticated;

create or replace function private.fs_sub_whatsapp(e public.domain_events)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_type text; v_enabled boolean; v_customer uuid; cu record; v_phone text; v_params text[]; v_ids uuid[] := '{}'; v_id uuid; u record; v_token text; v_requester text;
  v_extra jsonb := '{}'::jsonb; v_link_token text; v_days integer; o record; v_what text; v_user uuid;
begin
  select message_type into v_type from private.fs_event_catalog() where event_type = e.event_type;
  if v_type is null then return jsonb_build_object('state', 'skipped', 'reason', 'No WhatsApp message for this event'); end if;
  select m.is_enabled into v_enabled from public.whatsapp_message_types m where m.company_id = e.company_id and m.message_type = v_type;
  if not coalesce(v_enabled, false) then return jsonb_build_object('state', 'skipped', 'reason', 'This message type is switched off', 'message_type', v_type); end if;

  if v_type in ('owner_brief', 'approval_request') then
    -- Internal messages go to employees who opted in to WhatsApp on their own preferences page.
    for u in select a.id, a.full_name, a.role, coalesce(private.fs_phone(p.whatsapp_phone), private.fs_phone(a.phone)) phone from public.app_users a
        join public.notification_preferences p on p.user_id = a.id and p.whatsapp_opt_in
        where a.company_id = e.company_id and a.is_active and a.dealer_id is null
          and ((v_type = 'owner_brief' and a.role = 'owner')
            or (v_type = 'approval_request' and a.id is distinct from (e.payload ->> 'requested_by')::uuid
              and private.fs_can_approve(a.id, a.role, e.payload ->> 'source_type', coalesce((e.payload ->> 'low_margin')::boolean, false), (e.payload ->> 'amount')::numeric))) loop
      if u.phone is null then continue; end if;
      if v_type = 'owner_brief' then
        v_params := array[split_part(coalesce(u.full_name, 'Sir'), ' ', 1), to_char((e.payload ->> 'digest_date')::date, 'DD Mon YYYY'), left(e.summary, 900)];
        v_extra := '{}'::jsonb;
      else
        select coalesce(nullif(btrim(full_name), ''), 'a colleague') into v_requester from public.app_users where id = (e.payload ->> 'requested_by')::uuid;
        v_token := encode(extensions.gen_random_bytes(16), 'hex');
        insert into public.whatsapp_action_tokens(token_hash, company_id, user_id, phone, source_type, source_id, domain_event_id, expires_at)
          values (encode(extensions.digest(convert_to(v_token, 'UTF8'), 'sha256'), 'hex'), e.company_id, u.id, u.phone, e.payload ->> 'source_type', e.entity_id, e.id, now() + interval '48 hours');
        v_params := array[split_part(coalesce(u.full_name, 'Sir'), ' ', 1), e.summary, coalesce(v_requester, 'a colleague')];
        v_extra := jsonb_build_object('buttons', jsonb_build_array('apv:' || v_token || ':approve', 'apv:' || v_token || ':reject'));
      end if;
      v_id := private.fs_wa_queue(e, v_type, u.phone, null, u.id, v_params, v_extra);
      if v_id is not null then v_ids := v_ids || v_id; end if;
    end loop;
    if cardinality(v_ids) = 0 then return jsonb_build_object('state', 'skipped', 'reason', 'No recipient has opted in to WhatsApp', 'message_type', v_type); end if;
    return jsonb_build_object('state', 'done', 'message_type', v_type, 'outbound_ids', v_ids);
  end if;

  -- Customer messages need a customer who has opted in.
  v_customer := (e.payload ->> 'customer_id')::uuid;
  if v_customer is null then return jsonb_build_object('state', 'skipped', 'reason', 'No customer on this record', 'message_type', v_type); end if;
  select c.id, c.customer_name, c.company_name, coalesce(nullif(btrim(c.whatsapp_number), ''), c.phone) phone, w.opted_in, w.phone consent_phone into cu
    from public.customers c left join public.customer_whatsapp_consents w on w.customer_id = c.id where c.id = v_customer and c.company_id = e.company_id;
  if cu.id is null then return jsonb_build_object('state', 'skipped', 'reason', 'Customer not found', 'message_type', v_type); end if;
  if not coalesce(cu.opted_in, false) then return jsonb_build_object('state', 'skipped', 'reason', 'Customer has not opted in to WhatsApp', 'message_type', v_type); end if;
  v_phone := coalesce(cu.consent_phone, private.fs_phone(cu.phone));
  if v_phone is null then return jsonb_build_object('state', 'skipped', 'reason', 'Customer has no valid WhatsApp number', 'message_type', v_type); end if;
  v_what := coalesce(nullif(btrim(cu.company_name), ''), cu.customer_name);

  if v_type = 'order_confirmation' then
    select order_number into v_requester from public.orders where id = e.entity_id;
    v_params := array[v_what, v_requester, private.fs_num((e.payload ->> 'kg')::numeric, 0), coalesce(to_char((e.payload ->> 'expected_dispatch_date')::date, 'DD Mon YYYY'), 'to be confirmed')];
  elsif v_type = 'quote_sent' then
    select quote_number into v_requester from public.quotes where id = e.entity_id;
    v_params := array[v_what, v_requester, private.fs_num((e.payload ->> 'grand_total')::numeric), coalesce(to_char((e.payload ->> 'valid_until')::date, 'DD Mon YYYY'), '-')];
  elsif v_type = 'dispatch_notice' then
    -- A customer status link for the order (the same link staff can create by hand), valid for the configured days.
    select * into o from public.orders where id = (e.payload ->> 'order_id')::uuid and company_id = e.company_id;
    if o.id is not null and to_regclass('public.order_status_links') is not null then
      v_days := 30;
      begin v_days := coalesce((private.ap4_settings(e.company_id)).status_link_days, 30); exception when others then v_days := 30; end;
      v_link_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
      -- Recorded as created by whoever gated the truck out, or the owner when the event came from the system.
      v_user := coalesce(e.actor_id, (select a.id from public.app_users a where a.company_id = e.company_id and a.role = 'owner' and a.is_active order by a.created_at limit 1));
      begin
        insert into public.order_status_links(company_id, order_id, token_hash, token_hint, expires_at, created_by)
          values (e.company_id, o.id, encode(extensions.digest(convert_to(v_link_token, 'UTF8'), 'sha256'), 'hex'), right(v_link_token, 4), now() + make_interval(days => v_days), v_user);
      exception when others then
        -- The notice still goes out without a tracking link rather than not at all.
        v_link_token := null;
      end;
    end if;
    v_params := array[v_what, replace(e.entity_label, 'Dispatch ', ''), coalesce(e.payload ->> 'order_number', '-'), coalesce(e.payload ->> 'vehicle', '-'),
      coalesce(nullif(concat_ws(' LR ', e.payload ->> 'transporter', e.payload ->> 'lr_number'), ''), '-'), private.fs_num((e.payload ->> 'kg')::numeric, 0),
      case when v_link_token is null then '-' else '{{app_url}}/status/' || v_link_token end];
  elsif v_type = 'payment_receipt' then
    v_params := array[v_what, private.fs_num((e.payload ->> 'amount')::numeric), coalesce(e.payload ->> 'invoice_number', '-'),
      private.fs_num((select balance_due from public.invoices where id = (e.payload ->> 'invoice_id')::uuid))];
  elsif v_type = 'payment_reminder' then
    v_params := array[v_what, replace(e.entity_label, 'Invoice ', ''), private.fs_num((e.payload ->> 'balance_due')::numeric), to_char((e.payload ->> 'due_date')::date, 'DD Mon YYYY'),
      e.payload ->> 'days_overdue'];
  elsif v_type = 'die_ready' then
    v_params := array[v_what, replace(e.entity_label, 'Die ', ''), coalesce((select profile_code from public.aluminium_profiles where id = (e.payload ->> 'profile_id')::uuid), '-')];
  end if;
  v_id := private.fs_wa_queue(e, v_type, v_phone, v_customer, null, v_params);
  if v_id is null then return jsonb_build_object('state', 'skipped', 'reason', 'Already queued for this number', 'message_type', v_type); end if;
  return jsonb_build_object('state', 'done', 'message_type', v_type, 'outbound_ids', array[v_id]);
end;
$$;
revoke all on function private.fs_sub_whatsapp(public.domain_events) from public, anon, authenticated;

-- A breakdown moves the schedule: list the press's planned work (FS-26 re-flow) and ask the planner to re-plan it.
create or replace function private.fs_sub_schedule(e public.domain_events)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_flow jsonb; v_work jsonb; v_risk integer; v_jobs integer; v_user uuid; v_task uuid; v_list text;
begin
  if e.event_type <> 'machine.breakdown' then return jsonb_build_object('state', 'skipped', 'reason', 'No schedule change for this event'); end if;
  if to_regprocedure('private.fs4_breakdown_reflow(uuid)') is null then return jsonb_build_object('state', 'skipped', 'reason', 'The planning cockpit is not installed'); end if;
  v_flow := private.fs4_breakdown_reflow(e.company_id);
  select x -> 'work' into v_work from jsonb_array_elements(v_flow) x where x ->> 'breakdown_id' = e.entity_id::text;
  v_jobs := coalesce(jsonb_array_length(v_work), 0);
  if v_jobs = 0 then return jsonb_build_object('state', 'done', 'scheduled_jobs', 0, 'at_risk', 0); end if;
  select count(*) filter (where (w ->> 'at_risk')::boolean), string_agg(format('%s (order %s, promised %s)', w ->> 'job_number', w ->> 'order_number', coalesce(w ->> 'promise', '-')), '; ')
    into v_risk, v_list from jsonb_array_elements(v_work) w;
  -- One open re-plan task per press: a second breakdown on the same press adds to the work already being re-planned.
  select t.id into v_task from public.tasks t where t.company_id = e.company_id and t.task_type = 'event_followup' and t.related_entity_type = 'machine'
    and t.related_entity_id = (e.payload ->> 'machine_id')::uuid and t.status in ('open', 'in_progress') limit 1;
  if v_task is not null then
    return jsonb_build_object('state', 'skipped', 'reason', 'A re-plan task for this press is already open', 'scheduled_jobs', v_jobs, 'at_risk', v_risk, 'task_id', v_task);
  end if;
  v_user := private.fs_pick_user(e.company_id, array['production_manager', 'factory_manager']);
  insert into public.tasks(company_id, task_type, title, description, priority, status, assigned_to, due_date, related_entity_type, related_entity_id, domain_event_id)
    values (e.company_id, 'event_followup', left('Re-plan work on ' || coalesce(e.payload ->> 'machine', 'the stopped press'), 200),
      left(format('%s job(s) are planned on this press, %s at risk of missing the promise: %s. Move them in the press plan.', v_jobs, v_risk, v_list), 1000),
      case when v_risk > 0 then 'urgent' else 'high' end, 'open', v_user, private.business_today(), 'machine', (e.payload ->> 'machine_id')::uuid, e.id)
    returning id into v_task;
  return jsonb_build_object('state', 'done', 'scheduled_jobs', v_jobs, 'at_risk', v_risk, 'task_id', v_task);
end;
$$;
revoke all on function private.fs_sub_schedule(public.domain_events) from public, anon, authenticated;

create or replace function private.fs_sub_analytics(e public.domain_events)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_day date := (e.occurred_at at time zone 'Asia/Kolkata')::date; v_count integer;
begin
  insert into public.domain_event_daily_counts(company_id, day, event_type, event_count) values (e.company_id, v_day, e.event_type, 1)
    on conflict (company_id, day, event_type) do update set event_count = public.domain_event_daily_counts.event_count + 1
    returning event_count into v_count;
  return jsonb_build_object('state', 'done', 'day', v_day, 'count_today', v_count);
end;
$$;
revoke all on function private.fs_sub_analytics(public.domain_events) from public, anon, authenticated;

-- Delivers due event deliveries. Each runs in its own subtransaction: a failure is recorded and retried with
-- back-off (1, 2, 4, 8 minutes); after five attempts it stays failed and visible until someone retries it.
create or replace function private.fs_events_dispatch(p_limit integer default 200)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare d record; e public.domain_events%rowtype; v_result jsonb; v_enabled boolean; v_done integer := 0; v_skipped integer := 0; v_failed integer := 0; v_retry integer := 0;
begin
  for d in select x.id from public.domain_event_deliveries x where x.state = 'pending' and x.next_attempt_at <= now() order by x.next_attempt_at, x.created_at limit p_limit for update skip locked loop
    select ev.* into e from public.domain_events ev join public.domain_event_deliveries x on x.event_id = ev.id where x.id = d.id;
    begin
      select s.is_enabled into v_enabled from public.domain_event_subscribers s join public.domain_event_deliveries x on x.subscriber = s.subscriber and x.company_id = s.company_id where x.id = d.id;
      if not coalesce(v_enabled, true) then
        v_result := jsonb_build_object('state', 'skipped', 'reason', 'Subscriber switched off');
      else
        v_result := case (select subscriber from public.domain_event_deliveries where id = d.id)
          when 'tasks' then private.fs_sub_tasks(e)
          when 'notifications' then private.fs_sub_notifications(e)
          when 'whatsapp' then private.fs_sub_whatsapp(e)
          when 'schedule' then private.fs_sub_schedule(e)
          when 'analytics' then private.fs_sub_analytics(e) end;
      end if;
      update public.domain_event_deliveries set state = case when v_result ->> 'state' = 'done' then 'done' else 'skipped' end, attempts = attempts + 1,
        result = v_result, delivered_at = clock_timestamp(), last_error = null where id = d.id;
      if v_result ->> 'state' = 'done' then v_done := v_done + 1; else v_skipped := v_skipped + 1; end if;
    exception when others then
      update public.domain_event_deliveries set attempts = attempts + 1, last_error = left(sqlerrm, 500),
        state = case when attempts + 1 >= 5 then 'failed' else 'pending' end,
        next_attempt_at = now() + make_interval(mins => power(2, least(attempts, 6))::integer) where id = d.id;
      if (select state from public.domain_event_deliveries where id = d.id) = 'failed' then v_failed := v_failed + 1; else v_retry := v_retry + 1; end if;
    end;
  end loop;
  return jsonb_build_object('done', v_done, 'skipped', v_skipped, 'failed', v_failed, 'retrying', v_retry);
end;
$$;
revoke all on function private.fs_events_dispatch(integer) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-86: urgency on every notification, type settings applied as it is written
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.fs_notification_levels()
returns trigger language plpgsql security definer set search_path = public, private as $$
declare v_mode text;
begin
  if new.urgency is null then
    new.urgency := case new.severity when 'critical' then 'act_now' when 'warning' then 'today' else 'fyi' end;
  end if;
  select mode into v_mode from public.notification_type_settings where company_id = new.company_id and notification_type = new.notification_type;
  if v_mode = 'digest_only' then new.urgency := 'fyi';
  elsif v_mode = 'off' then new.suppressed := true; new.fanned_out_at := clock_timestamp();
  end if;
  return new;
end;
$$;
revoke all on function private.fs_notification_levels() from public, anon, authenticated;
drop trigger if exists a_fs_notification_levels on public.notifications;
create trigger a_fs_notification_levels before insert on public.notifications for each row execute function private.fs_notification_levels();

-- Channels one person receives for one notification: their choice for the level plus what their role requires,
-- limited to the channels they can actually be reached on.
create or replace function private.fs_channels_for(p_user uuid, p_role text, p_company uuid, p_urgency text, p_type text)
returns table(channel text, reason text, hold_until timestamptz)
language plpgsql stable security definer set search_path = public, private as $$
declare p public.notification_preferences%rowtype; r public.notification_channel_rules%rowtype; v_chosen text[]; v_all text[]; ch text; v_email text; v_phone text; v_push boolean;
  v_quiet boolean; v_hold timestamptz;
begin
  select * into p from public.notification_preferences where user_id = p_user;
  select * into r from public.notification_channel_rules where company_id = p_company and role = p_role and urgency = p_urgency;
  if p_type = 'fyi_digest' then v_chosen := case when coalesce(p.email_enabled, true) then array['email'] else '{}' end;
  else
    v_chosen := case p_urgency when 'act_now' then coalesce(p.act_now_channels, array['push', 'whatsapp']) when 'today' then coalesce(p.today_channels, '{}') else coalesce(p.fyi_channels, array['digest']) end;
  end if;
  v_all := array(select distinct x from unnest(v_chosen || coalesce(r.required_channels, '{}')) x order by 1);
  select nullif(btrim(email), '') into v_email from public.app_users where id = p_user;
  v_phone := coalesce(private.fs_phone(p.whatsapp_phone), private.fs_phone((select phone from public.app_users where id = p_user)));
  v_push := exists (select 1 from public.web_push_subscriptions s where s.user_id = p_user and s.disabled_at is null);
  v_quiet := private.in_quiet_hours(p.quiet_start, p.quiet_end, now()) and not (p_urgency = 'act_now' and coalesce(r.bypass_quiet_hours, false));
  v_hold := case when v_quiet then private.fs_next_hour(p.quiet_end, now()) end;
  foreach ch in array v_all loop
    if ch = 'digest' then
      if p_urgency = 'act_now' then continue; end if;
      channel := 'digest'; reason := null; hold_until := private.fs_next_hour(coalesce(p.daily_hour, 18), now()); return next;
    elsif ch = 'email' then
      channel := 'email'; reason := case when v_email is null then 'No email address on the employee record' when not coalesce(p.email_enabled, true) and p_type <> 'fyi_digest' then 'Email switched off by the employee' end;
      hold_until := v_hold; return next;
    elsif ch = 'whatsapp' then
      channel := 'whatsapp'; reason := case when not coalesce(p.whatsapp_opt_in, false) then 'Employee has not opted in to WhatsApp' when v_phone is null then 'No WhatsApp number' end;
      hold_until := v_hold; return next;
    elsif ch = 'push' then
      channel := 'push'; reason := case when not v_push then 'No phone or browser registered for push' end; hold_until := v_hold; return next;
    end if;
  end loop;
end;
$$;
revoke all on function private.fs_channels_for(uuid, text, uuid, text, text) from public, anon, authenticated;

create or replace function private.fs_notifications_fanout(p_limit integer default 500)
returns integer language plpgsql security definer set search_path = public, private as $$
declare n record; u record; c record; v_count integer := 0;
begin
  for n in select x.* from public.notifications x where x.fanned_out_at is null and x.urgency is not null and not x.suppressed and x.created_at > now() - interval '2 days'
      order by x.created_at limit p_limit for update skip locked loop
    for u in select a.id, a.role from public.app_users a
        where a.company_id = n.company_id and a.is_active and a.dealer_id is null and a.role = any(private.fs_staff_roles())
          and ((n.recipient_user_id is not null and a.id = n.recipient_user_id) or (n.recipient_user_id is null and n.recipient_role is not null and a.role = n.recipient_role))
          and a.id is distinct from n.created_by loop
      for c in select * from private.fs_channels_for(u.id, u.role, n.company_id, n.urgency, n.notification_type) loop
        insert into public.notification_deliveries(company_id, notification_id, user_id, channel, state, reason, next_attempt_at)
          values (n.company_id, n.id, u.id, c.channel, case when c.reason is not null then 'skipped' when c.hold_until is not null then 'held' else 'queued' end, c.reason,
            coalesce(c.hold_until, now()))
          on conflict (notification_id, user_id, channel) do nothing;
      end loop;
    end loop;
    update public.notifications set fanned_out_at = clock_timestamp() where id = n.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function private.fs_notifications_fanout(integer) from public, anon, authenticated;

-- An "act now" nobody acknowledged goes up the ladder: supervisor after level 1 minutes, manager after level 2.
create or replace function private.fs_notifications_escalate(p_company uuid)
returns integer language plpgsql security definer set search_path = public, private as $$
declare s public.notification_escalation_settings%rowtype; n record; v_level integer; v_roles text[]; v_role text; v_ids uuid[]; v_id uuid; v_count integer := 0; v_base text; v_who text;
begin
  select * into s from public.notification_escalation_settings where company_id = p_company;
  if not coalesce(s.enabled, false) then return 0; end if;
  for n in select x.* from public.notifications x where x.company_id = p_company and x.urgency = 'act_now' and not x.suppressed and x.acknowledged_at is null and x.resolved_at is null
      and not x.is_read and x.notification_type <> 'escalation' and x.created_at <= now() - make_interval(mins => s.level1_minutes) and x.created_at > now() - interval '3 days'
      and not exists (select 1 from public.notification_read_receipts r where r.notification_id = x.id) loop
    v_level := case when n.created_at <= now() - make_interval(mins => s.level2_minutes) then 2 else 1 end;
    for lvl in 1..v_level loop
      if exists (select 1 from public.notification_escalations e where e.notification_id = n.id and e.level = lvl) then continue; end if;
      v_base := coalesce(n.recipient_role, (select role from public.app_users where id = n.recipient_user_id), 'owner');
      v_roles := private.fs_escalation_roles(v_base, lvl);
      v_who := coalesce((select full_name from public.app_users where id = n.recipient_user_id), replace(v_base, '_', ' '));
      v_ids := '{}';
      foreach v_role in array v_roles loop
        insert into public.notifications(company_id, recipient_role, notification_type, severity, urgency, title, body, action_link, related_entity_type, related_entity_id,
            entity_reference, condition_key)
          values (p_company, v_role, 'escalation', 'critical', 'act_now', left('Not acknowledged: ' || n.title, 200),
            format('Raised %s minutes ago for %s and nobody has acknowledged it. %s', floor(extract(epoch from now() - n.created_at) / 60), v_who, coalesce(n.body, '')),
            n.action_link, n.related_entity_type, n.related_entity_id, n.entity_reference, 'esc:' || n.id || ':' || lvl || ':' || v_role)
          returning id into v_id;
        v_ids := v_ids || v_id;
      end loop;
      insert into public.notification_escalations(notification_id, company_id, level, roles, escalation_notification_ids) values (n.id, p_company, lvl, v_roles, v_ids);
      v_count := v_count + 1;
    end loop;
  end loop;
  return v_count;
end;
$$;
revoke all on function private.fs_notifications_escalate(uuid) from public, anon, authenticated;

-- FYI items wait in the digest until the person's daily hour; then they become one in-app digest that is also emailed.
create or replace function private.fs_digests_build(p_company uuid)
returns integer language plpgsql security definer set search_path = public, private as $$
declare u record; v_digest uuid; v_note uuid; v_items jsonb; v_count integer := 0; v_n integer;
begin
  for u in select distinct d.user_id from public.notification_deliveries d where d.company_id = p_company and d.channel = 'digest' and d.state in ('queued', 'held') and d.next_attempt_at <= now() loop
    select coalesce(jsonb_agg(jsonb_build_object('title', n.title, 'body', n.body, 'link', n.action_link, 'at', n.created_at) order by n.created_at), '[]'), count(*)
      into v_items, v_n from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
      where d.user_id = u.user_id and d.channel = 'digest' and d.state in ('queued', 'held') and d.next_attempt_at <= now();
    insert into public.notification_digests(company_id, user_id, period_start, period_end, record_count, event_count, items, kind)
      values (p_company, u.user_id, now() - interval '1 day', now(), v_n, v_n, v_items, 'fyi') returning id into v_digest;
    insert into public.notifications(company_id, recipient_user_id, notification_type, severity, urgency, title, body, action_link, entity_reference)
      values (p_company, u.user_id, 'fyi_digest', 'info', 'today', format('Your daily digest: %s update%s', v_n, case when v_n = 1 then '' else 's' end),
        (select string_agg('• ' || (x ->> 'title'), E'\n') from (select x from jsonb_array_elements(v_items) x limit 30) y), '/notifications', 'digest:' || v_digest)
      returning id into v_note;
    update public.notification_digests set notification_id = v_note where id = v_digest;
    update public.notification_deliveries set state = 'sent', sent_at = clock_timestamp(), digest_id = v_digest
      where user_id = u.user_id and channel = 'digest' and state in ('queued', 'held') and next_attempt_at <= now();
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function private.fs_digests_build(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-78: export rows exactly as the person's database page shows them
-- ---------------------------------------------------------------------------------------------------------------
-- Security invoker: the page's own role, company and column rules apply. Reads up to p_limit rows page by page.
create or replace function public.fs_export_rows(p_module text, p_query jsonb, p_limit integer default 2000)
returns jsonb language plpgsql set search_path = public, private as $$
declare v_rows jsonb := '[]'::jsonb; v_page integer := 1; v_result jsonb; v_count integer; v_limit integer := least(greatest(coalesce(p_limit, 2000), 1), 5000);
  q jsonb := coalesce(p_query, '{}'::jsonb);
begin
  loop
    v_result := public.get_operation_database_page(p_module, coalesce(q ->> 'search', ''), coalesce(q -> 'filters', '{}'::jsonb), nullif(q ->> 'sort', ''),
      coalesce(nullif(q ->> 'direction', ''), 'asc'), v_page, nullif(q ->> 'date_from', '')::date, nullif(q ->> 'date_to', '')::date);
    v_count := (v_result ->> 'count')::integer;
    exit when jsonb_array_length(coalesce(v_result -> 'rows', '[]'::jsonb)) = 0;
    v_rows := v_rows || (v_result -> 'rows');
    exit when jsonb_array_length(v_rows) >= least(v_count, v_limit) or v_page >= 600;
    v_page := v_page + 1;
  end loop;
  if jsonb_array_length(v_rows) > v_limit then
    v_rows := (select jsonb_agg(x order by o) from jsonb_array_elements(v_rows) with ordinality t(x, o) where o <= v_limit);
  end if;
  return jsonb_build_object('module', p_module, 'count', coalesce(v_count, 0), 'rows', coalesce(v_rows, '[]'::jsonb), 'truncated', coalesce(v_count, 0) > v_limit);
end;
$$;
revoke all on function public.fs_export_rows(text, jsonb, integer) from public, anon;
grant execute on function public.fs_export_rows(text, jsonb, integer) to authenticated;

-- The same rows as another employee sees them, for a scheduled report. Raises 42501 when that employee may not open
-- the list today (inactive, role changed), so a role change takes effect at send time.
create or replace function private.fs_report_rows_as(p_user uuid, p_module text, p_query jsonb, p_limit integer)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_prev jsonb; v_result jsonb;
begin
  if not exists (select 1 from public.app_users u where u.id = p_user and u.is_active and u.dealer_id is null and u.role = any(private.fs_staff_roles())) then
    raise exception 'Recipient is no longer an active employee' using errcode = '42501';
  end if;
  v_prev := private.fs_claims_as(p_user);
  begin
    v_result := public.fs_export_rows(p_module, p_query, p_limit);
  exception when others then
    perform private.fs_claims_restore(v_prev);
    raise;
  end;
  perform private.fs_claims_restore(v_prev);
  return v_result;
end;
$$;
revoke all on function private.fs_report_rows_as(uuid, text, jsonb, integer) from public, anon, authenticated;

create or replace function private.fs_reports_queue(p_company uuid)
returns integer language plpgsql security definer set search_path = public, private as $$
declare s record; v_window text; v_user uuid; v_count integer := 0;
begin
  for s in select * from public.report_schedules x where x.company_id = p_company and x.is_active and x.next_run_at <= now() for update skip locked loop
    v_window := to_char(s.next_run_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24');
    foreach v_user in array s.recipient_ids loop
      insert into public.report_schedule_runs(company_id, schedule_id, recipient_id, window_key) values (p_company, s.id, v_user, v_window) on conflict do nothing;
      v_count := v_count + 1;
    end loop;
    update public.report_schedules set last_run_at = now(), next_run_at = private.fs_report_next(frequency, send_hour, weekday, monthday, greatest(now(), next_run_at)) where id = s.id;
  end loop;
  return v_count;
end;
$$;
revoke all on function private.fs_reports_queue(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- The tick: everything the database can do on its own, every two minutes.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function private.fs_comms_tick()
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare v_company uuid; v_scan integer := 0; v_dispatch jsonb; v_fan integer; v_esc integer := 0; v_dig integer := 0; v_rep integer := 0; v_release integer; v_expired integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('fs-comms-tick', 0));
  for v_company in select id from public.companies order by created_at loop
    perform private.fs_comms_seed(v_company);
    v_scan := v_scan + private.fs_events_scan(v_company);
  end loop;
  v_dispatch := private.fs_events_dispatch(200);
  v_fan := private.fs_notifications_fanout(500);
  for v_company in select id from public.companies order by created_at loop
    v_esc := v_esc + private.fs_notifications_escalate(v_company);
    v_dig := v_dig + private.fs_digests_build(v_company);
    v_rep := v_rep + private.fs_reports_queue(v_company);
  end loop;
  v_fan := v_fan + private.fs_notifications_fanout(500); -- escalations and digests written above
  update public.notification_deliveries set state = 'queued' where state = 'held' and channel <> 'digest' and next_attempt_at <= now();
  get diagnostics v_release = row_count;
  -- Leases that expired (a delivery run that died) go back to the queue.
  update public.notification_deliveries set state = 'queued', lease_until = null where state = 'sending' and lease_until < now();
  update public.outbound_messages set status = 'queued', lease_until = null where status = 'sending' and lease_until < now();
  update public.report_schedule_runs set state = 'queued', lease_until = null where state = 'sending' and lease_until < now();
  -- A message that could not leave in time (no provider set up, or delivery not running) is not sent late: an alert
  -- after a day, or a dispatch notice or report after two, would mislead. It is closed with the reason instead.
  update public.notification_deliveries set state = 'skipped', reason = 'Not sent within 24 hours (no provider set up, or delivery did not run)', lease_until = null
    where state = 'queued' and channel <> 'digest' and created_at < now() - interval '24 hours';
  get diagnostics v_expired = row_count;
  update public.outbound_messages set status = 'failed', failed_reason = 'Not sent within 48 hours (WhatsApp not set up, or delivery did not run)', lease_until = null
    where status = 'queued' and channel = 'whatsapp' and message_type is not null and created_at < now() - interval '48 hours';
  update public.report_schedule_runs set state = 'failed', reason = 'Not sent within 48 hours (provider not set up, or delivery did not run)', lease_until = null
    where state = 'queued' and created_at < now() - interval '48 hours';
  perform private.fs_comms_poke();
  return jsonb_build_object('scanned', v_scan, 'events', v_dispatch, 'fanned_out', v_fan, 'escalated', v_esc, 'digests', v_dig, 'report_runs', v_rep, 'released', v_release,
    'expired', v_expired);
end;
$$;

-- When there is outside work waiting (email, WhatsApp, push, reports) and the operator has stored the delivery URL and
-- secret in Vault and enabled pg_net, call the server delivery route. Otherwise do nothing (the daily cron and the
-- "Deliver now" button still send).
create or replace function private.fs_comms_poke()
returns boolean language plpgsql security definer set search_path = public, private as $$
declare v_url text; v_secret text;
begin
  if not exists (select 1 from public.notification_deliveries where state = 'queued' and channel <> 'digest')
     and not exists (select 1 from public.outbound_messages where status = 'queued' and channel = 'whatsapp' and message_type is not null)
     and not exists (select 1 from public.report_schedule_runs where state = 'queued') then return false; end if;
  if to_regnamespace('net') is null or to_regnamespace('vault') is null then return false; end if;
  execute $q$select (select decrypted_secret from vault.decrypted_secrets where name = 'exos_deliver_url'), (select decrypted_secret from vault.decrypted_secrets where name = 'exos_cron_secret')$q$
    into v_url, v_secret;
  if v_url is null or v_secret is null or v_url !~ '^https://' then return false; end if;
  execute 'select net.http_get(url := $1, headers := $2)' using v_url, jsonb_build_object('authorization', 'Bearer ' || v_secret);
  return true;
exception when others then
  return false;
end;
$$;
revoke all on function private.fs_comms_tick(), private.fs_comms_poke() from public, anon, authenticated;

do $$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') or to_regnamespace('cron') is null then
    raise notice 'pg_cron is not available here; the communications tick is not scheduled by the database.';
    return;
  end if;
  perform cron.schedule('fs-comms-tick', '*/2 * * * *', $cmd$select private.fs_comms_tick()$cmd$);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Gateway for people: public.fs_comms
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.fs_comms(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  c record;
  p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_staff constant text[] := private.fs_staff_roles();
  v_admin constant text[] := array['owner', 'admin'];
  v_console constant text[] := array['owner', 'admin', 'factory_manager'];
  v_wa constant text[] := array['owner', 'admin', 'sales_manager', 'sales', 'accounts'];
  v_page integer; v_size constant integer := 10; v_total integer; v_rows jsonb; v_id uuid; v_text text; v_arr text[]; v_sort text; v_dir text; v_search text;
  v_state text; v_type text; v_channel text; v_bool boolean; v_int integer; v_int2 integer; v_next timestamptz; v_prefs public.notification_preferences%rowtype;
  s public.report_schedules%rowtype; v_ids uuid[]; v_user uuid; v_from timestamptz;
begin
  if p_command in ('events_overview', 'events_list', 'event_get') then select * into c from private.ap_ctx(v_console);
  elsif p_command in ('delivery_retry', 'subscriber_set', 'review', 'type_set', 'rules_get', 'rule_set', 'escalation_set', 'wa_type_set') then select * into c from private.ap_ctx(v_admin);
  elsif p_command in ('wa_overview', 'wa_outbox', 'wa_inbox', 'consent_get', 'consent_set') then select * into c from private.ap_ctx(v_wa);
  else select * into c from private.ap_ctx(v_staff);
  end if;
  perform private.fs_comms_seed(c.company_id);
  v_page := greatest(1, least(coalesce(nullif(p ->> 'page', '')::integer, 1), 100000));

  -- ============================================================ FS-13 event console
  if p_command = 'events_overview' then
    perform private.ap_keys(p, array[]::text[]);
    return jsonb_build_object(
      'last_24h', (select count(*) from public.domain_events where company_id = c.company_id and occurred_at > now() - interval '24 hours'),
      'by_type', coalesce((select jsonb_agg(jsonb_build_object('event_type', k.event_type, 'label', k.label, 'subscribers', k.subscribers,
          'today', (select coalesce(sum(d.event_count), 0) from public.domain_event_daily_counts d where d.company_id = c.company_id and d.event_type = k.event_type and d.day = private.business_today()),
          'week', (select coalesce(sum(d.event_count), 0) from public.domain_event_daily_counts d where d.company_id = c.company_id and d.event_type = k.event_type and d.day > private.business_today() - 7),
          'last_at', (select max(e.occurred_at) from public.domain_events e where e.company_id = c.company_id and e.event_type = k.event_type)) order by k.label) from private.fs_event_catalog() k), '[]'),
      'subscribers', coalesce((select jsonb_agg(jsonb_build_object('subscriber', s2.subscriber, 'enabled', s2.is_enabled,
          'pending', (select count(*) from public.domain_event_deliveries d where d.company_id = c.company_id and d.subscriber = s2.subscriber and d.state = 'pending'),
          'failed', (select count(*) from public.domain_event_deliveries d where d.company_id = c.company_id and d.subscriber = s2.subscriber and d.state = 'failed'),
          'done_24h', (select count(*) from public.domain_event_deliveries d where d.company_id = c.company_id and d.subscriber = s2.subscriber and d.state = 'done' and d.delivered_at > now() - interval '24 hours'),
          'skipped_24h', (select count(*) from public.domain_event_deliveries d where d.company_id = c.company_id and d.subscriber = s2.subscriber and d.state = 'skipped' and d.delivered_at > now() - interval '24 hours'))
        order by array_position(array['tasks', 'notifications', 'whatsapp', 'schedule', 'analytics'], s2.subscriber)) from public.domain_event_subscribers s2 where s2.company_id = c.company_id), '[]'),
      'failures', coalesce((select jsonb_agg(x order by x ->> 'at' desc) from (select jsonb_build_object('delivery_id', d.id, 'event_id', e.id, 'event_type', e.event_type, 'label', e.entity_label,
          'subscriber', d.subscriber, 'attempts', d.attempts, 'error', d.last_error, 'at', coalesce(d.delivered_at, d.next_attempt_at), 'state', d.state) x
          from public.domain_event_deliveries d join public.domain_events e on e.id = d.event_id
          where d.company_id = c.company_id and (d.state = 'failed' or (d.state = 'pending' and d.attempts > 0)) order by d.next_attempt_at desc limit 10) y), '[]'),
      'emit_errors', coalesce((select jsonb_agg(jsonb_build_object('source', x.source_table, 'error', x.error, 'at', x.occurred_at) order by x.occurred_at desc)
          from (select * from public.domain_event_emit_errors where company_id = c.company_id order by occurred_at desc limit 5) x), '[]'),
      'recent', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'event_type', e.event_type, 'label', e.entity_label, 'summary', e.summary, 'at', e.occurred_at,
          'states', (select jsonb_object_agg(d.subscriber, d.state) from public.domain_event_deliveries d where d.event_id = e.id)) order by e.occurred_at desc)
          from (select * from public.domain_events where company_id = c.company_id order by occurred_at desc limit 10) e), '[]'));

  elsif p_command = 'events_list' then
    perform private.ap_keys(p, array['page', 'event_type', 'state', 'search', 'sort', 'direction']);
    v_type := nullif(p ->> 'event_type', ''); v_state := nullif(p ->> 'state', ''); v_search := nullif(btrim(coalesce(p ->> 'search', '')), '');
    v_dir := case when p ->> 'direction' = 'asc' then 'asc' else 'desc' end; v_sort := coalesce(nullif(p ->> 'sort', ''), 'occurred_at');
    if v_type is not null and not exists (select 1 from private.fs_event_catalog() k where k.event_type = v_type) then raise exception 'AP: Unknown event type.'; end if;
    if v_state is not null and v_state not in ('pending', 'failed', 'skipped', 'done') then raise exception 'AP: Unknown delivery state.'; end if;
    if v_sort not in ('occurred_at', 'event_type', 'entity_label') then raise exception 'AP: Unsupported sort column.'; end if;
    if length(coalesce(v_search, '')) > 80 then raise exception 'AP: Search must be 80 characters or fewer.'; end if;
    select count(*) into v_total from public.domain_events e where e.company_id = c.company_id and (v_type is null or e.event_type = v_type)
      and (v_search is null or strpos(lower(e.entity_label || ' ' || e.summary), lower(v_search)) > 0)
      and (v_state is null or exists (select 1 from public.domain_event_deliveries d where d.event_id = e.id and d.state = v_state));
    execute format($q$select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'event_type', e.event_type, 'label', e.entity_label, 'summary', e.summary, 'at', e.occurred_at,
        'states', (select jsonb_object_agg(d.subscriber, d.state) from public.domain_event_deliveries d where d.event_id = e.id)) order by e.%I %s, e.id), '[]')
      from (select * from public.domain_events e where e.company_id = $1 and ($2::text is null or e.event_type = $2)
        and ($3::text is null or strpos(lower(e.entity_label || ' ' || e.summary), lower($3)) > 0)
        and ($4::text is null or exists (select 1 from public.domain_event_deliveries d where d.event_id = e.id and d.state = $4))
        order by e.%I %s, e.id limit $5 offset $6) e$q$, v_sort, v_dir, v_sort, v_dir)
      into v_rows using c.company_id, v_type, v_search, v_state, v_size, (v_page - 1) * v_size;
    return jsonb_build_object('rows', v_rows, 'count', v_total, 'page', v_page, 'page_size', v_size,
      'types', (select jsonb_agg(jsonb_build_object('value', k.event_type, 'label', k.label) order by k.label) from private.fs_event_catalog() k));

  elsif p_command = 'event_get' then
    perform private.ap_keys(p, array['id']);
    v_id := private.ap_uuid(p, 'id');
    select jsonb_build_object('id', e.id, 'event_type', e.event_type, 'label', (select k.label from private.fs_event_catalog() k where k.event_type = e.event_type),
        'entity_type', e.entity_type, 'entity_id', e.entity_id, 'entity_label', e.entity_label, 'summary', e.summary, 'payload', e.payload - 'requested_by', 'at', e.occurred_at,
        'actor', (select full_name from public.app_users where id = e.actor_id),
        'deliveries', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'subscriber', d.subscriber, 'state', d.state, 'attempts', d.attempts, 'error', d.last_error, 'result', d.result,
            'delivered_at', d.delivered_at, 'next_attempt_at', d.next_attempt_at) order by array_position(array['tasks', 'notifications', 'whatsapp', 'schedule', 'analytics'], d.subscriber)), '[]')
          from public.domain_event_deliveries d where d.event_id = e.id),
        'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'message_type', o.message_type, 'status', o.status, 'to', '…' || right(o.recipient_phone, 4), 'error', o.failed_reason)), '[]')
          from public.outbound_messages o where o.domain_event_id = e.id))
      into v_rows from public.domain_events e where e.id = v_id and e.company_id = c.company_id;
    if v_rows is null then raise exception 'AP: Event not found.'; end if;
    return v_rows;

  elsif p_command = 'delivery_retry' then
    perform private.ap_keys(p, array['id']);
    update public.domain_event_deliveries set state = 'pending', next_attempt_at = now(), attempts = least(attempts, 4), last_error = null
      where id = private.ap_uuid(p, 'id') and company_id = c.company_id and state in ('failed', 'skipped') returning id into v_id;
    if v_id is null then raise exception 'AP: Only a failed or skipped delivery can be retried.'; end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'domain_event_retry', 'domain_event_deliveries', v_id, '{}'::jsonb);
    return jsonb_build_object('id', v_id, 'result', private.fs_events_dispatch(50));

  elsif p_command = 'subscriber_set' then
    perform private.ap_keys(p, array['subscriber', 'enabled']);
    if coalesce(p ->> 'subscriber', '') not in ('tasks', 'notifications', 'whatsapp', 'schedule', 'analytics') or jsonb_typeof(p -> 'enabled') <> 'boolean' then raise exception 'AP: Invalid request.'; end if;
    update public.domain_event_subscribers set is_enabled = (p ->> 'enabled')::boolean, updated_by = c.actor_id, updated_at = now() where company_id = c.company_id and subscriber = p ->> 'subscriber';
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (c.company_id, c.actor_id, 'domain_event_subscriber_set', 'domain_event_subscribers', null, jsonb_build_object('subscriber', p ->> 'subscriber', 'enabled', (p ->> 'enabled')::boolean));
    return jsonb_build_object('subscriber', p ->> 'subscriber', 'enabled', (p ->> 'enabled')::boolean);

  -- ============================================================ FS-86 preferences
  elsif p_command = 'prefs_get' then
    perform private.ap_keys(p, array[]::text[]);
    select * into v_prefs from public.notification_preferences where user_id = c.actor_id;
    return jsonb_build_object(
      'act_now', to_jsonb(coalesce(v_prefs.act_now_channels, array['push', 'whatsapp'])), 'today', to_jsonb(coalesce(v_prefs.today_channels, '{}'::text[])),
      'fyi', to_jsonb(coalesce(v_prefs.fyi_channels, array['digest'])), 'quiet_start', v_prefs.quiet_start, 'quiet_end', v_prefs.quiet_end, 'daily_hour', coalesce(v_prefs.daily_hour, 18),
      'email_enabled', coalesce(v_prefs.email_enabled, true), 'whatsapp_opt_in', coalesce(v_prefs.whatsapp_opt_in, false),
      'whatsapp_phone', coalesce(v_prefs.whatsapp_phone, private.fs_phone((select phone from public.app_users where id = c.actor_id))),
      'email', (select email from public.app_users where id = c.actor_id), 'role', c.role,
      'required', coalesce((select jsonb_object_agg(r.urgency, jsonb_build_object('channels', to_jsonb(r.required_channels), 'bypass_quiet_hours', r.bypass_quiet_hours))
        from public.notification_channel_rules r where r.company_id = c.company_id and r.role = c.role), '{}'),
      'push_devices', (select count(*) from public.web_push_subscriptions w where w.user_id = c.actor_id and w.disabled_at is null),
      'recent', coalesce((select jsonb_agg(jsonb_build_object('channel', d.channel, 'state', d.state, 'reason', d.reason, 'title', n.title, 'at', d.created_at, 'sent_at', d.sent_at) order by d.created_at desc)
        from (select * from public.notification_deliveries x where x.user_id = c.actor_id order by x.created_at desc limit 10) d join public.notifications n on n.id = d.notification_id), '[]'));

  elsif p_command = 'prefs_save' then
    perform private.ap_keys(p, array['act_now', 'today', 'fyi', 'quiet_start', 'quiet_end', 'daily_hour', 'email_enabled', 'whatsapp_opt_in', 'whatsapp_phone']);
    if jsonb_typeof(p -> 'act_now') <> 'array' or jsonb_typeof(p -> 'today') <> 'array' or jsonb_typeof(p -> 'fyi') <> 'array' then raise exception 'AP: Choose channels for each level.'; end if;
    if not (array(select jsonb_array_elements_text(p -> 'act_now')) <@ array['push', 'email', 'whatsapp']) or not (array(select jsonb_array_elements_text(p -> 'today')) <@ array['push', 'email', 'whatsapp'])
       or not (array(select jsonb_array_elements_text(p -> 'fyi')) <@ array['digest', 'email']) then raise exception 'AP: Unknown channel.'; end if;
    v_int := nullif(p ->> 'quiet_start', '')::integer; v_int2 := nullif(p ->> 'quiet_end', '')::integer;
    if (v_int is null) <> (v_int2 is null) or (v_int is not null and (v_int not between 0 and 23 or v_int2 not between 0 and 23 or v_int = v_int2)) then
      raise exception 'AP: Quiet hours need a different start and end hour, or neither.';
    end if;
    if coalesce(nullif(p ->> 'daily_hour', '')::integer, 18) not between 0 and 23 then raise exception 'AP: The digest hour must be 0 to 23.'; end if;
    v_text := private.fs_phone(nullif(btrim(coalesce(p ->> 'whatsapp_phone', '')), ''));
    if nullif(btrim(coalesce(p ->> 'whatsapp_phone', '')), '') is not null and v_text is null then raise exception 'AP: Enter a valid WhatsApp number (10 digits, or with country code).'; end if;
    if coalesce((p ->> 'whatsapp_opt_in')::boolean, false) and v_text is null then raise exception 'AP: Enter your WhatsApp number to receive WhatsApp alerts.'; end if;
    insert into public.notification_preferences(user_id, company_id, act_now_channels, today_channels, fyi_channels, quiet_start, quiet_end, daily_hour, email_enabled, whatsapp_opt_in, whatsapp_phone, updated_at)
      values (c.actor_id, c.company_id, array(select distinct jsonb_array_elements_text(p -> 'act_now')), array(select distinct jsonb_array_elements_text(p -> 'today')),
        array(select distinct jsonb_array_elements_text(p -> 'fyi')), v_int, v_int2, coalesce(nullif(p ->> 'daily_hour', '')::integer, 18),
        coalesce((p ->> 'email_enabled')::boolean, true), coalesce((p ->> 'whatsapp_opt_in')::boolean, false), v_text, now())
      on conflict (user_id) do update set act_now_channels = excluded.act_now_channels, today_channels = excluded.today_channels, fyi_channels = excluded.fyi_channels,
        quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, daily_hour = excluded.daily_hour, email_enabled = excluded.email_enabled,
        whatsapp_opt_in = excluded.whatsapp_opt_in, whatsapp_phone = excluded.whatsapp_phone, updated_at = now();
    return public.fs_comms('prefs_get', '{}'::jsonb);

  elsif p_command = 'push_subscribe' then
    perform private.ap_keys(p, array['endpoint', 'p256dh', 'auth', 'user_agent']);
    insert into public.web_push_subscriptions(company_id, user_id, endpoint, p256dh, auth, user_agent)
      values (c.company_id, c.actor_id, p ->> 'endpoint', p ->> 'p256dh', p ->> 'auth', left(nullif(p ->> 'user_agent', ''), 300))
      on conflict (endpoint) do update set user_id = excluded.user_id, company_id = excluded.company_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent,
        disabled_at = null, failure_count = 0;
    return jsonb_build_object('devices', (select count(*) from public.web_push_subscriptions w where w.user_id = c.actor_id and w.disabled_at is null));

  elsif p_command = 'push_unsubscribe' then
    perform private.ap_keys(p, array['endpoint']);
    update public.web_push_subscriptions set disabled_at = now() where endpoint = p ->> 'endpoint' and user_id = c.actor_id;
    return jsonb_build_object('devices', (select count(*) from public.web_push_subscriptions w where w.user_id = c.actor_id and w.disabled_at is null));

  elsif p_command = 'ack' then
    perform private.ap_keys(p, array['notification_id']);
    update public.notifications n set acknowledged_at = coalesce(n.acknowledged_at, clock_timestamp()), acknowledged_by = coalesce(n.acknowledged_by, c.actor_id)
      where n.id = private.ap_uuid(p, 'notification_id') and n.company_id = c.company_id
        and (n.recipient_user_id = c.actor_id or (n.recipient_user_id is null and (n.recipient_role is null or n.recipient_role = c.role)))
      returning n.id into v_id;
    if v_id is null then raise exception 'AP: This alert is not addressed to you.'; end if;
    return jsonb_build_object('id', v_id, 'acknowledged', true);

  elsif p_command = 'deliveries' then
    perform private.ap_keys(p, array['page', 'channel', 'state', 'mine']);
    v_channel := nullif(p ->> 'channel', ''); v_state := nullif(p ->> 'state', '');
    v_bool := coalesce((p ->> 'mine')::boolean, false) or c.role not in ('owner', 'admin');
    if v_channel is not null and v_channel not in ('push', 'email', 'whatsapp', 'digest') then raise exception 'AP: Unknown channel.'; end if;
    if v_state is not null and v_state not in ('queued', 'held', 'sending', 'sent', 'failed', 'skipped') then raise exception 'AP: Unknown delivery state.'; end if;
    select count(*) into v_total from public.notification_deliveries d where d.company_id = c.company_id and (not v_bool or d.user_id = c.actor_id)
      and (v_channel is null or d.channel = v_channel) and (v_state is null or d.state = v_state);
    select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'channel', d.channel, 'state', d.state, 'reason', d.reason, 'attempts', d.attempts, 'created_at', d.created_at, 'sent_at', d.sent_at,
        'next_attempt_at', d.next_attempt_at, 'title', n.title, 'urgency', n.urgency, 'recipient', u.full_name) order by d.created_at desc, d.id), '[]') into v_rows
      from (select * from public.notification_deliveries d where d.company_id = c.company_id and (not v_bool or d.user_id = c.actor_id)
        and (v_channel is null or d.channel = v_channel) and (v_state is null or d.state = v_state) order by d.created_at desc, d.id limit v_size offset (v_page - 1) * v_size) d
      join public.notifications n on n.id = d.notification_id join public.app_users u on u.id = d.user_id;
    return jsonb_build_object('rows', v_rows, 'count', v_total, 'page', v_page, 'page_size', v_size, 'all', not v_bool);

  -- ============================================================ FS-86 monthly review and rules
  elsif p_command = 'review' then
    perform private.ap_keys(p, array['days']);
    v_int := coalesce(nullif(p ->> 'days', '')::integer, 30);
    if v_int not in (7, 30, 90) then raise exception 'AP: Choose 7, 30 or 90 days.'; end if;
    v_from := now() - make_interval(days => v_int);
    return jsonb_build_object('days', v_int, 'rows', coalesce((select jsonb_agg(x order by (x ->> 'open_rate')::numeric nulls first, (x ->> 'sent')::integer desc) from (
      select jsonb_build_object('notification_type', n.notification_type, 'sent', count(*),
        'opened', count(*) filter (where n.is_read or n.acknowledged_at is not null or exists (select 1 from public.notification_read_receipts r where r.notification_id = n.id)),
        'open_rate', round(100.0 * count(*) filter (where n.is_read or n.acknowledged_at is not null or exists (select 1 from public.notification_read_receipts r where r.notification_id = n.id)) / nullif(count(*), 0), 0),
        'act_now', count(*) filter (where n.urgency = 'act_now'), 'escalated', count(*) filter (where exists (select 1 from public.notification_escalations e where e.notification_id = n.id)),
        'last_at', max(n.created_at), 'mode', coalesce((select t.mode from public.notification_type_settings t where t.company_id = c.company_id and t.notification_type = n.notification_type), 'active'),
        'suppressed', count(*) filter (where n.suppressed)) x
      from public.notifications n where n.company_id = c.company_id and n.created_at >= v_from group by n.notification_type) y), '[]'),
      'escalation', (select to_jsonb(s2) - 'company_id' - 'updated_by' from public.notification_escalation_settings s2 where s2.company_id = c.company_id),
      'escalations_recent', coalesce((select jsonb_agg(jsonb_build_object('title', n.title, 'level', e.level, 'roles', e.roles, 'at', e.escalated_at) order by e.escalated_at desc)
        from (select * from public.notification_escalations where company_id = c.company_id order by escalated_at desc limit 10) e join public.notifications n on n.id = e.notification_id), '[]'));

  elsif p_command = 'type_set' then
    perform private.ap_keys(p, array['notification_type', 'mode', 'note']);
    if coalesce(p ->> 'mode', '') not in ('active', 'digest_only', 'off') or coalesce(p ->> 'notification_type', '') !~ '^[a-z0-9_.:-]{1,80}$' then raise exception 'AP: Invalid request.'; end if;
    if p ->> 'notification_type' in ('escalation', 'fyi_digest') and p ->> 'mode' <> 'active' then raise exception 'AP: Escalations and digests cannot be switched off.'; end if;
    insert into public.notification_type_settings(company_id, notification_type, mode, note, changed_by, changed_at)
      values (c.company_id, p ->> 'notification_type', p ->> 'mode', private.ap_text(p ->> 'note', 'Note', 3, 300, false), c.actor_id, now())
      on conflict (company_id, notification_type) do update set mode = excluded.mode, note = excluded.note, changed_by = excluded.changed_by, changed_at = excluded.changed_at;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (c.company_id, c.actor_id, 'notification_type_set', 'notification_type_settings', null, jsonb_build_object('type', p ->> 'notification_type', 'mode', p ->> 'mode'));
    return jsonb_build_object('notification_type', p ->> 'notification_type', 'mode', p ->> 'mode');

  elsif p_command = 'rules_get' then
    perform private.ap_keys(p, array[]::text[]);
    return jsonb_build_object('rules', coalesce((select jsonb_agg(jsonb_build_object('role', r.role, 'urgency', r.urgency, 'required_channels', to_jsonb(r.required_channels), 'bypass_quiet_hours', r.bypass_quiet_hours)
        order by r.role, r.urgency) from public.notification_channel_rules r where r.company_id = c.company_id), '[]'),
      'roles', to_jsonb(array_remove(v_staff, 'viewer')),
      'escalation', (select to_jsonb(s2) - 'company_id' - 'updated_by' from public.notification_escalation_settings s2 where s2.company_id = c.company_id));

  elsif p_command = 'rule_set' then
    perform private.ap_keys(p, array['role', 'urgency', 'required_channels', 'bypass_quiet_hours']);
    if not (coalesce(p ->> 'role', '') = any(v_staff)) or coalesce(p ->> 'urgency', '') not in ('act_now', 'today', 'fyi') or jsonb_typeof(p -> 'required_channels') <> 'array'
       or not (array(select jsonb_array_elements_text(p -> 'required_channels')) <@ array['push', 'email', 'whatsapp', 'digest']) then raise exception 'AP: Invalid request.'; end if;
    insert into public.notification_channel_rules(company_id, role, urgency, required_channels, bypass_quiet_hours, updated_by, updated_at)
      values (c.company_id, p ->> 'role', p ->> 'urgency', array(select distinct jsonb_array_elements_text(p -> 'required_channels')), coalesce((p ->> 'bypass_quiet_hours')::boolean, false), c.actor_id, now())
      on conflict (company_id, role, urgency) do update set required_channels = excluded.required_channels, bypass_quiet_hours = excluded.bypass_quiet_hours, updated_by = excluded.updated_by, updated_at = now();
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'notification_rule_set', 'notification_channel_rules', null, p);
    return public.fs_comms('rules_get', '{}'::jsonb);

  elsif p_command = 'escalation_set' then
    perform private.ap_keys(p, array['enabled', 'level1_minutes', 'level2_minutes']);
    v_int := (p ->> 'level1_minutes')::integer; v_int2 := (p ->> 'level2_minutes')::integer;
    if v_int is null or v_int2 is null or v_int not between 5 and 480 or v_int2 not between 10 and 1440 or v_int2 <= v_int then
      raise exception 'AP: The manager step must come after the supervisor step (5 to 480 and 10 to 1440 minutes).';
    end if;
    update public.notification_escalation_settings set enabled = coalesce((p ->> 'enabled')::boolean, true), level1_minutes = v_int, level2_minutes = v_int2, updated_by = c.actor_id, updated_at = now()
      where company_id = c.company_id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'notification_escalation_set', 'notification_escalation_settings', null, p);
    return public.fs_comms('rules_get', '{}'::jsonb);

  -- ============================================================ FS-48 WhatsApp
  elsif p_command = 'wa_overview' then
    perform private.ap_keys(p, array[]::text[]);
    return jsonb_build_object(
      'types', coalesce((select jsonb_agg(jsonb_build_object('message_type', m.message_type, 'enabled', m.is_enabled, 'template_id', m.template_id, 'template_name', w.template_name,
          'template_status', w.approval_status, 'body', w.body,
          'sent_30d', (select count(*) from public.outbound_messages o where o.company_id = c.company_id and o.message_type = m.message_type and o.status in ('sent', 'delivered', 'read') and o.created_at > now() - interval '30 days'),
          'failed_30d', (select count(*) from public.outbound_messages o where o.company_id = c.company_id and o.message_type = m.message_type and o.status = 'failed' and o.created_at > now() - interval '30 days'))
        order by array_position(array['order_confirmation', 'quote_sent', 'dispatch_notice', 'payment_receipt', 'payment_reminder', 'die_ready', 'owner_brief', 'approval_request', 'staff_alert', 'scheduled_report'], m.message_type))
        from public.whatsapp_message_types m left join public.whatsapp_templates w on w.id = m.template_id where m.company_id = c.company_id), '[]'),
      'templates', coalesce((select jsonb_agg(jsonb_build_object('id', w.id, 'name', w.template_name, 'status', w.approval_status, 'category', w.template_category) order by w.template_name)
        from public.whatsapp_templates w where w.company_id = c.company_id and coalesce(w.is_active, true)), '[]'),
      'opted_in_customers', (select count(*) from public.customer_whatsapp_consents x where x.company_id = c.company_id and x.opted_in),
      'queued', (select count(*) from public.outbound_messages o where o.company_id = c.company_id and o.status = 'queued' and o.channel = 'whatsapp'),
      'unread_replies', (select count(*) from public.whatsapp_inbound_messages i where i.company_id = c.company_id and i.received_at > now() - interval '7 days' and i.handled is null),
      'can_edit', c.role in ('owner', 'admin'));

  elsif p_command = 'wa_type_set' then
    perform private.ap_keys(p, array['message_type', 'enabled', 'template_id']);
    v_id := private.ap_uuid(p, 'template_id', false);
    if v_id is not null and not exists (select 1 from public.whatsapp_templates w where w.id = v_id and w.company_id = c.company_id) then raise exception 'AP: Template not found.'; end if;
    update public.whatsapp_message_types set is_enabled = coalesce((p ->> 'enabled')::boolean, is_enabled), template_id = case when p ? 'template_id' then v_id else template_id end,
        updated_by = c.actor_id, updated_at = now()
      where company_id = c.company_id and message_type = p ->> 'message_type' returning message_type into v_text;
    if v_text is null then raise exception 'AP: Unknown message type.'; end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'whatsapp_type_set', 'whatsapp_message_types', null, p);
    return public.fs_comms('wa_overview', '{}'::jsonb);

  elsif p_command = 'consent_set' then
    perform private.ap_keys(p, array['customer_id', 'opted_in', 'phone', 'note']);
    v_id := private.ap_uuid(p, 'customer_id');
    if not exists (select 1 from public.customers x where x.id = v_id and x.company_id = c.company_id and x.deleted_at is null) then raise exception 'AP: Customer not found.'; end if;
    if jsonb_typeof(p -> 'opted_in') <> 'boolean' then raise exception 'AP: Choose opted in or opted out.'; end if;
    v_text := coalesce(private.fs_phone(nullif(p ->> 'phone', '')), private.fs_phone((select coalesce(nullif(btrim(whatsapp_number), ''), phone) from public.customers where id = v_id)));
    if (p ->> 'opted_in')::boolean and v_text is null then raise exception 'AP: Enter the customer''s WhatsApp number first.'; end if;
    if (p ->> 'opted_in')::boolean and length(coalesce(btrim(p ->> 'note'), '')) < 5 then raise exception 'AP: Note how the customer agreed (for example "agreed on call with Mr Shah, 12 Nov").'; end if;
    insert into public.customer_whatsapp_consents(customer_id, company_id, opted_in, phone, source, note, recorded_by, recorded_at, opted_out_at)
      values (v_id, c.company_id, (p ->> 'opted_in')::boolean, v_text, 'staff_recorded', private.ap_text(p ->> 'note', 'Note', 5, 300, false), c.actor_id, now(),
        case when not (p ->> 'opted_in')::boolean then now() end)
      on conflict (customer_id) do update set opted_in = excluded.opted_in, phone = excluded.phone, source = excluded.source, note = excluded.note, recorded_by = excluded.recorded_by,
        recorded_at = excluded.recorded_at, opted_out_at = excluded.opted_out_at;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
      values (c.company_id, c.actor_id, 'whatsapp_consent_set', 'customers', v_id, jsonb_build_object('opted_in', (p ->> 'opted_in')::boolean));
    return public.fs_comms('consent_get', jsonb_build_object('customer_id', v_id));

  elsif p_command = 'consent_get' then
    perform private.ap_keys(p, array['customer_id']);
    v_id := private.ap_uuid(p, 'customer_id');
    if not exists (select 1 from public.customers x where x.id = v_id and x.company_id = c.company_id) then raise exception 'AP: Customer not found.'; end if;
    return jsonb_build_object(
      'consent', (select jsonb_build_object('opted_in', w.opted_in, 'phone', w.phone, 'source', w.source, 'note', w.note, 'recorded_at', w.recorded_at, 'opted_out_at', w.opted_out_at,
          'recorded_by', (select full_name from public.app_users where id = w.recorded_by)) from public.customer_whatsapp_consents w where w.customer_id = v_id),
      'default_phone', private.fs_phone((select coalesce(nullif(btrim(whatsapp_number), ''), phone) from public.customers where id = v_id)),
      'thread', coalesce((select jsonb_agg(x order by x ->> 'at' desc) from (
          select jsonb_build_object('direction', 'out', 'id', o.id, 'type', o.message_type, 'body', o.message_body, 'status', o.status, 'error', o.failed_reason, 'at', o.created_at) x
            from public.outbound_messages o where o.company_id = c.company_id and o.customer_id = v_id and o.channel = 'whatsapp' order by o.created_at desc limit 15) a), '[]')
        || coalesce((select jsonb_agg(x order by x ->> 'at' desc) from (
          select jsonb_build_object('direction', 'in', 'id', i.id, 'type', i.message_kind, 'body', coalesce(i.body, i.button_payload), 'status', coalesce(i.handled, 'received'), 'at', i.received_at) x
            from public.whatsapp_inbound_messages i where i.company_id = c.company_id and i.customer_id = v_id order by i.received_at desc limit 15) b), '[]'));

  elsif p_command in ('wa_outbox', 'wa_inbox') then
    perform private.ap_keys(p, array['page', 'status', 'message_type', 'search']);
    v_state := nullif(p ->> 'status', ''); v_type := nullif(p ->> 'message_type', ''); v_search := nullif(btrim(coalesce(p ->> 'search', '')), '');
    if length(coalesce(v_search, '')) > 80 then raise exception 'AP: Search must be 80 characters or fewer.'; end if;
    if p_command = 'wa_outbox' then
      select count(*) into v_total from public.outbound_messages o left join public.customers cu on cu.id = o.customer_id left join public.app_users au on au.id = o.recipient_user_id
        where o.company_id = c.company_id and o.channel = 'whatsapp' and (v_state is null or o.status = v_state) and (v_type is null or o.message_type = v_type)
          and (v_search is null or strpos(lower(coalesce(cu.customer_name, au.full_name, '') || ' ' || o.message_body), lower(v_search)) > 0);
      select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'message_type', o.message_type, 'status', o.status, 'provider_status', o.provider_status, 'error', o.failed_reason,
          'to', coalesce(cu.customer_name, au.full_name, 'Recipient'), 'phone', '…' || right(o.recipient_phone, 4), 'body', o.message_body, 'created_at', o.created_at, 'sent_at', o.sent_at,
          'delivered_at', o.delivered_at, 'read_at', o.read_at, 'customer_id', o.customer_id) order by o.created_at desc, o.id), '[]') into v_rows
        from (select o.* from public.outbound_messages o left join public.customers cu on cu.id = o.customer_id left join public.app_users au on au.id = o.recipient_user_id
          where o.company_id = c.company_id and o.channel = 'whatsapp' and (v_state is null or o.status = v_state) and (v_type is null or o.message_type = v_type)
            and (v_search is null or strpos(lower(coalesce(cu.customer_name, au.full_name, '') || ' ' || o.message_body), lower(v_search)) > 0)
          order by o.created_at desc, o.id limit v_size offset (v_page - 1) * v_size) o
        left join public.customers cu on cu.id = o.customer_id left join public.app_users au on au.id = o.recipient_user_id;
    else
      select count(*) into v_total from public.whatsapp_inbound_messages i where i.company_id = c.company_id and (v_search is null or strpos(lower(coalesce(i.body, '')), lower(v_search)) > 0);
      select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.message_kind, 'body', i.body, 'button', case when i.button_payload like 'apv:%' then split_part(i.button_payload, ':', 3) else i.button_payload end,
          'handled', i.handled, 'from', coalesce(cu.customer_name, au.full_name, 'Unknown number'), 'phone', '…' || right(i.from_phone, 4), 'customer_id', i.customer_id, 'at', i.received_at)
          order by i.received_at desc, i.id), '[]') into v_rows
        from (select * from public.whatsapp_inbound_messages i where i.company_id = c.company_id and (v_search is null or strpos(lower(coalesce(i.body, '')), lower(v_search)) > 0)
          order by i.received_at desc, i.id limit v_size offset (v_page - 1) * v_size) i
        left join public.customers cu on cu.id = i.customer_id left join public.app_users au on au.id = i.app_user_id;
    end if;
    return jsonb_build_object('rows', v_rows, 'count', v_total, 'page', v_page, 'page_size', v_size);

  -- ============================================================ FS-78 scheduled reports
  elsif p_command = 'schedules_list' then
    perform private.ap_keys(p, array['page']);
    select count(*) into v_total from public.report_schedules x where x.company_id = c.company_id and (c.role in ('owner', 'admin') or x.owner_id = c.actor_id or c.actor_id = any(x.recipient_ids));
    select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'name', x.name, 'module', x.module, 'frequency', x.frequency, 'send_hour', x.send_hour, 'weekday', x.weekday, 'monthday', x.monthday,
        'channel', x.channel, 'recipients', (select jsonb_agg(u.full_name order by u.full_name) from public.app_users u where u.id = any(x.recipient_ids)), 'is_active', x.is_active,
        'next_run_at', x.next_run_at, 'last_run_at', x.last_run_at, 'owner', (select full_name from public.app_users where id = x.owner_id), 'mine', x.owner_id = c.actor_id,
        'last_state', (select r.state from public.report_schedule_runs r where r.schedule_id = x.id order by r.created_at desc limit 1)) order by x.created_at desc), '[]') into v_rows
      from (select * from public.report_schedules x where x.company_id = c.company_id and (c.role in ('owner', 'admin') or x.owner_id = c.actor_id or c.actor_id = any(x.recipient_ids))
        order by x.created_at desc limit v_size offset (v_page - 1) * v_size) x;
    return jsonb_build_object('rows', v_rows, 'count', v_total, 'page', v_page, 'page_size', v_size);

  elsif p_command = 'schedule_get' then
    perform private.ap_keys(p, array['id']);
    select * into s from public.report_schedules where id = private.ap_uuid(p, 'id') and company_id = c.company_id;
    if s.id is null or not (c.role in ('owner', 'admin') or s.owner_id = c.actor_id or c.actor_id = any(s.recipient_ids)) then raise exception 'AP: Schedule not found.'; end if;
    return (to_jsonb(s) - 'company_id') || jsonb_build_object('owner', (select full_name from public.app_users where id = s.owner_id), 'can_edit', c.role in ('owner', 'admin') or s.owner_id = c.actor_id,
      'recipients', (select jsonb_agg(jsonb_build_object('id', u.id, 'name', u.full_name, 'role', u.role, 'active', u.is_active) order by u.full_name) from public.app_users u where u.id = any(s.recipient_ids)),
      'runs', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'recipient', (select full_name from public.app_users where id = r.recipient_id), 'window', r.window_key, 'state', r.state,
          'reason', r.reason, 'rows', r.row_count, 'sent_at', r.sent_at, 'created_at', r.created_at) order by r.created_at desc)
        from (select * from public.report_schedule_runs where schedule_id = s.id order by created_at desc limit 20) r), '[]'));

  elsif p_command = 'schedule_save' then
    perform private.ap_keys(p, array['id', 'name', 'module', 'view_query', 'frequency', 'send_hour', 'weekday', 'monthday', 'channel', 'recipient_ids', 'is_active']);
    v_id := private.ap_uuid(p, 'id', false);
    if v_id is not null then
      select * into s from public.report_schedules where id = v_id and company_id = c.company_id for update;
      if s.id is null or not (c.role in ('owner', 'admin') or s.owner_id = c.actor_id) then raise exception 'AP: Schedule not found.'; end if;
    end if;
    v_text := coalesce(p ->> 'module', '');
    if v_text !~ '^[a-z][a-z0-9_]{1,59}$' then raise exception 'AP: Choose a list to send.'; end if;
    -- The person saving must be able to open the list themselves.
    begin
      perform public.get_operation_database_page(v_text, '', '{}'::jsonb, null, 'asc', 1, null, null);
    exception when others then
      raise exception 'AP: You cannot open this list, so you cannot schedule it.';
    end;
    if coalesce(p ->> 'frequency', '') not in ('daily', 'weekly', 'monthly') or coalesce(p ->> 'channel', '') not in ('email', 'whatsapp') then raise exception 'AP: Choose how often and how to send.'; end if;
    v_int := (p ->> 'send_hour')::integer;
    if v_int is null or v_int not between 0 and 23 then raise exception 'AP: Choose the hour to send (0 to 23).'; end if;
    if p ->> 'frequency' = 'weekly' and coalesce((p ->> 'weekday')::integer, 0) not between 1 and 7 then raise exception 'AP: Choose the weekday.'; end if;
    if p ->> 'frequency' = 'monthly' and coalesce((p ->> 'monthday')::integer, 0) not between 1 and 28 then raise exception 'AP: Choose a day of the month from 1 to 28.'; end if;
    if jsonb_typeof(p -> 'recipient_ids') <> 'array' or jsonb_array_length(p -> 'recipient_ids') not between 1 and 20 then raise exception 'AP: Choose 1 to 20 recipients.'; end if;
    v_ids := array(select distinct x::uuid from jsonb_array_elements_text(p -> 'recipient_ids') x);
    if exists (select 1 from unnest(v_ids) r where not exists (select 1 from public.app_users u where u.id = r and u.company_id = c.company_id and u.is_active and u.dealer_id is null
        and u.role = any(v_staff))) then raise exception 'AP: Recipients must be active employees.'; end if;
    v_next := private.fs_report_next(p ->> 'frequency', v_int, case when p ->> 'frequency' = 'weekly' then (p ->> 'weekday')::integer end,
      case when p ->> 'frequency' = 'monthly' then (p ->> 'monthday')::integer end, now());
    if v_id is null then
      insert into public.report_schedules(company_id, owner_id, name, module, view_query, frequency, send_hour, weekday, monthday, channel, recipient_ids, is_active, next_run_at)
        values (c.company_id, c.actor_id, private.ap_text(p ->> 'name', 'Name', 3, 80), v_text, coalesce(p ->> 'view_query', ''), p ->> 'frequency', v_int,
          case when p ->> 'frequency' = 'weekly' then (p ->> 'weekday')::integer end, case when p ->> 'frequency' = 'monthly' then (p ->> 'monthday')::integer end,
          p ->> 'channel', v_ids, coalesce((p ->> 'is_active')::boolean, true), v_next) returning id into v_id;
    else
      update public.report_schedules set name = private.ap_text(p ->> 'name', 'Name', 3, 80), module = v_text, view_query = coalesce(p ->> 'view_query', ''), frequency = p ->> 'frequency',
          send_hour = v_int, weekday = case when p ->> 'frequency' = 'weekly' then (p ->> 'weekday')::integer end, monthday = case when p ->> 'frequency' = 'monthly' then (p ->> 'monthday')::integer end,
          channel = p ->> 'channel', recipient_ids = v_ids, is_active = coalesce((p ->> 'is_active')::boolean, is_active), next_run_at = v_next, updated_at = now()
        where id = v_id;
    end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'report_schedule_save', 'report_schedules', v_id, '{}'::jsonb);
    return public.fs_comms('schedule_get', jsonb_build_object('id', v_id));

  elsif p_command = 'schedule_toggle' then
    perform private.ap_keys(p, array['id', 'is_active']);
    select * into s from public.report_schedules where id = private.ap_uuid(p, 'id') and company_id = c.company_id for update;
    if s.id is null or not (c.role in ('owner', 'admin') or s.owner_id = c.actor_id) then raise exception 'AP: Schedule not found.'; end if;
    update public.report_schedules set is_active = coalesce((p ->> 'is_active')::boolean, not is_active), updated_at = now(),
        next_run_at = case when coalesce((p ->> 'is_active')::boolean, not is_active) then private.fs_report_next(frequency, send_hour, weekday, monthday, now()) else next_run_at end
      where id = s.id;
    return public.fs_comms('schedule_get', jsonb_build_object('id', s.id));

  elsif p_command = 'recipients' then
    perform private.ap_keys(p, array[]::text[]);
    return coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', coalesce(nullif(btrim(u.full_name), ''), u.email), 'role', u.role,
        'has_email', nullif(btrim(u.email), '') is not null, 'has_whatsapp', exists (select 1 from public.notification_preferences x where x.user_id = u.id and x.whatsapp_opt_in)) order by u.full_name)
      from public.app_users u where u.company_id = c.company_id and u.is_active and u.dealer_id is null and u.role = any(v_staff)), '[]');
  end if;
  raise exception 'AP: Unknown request.';
end;
$$;
revoke all on function public.fs_comms(text, jsonb) from public, anon;
grant execute on function public.fs_comms(text, jsonb) to authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Gateway for the server delivery route and webhook: public.fs_comms_worker (service role only)
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.fs_comms_worker(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  p jsonb := coalesce(p_payload, '{}'::jsonb); v_limit integer; v_rows jsonb; v_id uuid; v_company uuid; v_phone text; v_customer uuid; v_user uuid; v_kind text; v_body text; v_button text;
  v_out uuid; v_inbound uuid; v_token public.whatsapp_action_tokens%rowtype; v_prev jsonb; v_list jsonb; v_row jsonb; v_decision text; v_result jsonb; v_handled text; v_status text;
  r public.report_schedule_runs%rowtype; s public.report_schedules%rowtype; v_channels text[]; v_found_company uuid;
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' and coalesce((nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'role', '') <> 'service_role' then
    raise exception 'Not permitted' using errcode = '42501';
  end if;
  v_limit := greatest(1, least(coalesce(nullif(p ->> 'limit', '')::integer, 50), 200));
  -- Only the channels this server can send right now are claimed; the rest stay queued (nothing is burnt as failed
  -- because a provider is not configured yet).
  v_channels := coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(p -> 'channels') = 'array' then p -> 'channels' end)), array['email', 'push', 'whatsapp']);

  if p_command = 'tick' then
    return private.fs_comms_tick();

  elsif p_command = 'claim' then
    -- Leases due work for five minutes and returns what the server needs to send it.
    with d as (
      update public.notification_deliveries x set state = 'sending', lease_until = now() + interval '5 minutes', attempts = x.attempts + 1
      where x.id in (select y.id from public.notification_deliveries y where y.state = 'queued' and y.channel in ('push', 'email', 'whatsapp') and y.channel = any(v_channels) and y.next_attempt_at <= now()
        order by y.next_attempt_at limit v_limit for update skip locked)
      returning x.*)
    select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'channel', d.channel, 'attempts', d.attempts, 'title', n.title, 'body', n.body, 'link', n.action_link, 'urgency', n.urgency,
        'notification_id', n.id, 'email', nullif(btrim(u.email), ''), 'name', u.full_name,
        'phone', coalesce(private.fs_phone(pr.whatsapp_phone), private.fs_phone(u.phone)),
        'template', (select jsonb_build_object('name', w.template_name, 'language', w.language, 'approved', w.approval_status = 'approved', 'enabled', m.is_enabled)
          from public.whatsapp_message_types m left join public.whatsapp_templates w on w.id = m.template_id where m.company_id = d.company_id and m.message_type = 'staff_alert'),
        'push', coalesce((select jsonb_agg(jsonb_build_object('endpoint', s2.endpoint, 'p256dh', s2.p256dh, 'auth', s2.auth)) from public.web_push_subscriptions s2 where s2.user_id = d.user_id and s2.disabled_at is null), '[]'))), '[]')
      into v_rows from d join public.notifications n on n.id = d.notification_id join public.app_users u on u.id = d.user_id left join public.notification_preferences pr on pr.user_id = d.user_id;
    with o as (
      update public.outbound_messages x set status = 'sending', lease_until = now() + interval '5 minutes', attempts = x.attempts + 1
      where x.id in (select y.id from public.outbound_messages y where y.status = 'queued' and y.channel = 'whatsapp' and y.message_type is not null and 'whatsapp' = any(v_channels)
        and coalesce(y.next_attempt_at, y.created_at) <= now()
        order by coalesce(y.next_attempt_at, y.created_at) limit v_limit for update skip locked)
      returning x.*)
    select v_rows, coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'phone', o.recipient_phone, 'message_type', o.message_type, 'body', o.message_body, 'params', o.payload -> 'params',
        'buttons', o.payload -> 'buttons', 'attempts', o.attempts,
        'template', (select jsonb_build_object('name', w.template_name, 'language', w.language, 'approved', w.approval_status = 'approved') from public.whatsapp_templates w where w.id = o.template_id),
        'enabled', coalesce((select m.is_enabled from public.whatsapp_message_types m where m.company_id = o.company_id and m.message_type = o.message_type), true))), '[]')
      into v_rows, v_list from o;
    with q as (
      update public.report_schedule_runs x set state = 'sending', lease_until = now() + interval '5 minutes', attempts = x.attempts + 1
      where x.id in (select y.id from public.report_schedule_runs y join public.report_schedules z on z.id = y.schedule_id where y.state = 'queued' and z.channel = any(v_channels) order by y.created_at limit least(v_limit, 20) for update skip locked)
      returning x.*)
    select jsonb_build_object('deliveries', v_rows, 'whatsapp', v_list, 'reports', coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'schedule_id', q.schedule_id, 'name', sc.name, 'module', sc.module,
        'view_query', sc.view_query, 'channel', sc.channel, 'window', q.window_key, 'company_id', q.company_id, 'recipient_id', q.recipient_id, 'recipient_name', u.full_name,
        'email', nullif(btrim(u.email), ''), 'phone', coalesce(private.fs_phone(pr.whatsapp_phone), private.fs_phone(u.phone)), 'whatsapp_opt_in', coalesce(pr.whatsapp_opt_in, false),
        'role', u.role,
        'template', (select jsonb_build_object('name', w.template_name, 'language', w.language, 'approved', w.approval_status = 'approved', 'enabled', m.is_enabled)
          from public.whatsapp_message_types m left join public.whatsapp_templates w on w.id = m.template_id where m.company_id = q.company_id and m.message_type = 'scheduled_report'))), '[]'))
      into v_rows from q join public.report_schedules sc on sc.id = q.schedule_id join public.app_users u on u.id = q.recipient_id left join public.notification_preferences pr on pr.user_id = q.recipient_id;
    return v_rows;

  elsif p_command = 'mark_delivery' then
    perform private.ap_keys(p, array['id', 'ok', 'provider_ref', 'error', 'permanent', 'phone', 'body']);
    update public.notification_deliveries set state = case when (p ->> 'ok')::boolean then 'sent' when coalesce((p ->> 'permanent')::boolean, false) or attempts >= 5 then 'failed' else 'queued' end,
        sent_at = case when (p ->> 'ok')::boolean then clock_timestamp() end, provider_ref = left(p ->> 'provider_ref', 200), lease_until = null,
        reason = case when (p ->> 'ok')::boolean then null else left(p ->> 'error', 300) end,
        next_attempt_at = case when (p ->> 'ok')::boolean then next_attempt_at else now() + make_interval(mins => power(2, least(attempts, 6))::integer) end
      where id = (p ->> 'id')::uuid and state = 'sending' returning id, company_id, user_id, channel into v_id, v_company, v_user, v_kind;
    if v_id is null then return jsonb_build_object('updated', false); end if;
    -- Every WhatsApp message is logged with the others.
    if v_kind = 'whatsapp' and p ? 'phone' then
      insert into public.outbound_messages(company_id, channel, message_body, recipient_phone, status, message_type, recipient_user_id, provider_message_id, sent_at, failed_reason, notification_delivery_id, payload)
        values (v_company, 'whatsapp', left(coalesce(p ->> 'body', ''), 4096), p ->> 'phone', case when (p ->> 'ok')::boolean then 'sent' else 'failed' end, 'staff_alert', v_user,
          nullif(p ->> 'provider_ref', ''), case when (p ->> 'ok')::boolean then now() end, case when not (p ->> 'ok')::boolean then left(p ->> 'error', 300) end, v_id, '{}'::jsonb)
        on conflict do nothing;
    end if;
    return jsonb_build_object('updated', true);

  elsif p_command = 'mark_outbound' then
    perform private.ap_keys(p, array['id', 'ok', 'provider_ref', 'error', 'permanent', 'app_url']);
    if p ? 'app_url' and coalesce(p ->> 'app_url', '') !~ '^https?://[A-Za-z0-9.:-]{1,190}$' then raise exception 'Invalid app address'; end if;
    update public.outbound_messages set status = case when (p ->> 'ok')::boolean then 'sent' when coalesce((p ->> 'permanent')::boolean, false) or attempts >= 5 then 'failed' else 'queued' end,
        provider_message_id = coalesce(nullif(p ->> 'provider_ref', ''), provider_message_id), sent_at = case when (p ->> 'ok')::boolean then clock_timestamp() end, lease_until = null,
        failed_reason = case when (p ->> 'ok')::boolean then null else left(p ->> 'error', 300) end,
        next_attempt_at = case when (p ->> 'ok')::boolean then null else now() + make_interval(mins => power(2, least(attempts, 6))::integer) end,
        -- One-time approval button tokens are not kept on the message once it has gone (or will never go).
        payload = case when (p ->> 'ok')::boolean or coalesce((p ->> 'permanent')::boolean, false) or attempts >= 5 then payload - 'buttons' else payload end,
        -- The log shows the link as it was sent (the database does not know the app's address; the server does).
        message_body = case when p ? 'app_url' then replace(message_body, '{{app_url}}', p ->> 'app_url') else message_body end
      where id = (p ->> 'id')::uuid and status = 'sending' returning id into v_id;
    return jsonb_build_object('updated', v_id is not null);

  elsif p_command = 'mark_report' then
    perform private.ap_keys(p, array['id', 'state', 'rows', 'error', 'file_path', 'phone', 'body']);
    if coalesce(p ->> 'state', '') not in ('sent', 'failed', 'skipped', 'retry') then raise exception 'Invalid state'; end if;
    update public.report_schedule_runs set state = case when p ->> 'state' = 'retry' then case when attempts >= 3 then 'failed' else 'queued' end else p ->> 'state' end,
        reason = left(p ->> 'error', 300), row_count = nullif(p ->> 'rows', '')::integer, file_path = left(p ->> 'file_path', 300), lease_until = null,
        sent_at = case when p ->> 'state' = 'sent' then clock_timestamp() end
      where id = (p ->> 'id')::uuid and state = 'sending' returning * into r;
    if r.id is not null and p ? 'phone' then
      insert into public.outbound_messages(company_id, channel, message_body, recipient_phone, status, message_type, recipient_user_id, sent_at, failed_reason, report_run_id, payload)
        values (r.company_id, 'whatsapp', left(coalesce(p ->> 'body', ''), 4096), p ->> 'phone', case when p ->> 'state' = 'sent' then 'sent' else 'failed' end, 'scheduled_report', r.recipient_id,
          case when p ->> 'state' = 'sent' then now() end, case when p ->> 'state' <> 'sent' then left(p ->> 'error', 300) end, r.id, '{}'::jsonb);
    end if;
    return jsonb_build_object('updated', r.id is not null);

  elsif p_command = 'report_rows' then
    perform private.ap_keys(p, array['run_id', 'query', 'limit']);
    select * into r from public.report_schedule_runs where id = (p ->> 'run_id')::uuid and state = 'sending';
    if r.id is null then raise exception 'Run not leased'; end if;
    select * into s from public.report_schedules where id = r.schedule_id;
    -- Permission is checked as the recipient now: a recipient whose role no longer opens the list gets nothing.
    begin
      return private.fs_report_rows_as(r.recipient_id, s.module, coalesce(p -> 'query', '{}'::jsonb), coalesce(nullif(p ->> 'limit', '')::integer, 2000));
    exception when sqlstate '42501' then
      return jsonb_build_object('denied', true, 'reason', 'The recipient cannot open this list with their current role');
    end;

  elsif p_command = 'push_gone' then
    perform private.ap_keys(p, array['endpoint']);
    update public.web_push_subscriptions set disabled_at = now(), failure_count = failure_count + 1 where endpoint = p ->> 'endpoint';
    return jsonb_build_object('disabled', true);

  elsif p_command = 'push_ok' then
    perform private.ap_keys(p, array['endpoint']);
    update public.web_push_subscriptions set last_success_at = now(), failure_count = 0 where endpoint = p ->> 'endpoint';
    return jsonb_build_object('ok', true);

  elsif p_command = 'wa_status' then
    perform private.ap_keys(p, array['provider_message_id', 'status', 'at', 'error']);
    v_status := p ->> 'status';
    if v_status not in ('sent', 'delivered', 'read', 'failed') then return jsonb_build_object('updated', false); end if;
    update public.outbound_messages set provider_status = v_status,
        status = case when v_status = 'failed' then 'failed' when status in ('read') then status when v_status = 'read' then 'read' when v_status = 'delivered' and status <> 'read' then 'delivered' else status end,
        delivered_at = case when v_status in ('delivered', 'read') then coalesce(delivered_at, (p ->> 'at')::timestamptz, now()) else delivered_at end,
        read_at = case when v_status = 'read' then coalesce((p ->> 'at')::timestamptz, now()) else read_at end,
        failed_reason = case when v_status = 'failed' then left(coalesce(p ->> 'error', 'Provider reported a failure'), 300) else failed_reason end
      where provider_message_id = p ->> 'provider_message_id' and channel = 'whatsapp' returning id into v_id;
    return jsonb_build_object('updated', v_id is not null);

  elsif p_command = 'wa_inbound' then
    perform private.ap_keys(p, array['provider_message_id', 'from', 'kind', 'body', 'button_payload', 'context_id', 'at']);
    v_phone := private.fs_phone(p ->> 'from');
    if v_phone is null or coalesce(p ->> 'provider_message_id', '') = '' then raise exception 'Invalid inbound message'; end if;
    if exists (select 1 from public.whatsapp_inbound_messages where provider_message_id = p ->> 'provider_message_id') then return jsonb_build_object('replayed', true); end if;
    -- A reply to one of our messages belongs to that message's company. (SELECT INTO with no row sets its targets to
    -- null, so each lookup has its own company variable and only a found row may set the company.)
    select o.id, o.company_id into v_out, v_company from public.outbound_messages o where o.provider_message_id = nullif(p ->> 'context_id', '') limit 1;
    -- The number decides who wrote: a customer (consent number or record number) or an employee.
    select x.customer_id, x.company_id into v_customer, v_found_company from public.customer_whatsapp_consents x
      where x.phone = v_phone and (v_company is null or x.company_id = v_company) order by x.recorded_at desc limit 1;
    if v_customer is null then
      select cu.id, cu.company_id into v_customer, v_found_company from public.customers cu
        where cu.deleted_at is null and (private.fs_phone(cu.whatsapp_number) = v_phone or private.fs_phone(cu.phone) = v_phone) and (v_company is null or cu.company_id = v_company)
        order by cu.created_at limit 1;
    end if;
    if v_customer is not null then v_company := coalesce(v_company, v_found_company); end if;
    select u.id, u.company_id into v_user, v_found_company from public.app_users u left join public.notification_preferences pr on pr.user_id = u.id
      where u.is_active and u.dealer_id is null and (private.fs_phone(pr.whatsapp_phone) = v_phone or private.fs_phone(u.phone) = v_phone) and (v_company is null or u.company_id = v_company)
      order by u.created_at limit 1;
    if v_user is not null then v_company := coalesce(v_company, v_found_company); end if;
    -- An unknown number writing to the business number: ExtrusionOS runs for one company (Omalco), so it is theirs.
    if v_company is null then select id into v_company from public.companies order by created_at limit 1; end if;
    v_kind := case when p ->> 'kind' in ('text', 'button', 'interactive', 'media') then p ->> 'kind' else 'other' end;
    v_body := left(nullif(p ->> 'body', ''), 4096); v_button := left(nullif(p ->> 'button_payload', ''), 256);
    insert into public.whatsapp_inbound_messages(company_id, provider_message_id, from_phone, customer_id, app_user_id, message_kind, body, button_payload, context_message_id, outbound_message_id, received_at)
      values (v_company, p ->> 'provider_message_id', v_phone, v_customer, v_user, v_kind, v_body, v_button, nullif(p ->> 'context_id', ''), v_out, coalesce((p ->> 'at')::timestamptz, now()))
      returning id into v_inbound;
    -- STOP / START from a customer changes their consent (WhatsApp policy: opting out must be honoured at once).
    if v_customer is not null and upper(btrim(coalesce(v_body, ''))) in ('STOP', 'UNSUBSCRIBE') then
      insert into public.customer_whatsapp_consents(customer_id, company_id, opted_in, phone, source, note, recorded_at, opted_out_at)
        values (v_customer, v_company, false, v_phone, 'whatsapp_reply', 'Customer replied STOP', now(), now())
        on conflict (customer_id) do update set opted_in = false, source = 'whatsapp_reply', note = 'Customer replied STOP', recorded_at = now(), opted_out_at = now(), recorded_by = null;
      v_handled := 'opted_out';
    elsif v_customer is not null and upper(btrim(coalesce(v_body, ''))) in ('START', 'SUBSCRIBE') then
      insert into public.customer_whatsapp_consents(customer_id, company_id, opted_in, phone, source, note, recorded_at)
        values (v_customer, v_company, true, v_phone, 'whatsapp_reply', 'Customer replied START', now())
        on conflict (customer_id) do update set opted_in = true, phone = excluded.phone, source = 'whatsapp_reply', note = 'Customer replied START', recorded_at = now(), opted_out_at = null, recorded_by = null;
      v_handled := 'opted_in';
    elsif v_button like 'apv:%' then
      -- Approval by button: the token must be unused, unexpired and sent to this very number; the decision is made
      -- through the approval inbox as that approver, so their role and the request's current version are checked.
      select * into v_token from public.whatsapp_action_tokens where token_hash = encode(extensions.digest(convert_to(split_part(v_button, ':', 2), 'UTF8'), 'sha256'), 'hex') for update;
      v_decision := split_part(v_button, ':', 3);
      if v_token.token_hash is null or v_decision not in ('approve', 'reject') then v_handled := 'approval_unknown';
      elsif v_token.used_at is not null then v_handled := 'approval_already_used';
      elsif v_token.expires_at < now() then v_handled := 'approval_expired';
      elsif v_token.phone <> v_phone then v_handled := 'approval_wrong_number';
      else
        v_prev := private.fs_claims_as(v_token.user_id);
        begin
          v_list := public.approval_inbox_command('inbox.list', jsonb_build_object('type', v_token.source_type));
          select x into v_row from jsonb_array_elements(coalesce(v_list -> 'rows', '[]'::jsonb)) x where x ->> 'source_id' = v_token.source_id::text;
          if v_row is null then v_handled := 'approval_not_pending';
          else
            v_result := public.approval_inbox_command('inbox.decide', jsonb_build_object('source_type', v_token.source_type, 'source_id', v_token.source_id, 'version', v_row ->> 'version',
              'decision', v_decision, 'note', case when v_decision = 'reject' then 'Rejected by button on WhatsApp' else 'Approved on WhatsApp' end, 'request_id', gen_random_uuid()));
            v_handled := 'approval_' || v_decision || 'd';
          end if;
        exception when others then
          v_handled := 'approval_refused: ' || left(sqlerrm, 120);
        end;
        perform private.fs_claims_restore(v_prev);
        update public.whatsapp_action_tokens set used_at = now(), outcome = v_handled where token_hash = v_token.token_hash;
        -- One decision closes the request for every approver who received it.
        if v_handled in ('approval_approved', 'approval_rejected') then
          update public.whatsapp_action_tokens set used_at = coalesce(used_at, now()), outcome = coalesce(outcome, 'decided_by_another')
            where company_id = v_token.company_id and source_type = v_token.source_type and source_id = v_token.source_id and used_at is null;
        end if;
      end if;
    elsif v_customer is not null then
      -- A customer reply lands on the customer record and tells the people who look after that customer.
      insert into public.notifications(company_id, recipient_role, notification_type, severity, urgency, title, body, action_link, entity_reference, condition_key)
        values (v_company, 'sales_manager', 'whatsapp_reply', 'warning', 'today', left('WhatsApp reply from ' || coalesce((select customer_name from public.customers where id = v_customer), 'a customer'), 200),
          left(coalesce(v_body, v_button, '(attachment)'), 300), '/customers/' || v_customer, 'wa-in:' || v_inbound, 'wa-in:' || v_inbound);
      v_handled := null;
    end if;
    update public.whatsapp_inbound_messages set handled = v_handled where id = v_inbound;
    return jsonb_build_object('id', v_inbound, 'customer_id', v_customer, 'app_user_id', v_user, 'handled', v_handled);
  end if;
  raise exception 'Unknown request';
end;
$$;
revoke all on function public.fs_comms_worker(text, jsonb) from public, anon, authenticated;
grant execute on function public.fs_comms_worker(text, jsonb) to service_role;

-- Scheduled reports sent by WhatsApp are a signed link to a private file (company folder first); only the server
-- (service role) writes and signs them.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('report-exports', 'report-exports', false, 10485760, array['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- ---------------------------------------------------------------------------------------------------------------
-- FS-36: the new screens are live
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['domain_events', 'domain_event_deliveries', 'notification_deliveries', 'outbound_messages', 'whatsapp_inbound_messages'] loop
      if not exists (select 1 from pg_publication_rel pr join pg_publication p on p.oid = pr.prpubid
        where p.pubname = 'supabase_realtime' and pr.prrelid = ('public.' || quote_ident(t))::regclass) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;

commit;
