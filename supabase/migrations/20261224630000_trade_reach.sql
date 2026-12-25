-- Telling the customer that an order is ready, and alerts on the phones of dealer staff.
begin;
set local lock_timeout = '5s';

-- ------------------------------------------------------------------ the order is ready
-- One more kind of message, under the same conditions as the others: approved template, rule on, recorded consent.
alter table public.trade_message_rules drop constraint trade_message_rules_kind_check;
alter table public.trade_message_rules add constraint trade_message_rules_kind_check check (kind in ('quote', 'order', 'ready', 'invoice', 'payment', 'reminder'));
alter table public.trade_outbox drop constraint trade_outbox_kind_check;
alter table public.trade_outbox add constraint trade_outbox_kind_check check (kind in ('quote', 'order', 'ready', 'invoice', 'payment', 'reminder'));
insert into public.trade_message_rules(company_id, unit_id, kind) select company_id, id, 'ready' from public.trade_units on conflict do nothing;

/* Ready: everything still to be delivered is picked. */
create function private.trade_order_ready(p_order uuid) returns boolean language sql stable security definer set search_path = public, private as $$
  select d.status in ('confirmed', 'partly_fulfilled') and exists (select 1 from public.trade_doc_lines l where l.doc_id = d.id and l.status <> 'charge' and l.qty > l.qty_invoiced) and not exists (select 1 from public.trade_doc_lines l where l.doc_id = d.id and l.status <> 'charge' and l.qty_picked < l.qty - l.qty_invoiced)
  from public.trade_docs d where d.id = p_order and d.doc_type = 'order' $$;
/* Called after every change of picked or billed quantities. `ready_key` tells one delivery from the next, so each is announced once. */
create function private.trade_ready_mark(p_order uuid) returns void language plpgsql security definer set search_path = public, private as $$
declare o public.trade_docs; v_key text;
begin
  select * into o from public.trade_docs where id = p_order and doc_type = 'order'; if not found then return; end if;
  if coalesce(private.trade_order_ready(o.id), false) then
    select trim_scale(coalesce(sum(qty_invoiced), 0))::text into v_key from public.trade_doc_lines where doc_id = o.id and status <> 'charge'; if o.data ->> 'ready_key' = v_key then return; end if;
    update public.trade_docs set data = data || jsonb_build_object('ready_at', clock_timestamp(), 'ready_key', v_key) where id = o.id returning * into o;
    if o.legacy_ref is null then perform private.trade_message_queue('ready', o, null, 'ready:' || o.id || ':' || v_key, null); end if;
  elsif o.data ? 'ready_key' then update public.trade_docs set data = data - 'ready_at' - 'ready_key' where id = o.id; end if;
end $$;
/* The latest telling stands on the order; every one is kept in its list of messages. */
create function private.trade_told(p_order uuid, p_channel text, p_by uuid) returns void language plpgsql security definer set search_path = public, private as $$
declare v jsonb := jsonb_strip_nulls(jsonb_build_object('at', clock_timestamp(), 'channel', p_channel, 'by', p_by, 'by_name', (select coalesce(nullif(btrim(u.full_name), ''), u.username, 'An employee') from public.app_users u where u.id = p_by)));
begin
  update public.trade_docs set data = data || jsonb_build_object('told', v || jsonb_build_object('key', data -> 'ready_key'), 'communications', coalesce(data -> 'communications', '[]'::jsonb) || jsonb_build_array(v || '{"what": "Order ready"}'::jsonb)) where id = p_order;
end $$;
create function private.trade_tell_need(c private.trade_ctx, p_site uuid) returns void language plpgsql stable security definer set search_path = public, private as $$
begin if not (private.trade_can(c, 'order', p_site) or private.trade_can(c, 'pick', p_site) or private.trade_can(c, 'sell', p_site)) then raise exception 'Your role at this dealer does not allow this' using errcode = '42501'; end if; end $$;

-- ------------------------------------------------------------------ alerts on a phone
alter table public.web_push_subscriptions add column lang text not null default 'en' check (lang in ('en', 'hi'));
/* The dealer a notice belongs to; nothing for Omalco's own notices. */
create function private.trade_notice_unit(p_ref text) returns uuid language plpgsql stable security definer set search_path = public, private as $$
declare v_kind text := split_part(p_ref, ':', 1); v_id uuid;
begin
  if split_part(p_ref, ':', 2) !~ '^[0-9a-f-]{36}$' then return null; end if; v_id := split_part(p_ref, ':', 2)::uuid;
  return case v_kind when 'trade' then (select unit_id from public.trade_alerts where id = v_id) when 'trade_run' then (select unit_id from public.trade_report_runs where id = v_id) when 'trade_daily' then (select id from public.trade_units where id = v_id) when 'trade_late' then (select id from public.trade_units where id = v_id) when 'trade_unit' then (select id from public.trade_units where id = v_id) end;
end $$;
/* What a locked screen may show: the kind of work (the fixed name of the alert) and the site. Never an amount, a customer or a product. */
create function private.trade_push_text(n public.notifications) returns jsonb language sql stable security definer set search_path = public, private as $$
  select jsonb_build_object('title', case n.notification_type when 'trade_task' then 'Work was given to you' when 'trade_daily' then 'Today''s summary is ready' when 'trade_late' then 'Late work at your site' when 'trade_report_ready' then 'A report is ready'
      else coalesce((select z.label from public.trade_alert_rules z where z.unit_id = a.unit_id and z.event_key = a.event_key), 'New work for you') end,
    'body', coalesce((select s.name from public.trade_sites s where s.id = a.site_id), (select u.name from public.trade_units u where u.id = private.trade_notice_unit(n.entity_reference)), ''))
  from (select 1) one left join public.trade_alerts a on n.entity_reference = 'trade:' || a.id $$;
/* At night a phone stays quiet: what is not critical waits until 7 in the morning. One copy for the phone, only for an active login of the dealer the notice is about, and only when that person switched a phone on. */
create function private.trade_push_fan(n public.notifications) returns void language sql security definer set search_path = public, private as $$
  insert into public.notification_deliveries(company_id, notification_id, user_id, channel, state, next_attempt_at)
    select n.company_id, n.id, a.id, 'push', 'queued', case when n.severity = 'critical' then now() when (now() at time zone 'Asia/Kolkata')::time >= '21:00' then ((now() at time zone 'Asia/Kolkata')::date + 1 + time '07:00') at time zone 'Asia/Kolkata' when (now() at time zone 'Asia/Kolkata')::time < '07:00' then ((now() at time zone 'Asia/Kolkata')::date + time '07:00') at time zone 'Asia/Kolkata' else now() end from public.app_users a join public.trade_units u on u.company_id = n.company_id and u.dealer_id = a.dealer_id and u.is_active
      where n.notification_type like 'trade\_%' and a.id = n.recipient_user_id and a.company_id = n.company_id and a.is_active and a.role in ('dealer_admin', 'dealer_staff') and a.id is distinct from n.created_by and u.id = private.trade_notice_unit(n.entity_reference)
        and exists (select 1 from public.web_push_subscriptions s where s.user_id = a.id and s.disabled_at is null)
    on conflict (notification_id, user_id, channel) do nothing $$;

-- ------------------------------------------------------------------ commands and views
create function private.trade_cmd_reach(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare d public.trade_docs; v_text text; v_host text;
begin
  if p_command = 'order.told' then
    d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'an order'), array['order']); perform private.trade_tell_need(c, d.site_id); v_text := private.trade_txt(p, 'channel', 'How the customer was told', 3, 20);
    if v_text not in ('whatsapp', 'phone', 'in_person') then raise exception 'Choose WhatsApp, phone or in person' using errcode = '22023'; end if;
    if not coalesce(private.trade_order_ready(d.id), false) then raise exception '% is not ready yet: pick everything first', d.doc_no using errcode = '23514'; end if;
    perform private.trade_told(d.id, v_text, c.actor_id); return jsonb_build_object('id', d.id, 'message', 'Recorded: the customer knows that ' || d.doc_no || ' is ready');
  elsif p_command = 'push.on' then
    v_text := private.trade_txt(p, 'endpoint', 'Phone address', 20, 1000); v_host := lower(substring(v_text from '^https://([^/:?#@]+)/'));
    -- Only the push services of the browsers: the server must not be made to call any other address.
    if v_host is null or not (v_host in ('fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com') or v_host like '%.push.apple.com' or v_host like '%.notify.windows.com' or v_host like '%.push.services.mozilla.com') then raise exception 'This browser uses a push service that is not known here' using errcode = '22023'; end if;
    if coalesce(p ->> 'p256dh', '') !~ '^[A-Za-z0-9_-]{80,100}$' or coalesce(p ->> 'auth', '') !~ '^[A-Za-z0-9_-]{16,32}$' then raise exception 'The keys of this phone are not valid' using errcode = '22023'; end if;
    -- The phone now belongs to the person who is signed in on it.
    insert into public.web_push_subscriptions(company_id, user_id, endpoint, p256dh, auth, user_agent, lang) values (c.company_id, c.actor_id, v_text, p ->> 'p256dh', p ->> 'auth', private.trade_txt(p, 'user_agent', 'Browser', 1, 300, false), case when p ->> 'lang' = 'hi' then 'hi' else 'en' end)
      on conflict (endpoint) do update set company_id = excluded.company_id, user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent, lang = excluded.lang, disabled_at = null, failure_count = 0;
    update public.web_push_subscriptions set disabled_at = now() where id in (select id from public.web_push_subscriptions where user_id = c.actor_id and disabled_at is null order by (endpoint = v_text) desc, created_at desc offset 10);
    return '{"message": "Alerts are on for this phone"}'::jsonb;
  elsif p_command = 'push.off' then
    update public.web_push_subscriptions set disabled_at = now() where user_id = c.actor_id and disabled_at is null and (endpoint = p ->> 'endpoint' or id = private.trade_uid(p, 'id', 'a phone', false)); return '{"message": "Alerts are off for that phone"}'::jsonb;
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;
create function private.trade_read_reach(c private.trade_ctx, p_view text, p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare d public.trade_docs; k public.trade_customers;
begin
  if p_view = 'push' then return jsonb_build_object('rows', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'browser', s.user_agent, 'since', s.created_at, 'last', s.last_success_at) order by s.created_at desc), '[]'::jsonb) from public.web_push_subscriptions s where s.user_id = c.actor_id and s.disabled_at is null)); end if;
  d := private.trade_doc_row(c, private.trade_uid(p, 'id', 'an order'), array['order'], false); perform private.trade_tell_need(c, d.site_id); select * into k from public.trade_customers where id = d.customer_id;
  return jsonb_build_object('ready', coalesce(private.trade_order_ready(d.id), false), 'ready_at', d.data -> 'ready_at', 'told', case when d.data -> 'told' ->> 'key' = d.data ->> 'ready_key' then (d.data -> 'told') - 'by' - 'key' end, 'doc_no', d.doc_no, 'customer', d.party_name, 'phone', private.fs_phone(coalesce(nullif(btrim(k.whatsapp_number), ''), k.phone, d.party_phone)),
    'agreed', coalesce(k.whatsapp_ok, false), 'stopped', not coalesce(k.whatsapp_ok, false) and k.whatsapp_ok_at is not null, 'template', (select approved from public.trade_message_rules where unit_id = c.unit_id and kind = 'ready'), 'automatic', (select approved and enabled from public.trade_message_rules where unit_id = c.unit_id and kind = 'ready') and exists (select 1 from public.trade_outbox x where x.unit_id = c.unit_id and x.doc_id = d.id and x.kind = 'ready' and x.status in ('queued', 'sending')),
    'site', (select name from public.trade_sites where id = d.site_id), 'dealer', (select coalesce(e.legal_name, u.name) from public.trade_units u left join public.trade_legal_entities e on e.id = u.legal_entity_id where u.id = d.unit_id),
    'lines', (select coalesce(jsonb_agg(jsonb_build_object('sku', q.sku, 'length_mm', l.length_mm, 'qty', l.qty_picked, 'uom', q.uom) order by l.line_no), '[]'::jsonb) from public.trade_doc_lines l join public.trade_products q on q.id = l.product_id where l.doc_id = d.id and l.status <> 'charge' and l.qty_picked > 0));
end $$;

-- ------------------------------------------------------------------ connections
do $$ declare x text[]; v_def text; v_hits integer; begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'    when split_part(p_command, ''.'', 1) = ''dealer'' then', E'    when p_command in (''order.told'', ''push.on'', ''push.off'') then private.trade_cmd_reach(c, p_command, p)\n    when split_part(p_command, ''.'', 1) = ''dealer'' then'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view in (''order.tell'', ''push'') then return private.trade_read_reach(c, p_view, p); end if;\n  case p_view\n  when ''context'' then'],
    ['private.trade_seed_service', E'array[''quote'', ''order'', ''invoice'', ''payment'', ''reminder'']', E'array[''quote'', ''order'', ''ready'', ''invoice'', ''payment'', ''reminder'']'],
    ['private.trade_read_service', E'array[''quote'', ''order'', ''invoice'', ''payment'', ''reminder'']', E'array[''quote'', ''order'', ''ready'', ''invoice'', ''payment'', ''reminder'']'],
    ['private.trade_order_refresh', E'closed_at = case when v_new = ''fulfilled'' then clock_timestamp() end where id = p_order; end if;', E'closed_at = case when v_new = ''fulfilled'' then clock_timestamp() end where id = p_order; end if;\n  perform private.trade_ready_mark(p_order);'],
    ['private.trade_message_params', E'    when ''reminder'' then jsonb_build_array(', E'    when ''ready'' then jsonb_build_array(v_name, ''Order '' || d.doc_no, (select s.name from public.trade_sites s where s.id = d.site_id), v_dealer)\n    when ''reminder'' then jsonb_build_array('],
    ['private.trade_message_stale', E'  if o.kind = ''order'' and d.status = ''cancelled'' then', E'  if o.kind = ''ready'' and not coalesce(private.trade_order_ready(d.id), false) then return ''The order was collected or changed''; end if;\n  if o.kind = ''ready'' and o.requested_by is null and d.data -> ''told'' ->> ''key'' = d.data ->> ''ready_key'' then return ''The customer was already told''; end if;\n  if o.kind = ''order'' and d.status = ''cancelled'' then'],
    ['public.trade_message_worker', E'      if o.kind = ''quote'' then update public.trade_docs set status =', E'      if o.kind = ''ready'' then perform private.trade_told(o.doc_id, ''whatsapp'', o.requested_by); end if;\n      if o.kind = ''quote'' then update public.trade_docs set status ='],
    ['private.trade_cmd_service', E'then v_kind := ''reminder''; end if;', E'then v_kind := ''reminder''; end if; if coalesce((p ->> ''ready'')::boolean, false) and d.doc_type = ''order'' then v_kind := ''ready''; perform private.trade_tell_need(c, d.site_id); end if;'],
    ['private.trade_cmd_service', E'perform private.trade_need(c, case v_kind when ''quote'' then ''quote'' when ''order'' then ''order''', E'perform private.trade_need(c, case v_kind when ''quote'' then ''quote'' when ''ready'' then ''view'' when ''order'' then ''order'''],
    -- Phones of dealer staff: beside the channels of Omalco's own people, with words that may stand on a locked screen.
    ['private.fs_notifications_fanout', E'    update public.notifications set fanned_out_at = clock_timestamp() where id = n.id;', E'    perform private.trade_push_fan(y) from public.notifications y where y.id = n.id;\n    update public.notifications set fanned_out_at = clock_timestamp() where id = n.id;'],
    -- What waits for the morning does not wake the server through the night.
    ['private.fs_comms_poke', E'where state = ''queued'' and channel <> ''digest'')', E'where state = ''queued'' and channel <> ''digest'' and coalesce(next_attempt_at, now()) <= now())'],
    ['public.fs_comms_worker', E'''title'', n.title, ''body'', n.body, ''link'', n.action_link, ''urgency'', n.urgency,', E'''title'', case when d.channel = ''push'' and n.notification_type like ''trade\\_%'' then private.trade_push_text(n) ->> ''title'' else n.title end, ''body'', case when d.channel = ''push'' and n.notification_type like ''trade\\_%'' then private.trade_push_text(n) ->> ''body'' else n.body end, ''link'', n.action_link, ''urgency'', n.urgency,'],
    ['public.fs_comms_worker', E'''auth'', s2.auth)) from public.web_push_subscriptions s2 where s2.user_id = d.user_id and s2.disabled_at is null)', E'''auth'', s2.auth, ''lang'', s2.lang)) from public.web_push_subscriptions s2 where s2.user_id = d.user_id and s2.disabled_at is null and u.is_active)']] loop
    -- Where the commands of the message worker have functions of their own (fs_command_handlers), the text to change stands in the one for "claim".
    if x[1] = 'public.fs_comms_worker' and to_regprocedure('private.fs_comms_worker__claim(text,jsonb)') is not null then x[1] := 'private.fs_comms_worker__claim'; end if;
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%): %', x[1], v_hits, left(x[2], 80); end if; execute replace(v_def, x[2], x[3]); end loop; end $$;

do $$ declare f record; begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop; end $$;
commit;
